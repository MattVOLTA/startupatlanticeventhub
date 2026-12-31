import { strict as assert } from "node:assert";
const rest = Deno.env.get("TEST_REST")!;
const phase = Deno.env.get("PHASE")!;
assert.match(rest, /^http:\/\/127\.0\.0\.1:\d+$/);
const source = JSON.parse(await Deno.readTextFile(Deno.env.get("REFERENCE") + "/admission-examples.json"));
const { events } = JSON.parse(await Deno.readTextFile(Deno.env.get("REFERENCE") + "/public-reference.json"));
const slot = new Date(Date.now() - 300000).toISOString().slice(0, 10);
const real = fetch;
Deno.test("daily evidence " + phase, async () => {
  const serve = Deno.serve, get = Deno.env.get;
  const env: Record<string, string> = {
    SUPABASE_URL: rest,
    SUPABASE_SERVICE_ROLE_KEY: "fixture",
    EVENTBRITE_TOKEN: "test",
    CRON_SECRET: "local",
  };
  let handler: (r: Request) => Promise<Response>;
  try {
    Deno.env.get = (k) => env[k];
    Object.assign(Deno, {
      serve: (fn: typeof handler) => {
        handler = fn;
      },
    });
    globalThis.fetch = (async (input, init) => {
      const url = new URL(String(input));
      if (url.origin === rest && url.pathname.startsWith("/rest/v1/")) {
        const headers = new Headers(init?.headers);
        headers.delete("Authorization");
        return real(String(input).replace("/rest/v1/", "/"), { ...init, headers });
      }
      assert.equal(url.hostname, "www.eventbriteapi.com");
      if (url.pathname.endsWith("users/me/")) return Response.json({});
      if (url.pathname.endsWith("structured_content/")) {
        if (phase === "failure") return new Response(null, { status: 503 });
        return Response.json({
          modules: phase === "free"
            ? [{ type: "text", data: { body: { html: "<p>Admission is free.</p>" } } }]
            : [],
        });
      }
      return Response.json({
        events: source.map(({ id, ticket_classes }: { id: string; ticket_classes: unknown[] }) => {
          const item = events.find((row: { id: string }) => row.id === id);
          return {
            id,
            url: item.url,
            name: { text: item.title },
            shareable: true,
            start: { utc: "2098-01-01T12:00:00Z" },
            end: { utc: "2098-01-01T13:00:00Z" },
            ticket_classes: phase === "mixed" ? ticket_classes : [],
          };
        }),
        pagination: {
          object_count: 2,
          page_number: 1,
          page_count: 1,
          has_more_items: phase === "incomplete" ? undefined : false,
        },
      });
    }) as typeof fetch;
    await import("../supabase/functions/sync-events/index.ts");
    const result = await handler!(
      new Request("http://localhost", {
        method: "POST",
        headers: { "x-cron-secret": "local" },
        body: JSON.stringify({ source: "pg_cron", slot, analyze: false }),
      }),
    );
    const body = await result.json();
    assert.equal(body.importFailed, phase === "incomplete" || phase === "failure");
    const rows = await (await real(rest + "/events")).json();
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.detailed_summary, ["mixed", "removed"].includes(phase) ? null : "Admission is free.");
    }
  } finally {
    Deno.serve = serve;
    Deno.env.get = get;
    globalThis.fetch = real;
  }
});
