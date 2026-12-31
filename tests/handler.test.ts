import { strict as assert } from "node:assert";
const rest = Deno.env.get("TEST_REST")!;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(rest)) {
  throw Error("Local fixture required");
}
const env: Record<string, string> = {
  SUPABASE_URL: rest,
  SUPABASE_SERVICE_ROLE_KEY: "local-only",
  EVENTBRITE_TOKEN: "test",
  ALLOW_SYNC_WITHOUT_SECRET: "true",
};
let handler: (r: Request) => Promise<Response>;
const realFetch = fetch;
const data = async (path: string, body?: unknown) => {
  const r = await realFetch(rest + "/" + path, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!r.ok) throw Error(await r.text());
  const text = await r.text();
  return text ? JSON.parse(text) : null;
};
const fixture = JSON.parse(
  await Deno.readTextFile(Deno.env.get("PACK") + "/preview-listings.json"),
)[0];
let name = fixture.title;
let eventbriteDown = false,
  partial = false,
  elapsed = 0,
  jump = false,
  imports = 0;
const calls: string[][] = [];
let continuation: Request | undefined;
const now = Date.now;
let spent = 0, legacy = 0, requests = 0, failSave = false;
const call = (secret = "ok", body = {}) =>
  handler(
    new Request("http://localhost", {
      method: "POST",
      headers: { "x-cron-secret": secret },
      body: JSON.stringify(body),
    }),
  );
