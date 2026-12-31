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

if (process.env.REFERENCE) {
  const { readFileSync, writeFileSync } = await import('node:fs');
  const { events: rows, interests: topics } = JSON.parse(
    readFileSync(process.env.REFERENCE + '/public-reference.json'),
  );
  const examples = JSON.parse(readFileSync(process.env.REFERENCE + '/admission-examples.json'));
  const eco = examples.map((e) => rows.find((r) => r.id === e.id));
  const mixed = 'Free and paid options';
  const fallback = 'Check tickets';
  const labels = new Map([[rows[0].id, 'Free'], [rows[1].id, 'Paid'], ...eco.map((e) => [e.id, mixed])]);
  const urls = (list) => list.map((e) => e.url).sort();
  assert.equal(new Set(urls(rows)).size, 46);
  assert.equal(new Set(rows.map((e) => e.id)).size, 46);
  assert.equal(rows.flatMap((e) => e.interests).length, 140);
  const listing = (e) => ({
    id: e.id,
    name: e.title,
    description: e.description,
    start_date: e.start,
    end_date: e.finish,
    url: e.url,
    organizations: { id: e.organization_id, name: e.org },
    organization_id: e.organization_id,
    is_online: e.online,
    is_free: e.free,
    venue_name: e.venue,
    venue_city: e.city,
    venue_address: e.address,
    logo_url: e.image,
    event_interests: e.interests.map((interest_id) => ({ interest_id })),
    event_admission: { state: labels.get(e.id) ?? fallback },
  });

  for (const width of [390, 1280, 320])
    test('admission and artwork reference at ' + width, async (t) => {
      delete process.env.VITE_EVENT_DISCOVERY;
      process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:65401';
      process.env.VITE_SUPABASE_ANON_KEY = 'local-test-only';
      const server = await createServer({ envDir: '/dev/null', server: { host: '127.0.0.1', port: 0 } });
      t.after(() => server.close());
      await server.listen();
      const origin = server.resolvedUrls.local[0];
      const browser = await chromium.launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        timezoneId: 'America/Halifax',
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(4000);
      await page.clock.setFixedTime(new Date('2026-12-30T16:00:00Z'));
      const phone = width < 800;
      const reads = [],
        images = [],
        blocked = [];
      const capture = process.env.CAPTURE;
      const shot = async (name) => {
        if (capture) await page.screenshot({ path: capture + '/' + name + '-' + width + '.png' });
      };
      let rollback = false;
      await page.context().route('**/*', (route) => {
        const url = route.request().url(),
          u = new URL(url);
        if (url.startsWith(origin)) return route.continue();
        if (rows.some((e) => e.image === url)) {
          images.push(url);
          if (url === rows[3].image) return route.abort();
          return route.fulfill({
            contentType: 'image/svg+xml',
            body: '<svg xmlns="http://www.w3.org/2000/svg" width="450" height="200"><rect width="450" height="200" fill="teal"/></svg>',
          });
        }
        if (rows.some((e) => e.url === url))
          return route.fulfill({ body: 'Offline registration destination' });
        if (u.pathname.startsWith('/rest/v1/')) {
          reads.push(url);
          if (u.pathname.endsWith('/interests')) return route.fulfill({ json: topics });
          const joined = u.searchParams.get('select').includes('event_admission');
          if (rollback && joined) return route.fulfill({ status: 403, json: { code: '42501' } });
          return route.fulfill({
            json: rows.map((e) => ({ ...listing(e), ...(!joined && { event_admission: null }) })),
          });
        }
        blocked.push(url);
        return route.abort();
      });
      const card = (e) =>
        page.locator('article.card').filter({ has: page.locator('a.button[href="' + e.url + '"]') });
      const click = (name) => page.getByRole('button', { name, exact: true }).click();
      const decode = async (e) => {
        const img = card(e).locator('img');
        await img.evaluate((i) => i.decode());
        assert.deepEqual(await img.evaluate((i) => [i.currentSrc, i.naturalWidth]), [e.image, 450]);
      };
      const check = async (container, e, price, open = false) => {
        const action = container.locator('.actions');
        assert.equal(await action.locator('b').innerText(), price);
        const link = action.locator('a');
        assert.equal(await link.getAttribute('href'), e.url);
        await link.click({ trial: true });
        assert.ok(
          await action.evaluate((a) => {
            const [b, l] = [...a.children].map((c) => c.getBoundingClientRect());
            return (
              b.left >= 0 && b.right <= l.left && l.right <= innerWidth && a.scrollWidth <= a.clientWidth
            );
          }),
        );
        if (open) {
          const popup = page.waitForEvent('popup');
          await link.click();
          const tab = await popup;
          await tab.waitForLoadState();
          assert.equal(tab.url(), e.url);
          await tab.close();
        }
      };
      const destinations = async (list) => {
        assert.deepEqual(
          (await page.locator('article a.button').evaluateAll((links) => links.map((l) => l.href))).sort(),
          urls(list),
        );
      };
      await page.goto(origin);
      await card(rows[0]).waitFor();
      const visible = await page
        .locator('article.card')
        .evaluateAll((cards) =>
          cards
            .filter((c) => c.querySelector('.hero').getBoundingClientRect().top < innerHeight)
            .map((c) => c.querySelector('a.button').href),
        );
      if (width !== 320) assert.equal(visible.length, phone ? 2 : 3);
      for (const url of visible) await decode(rows.find((e) => e.url === url));
      await page.waitForTimeout(200);
      const first = new Set(images).size;
      console.log({ origin, width, visible, first, blocked });
      assert.ok(!phone || first <= 3);
      assert.ok(!blocked.some((u) => u.includes('typekit.net')));
      await shot('first');
      await destinations(rows);
      await card(rows.at(-1)).scrollIntoViewIfNeeded();
      await decode(rows.at(-1));
      await card(rows[3]).scrollIntoViewIfNeeded();
      await page.waitForFunction(
        (url) => [...document.images].some((i) => i.src === url && i.hidden),
        rows[3].image,
      );
      assert.equal(await card(rows[3]).locator('.fallback').innerText(), rows[3].org);
      const before = reads.length;
      for (let n = 0; n < 2; n++) {
        if (phone) {
          await click('Filters');
          await click('Cancel');
        } else {
          await click('Attendance');
          await page.keyboard.press('Escape');
        }
      }
      assert.equal(reads.length, before);
      for (const online of [true, false]) {
        if (phone) {
          await click('Filters');
          await page.locator('summary').filter({ hasText: 'Attendance' }).click();
        } else await click('Attendance');
        await page.getByRole('checkbox', { name: online ? /Virtual/ : /In-Person/ }).check();
        await click(phone ? 'Show 23 events' : 'Done · 23 events');
        await destinations(rows.filter((e) => e.online === online));
        await click('Clear all');
        await destinations(rows);
      }
      for (const e of [...rows.slice(0, 3), ...eco]) {
        await check(card(e), e, labels.get(e.id) ?? fallback, e === eco[0]);
        await shot('card-' + e.id);
      }
      const more = rows.find((e) => e.id === '2005286797793');
      await card(more).locator('.more').click();
      await check(page.locator('dialog'), more, 'Paid');
      await click('Close');
      await page.getByPlaceholder('Search events…').fill('Environmental Professionals Meetup');
      await page.reload();
      await card(eco[0]).waitFor();
      await destinations(eco);
      await click('Calendar view');
      for (const [i, e] of eco.entries()) {
        const day = ['2027-01-20', '2027-01-28'][i];
        await page.locator('button.day[aria-label^="' + day + '"]').click();
        await page.locator('.slot').filter({ hasText: e.title }).click();
        await check(page.locator('dialog'), e, mixed, true);
        await shot('details-' + e.id);
        await click('Close');
      }
      await click('List view');
      rollback = true;
      await page.reload();
      await check(card(eco[1]), eco[1], fallback, true);
      assert.ok(reads.at(-2).includes('event_admission') && !reads.at(-1).includes('event_admission'));
      if (capture)
        writeFileSync(
          capture + '/trace-' + width + '.json',
          JSON.stringify({ origin, reads, visible, images, first, blocked, last: rows.at(-1).id }),
        );
    });
}
