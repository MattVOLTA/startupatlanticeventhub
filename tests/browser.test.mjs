import { test, before, after } from 'node:test';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const pack = process.env.PACK;
const source = JSON.parse(readFileSync(pack + '/preview-listings.json'));
const labels = JSON.parse(readFileSync(pack + '/labels.json'));
const funding = labels.interest_6,
  office = labels.format_1;
const older = [
  { id: 'fin', name: 'Fundraising & Investor Readiness' },
  { id: 'sales', name: 'Customer Discovery & Growth' },
  { id: 'net', name: 'Networking & Social Events' },
];
export const rows = source.map((e) => ({
  id: 'listing-' + e.id,
  name: e.title,
  description: e.description,
  start_date: e.start,
  end_date: e.finish,
  url: e.url,
  is_online: e.online,
  is_free: e.free,
  venue_name: e.venue,
  venue_city: e.city,
  venue_address: e.address,
  logo_url: e.image,
  organization_id: 'org-' + e.org,
  organizations: { id: 'org-' + e.org, name: e.org },
  event_labels: Object.entries(labels)
    .filter(([key, value]) => (key.startsWith('interest') ? e.Interest : e.Format).includes(value))
    .map(([label_id]) => ({ label_id, kind: label_id.split('_')[0] })),
}));
let browser, server, url;
before(async () => {
  process.env.VITE_EVENT_DISCOVERY = 'published';
  process.env.VITE_SUPABASE_URL = 'http://127.0.0.1:65401';
  process.env.VITE_SUPABASE_ANON_KEY = 'local-test-only';
  browser = await chromium.launch();
  server = await createServer({ envDir: '/dev/null', server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  url = server.resolvedUrls.local[0];
});
after(async () => {
  await browser?.close();
  await server?.close();
});
async function open(t, width = 1280, old = {}, data = rows, timezoneId = 'America/Halifax') {
  const page = await browser.newPage({
    timezoneId,
    viewport: { width, height: 850 },
    serviceWorkers: 'block',
  });
  t.after(() => page.context().close());
  await page.clock.setFixedTime(new Date('2026-12-29T12:00:00Z'));
  page.setDefaultTimeout(3000);
  await page.context().route('**/*', (route) => {
    const dest = new URL(route.request().url());
    if (dest.origin === new URL(url).origin) return route.continue();
    if (dest.pathname.startsWith('/rest/v1/')) {
      const table = dest.pathname.split('/').pop();
      return route.fulfill({ json: table === 'events' ? data : table === 'interests' ? older : [] });
    }
    if (dest.hostname === 'www.eventbrite.ca')
      return route.fulfill({ body: 'Intercepted registration' });
    return route.abort();
  });
  await page.addInitScript((old) => {
    if (!sessionStorage.seeded) {
      for (const [k, v] of Object.entries(old)) localStorage.setItem(k, JSON.stringify(v));
      sessionStorage.seeded = 'yes';
    }
  }, old);
  await page.goto(url);
  await page.getByRole('heading', { level: 1 }).first().waitFor();
  return page;
}
const click = (p, name) => p.getByRole('button', { name }).first().click();
async function choose(p, group, value, mobile = false) {
  if (mobile) await p.locator('summary').filter({ hasText: group }).click();
  else await p.locator('.trigger').filter({ hasText: group }).click();
  await p.getByRole('checkbox', { name: value }).first().check();
  if (!mobile) await click(p, 'Done');
}
const urls = (p) => p.locator('article a.button').evaluateAll((a) => a.map((v) => v.href));
const snap = (p, tag) =>
  process.env.CAPTURE ? p.screenshot({ path: process.env.CAPTURE + '/' + tag + '.png' }) : null;
test('the whole card keeps a stable title link while Register stays independent', async (t) => {
  const p = await open(t);
  const card = p.locator('article.card').first();
  for (const region of ['.hero', '.teaser', '.tag', 'a.button']) {
    const box = await card.locator(region).first().boundingBox();
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await p.mouse.move(point.x, point.y);
    const frames = await card.evaluate(async (el, { x, y }) => {
      const title = el.querySelector('a.title');
      const samples = [];
      for (let i = 0; i < 8; i++) {
        await new Promise(requestAnimationFrame);
        samples.push({
          underline: getComputedStyle(title).textDecorationLine === 'underline',
          target: document.elementFromPoint(x, y)?.closest('a')?.className,
        });
      }
      return samples;
    }, point);
    const register = region === 'a.button';
    for (const frame of frames) {
      assert.deepEqual(frame, { underline: !register, target: register ? 'button' : 'title' }, region);
    }
  }
});
for (const width of [1280, 390, 360])
  test('browse, compare and register at ' + width, async (t) => {
    const p = await open(t, width);
    assert.deepEqual(
      await urls(p),
      source.map((e) => e.url),
    );
    await snap(p, 'start-' + width);
    const mobile = width < 800;
    if (mobile) await click(p, 'Filters');
    await choose(p, 'Interest', funding, mobile);
    const funded = source.filter((e) => e.Interest.includes(funding));
    assert.equal(funded.length, 24);
    if (mobile) await p.getByText('Show 24 events').waitFor();
    else
      assert.deepEqual(
        await urls(p),
        funded.map((e) => e.url),
      );
    await choose(p, 'Event Type', office, mobile);
    if (mobile) await click(p, 'Show 6 events');
    const expected = funded.filter((e) => e.Format.includes(office));
    assert.equal(new Set(expected.map((e) => e.url)).size, 6);
    assert.deepEqual(
      await urls(p),
      expected.map((e) => e.url),
    );
    await snap(p, 'funding-' + width);
    await click(p, 'Calendar view');
    await click(p, '2027-01-27');
    await snap(p, 'day-' + width);
    for (const [i, item] of expected.entries()) {
      await p.locator('.slot').nth(i).click();
      const link = p.locator('dialog a.button');
      assert.equal(await link.getAttribute('href'), item.url);
      const popup = p.waitForEvent('popup');
      await link.click();
      const dest = await popup;
      await dest.waitForLoadState();
      assert.equal(dest.url(), item.url);
      await dest.close();
      await click(p, 'Back to day');
    }
    await click(p, 'Close');
    if (mobile) await click(p, 'Filters');
    await choose(p, 'Attendance', 'Virtual', mobile);
    if (mobile) await click(p, 'Show 0 events');
    await p.getByText('No events match your filters').waitFor();
    await click(p, 'Clear all');
    await p
      .getByText(/46 events/)
      .first()
      .waitFor();
    assert.equal(
      await p.getByRole('button', { name: 'Calendar view' }).getAttribute('aria-pressed'),
      'true',
    );
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width);
  });
test('draft cancellation, pending count, reset, persistence, both attendance choices', async (t) => {
  const p = await open(t, 390, { selectedInterests: ['fin'] });
  const draft = async () => {
    await click(p, 'Filters');
    await click(p, 'Reset filters');
    await choose(p, 'Interest', labels.interest_19, true);
    await choose(p, 'Event Type', 'Trade Mission', true);
    await p.getByText('Show 4 events').waitFor();
  };
  await draft();
  await snap(p, 'sheet');
  await click(p, 'Cancel');
  assert.equal((await urls(p)).length, 24);
  await draft();
  await click(p, 'Show 4 events');
  await p.reload();
  await p.getByText('4 events', { exact: true }).waitFor();
  assert.deepEqual(
    await urls(p),
    source
      .filter((e) => e.Format.includes('Trade Mission') && e.Interest.includes(labels.interest_19))
      .map((e) => e.url),
  );
  const query = p.getByRole('textbox', { name: 'Search events' });
  await query.fill('absent-text');
  await click(p, 'Filters');
  await click(p, 'Reset filters');
  await click(p, 'Show 0 events');
  await p.reload();
  await p.getByText('No events match your filters').waitFor();
  assert.equal(await query.inputValue(), 'absent-text');
  await click(p, 'Clear search');
  await click(p, 'Filters');
  await choose(p, 'Attendance', 'Virtual', true);
  await p.getByRole('checkbox', { name: 'In-Person' }).check();
  await click(p, 'Show 46 events');
  assert.equal((await urls(p)).length, 46);
});
test('legacy preferences and explanations', async (t) => {
  const p = await open(t, 1280, {
    selectedInterests: ['net', 'missing'],
    selectedLocations: ['Virtual', 'Halifax'],
    selectedOrgs: ['all'],
    viewMode: 'calendar',
    searchValue: 'absent',
  });
  const notice = p.getByRole('status');
  assert.match(await notice.innerText(), /Interest.*Location/);
  await p.reload();
  await p.getByText('No events match your filters').waitFor();
  assert.equal(await notice.count(), 0);
  assert.equal(await p.evaluate(() => localStorage.selectedInterests), '["net","missing"]');
  await click(p, 'Clear all');
  await p.getByText(/this month/).waitFor();
});
test('rollover in two zones, missing venue and tags, monthly navigation and zero counts', async (t) => {
  const adjacent = [
    {
      ...rows[0],
      name: 'Midnight',
      start_date: '2027-02-01T01:00:00Z',
      end_date: '2027-02-01T02:00:00Z',
      event_labels: [],
    },
    rows[45],
  ];
  for (const [tz, day] of [
    ['America/Halifax', '2027-01-31'],
    ['Asia/Tokyo', '2027-02-01'],
  ]) {
    const p = await open(t, 1280, { viewMode: 'calendar' }, adjacent, tz);
    await click(p, day);
    await p.locator('dialog .slot').first().click();
    assert.equal(await p.locator('dialog a.button').getAttribute('href'), rows[0].url);
    await click(p, 'Close');
    await click(p, 'Next month');
    assert.equal(await p.getByRole('button', { name: day }).count(), 0);
    await p.getByRole('textbox').fill('Midnight');
    await p.getByRole('button', { name: day }).waitFor();
    await click(p, 'Interest');
    assert.equal(await p.locator('.option small').first().innerText(), '0');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement.innerText), 'Interest');
  }
});
test('long menus, all selected labels, expansion and cached reader following withdrawal', async (t) => {
  const rich = {
    ...rows[1],
    event_labels: Object.keys(labels).map((label_id) => ({ label_id, kind: label_id.split('_')[0] })),
  };
  const p = await open(t, 811, {}, [rich]);
  assert.equal(await p.locator('article .tag.format').count(), 8);
  await click(p, 'See all interests');
  assert.equal(await p.locator('dialog .tag').count(), 27);
  await snap(p, 'expanded');
  await click(p, 'Close');
  for (const [group, value] of [
    ['Interest', labels.interest_6],
    ['Event Type', 'Workshop'],
    ['Attendance', 'In-Person'],
    ['Location', rich.venue_city],
    ['Organization', rich.organizations.name],
  ]) {
    await choose(p, group, value);
  }
  for (const topic of [labels.interest_8, labels.interest_19]) await choose(p, 'Interest', topic);
  assert.equal(await p.locator('article .tag:not(.format,.more)').count(), 3);
  assert.equal(
    await p
      .locator('.trigger')
      .evaluateAll((buttons) => buttons.every((b) => b.scrollWidth <= b.clientWidth)),
    true,
  );
  const saved = await p.evaluate(() => localStorage.getItem('event-discovery-v1'));
  rich.event_labels = [];
  await p.reload();
  await p.locator('article a.button').waitFor();
  assert.equal(await p.evaluate(() => localStorage.getItem('event-discovery-v1')), saved);
  await click(p, 'Clear all');
  assert.deepEqual(await urls(p), [rich.url]);
});
test('read failure never erases choices or reports zero matches', async (t) => {
  const p = await open(t);
  await choose(p, 'Interest', funding);
  const saved = await p.evaluate(() => localStorage.getItem('event-discovery-v1'));
  await p.route('**/rest/v1/events?*', (r) =>
    r.fulfill({ status: 500, json: { message: 'unavailable' } }),
  );
  await p.reload();
  await p.getByText('Events couldn’t load').waitFor();
  assert.equal(await p.evaluate(() => localStorage.getItem('event-discovery-v1')), saved);
  await p.unroute('**/rest/v1/events?*');
  await click(p, 'Try again');
  await p.getByText('24 events', { exact: true }).waitFor();
});
