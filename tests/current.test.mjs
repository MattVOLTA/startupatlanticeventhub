import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const interests = [
  { id: 'net', name: 'Networking & Social Events' },
  { id: 'fin', name: 'Fundraising & Investor Readiness' },
  { id: 'sales', name: 'Customer Discovery & Growth' },
];
const events = [['fin'], ['sales', 'net'], []].map((ids, i) => ({
  id: String(i),
  name: 'Event ' + i,
  start_date: '2027-01-27T12:00:00Z',
  end_date: '2027-01-27T13:00:00Z',
  url: 'https://example.org/' + i,
  is_online: i === 0,
  venue_city: i ? 'Halifax' : null,
  organizations: { id: 'org', name: 'Org' },
  event_interests: ids.map((interest_id) => ({ interest_id })),
  // Even if the server also returns a future label, it must not influence this release.
  event_labels: [{ kind: 'format', label_id: 'format_1' }],
}));

test('default homepage keeps existing public matches and never requests trial data', async (t) => {
  delete process.env.VITE_EVENT_DISCOVERY;
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:65401';
  process.env.VITE_SUPABASE_ANON_KEY = 'local-test-only';
  const server = await createServer({ envDir: '/dev/null', server: { host: '127.0.0.1', port: 0 } });
  t.after(() => server.close());
  await server.listen();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 850 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(4000);
    const reads = [];
    await page.route('**/*', (route) => {
      const u = new URL(route.request().url());
      if (u.origin === new URL(server.resolvedUrls.local[0]).origin) return route.continue();
      if (!u.pathname.startsWith('/rest/v1/')) return route.abort();
      reads.push(u.pathname + ':' + u.searchParams.get('select'));
      return route.fulfill({ json: u.pathname.endsWith('/events') ? events : interests });
    });
    await page.addInitScript(() => {
      if (!sessionStorage.seeded) {
        localStorage.selectedInterests = JSON.stringify(['fin', 'net']);
        sessionStorage.seeded = 'yes';
      }
    });
    await page.goto(server.resolvedUrls.local[0]);
    await page.locator('article.card').first().waitFor();
    assert.equal(await page.locator('article.card').count(), 2);
    assert.ok(reads.some((r) => r.includes('event_interests(interest_id)')));
    assert.ok(reads.every((r) => !/event_labels|discovery_|scores/.test(r)));
    assert.equal(await page.locator('.tag.format').count(), 0);
    const click = (name) => page.getByRole('button', { name, exact: true }).click();
    await click('Remove Networking & Social Events');
    await page.reload();
    await page.locator('article.card').first().waitFor();
    assert.equal(await page.locator('article.card').count(), 1);
    assert.equal(await page.locator('article a.button').getAttribute('href'), events[0].url);
    await click('Clear all');
    assert.equal(await page.locator('article.card').count(), 3);
    if (width < 800) await click('Filters');
    const menus = page.locator(width < 800 ? 'summary' : '.trigger');
    assert.deepEqual(await menus.allTextContents(), ['Interest', 'Attendance', 'Location', 'Organization']);
    await menus.first().click();
    await page.getByRole('checkbox', { name: /Customer Discovery/ }).check();
    if (width < 800) await click('Show 1 event');
    else await click('Done · 1 event');
    assert.equal(await page.locator('article a.button').getAttribute('href'), events[1].url);
    await page.close();
  }
});