Deno.test("scheduled import, dry run, credentials, failed writes and switched discovery", async () => {
  const serve = Deno.serve, get = Deno.env.get;
  try {
    Deno.env.get = (k) => env[k];
    Date.now = () => now() + elapsed;
    Object.assign(Deno, {
      serve: (fn: typeof handler) => {
        handler = fn;
      },
    });
    globalThis.fetch = (async (input, init) => {
      requests++;
      const url = String(input);
      if (url.startsWith(rest + "/rest/v1/")) {
        if (failSave && url.includes("/rpc/import_occurrence") && init?.method === "POST") {
          return Response.json({}, { status: 400 });
        }
        const headers = new Headers(init?.headers);
        headers.delete("Authorization");
        return realFetch(url.replace("/rest/v1/", "/"), { ...init, headers });
      }
      if (url === rest + "/functions/v1/sync-events") {
        continuation = new Request(url, init);
        return Response.json({ accepted: true });
      }
      if (url.startsWith("https://www.eventbriteapi.com/")) {
        imports++;
        if (eventbriteDown) return Response.json({}, { status: 503 });
        if (url.includes("/organizers/")) {
          return Response.json({
            pagination: { page_number: 1, page_count: 1, object_count: 1, has_more_items: false },
            events: [{
              name: { text: name },
              description: { text: "a@b.ca https://test.invalid" },
              id: "imp",
              shareable: true,
              start: { utc: fixture.start },
              end: { utc: "2099-01-01T00:00:00Z" },
              url: fixture.url,
              online_event: true,
            }],
          });
        }
        return Response.json({ modules: [] });
      }
      if (url.includes("api.openai.com")) {
        legacy++;
        return Response.json({
          output_text: JSON.stringify({
            results: [{
              event_id: "imp",
              matches: ["Customer Discovery & Growth"],
            }],
          }),
        });
      }
      if (url.includes("generativelanguage.googleapis.com")) {
        spent++;
        const body = JSON.parse(String(init?.body));
        assert.ok(body.input.includes("[email] [link]"));
        calls.push(Object.keys(body.questions));
        if (partial) delete body.questions.format_1;
        if (jump) {
          elapsed += 95000;
          jump = false;
        }
        return Response.json({
          answers: Object.fromEntries(
            Object.keys(body.questions).map(
              (k) => [k, { noul: k === "interest_6" ? .8 : .7999 }],
            ),
          ),
        });
      }
      throw Error("Unexpected destination");
    }) as typeof fetch;
    await import("../supabase/functions/sync-events/index.ts");
    assert.equal((await call("")).status, 500);
    env.CRON_SECRET = "ok";
    assert.equal((await call("bad")).status, 401);
    assert.equal(requests, 0);
    assert.deepEqual(await data("discovery_test_fixture"), []);
    await data("rpc/discovery_switch", {
      target: "trial",
      decision_ref: "local comparison",
    });
    assert.equal((await call("ok", { dryRun: true })).status, 200);
    assert.deepEqual(await data("events"), []);
    env.OPENAI_API_KEY = "test";
    const missing = await (await call()).json();
    assert.equal(missing.upserted, 1);
    assert.equal(missing.discovery.pending, 2);
    assert.equal(legacy, 1);
    env.GEMINI_API_KEY = "test";
    assert.equal((await (await call()).json()).discovery.complete, 2);
    assert.equal(spent, 1);
    assert.equal((await data("event_labels")).length, 0);
    await data("rpc/discovery_switch", {
      target: "live",
      decision_ref: "local approval",
    });
    delete env.OPENAI_API_KEY;
    name += " edit";
    failSave = true;
    await call();
    assert.equal(spent, 1);
    failSave = false;
    const result = await (await call()).json();
    assert.equal(result.upserted, 1);
    assert.equal(result.discovery.complete, 2);
    assert.equal(spent, 2);
    assert.equal(legacy, 1);
    await call();
    assert.equal(spent, 2);
    assert.equal((await data("event_labels"))[0].label_id, "interest_6");
    assert.equal((await data("events"))[0].url, fixture.url);
    assert.ok(!JSON.stringify(result).includes("noul"));

    // Simulate the daily retry after one group was incomplete.
    partial = true;
    name += " changed";
    assert.equal((await (await call()).json()).discovery.pending, 1);
    partial = false;
    const age = await realFetch(
      rest + "/discovery_assessments?event_id=eq.imp&kind=eq.format",
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ attempted_at: "2000-01-01T00:00:00Z" }),
      },
    );
    assert.ok(age.ok);
    await age.body?.cancel();
    eventbriteDown = true;
    const recovered = await (await call()).json();
    assert.equal(recovered.discovery?.pending, 0);
    assert.equal(recovered.importFailed, true);
    assert.equal(recovered.upserted, 0);
    assert.equal(calls.at(-1)?.length, 8);
    assert.ok(calls.at(-1)?.every((k) => k.startsWith("format_")));
    assert.equal(spent, 4);
    eventbriteDown = false;
    const beforeDry = requests;
    const dry = await call("ok", { dryRun: true, analyzeRecentEventsLimit: 1 });
    assert.equal(dry.status, 400);
    assert.equal(requests, beforeDry);
    assert.match((await dry.json()).error, /analyzeRecentEventsLimit/);
    assert.equal(spent, 4);

    // Simulated clock crosses the worker budget after one new occurrence.
    const stored = (await data("events"))[0];
    await data("events", [{ ...stored, id: "new-a" }, {
      ...stored,
      id: "new-b",
    }]);
    jump = true;
    const slot = new Date(now() - 300000).toISOString().slice(0, 10);
    const initial = await (await call("ok", { source: "pg_cron", slot })).json();
    assert.equal(initial.resumed, true);
    assert.equal(initial.discovery.due, 2);
    assert.equal(spent, 5);
    const before = imports;
    assert.ok(continuation);
    assert.equal(continuation.headers.get("x-cron-secret"), env.CRON_SECRET);
    const carry = await continuation.clone().json();
    assert.equal(carry.slot, slot);
    assert.equal(carry.step, 1);
    assert.equal(carry.runId, initial.runId);
    assert.equal(carry.imports.attempted, 1);
    assert.equal((await call("ok", { ...carry, slot: "2001-12-19" })).status, 409);
    assert.equal((await call("ok", { ...carry, imports: { ...carry.imports, raw: "private" } })).status, 409);
    assert.equal((await call("ok", { ...carry, step: -1 })).status, 409);
    const retry = continuation.clone();
    assert.equal((await (await handler(continuation)).json()).discovery.due, 0);
    assert.equal(spent, 6);
    assert.equal((await (await handler(retry)).json()).discovery.attempted, 0);
    assert.equal(spent, 6);
    assert.equal(imports, before);
    const clear = await realFetch(rest + "/events?id=in.(new-a,new-b)", {
      method: "DELETE",
    });
    assert.ok(clear.ok);
    await clear.body?.cancel();
  } finally {
    Date.now = now;
    Deno.serve = serve;
    Deno.env.get = get;
    globalThis.fetch = realFetch;
  }
});
