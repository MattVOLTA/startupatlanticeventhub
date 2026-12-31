export type Imports = {
  attempted: number | null;
  failed: number | null;
  saved: number | null;
  removed: number | null;
  pending: number | null;
  organizers: string[];
  listings: string[];
};

export type Run = {
  slot: string;
  source: "pg_cron" | "manual" | "preview";
  runId: string;
  epoch: string;
  step: number;
  started: number;
};

type Entry = Run & { imports?: Imports; phase: "start" | "handoff" | "final"; outcome?: string };

export function currentSlot() {
  return new Date(Date.now() - 300000).toISOString().slice(0, 10);
}

// Supabase limits each log event to 10,000 characters. The payload contains
// counts and identifiers only. An interrupted multipart report cannot finalize.
type Part = Run & { phase: "part"; packet: string; index: number; total: number; content: string };
export function logLines(entry: Entry) {
  const text = JSON.stringify(entry);
  if (text.length < 9500) return [text];
  const packet = crypto.randomUUID();
  const { runId, slot, epoch, source, started, step } = entry;
  const parts = text.match(/.{1,4000}/g)!;
  return parts.map((content, index) =>
    JSON.stringify({
      phase: "part",
      packet,
      index,
      total: parts.length,
      runId,
      slot,
      epoch,
      source,
      started,
      step,
      content,
    })
  );
}

export function readSlot(slot: string, records: (Entry | Part)[]) {
  const unconfirmed = { slot, outcome: "unconfirmed" };
  const entries: Entry[] = [];
  const packets = new Map<string, Map<number, Part>>();
  for (const item of records) {
    if (item.slot !== slot || item.source !== "pg_cron") continue;
    if (item.phase !== "part") {
      entries.push(item);
      continue;
    }
    const packet = packets.get(item.packet) ?? new Map<number, Part>();
    if (packet.has(item.index) && packet.get(item.index)?.content !== item.content) return unconfirmed;
    packet.set(item.index, item);
    packets.set(item.packet, packet);
  }
  for (const packet of packets.values()) {
    if (packet.size !== packet.get(0)?.total) continue;
    try {
      entries.push(
        JSON.parse([...packet.values()].sort((a, b) => a.index - b.index).map((p) => p.content).join("")),
      );
    } catch {
      return unconfirmed;
    }
  }
  const scheduled = entries.filter((e) => e.slot === slot && e.source === "pg_cron");
  const start = scheduled.find((e) => e.phase === "start" && e.step === 0);
  if (
    !start ||
    scheduled.some((e) =>
      e.phase === "start" &&
      (e.step !== 0 || e.epoch !== start.epoch || e.runId !== start.runId || e.started !== start.started)
    )
  ) return unconfirmed;
  const chain = scheduled.filter((e) =>
    e.runId === start.runId && e.epoch === start.epoch && e.phase !== "start"
  );
  // The import only runs once. Later steps may advance assessment totals only.
  if (new Set(chain.map((e) => JSON.stringify(e.imports))).size !== 1) return unconfirmed;
  for (let step = 0; step <= chain.length; step++) {
    const records = chain.filter((e) => e.step === step);
    if (
      new Set(records.map((e) => JSON.stringify(e, (key, value) => key === "durationMs" ? undefined : value)))
        .size !== 1
    ) return unconfirmed;
    const record = records[0];
    if (record.phase === "final") {
      return ["complete", "failed", "partial"].includes(record.outcome ?? "") &&
          !chain.some((e) => e.step > step)
        ? record
        : unconfirmed;
    }
    if (record.phase !== "handoff") return unconfirmed;
  }
  return unconfirmed;
}

export function outcome(imports: Imports, backlog: Record<string, string[]> | null) {
  const outstanding = {
    imports: imports.pending,
    public: backlog?.public?.length ?? null,
    interests: backlog?.interests?.length ?? null,
    types: backlog?.types?.length ?? null,
  };
  const failed = imports.attempted !== null && imports.attempted === imports.failed;
  const partial = Object.values(outstanding).some((n) => n !== 0) || imports.failed !== 0;
  return {
    imports,
    outstanding,
    outcome: failed ? "failed" : partial ? "partial" : "complete",
    affected: backlog,
  };
}
