import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const rest = process.env.PUBLIC_REST;
assert.match(rest, /^http:\/\/127\.0\.0\.1:\d+$/);
assert.match(process.env.PGHOST, /^\/tmp\/hub\.[A-Za-z0-9]+$/);
const sql = (q) =>
  execFileSync('psql', ['-XAt', '-v', 'ON_ERROR_STOP=1', '-c', q], { encoding: 'utf8' }).trim();
const { events } = JSON.parse(readFileSync(process.env.REFERENCE + '/public-reference.json'));
const examples = JSON.parse(readFileSync(process.env.REFERENCE + '/admission-examples.json'));

test('imported occurrences in anonymous browser, missed run and access withdrawal', async (t) => {
  assert.equal(sql('select count(*) from discovery_test_fixture'), '0');
  delete process.env.VITE_EVENT_DISCOVERY;
  process.env.VITE_SUPABASE_URL = rest;
  process.env.VITE_SUPABASE_ANON_KEY = 'local-only';
  const server = await createServer({ envDir: '/dev/null', server: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const url = server.resolvedUrls.local[0];
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 320, height: 844 }, serviceWorkers: 'block' });
  const reads = [];
  page.setDefaultTimeout(4000);
  await page.route('**/*', async (r) => {
    const dest = r.request().url();
    if (dest.startsWith(url)) return r.continue();
    if (!dest.startsWith(rest + '/rest/v1/')) return r.abort();
    reads.push(dest);
    const response = await fetch(dest.replace('/rest/v1/', '/'), { headers: { Prefer: 'count=exact' } });
    return r.fulfill({
      status: response.status,
      body: await response.text(),
      contentType: 'application/json',
      headers: {
        'Content-Range': response.headers.get('content-range') ?? '*/*',
        'Access-Control-Expose-Headers': 'Content-Range',
      },
    });
  });
  const check = async (expected) => {
    await page.goto(url);
    await page.locator('article.card').first().waitFor();
    assert.equal(
      await page.locator('article.card').count(),
      Number(sql('select count(*) from events where is_shareable and end_date>=now()')),
    );
    for (const { id } of examples) {
      const e = events.find((row) => row.id === id);
      const card = page.locator('article.card').filter({ hasText: e.title });
      assert.equal(await card.locator('.actions b').innerText(), expected);
      assert.equal(await card.locator('.button').getAttribute('href'), e.url);
      await card.locator('.button').click({ trial: true });
    }
    console.log({ url, expected, count: await page.locator('article.card').count() });
  };
  if (process.env.PHASE) {
    const expected = { free: 'Free', mixed: 'Free and paid options' }[process.env.PHASE] ?? 'Check tickets';
    await check(expected);
    return;
  }
  await check('Free and paid options');
  assert.equal(sql("select count(*) from event_admission where state='Free and paid options'"), '3');
  sql('update event_admission set verified_slot=verified_slot-1; update events set updated_at=now()');
  await check('Check tickets');
  sql('update event_admission set verified_slot=verified_slot+1');
  await check('Free and paid options');
  sql('revoke select(event_id,state) on event_admission from anon,authenticated');
  await check('Check tickets');
  assert.ok(reads.at(-2).includes('event_admission') && !reads.at(-1).includes('event_admission'));
});
