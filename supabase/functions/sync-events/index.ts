/**
 * Scheduled Eventbrite sync. The private database release state chooses the
 * classifier. See docs/event-discovery.md for trial, publication and reversal.
 */
import { admission, description, type Terms } from "./terms.ts";
import { currentSlot, type Imports, logLines, outcome, type Run } from "./outcome.ts";
import { processDiscovery } from "./decision.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-cron-secret",
};

const DEFAULT_MODEL = "gpt-5.4-mini";
const DEFAULT_REASONING_EFFORT = "none";
const DEFAULT_MAX_ANALYZE_EVENTS = 50;
const DEFAULT_ANALYSIS_BATCH_SIZE = 10;
const SYNC_LOOKBACK_DAYS = 7;
const MAX_DELETION_PERCENTAGE = 40;

interface EbEvent extends Terms {
  id: string;
  name?: { text?: string };
  description?: { text?: string };
  start?: { utc?: string };
  end?: { utc?: string };
  url?: string;
  status?: string;
  online_event?: boolean;
  is_free?: boolean;
  shareable?: boolean;
  venue?: {
    name?: string;
    address?: {
      localized_address_display?: string;
      city?: string;
    };
  };
  logo?: { url?: string };
}

interface Organization {
  id: string;
  name: string;
  eventbrite_id?: string | null;
}

interface EventRow {
  id: string;
  name: string;
  description: string | null;
  detailed_summary: string | null;
  start_date: string;
  end_date: string;
  url: string | null;
  status: string | null;
  is_online: boolean | null;
  is_free: boolean | null;
  is_shareable: boolean | null;
  venue_name: string | null;
  venue_address: string | null;
  venue_city: string | null;
  logo_url: string | null;
  organization_id: string;
}

type AnalysisEvent = EventRow & {
  organization_name?: string;
  revision?: string;
};

interface Interest {
  id: string;
  name: string;
  description: string;
}

interface RequestBody extends Partial<Run> {
  imports?: Imports;
  dryRun?: boolean;
  resumeEpoch?: string;
  analyze?: boolean;
  sync?: boolean;
  maxAnalyzeEvents?: number;
  analysisBatchSize?: number;
  maxOrganizations?: number;
}

function validContinuation(body: RequestBody) {
  const totals = body.imports;
  const identifiers = (values: string[]) =>
    Array.isArray(values) &&
    values.every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(value));
  return body.slot === currentSlot() && body.epoch === body.resumeEpoch &&
    (body.source === "manual" || body.source === "pg_cron") &&
    typeof body.runId === "string" && /^[a-f0-9-]{36}$/.test(body.runId) &&
    Number.isSafeInteger(body.started) && body.started! > 0 &&
    Number.isSafeInteger(body.step) && body.step! > 0 &&
    totals && Object.keys(totals).length === 7 &&
    identifiers(totals.organizers) && identifiers(totals.listings) &&
    [totals.attempted, totals.failed, totals.saved, totals.removed, totals.pending]
      .every((n) => n === null || (Number.isSafeInteger(n) && n >= 0));
}

const service = (url: string, key: string) =>
  createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(15000) }) },
  });
type Supabase = ReturnType<typeof service>;

