import { strict as assert } from "node:assert";
const rest = Deno.env.get("TEST_REST")!, visitor = Deno.env.get("PUBLIC_REST")!;
for (const base of [rest, visitor]) assert.match(base, /^http:\/\/127\.0\.0\.1:\d+$/);
const real = fetch;
async function data(path: string, body?: unknown, method = body ? "POST" : "GET", base = rest) {
  const r = await real(base + "/" + path, {
    method,
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
  const result = await r.text();
  if (!r.ok) throw Error(result);
  return result ? JSON.parse(result) : null;
}
const ref = Deno.env.get("REFERENCE");
const examples = JSON.parse(await Deno.readTextFile(ref + "/admission-examples.json"));
const { events } = JSON.parse(await Deno.readTextFile(ref + "/public-reference.json"));
const slot = new Date(Date.now() - 300000).toISOString().slice(0, 10);
type Event = {
  id: string;
  name: { text: string };
  shareable: boolean;
  start: { utc: string };
  end: { utc: string };
  url: string;
  logo?: { url: string };
  ticket_classes?: unknown[];
};
function event(n: number): Event {
  return {
    id: String(n),
    name: { text: "Repeated" },
    shareable: true,
    start: { utc: "2098-02-01T12:00:00Z" },
    end: { utc: "2098-02-01T13:00:00Z" },
    url: "https://example.org/" + n,
  };
}
let handle: (req: Request) => Promise<Response>;
const run = async (extra = {}) => {
  const r = await handle(
    new Request("http://localhost", {
      method: "POST",
      headers: { "x-cron-secret": "local" },
      body: JSON.stringify({ source: "pg_cron", slot, ...extra }),
    }),
  );
  assert.equal(r.status, 200);
  return await r.json();
};
const feeds = new Map<string, Event[]>(), details = new Map<string, string | null>();
const env: Record<string, string> = {
  SUPABASE_URL: rest,
  SUPABASE_SERVICE_ROLE_KEY: "fixture",
  EVENTBRITE_TOKEN: "test",
  CRON_SECRET: "local",
  GEMINI_API_KEY: "test",
  OPENAI_API_KEY: "test",
};
let fault = "", reads = 0, downloads = 0, legacy = 0, privateCalls = 0, writes = 0;
const price = async (id: string) =>
  (await data("event_admission?select=event_id,state&event_id=eq." + id, undefined, "GET", visitor))[0]
    ?.state;
const current = async (id: string) => (await data("events?id=eq." + id))[0];
Deno.test("daily processor, cancellation guards, independent edits and recovery", async () => {
  const serve = Deno.serve, get = Deno.env.get, timer = globalThis.setTimeout;
  // A simulated provider needs no 150ms throttle. Keep real request deadlines.
  globalThis.setTimeout =
    ((fn: () => void, ms: number) => timer(fn, ms === 150 ? 0 : ms)) as typeof setTimeout;
  try {
    assert.deepEqual(await data("discovery_test_fixture"), []);
    await data(
      "organizations",
      Array.from({ length: 9 }, (_, i) => ({ name: "Org" + (i + 2), eventbrite_id: String(i + 2) })),
    );
    for (let n = 1; n <= 10; n++) {
      feeds.set(
        String(n),
        Array.from({ length: n === 10 ? 6 : 5 }, (_, i) => event(n * 10 + i)),
      );
    }
    feeds.get("1")!.push({
      ...event(16),
      start: { utc: "2000-01-01T00:00:00Z" },
      end: { utc: "2000-01-02T00:00:00Z" },
    });
    details.set("10", "Admission is free.");
    Object.assign(Deno, {
      serve: (fn: typeof handle) => {
        handle = fn;
      },
    });
    Deno.env.get = (k) => env[k];
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input)), path = url.pathname;
      if (url.origin === rest && path.startsWith("/rest/v1/")) {
        if (path.endsWith("/events") && init?.method === "GET") reads++;
        if (init?.method !== "GET") writes++;
        if (fault === "unknown" && path.endsWith("refresh_backlog")) return new Response("", { status: 503 });
        if (
          fault === "save" && path.endsWith("import_occurrence") &&
          JSON.parse(String(init!.body)).listing.id === "10"
        ) return new Response("", { status: 503 });
        if (fault === "truncated" && path.endsWith("/events") && init?.method === "GET") {
          return Response.json([], { headers: { "content-range": "*/51" } });
        }
        const headers = new Headers(init?.headers);
        headers.delete("Authorization");
        return real(String(input).replace("/rest/v1/", "/"), { ...init, headers });
      }
      if (url.hostname === "www.eventbriteapi.com") {
        if (path.endsWith("users/me/")) return Response.json({});
        const id = path.split("/")[3];
        if (path.endsWith("structured_content/")) {
          assert.notEqual(id, "16");
          downloads++;
          if (id === "10" && fault === "detail") return Response.json({ modules: [{ type: "text" }] });
          const detail = details.get(id);
          return Response.json({
            modules: detail ? [{ type: "text", data: { body: { text: detail } } }] : [],
          });
        }
        let events = feeds.get(id) ?? [];
        const page = Number(url.searchParams.get("page"));
        const broken = id === "1";
        if (fault === "all" || broken && fault === "404") return new Response("", { status: 404 });
        if (broken && fault === "timeout" && page === 2) throw new DOMException("timeout", "TimeoutError");
        const more = broken && ["timeout", "cap"].includes(fault);
        if (broken && fault === "cap") events = [event(1000 + page)];
        if (broken && fault === "duplicate") events = [...events, events[0]];
        if (broken && fault === "malformed") {
          events = [{ ...events[0], start: { utc: "2097-02-31T00:00:00Z" } }, ...events.slice(1)];
        }
        return Response.json({
          events,
          pagination: {
            page_number: page,
            page_count: more ? 100 : 1,
            object_count: more ? 100 : events.length,
            has_more_items: broken && fault === "missing" ? undefined : more,
          },
        });
      }
      if (url.hostname === "api.openai.com") {
        const batch = JSON.parse(JSON.parse(String(init!.body)).input).events;
        legacy += batch.length;
        const results = batch.map((e: { event_id: string }) => ({
          event_id: e.event_id,
          matches: ["Customer Discovery & Growth"],
        }));
        if (fault === "bad") results[0].matches.push("unknown");
        return Response.json({ output_text: JSON.stringify({ results }) });
      }
      if (url.hostname === "generativelanguage.googleapis.com") {
        privateCalls++;
        const questions = JSON.parse(String(init!.body)).questions;
        if (fault === "bad") delete questions.format_1;
        return Response.json({
          answers: Object.fromEntries(Object.keys(questions).map((k) => [k, { noul: .8 }])),
        });
      }
      throw Error("unexpected network");
    }) as typeof fetch;
    const worker = await import("../supabase/functions/sync-events/index.ts");
    await data("events", [{ id: "past", end_date: "1999-01-01T12:00:00Z" }]);
    const preview = await run({ dryRun: true });
    const proposed = [...feeds.values()].flat().map((e) => e.id).filter((id) => id !== "16").sort();
    assert.deepEqual(preview.preview.saves.toSorted(), proposed);
    assert.deepEqual(preview.preview.expiries, ["past"]);
    assert.equal(preview.imports.saved, 0);
    assert.equal(preview.imports.removed, 0);
    assert.ok(await current("past"));
    assert.deepEqual([writes, legacy, privateCalls], [0, 0, 0]);
    delete env.EVENTBRITE_TOKEN;
    const unavailable = await run();
    assert.equal(unavailable.outcome, "failed");
    assert.equal(unavailable.imports.attempted, 0);
    env.EVENTBRITE_TOKEN = "test";
    downloads = 0;
    const backlog = await run({ analyze: false });
    assert.equal(backlog.upserted, 51);
    assert.equal(backlog.imports.removed, 1);
    assert.equal(await current("past"), undefined);
    assert.equal(downloads, 51);
    assert.equal(await current("16"), undefined);
    assert.deepEqual(backlog.outstanding, { imports: 0, public: 51, interests: 51, types: 51 });
    await run({ maxAnalyzeEvents: 60 });
    assert.deepEqual([legacy, privateCalls], [51, 51]);
    assert.equal(await price("10"), "Free");
    reads =
      downloads =
      legacy =
      privateCalls =
        0;
    const actual = handle;
    const certified = new Map<string, { verifiedContent: string | null }>(
      (await data("events")).map((
        e: { id: string; detailed_summary: string | null },
      ) => [e.id, { verifiedContent: e.detailed_summary }]),
    );
    handle = (req) => worker.processRun(req, certified);
    await run();
    assert.deepEqual([downloads, legacy, privateCalls], [0, 0, 0]);
    certified.set("10", { verifiedContent: "changed" });
    await run();
    assert.deepEqual([downloads, legacy, privateCalls], [1, 0, 0]);
    handle = actual;
    reads = downloads = 0;
    const quiet = await run();
    const ten = reads;
    assert.equal(quiet.outcome, "complete");
    assert.deepEqual([downloads, legacy, privateCalls], [51, 0, 0]);
    assert.deepEqual(quiet.outstanding, { imports: 0, public: 0, interests: 0, types: 0 });
    await data(
      "organizations",
      Array.from({ length: 36 }, (_, i) => ({ name: "Empty" + i, eventbrite_id: String(i + 11) })),
    );
    reads = downloads = 0;
    const full = await run();
    assert.equal(full.imports.attempted, 46);
    assert.ok(ten > 0 && ten < 56);
    assert.deepEqual([reads, downloads, legacy, privateCalls], [ten, 51, 0, 0]);
    console.log({ ten, full: reads, downloads, legacy, privateCalls });
    await data("organizations?name=like.Empty*", undefined, "DELETE");
    const list = feeds.get("1")!;
    list[0].logo = { url: "https://example.org/image" };
    await run();
    assert.equal((await current("10")).logo_url, list[0].logo.url);
    assert.deepEqual([legacy, privateCalls], [0, 0]);
    fault = "detail";
    const gap = await run();
    assert.equal(gap.outcome, "partial");
    assert.equal((await current("10")).detailed_summary, "Admission is free.");
    assert.equal(await price("10"), "Check tickets");
    fault = "";
    await run();
    assert.equal(await price("10"), "Free");
    details.set("10", null);
    await run();
    assert.equal((await current("10")).detailed_summary, null);
    assert.equal(await price("10"), "Check tickets");
    details.set("10", "New agenda");
    fault = "bad";
    const bad = await run();
    assert.equal(bad.outcome, "partial");
    assert.deepEqual(bad.outstanding, { imports: 0, public: 1, interests: 0, types: 1 });
    assert.equal((await data("event_interests?event_id=eq.10")).length, 1);
    assert.deepEqual([legacy, privateCalls], [2, 2]);
    await data("discovery_assessments?event_id=eq.10", { attempted_at: "2000-01-01T00:00:00Z" }, "PATCH");
    fault = "all";
    const failed = await run();
    assert.equal(failed.outcome, "failed");
    assert.deepEqual(failed.outstanding, { imports: 10, public: 0, interests: 0, types: 0 });
    assert.deepEqual([legacy, privateCalls], [3, 3]);
    fault = "unknown";
    assert.equal((await run()).outstanding.public, null);
    fault = "truncated";
    const truncated = await run();
    assert.equal(truncated.outcome, "failed");
    assert.equal(truncated.upserted, 0);
    fault = "";
    const previousUrl = list[0].url;
    feeds.set("1", list.slice(0, 4));
    for (const invalid of [undefined, "", "javascript:alert(1)", "bad-url", "https://"]) {
      if (invalid === undefined) Reflect.deleteProperty(list[0], "url");
      else list[0].url = invalid;
      const result = await run();
      assert.equal((await current("10")).url, previousUrl);
      assert.ok(result.imports.listings.includes("10"));
      assert.ok(await current("14"));
    }
    list[0].url = previousUrl;
    const comparison = await run({ dryRun: true });
    assert.deepEqual(comparison.preview.cancellations, ["14"]);
    assert.equal(comparison.imports.removed, 0);
    assert.ok(await current("14"));
    feeds.set("1", list);
    assert.equal((await run()).outcome, "complete");
    const second = feeds.get("2")![0];
    second.name.text = "Independent edit";
    feeds.set("1", list.slice(0, 4));
    for (const f of ["timeout", "missing", "404", "cap", "save", "duplicate", "malformed"]) {
      fault = f;
      assert.equal((await run()).outcome, "partial");
      assert.ok(await current("14"));
      assert.equal((await current("20")).name, second.name.text);
    }
    // A move first seen on a timed-out feed must not look like a cancellation to its previous owner.
    const moving = feeds.get("2")!.pop()!;
    fault = "timeout";
    assert.equal((await run()).cancelledRemoved, 0);
    assert.ok(await current(moving.id));
    feeds.get("1")!.push(moving);
    fault = "timeout";
    assert.equal((await run()).cancelledRemoved, 0);
    assert.ok(await current(moving.id));
    feeds.get("1")!.pop();
    feeds.get("2")!.push(moving);
    fault = "detail";
    assert.equal((await run()).cancelledRemoved, 0);
    fault = "";
    for (const n of [0, 2, 4, 3]) {
      feeds.set("1", list.slice(0, n));
      const result = await run();
      assert.equal(result.cancelledRemoved, n === 4 || n === 3 ? 1 : 0);
      assert.equal(Boolean(await current("14")), n === 0 || n === 2);
    }
    feeds.set("1", list.slice(0, 4));
    await run();
    feeds.set("1", list.slice(0, 2));
    assert.equal((await run()).cancelledRemoved, 0);
    assert.ok(await current("13"));
    feeds.set("1", list.slice(0, 5));
    await run();
    feeds.set("1", list.slice(0, 3));
    assert.equal((await run()).cancelledRemoved, 2);
    feeds.set("1", list.slice(0, 2));
    feeds.get("2")!.push(list[2]);
    const transfer = await run({ dryRun: true });
    assert.deepEqual(transfer.preview.saves, ["12"]);
    assert.deepEqual(transfer.preview.moves, ["12"]);
    assert.deepEqual(transfer.preview.cancellations, []);
    assert.notEqual((await current("12")).organization_id, (await current("20")).organization_id);
    const moved = await run();
    assert.equal(moved.cancelledRemoved, 0);
    assert.equal((await current("12")).organization_id, (await current("20")).organization_id);
    list[0].ticket_classes = [{ free: true }];
    await run();
    assert.equal(await price("10"), "Free");
    list[0].ticket_classes.push({ free: false, name: "Guest", cost: { value: 200 } });
    assert.equal((await run()).upserted, 0);
    assert.equal(await price("10"), "Free and paid options");
    feeds.get("1")!.push(...examples.map((e: Event) => {
      const item = events.find((r: Event) => r.id === e.id);
      return { ...event(0), ...e, url: item.url, name: { text: item.title } };
    }));
    const oldEnd = list[1].end;
    list[1].start = { utc: "2000-01-01T00:00:00Z" };
    list[1].end = { utc: "2000-01-02T00:00:00Z" };
    const corrected = await run({ dryRun: true });
    assert.deepEqual(corrected.preview.expiries, ["11"]);
    assert.ok(await current("11"));
    downloads = 0;
    await run();
    assert.equal(await current("11"), undefined);
    assert.equal(downloads, 50);
    list[1].start = { utc: "2098-02-01T12:00:00Z" };
    list[1].end = oldEnd;
    await run();
    for (const e of examples) assert.equal(await price(e.id), "Free and paid options");
  } finally {
    globalThis.setTimeout = timer;
    Deno.env.get = get;
    Deno.serve = serve;
    globalThis.fetch = real;
  }
});
