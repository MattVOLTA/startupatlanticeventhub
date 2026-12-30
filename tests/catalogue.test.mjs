import test from 'node:test';
import assert from 'node:assert/strict';
const discovery = () => import('../src/discovery/catalogue.ts');
const old = [
  { id: 'A', name: 'Customer Discovery & Growth' },
  { id: 'B', name: 'Fundraising & Investor Readiness' },
  { id: 'N', name: 'Networking & Social Events' },
];
const choices = {
  Interest: ['Sales & Customer Acquisition', 'Funding & Business Finance'],
  Format: ['Networking'],
  Attendance: ['Virtual', 'In-Person'],
  Location: ['H'],
  Organization: ['org'],
};
test('resolve legacy UUIDs, lone moves, mixed and malformed choices before pruning', async () => {
  const { restore } = await discovery();
  const read = (data) => restore((k) => JSON.stringify(data[k]), choices, old);
  assert.deepEqual(
    read({ selectedInterests: ['A', 'B', 'unknown'] }).state.pick.Interest,
    choices.Interest,
  );
  assert.deepEqual(
    read({
      selectedInterests: ['N'],
      selectedLocations: ['Virtual'],
      selectedEventTypes: ['In-Person'],
      selectedOrgs: ['org'],
    }).state.pick,
    { ...choices, Interest: [], Location: [], Attendance: ['Virtual'] },
  );
  const mixed = read({
    selectedInterests: ['N', 'removed'],
    selectedLocations: ['Virtual', 'removed'],
    selectedOrgs: ['org'],
    selectedEventTypes: ['In-Person'],
  });
  assert.deepEqual(mixed.reset, ['Interest', 'Location']);
  assert.deepEqual(mixed.state.pick, {
    ...choices,
    Interest: [],
    Location: [],
    Format: [],
    Attendance: ['In-Person'],
  });
  assert.deepEqual(
    read({ selectedInterests: 5, selectedOrgs: ['all'], selectedLocations: 'x', searchValue: 4 }).state,
    read({}).state,
  );
});
test('union within groups, intersection across groups, own counts, duplicate labels and search', async () => {
  const { catalogue, match, empty } = await discovery();
  const data = [
    {
      id: 'a',
      name: 'title',
      description: 'description',
      venue_name: 'venue',
      venue_city: 'city',
      is_online: false,
      organizations: { name: 'org', id: 'a' },
      organization_id: 'a',
      event_labels: [
        { label_id: 'interest_6', kind: 'interest' },
        { label_id: 'interest_6', kind: 'interest' },
        { label_id: 'format_1', kind: 'format' },
      ],
    },
    { id: 'b', name: 'other', is_online: true, event_labels: [] },
  ];
  const { events, choices } = catalogue(data);
  for (const field of ['title', 'DESCRIPTION', 'venue', 'city', 'other'])
    assert.equal(match(events, empty(), field).length, 1);
  assert.deepEqual(choices.Interest, ['Funding & Business Finance']);
  const all = Object.fromEntries(Object.entries(choices).map(([k, v]) => [k, ['missing', ...v]]));
  assert.deepEqual(
    match(events, all, '').map((e) => e.id),
    ['a'],
  );
  all.Attendance = ['Virtual'];
  assert.equal(match(events, all, '').length, 0);
  assert.equal(match(events, all, '', 'Attendance').length, 1);
});

test('saved trial choices migrate only once the approved labels are published', async () => {
  const { restore, key, defaults } = await discovery();
  const interim = { ...choices, Format: [], Interest: old.map(({ name }) => name) };
  const state = restore((k) => k === 'selectedInterests' ? '["A","B"]' : null, interim, old, false).state;
  assert.deepEqual(state.pick.Interest, interim.Interest.slice(0, 2));
  const read = (k) => k === key ? JSON.stringify(state) : null;
  assert.deepEqual(restore(read, choices, old, true).state.pick.Interest, choices.Interest);
  state.pick.Interest = [old[2].name];
  assert.deepEqual(restore(read, choices, old, true).state.pick.Format, ['Networking']);
  state.pick.Interest.push(old[1].name);
  assert.deepEqual(restore(read, interim, old, false).state.pick.Interest, interim.Interest.slice(1));
  const next = restore(read, choices, old, true);
  assert.deepEqual(next.reset, ['Interest']);
  assert.deepEqual(next.state, defaults());
});