function stripHtml(html: string): string {
  return html
    .replace(/<[^>]*>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function envNumber(name: string, fallback: number): number {
  const raw = Deno.env.get(name);
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function isoNoMillis(date: Date): string {
  return date.toISOString().split(".")[0] + "Z";
}

function addMonths(date: Date, months: number): Date {
  const d = new Date(date);
  d.setMonth(d.getMonth() + months);
  return d;
}

function text(value: unknown): string {
  return value == null ? "" : String(value).trim();
}

function bool(value: unknown): boolean {
  return value === true;
}

function sameInstant(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return new Date(a).getTime() === new Date(b).getTime();
}

function eventChanged(existing: EventRow | undefined, next: EventRow): boolean {
  if (!existing) return true;

  const textFields: Array<keyof EventRow> = [
    "name",
    "description",
    "detailed_summary",
    "status",
    "url",
    "venue_name",
    "venue_address",
    "venue_city",
    "logo_url",
    "organization_id",
  ];

  for (const field of textFields) {
    if (text(existing[field]) !== text(next[field])) return true;
  }

  if (!sameInstant(existing.start_date, next.start_date)) return true;
  if (!sameInstant(existing.end_date, next.end_date)) return true;
  if (bool(existing.is_online) !== bool(next.is_online)) return true;
  if (bool(existing.is_free) !== bool(next.is_free)) return true;
  if (bool(existing.is_shareable) !== bool(next.is_shareable)) return true;

  return false;
}

async function fetchStructuredContent(
  eventId: string,
  token: string,
): Promise<string | null | undefined> {
  try {
    const response = await fetch(
      "https://www.eventbriteapi.com/v3/events/" + eventId + "/structured_content/",
      {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      },
    );
    if (!response.ok) return undefined;
    const { modules } = await response.json();
    if (!Array.isArray(modules)) return undefined;
    const chunks: string[] = [];
    for (const module of modules) {
      if (!module || typeof module.type !== "string" || !module.type) return undefined;
      if (module.type !== "text") continue;
      const body = module.data?.body;
      const raw = body?.html || (body?.text ?? body?.html);
      if (typeof raw !== "string") return undefined;
      const content = stripHtml(raw);
      if (content) chunks.push(content);
    }
    return chunks.join("\n\n") || null;
  } catch {
    return undefined;
  }
}

async function fetchAllEventbriteEvents(
  organizerId: string,
  token: string,
  observedAnywhere: Set<string>,
): Promise<EbEvent[]> {
  const now = new Date();
  const rangeStart = new Date(now);
  rangeStart.setDate(rangeStart.getDate() - SYNC_LOOKBACK_DAYS);
  const rangeEnd = addMonths(now, 6);

  const all: EbEvent[] = [];
  let page = 1;
  let total: number | undefined, pages: number | undefined;
  const ids = new Set<string>();

  while (page < 100) {
    const params = new URLSearchParams({
      order_by: "start_asc",
      "start_date.range_start": isoNoMillis(rangeStart),
      "start_date.range_end": isoNoMillis(rangeEnd),
      expand: "venue,ticket_classes,organizer",
      status: "live,started,ended",
      page: String(page),
    });

    const response = await fetch(
      `https://www.eventbriteapi.com/v3/organizers/${organizerId}/events/?${params}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(12000),
        redirect: "error",
      },
    );

    if (!response.ok) throw Error("Listings unavailable");
    const { events, pagination: p } = await response.json();
    // Even an incomplete transfer can tell us an occurrence still exists.
    if (Array.isArray(events)) {
      for (const event of events) {
        if (typeof event?.id === "string") observedAnywhere.add(event.id);
      }
    }
    if (
      !Array.isArray(events) || !p || p.page_number !== page ||
      !Number.isSafeInteger(p.object_count) || p.object_count < 0 ||
      !Number.isSafeInteger(p.page_count) || p.page_count < 0 ||
      (pages !== undefined && pages !== p.page_count) ||
      (p.page_count < page && !(page === 1 && p.page_count === 0 && p.object_count === 0)) ||
      p.has_more_items !== (p.page_count > page) || (p.has_more_items && !events.length) ||
      (total !== undefined && p.object_count !== total)
    ) throw Error("Incomplete page");
    total = p.object_count;
    pages = p.page_count;
    for (const event of events) {
      const start = event?.start?.utc, end = event?.end?.utc;
      if (
        typeof event?.id !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(event.id) || ids.has(event.id) ||
        !validDate(start) || !validDate(end) || Date.parse(start) > Date.parse(end)
      ) throw Error("Malformed listing");
      ids.add(event.id);
      all.push(event);
    }
    if (!p.has_more_items) {
      if (all.length !== total) throw Error("Truncated listings");
      return all;
    }
    page++;
  }
  throw Error("Page limit");
}

function validDate(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value.slice(0, 10)).toISOString().startsWith(value.slice(0, 10));
}

async function mapInChunks<T, R>(
  items: T[],
  size: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) {
    const chunk = items.slice(i, i + size);
    const part = await Promise.all(chunk.map(fn));
    out.push(...part);
  }
  return out;
}

async function validateEventbriteToken(token: string): Promise<boolean> {
  const response = await fetch("https://www.eventbriteapi.com/v3/users/me/", {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(12000),
    redirect: "error",
  });
  await response.body?.cancel();
  return response.ok;
}

function toEventRow(
  event: EbEvent,
  organizationId: string,
  existing?: EventRow,
  detailedSummary?: string | null,
): EventRow {
  return {
    id: String(event.id),
    name: event.name?.text || "",
    description: event.description?.text || "",
    detailed_summary: detailedSummary === undefined ? existing?.detailed_summary ?? null : detailedSummary,
    start_date: event.start?.utc || new Date().toISOString(),
    end_date: event.end?.utc || new Date().toISOString(),
    url: event.url || "",
    status: event.status || null,
    is_online: !!event.online_event,
    is_free: !!event.is_free,
    is_shareable: !!event.shareable,
    venue_name: event.venue?.name ?? null,
    venue_address: event.venue?.address?.localized_address_display ?? null,
    venue_city: event.venue?.address?.city ?? null,
    logo_url: event.logo?.url ?? null,
    organization_id: organizationId,
  };
}

async function catalogue(supabase: Supabase, at?: string) {
  const events = new Map<string, EventRow>();
  let total: number | null = null;
  do {
    const page = supabase.from("events")
      .select(
        "id,name,description,detailed_summary,start_date,end_date,url,status,is_online,is_free,is_shareable,venue_name,venue_address,venue_city,logo_url,organization_id",
        { count: "exact" },
      );
    if (at) page.gte("end_date", at);
    const { data, count, error } = await page.order("id").range(events.size, events.size + 499);
    if (error || !data || count === null || (total !== null && count !== total) || (!data.length && count)) {
      throw Error("Incomplete catalogue");
    }
    total = count;
    for (const event of data as EventRow[]) {
      if (!event.id || events.has(event.id)) throw Error("Duplicate occurrence");
      events.set(event.id, event);
    }
  } while (events.size < total);
  if (events.size !== total) throw Error("Incomplete catalogue");
  return events;
}

async function syncEvents(
  supabase: Supabase,
  token: string,
  imports: Imports,
  options: { dryRun: boolean; maxOrganizations?: number; slot: string },
  certificates: ReadonlyMap<string, { verifiedContent: string | null }>,
) {
  const at = new Date().toISOString();
  // For previews, simulate removals and moves in a private copy of the same roster.
  const preview = options.dryRun
    ? {
      saves: [] as string[],
      expiries: [] as string[],
      cancellations: [] as string[],
      moves: [] as string[],
    }
    : undefined;
  const existing = await catalogue(supabase, preview ? undefined : at);
  if (preview) {
    for (const [id, event] of existing) {
      if (Date.parse(event.end_date) < Date.parse(at)) {
        preview.expiries.push(id);
        existing.delete(id);
      }
    }
  }
  const { data, count, error } = await supabase.from("organizations")
    .select("id,name,eventbrite_id", { count: "exact" }).order("id");
  if (error || !data || count !== data.length) throw Error("Incomplete roster");
  const roster = (data as Organization[]).filter((org) => text(org.eventbrite_id));
  const orgs = roster.slice(0, options.maxOrganizations || undefined);
  imports.attempted = 0;
  imports.failed = 0;
  imports.saved = 0;
  imports.removed = 0;
  imports.pending = 0;
  const gap = (org: Organization, ids: string[] = []) => {
    const fresh = ids.filter((id) => !imports.listings.includes(id));
    imports.pending = (imports.pending ?? 0) + (ids.length ? fresh.length : 1);
    if (!imports.organizers.includes(org.id)) imports.organizers.push(org.id);
    imports.listings.push(...fresh);
  };
  if (!options.dryRun) {
    const expired = await supabase.from("events").delete({ count: "exact" }).lt("end_date", at);
    if (expired.error || expired.count === null) imports.pending++;
    else imports.removed = expired.count;
  }
  const complete = new Map<Organization, Set<string>>();
  const observedAnywhere = new Set<string>();
  const seen = new Set<string>();
  for (const org of orgs) {
    imports.attempted++;
    let raw: EbEvent[];
    try {
      raw = await fetchAllEventbriteEvents(text(org.eventbrite_id), token, observedAnywhere);
    } catch {
      imports.failed++;
      gap(org);
      continue;
    }
    const observed = new Set(raw.map((e) => e.id));
    let safe = true;
    await mapInChunks(raw, 8, async (event) => {
      const id = event.id;
      const previous = existing.get(id);
      try {
        if (seen.has(id)) throw Error("Duplicate occurrence");
        seen.add(id);
        if (Date.parse(event.end!.utc!) < Date.now()) {
          if (previous && preview) {
            preview.expiries.push(id);
            existing.delete(id);
          } else if (previous) {
            const result = await supabase.from("events").delete({ count: "exact" })
              .eq("id", id).eq("organization_id", previous.organization_id).eq("end_date", previous.end_date);
            if (result.error || result.count !== 1) throw Error("Expiry changed");
            imports.removed!++;
            existing.delete(id);
          }
          return;
        }
        // Do not strand visitors by replacing an existing registration destination
        // with absent, malformed or non-web provider data.
        if (typeof event.url !== "string" || !/^https?:\/\/[^\s/]+/i.test(event.url)) {
          throw Error("Missing registration URL");
        }
        const link = new URL(event.url);
        if (!link.hostname || link.username || link.password) throw Error("Invalid registration URL");
        const detail = await description(
          previous?.detailed_summary ?? null,
          () => fetchStructuredContent(id, token),
          previous && certificates.get(id),
        );
        if (detail === undefined) {
          safe = false;
          gap(org, [id]);
        }
        const listing = toEventRow(event, org.id, previous, detail);
        const changed = eventChanged(previous, listing);
        if (preview) {
          existing.set(id, listing);
          if (changed) preview.saves.push(id);
          if (previous && previous.organization_id !== org.id) preview.moves.push(id);
        } else {
          const result = await supabase.rpc("import_occurrence", {
            listing,
            changed,
            admission: admission(event, detail ?? null),
            slot: options.slot,
          });
          if (result.error) throw Error("Save failed");
          existing.set(id, listing);
          if (changed) imports.saved!++;
        }
      } catch {
        safe = false;
        gap(org, [id]);
      }
    });
    if (safe) complete.set(org, observed);
    await delay(150);
  }

  // Rebuild ownership only after committed moves. A failed save elsewhere must
  // not make a listing that we actually observed a candidate for deletion.
  const owned = new Map<string, string[]>();
  for (const event of existing.values()) {
    const ids = owned.get(event.organization_id) ?? [];
    ids.push(event.id);
    owned.set(event.organization_id, ids);
  }
  for (const [org, observed] of complete) {
    const expected = owned.get(org.id) ?? [];
    const missing = expected.filter((id) => !observed.has(id));
    if (!missing.length) continue;
    // Any unchecked page could contain a transfer from this owner. A successful
    // save elsewhere stands, but absence alone cannot establish a cancellation.
    if (
      imports.failed || orgs.length !== roster.length ||
      !observed.size || missing.length * 100 > expected.length * MAX_DELETION_PERCENTAGE ||
      missing.some((id) => observedAnywhere.has(id))
    ) {
      gap(org, missing);
      continue;
    }
    if (preview) {
      preview.cancellations.push(...missing);
      continue;
    }
    const result = await supabase.rpc("remove_missing", {
      owner_id: org.id,
      expected,
      observed: [...observed],
    });
    if (result.error || result.data !== missing.length) gap(org, missing);
    else imports.removed += result.data;
  }
  return preview;
}

function buildSystemPrompt(interests: Interest[]): string {
  return `You classify startup ecosystem events into interest categories.

All events are from startup ecosystem organizations. Use the full event object: title, organizer, description, detailed summary, date/time, online/free flags, venue, and URL. The detailed summary is usually the richest source. Use only the exact interest names provided below.

Optimize for helpful event discovery. The event topic should matter more than the event format. For example, an office-hours event about banking or capital should map to funding/operations before generic networking; a lunch-and-learn about tax should map to legal/compliance before generic networking. Include secondary categories when the topic, audience, activity, or intended outcome clearly overlaps with that category.

Calibration:
- loans, grants, banking, investors, venture capital, pitch decks, fundability, capital, financial readiness -> Fundraising & Investor Readiness.
- business registration, business structure, taxes, contracts, IP, privacy, regulation, compliance -> Legal Essentials & Compliance or Intellectual Property & Patents when IP-specific.
- business basics, business planning, operations, project management, budgeting, process, scaling, efficiency -> Operational Efficiency & Scaling.
- market expansion, trade missions, buyers, exports, sales channels, customer personas, product-market fit -> Customer Discovery & Growth and/or Marketing & Brand Strategy.
- AI, cloud, coding, cybersecurity, satellite data, automation, technical tools -> Technology & Innovation, plus Data-Driven Decision Making when analytics/data is central.
- wellness, workplace culture, hiring, team practices, inclusion, founder resilience -> Talent & Culture Building.
- explicit socials, mixers, meetups, demo days, community celebrations, trade-show connection opportunities, and broad founder office hours -> Networking & Social Events and/or Community Building & Partnerships.

Avoid categories with no meaningful connection, but choose at least one category for each event. Most events should have 2-5 categories, but one category is fine for tightly focused events.

Interest categories:
${interests.map((interest) => `- ${interest.name}: ${interest.description}`).join("\n")}`;
}

function buildResponseSchema(interestNames: string[]) {
  return {
    type: "object",
    additionalProperties: false,
    required: ["results"],
    properties: {
      results: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["event_id", "matches"],
          properties: {
            event_id: {
              type: "string",
            },
            matches: {
              type: "array",
              minItems: 1,
              items: {
                type: "string",
                enum: interestNames,
              },
            },
          },
        },
      },
    },
  };
}

function extractOutputText(response: Record<string, unknown>): string {
  if (typeof response.output_text === "string") return response.output_text;

  const chunks: string[] = [];
  const output = Array.isArray(response.output) ? response.output : [];
  for (const item of output) {
    const content = Array.isArray((item as { content?: unknown }).content)
      ? (item as { content: Array<Record<string, unknown>> }).content
      : [];
    for (const part of content) {
      if (
        (part.type === "output_text" || part.type === "text") &&
        typeof part.text === "string"
      ) {
        chunks.push(part.text);
      }
      if (part.type === "refusal" && typeof part.refusal === "string") {
        throw new Error(`OpenAI refusal: ${part.refusal}`);
      }
    }
  }

  return chunks.join("\n").trim();
}

async function getInterests(
  supabase: Supabase,
): Promise<Interest[]> {
  const { data, error } = await supabase
    .from("interests")
    .select("id,name,description")
    .order("name");

  if (error) throw error;
  const interests = (data || []) as Interest[];
  if (!interests.length) throw new Error("No interests found");
  return interests;
}

async function analyzeEventBatch(
  events: AnalysisEvent[],
  interests: Interest[],
  openAiKey: string,
  model: string,
  reasoningEffort: string,
): Promise<Array<{ event: AnalysisEvent; interestNames: string[] }>> {
  const response = await fetch("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    redirect: "error",
    headers: {
      Authorization: `Bearer ${openAiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      reasoning: {
        effort: reasoningEffort,
      },
      instructions: buildSystemPrompt(interests),
      input: JSON.stringify({
        events: events.map(toPromptEvent),
      }),
      text: {
        format: {
          type: "json_schema",
          name: "event_interest_matches_batch",
          strict: true,
          schema: buildResponseSchema(interests.map((interest) => interest.name)),
        },
      },
      max_output_tokens: Math.max(800, events.length * 90),
      store: false,
    }),
  });

  if (!response.ok) {
    throw new Error(`OpenAI ${response.status}`);
  }

  const json = await response.json();
  const textOutput = extractOutputText(json);
  if (!textOutput) throw new Error("OpenAI response did not include output text");

  const parsed = JSON.parse(textOutput) as {
    results?: Array<{ event_id?: string; matches?: string[] }>;
  };
  const allowed = new Set(interests.map((interest) => interest.name));
  const byId = new Map<string, string[]>();

  for (const result of parsed.results || []) {
    const eventId = String(result.event_id || "");
    const names = result.matches;
    if (
      !events.some((e) => e.id === eventId) || byId.has(eventId) || !Array.isArray(names) ||
      !names.length || new Set(names).size !== names.length || names.some((n) => !allowed.has(n))
    ) throw Error("Invalid assessment");
    byId.set(eventId, names);
  }
  if (byId.size !== events.length) throw Error("Missing assessment");

  return events.map((event) => ({
    event,
    interestNames: byId.get(String(event.id)) || [],
  }));
}

function toPromptEvent(event: AnalysisEvent) {
  return {
    event_id: String(event.id),
    name: event.name,
    organization_name: event.organization_name || "",
    description: event.description || "",
    detailed_summary: event.detailed_summary || "",
    start_date: event.start_date,
    end_date: event.end_date,
    status: event.status || "",
    url: event.url || "",
    is_online: event.is_online === true,
    is_free: event.is_free === true,
    venue: {
      name: event.venue_name || "",
      address: event.venue_address || "",
      city: event.venue_city || "",
    },
  };
}

function chunksOf<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size));
  }
  return chunks;
}

async function analyzeChangedEvents(
  supabase: Supabase,
  events: AnalysisEvent[],
  openAiKey: string,
  model: string,
  reasoningEffort: string,
  maxEvents: number,
  batchSize: number,
  log: string[],
  epoch: string,
): Promise<{ analyzed: number; analysisErrors: number; interestRows: number }> {
  const interests = await getInterests(supabase).catch(() => []);
  if (!interests.length) {
    log.push("Legacy interests unavailable.");
    return { analyzed: 0, analysisErrors: events.length, interestRows: 0 };
  }
  const limitedEvents = events.slice(0, maxEvents);
  let analyzed = 0;
  let analysisErrors = 0;
  let interestRows = 0;

  if (events.length > limitedEvents.length) {
    log.push(`Analysis limited to ${limitedEvents.length} of ${events.length} changed events`);
  }

  for (const batch of chunksOf(limitedEvents, Math.max(1, batchSize))) {
    try {
      const results = await analyzeEventBatch(batch, interests, openAiKey, model, reasoningEffort);
      for (const { event, interestNames } of results) {
        if (!interestNames.length) {
          analysisErrors++;
          continue;
        }
        const { data, error } = await supabase.rpc("discovery_baseline", {
          occurrence: event.id,
          source_revision: event.revision,
          expected_epoch: epoch,
          names: interestNames,
        });
        if (error || !data) {
          analysisErrors++;
          continue;
        }
        interestRows += interestNames.length;
        analyzed++;
      }
    } catch {
      analysisErrors += batch.length;
      log.push(`Legacy analysis failed (${batch.length} events)`);
    }
  }

  return { analyzed, analysisErrors, interestRows };
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

export async function processRun(
  req: Request,
  certificates: ReadonlyMap<string, { verifiedContent: string | null }> = new Map(),
) {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST" && req.method !== "GET") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const cronSecret = Deno.env.get("CRON_SECRET");
  const headerSecret = req.headers.get("x-cron-secret");

  if (!cronSecret) {
    return jsonResponse({
      error: "Scheduled access is not configured",
    }, 500);
  }

  if (headerSecret !== cronSecret) {
    return jsonResponse({ error: "Unauthorized" }, 401);
  }

  let body: RequestBody = {};
  if (req.method === "POST") {
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid request" }, 400);
    }
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return jsonResponse({ error: "Invalid request" }, 400);
  }

  if ("analyzeRecentEventsLimit" in body) {
    return jsonResponse({
      error:
        "analyzeRecentEventsLimit is no longer supported. Use dryRun without it for a no-charge import preview.",
    }, 400);
  }
  const syncEnabled = !body.resumeEpoch && body.sync !== false;
  const analyzeEnabled = body.analyze !== false;
  const dryRun = body.dryRun === true;
  const eventbriteToken = Deno.env.get("EVENTBRITE_TOKEN");
  const openAiKey = Deno.env.get("OPENAI_API_KEY");
  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceRole = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const model = Deno.env.get("OPENAI_CATEGORY_MODEL") || DEFAULT_MODEL;
  const reasoningEffort = Deno.env.get("OPENAI_REASONING_EFFORT") || DEFAULT_REASONING_EFFORT;
  const maxAnalyzeEvents = body.maxAnalyzeEvents ||
    envNumber("MAX_ANALYZE_EVENTS", DEFAULT_MAX_ANALYZE_EVENTS);
  const analysisBatchSize = body.analysisBatchSize ||
    envNumber("ANALYSIS_BATCH_SIZE", DEFAULT_ANALYSIS_BATCH_SIZE);

  if (!supabaseUrl || !serviceRole) {
    return jsonResponse({
      error: "Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY",
    }, 500);
  }

  const supabase = service(supabaseUrl, serviceRole);
  const started = Date.now();
  const log: string[] = [];
  const slot = currentSlot();
  const source = dryRun ? "preview" : body.source === "pg_cron" && body.slot ? "pg_cron" : "manual";
  if (
    (body.slot && body.slot !== slot) ||
    ("resumeEpoch" in body && (!body.resumeEpoch || !validContinuation(body)))
  ) {
    return jsonResponse({ error: "Stale or incomplete request" }, 409);
  }
  const imports: Imports = body.resumeEpoch ? body.imports! : {
    attempted: syncEnabled ? 0 : null,
    failed: syncEnabled ? 0 : null,
    saved: syncEnabled ? 0 : null,
    removed: syncEnabled ? 0 : null,
    pending: null,
    organizers: [],
    listings: [],
  };
  let run: Run | undefined;
  const record = (phase: "start" | "handoff" | "final", details = {}) => {
    if (run) { for (const line of logLines({ ...run, phase, ...details })) console.log(line); }
  };

  try {
    const { data: state, error: stateError } = await supabase.from("discovery_state").select("mode,epoch")
      .single();
    if (stateError || !state) throw new Error("Release state unavailable");
    if (body.resumeEpoch && body.resumeEpoch !== state.epoch) {
      return jsonResponse({ ok: false, stale: true }, 409);
    }
    run = {
      source,
      slot,
      epoch: state.epoch,
      step: body.resumeEpoch ? body.step! : 0,
      runId: body.resumeEpoch ? body.runId! : crypto.randomUUID(),
      started: body.resumeEpoch ? body.started! : started,
    };
    if (!body.resumeEpoch) record("start");
    let preview;
    if (syncEnabled) {
      try {
        if (!eventbriteToken || !(await validateEventbriteToken(eventbriteToken))) {
          throw Error("Eventbrite unavailable");
        }
        if (!dryRun) {
          const { error } = await supabase.rpc("discovery_snapshot");
          if (error) throw Error("Snapshot unavailable");
        }
        preview = await syncEvents(supabase, eventbriteToken, imports, {
          dryRun,
          maxOrganizations: body.maxOrganizations,
          slot,
        }, certificates);
      } catch {
        log.push("Import unavailable. Existing committed listings remain eligible.");
      }
    }

    const analyze = analyzeEnabled && !dryRun;
    let analysisResult = { analyzed: 0, analysisErrors: 0, interestRows: 0 };
    if (analyze && !body.resumeEpoch && state.mode !== "live") {
      // Read committed public inputs, including revisions missed during a reversal.
      const snapshot = await supabase.rpc("discovery_snapshot");
      const legacy = await supabase.rpc("discovery_legacy_due").limit(maxAnalyzeEvents);
      if (snapshot.error || legacy.error || !openAiKey) {
        log.push("Legacy comparison unavailable.");
      } else {
        const pending = (legacy.data || []) as Array<{ listing: AnalysisEvent; revision: string }>;
        if (pending.length) {
          analysisResult = await analyzeChangedEvents(
            supabase,
            pending.map(({ listing, revision }) => ({ ...listing, revision })),
            openAiKey,
            model,
            reasoningEffort,
            maxAnalyzeEvents,
            analysisBatchSize,
            log,
            state.epoch,
          );
        }
      }
    }
    let discovery;
    let resumed = false;
    if (analyze && state.mode !== "legacy") {
      const key = Deno.env.get("GEMINI_API_KEY");
      discovery = await processDiscovery(supabase, { key, epoch: state.epoch, deadline: started + 90000 });
      if (key && discovery.due > 0 && Date.now() >= started + 90000) {
        // Never re-import or restart legacy work from a continuation. Initiate it
        // while this worker can still dispatch and leave the request to Edge Runtime.
        record("handoff", { imports });
        const continuation = fetch(supabaseUrl + "/functions/v1/sync-events", {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(12000),
          headers: { "Content-Type": "application/json", "x-cron-secret": cronSecret },
          body: JSON.stringify({ ...run, resumeEpoch: state.epoch, imports, step: run.step + 1 }),
        }).then(async (response) => {
          if (!response.ok) console.error("Discovery continuation failed", response.status);
          await response.body?.cancel();
        }).catch(() => console.error("Discovery continuation unavailable"));
        const runtime =
          (globalThis as { EdgeRuntime?: { waitUntil: (p: Promise<void>) => void } }).EdgeRuntime;
        if (runtime) runtime.waitUntil(continuation);
        else await continuation;
        resumed = true;
      }
    }

    const durationMs = Date.now() - run.started;
    const backlog = dryRun ? { data: null, error: null } : await supabase.rpc("refresh_backlog");
    const summary = outcome(imports, backlog.error ? null : backlog.data);
    if (!resumed) record("final", { ...summary, durationMs });
    const importFailed = syncEnabled && (imports.pending !== 0 || !imports.attempted);
    return jsonResponse({
      ok: !importFailed,
      importFailed,
      dryRun,
      preview,
      mode: state.mode,
      discovery,
      resumed,
      durationMs,
      runId: run.runId,
      ...(resumed ? {} : summary),
      upserted: imports.saved ?? 0,
      changedEvents: imports.saved ?? 0,
      cancelledRemoved: imports.removed ?? 0,
      analyzed: analysisResult.analyzed,
      analysisErrors: analysisResult.analysisErrors,
      interestRows: analysisResult.interestRows,
      log,
    });
  } catch {
    if (run) record("final", { ...outcome(imports, null), durationMs: Date.now() - run.started });
    return jsonResponse({ ok: false, error: "Scheduled processing failed", log }, 500);
  }
}

Deno.serve((req) => processRun(req));
