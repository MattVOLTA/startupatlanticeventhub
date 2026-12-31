import dictionary from '../../supabase/functions/sync-events/labels.json' with { type: 'json' };

export const groups = ['Interest', 'Format', 'Attendance', 'Location', 'Organization'] as const;
export type Group = (typeof groups)[number];
export type Choices = Record<Group, string[]>;
export type Preference = { pick: Choices; search: string; view: 'list' | 'calendar' };
export const key = 'event-discovery-v1';
export const empty = (): Choices => ({
  Interest: [],
  Format: [],
  Attendance: [],
  Location: [],
  Organization: [],
});
export const defaults = (): Preference => ({ pick: empty(), search: '', view: 'list' });
export type Listing = {
  id: string;
  name: string;
  start_date: string;
  end_date: string;
  url: string | null;
  description: string | null;
  logo_url: string | null;
  is_online: boolean | null;
  is_free: boolean | null;
  venue_city: string | null;
  venue_name: string | null;
  venue_address: string | null;
  organization_id: string | null;
  organizations: { id: string; name: string } | null;
  event_admission?: { state: 'Free' | 'Paid' | 'Free and paid options' | 'Check tickets' } | null;
  event_interests?: { interest_id: string }[];
  event_labels?: { kind: string; label_id: string }[];
};
export type Entry = Listing & { fields: Choices; day: string };
export function localDay(iso: string) {
  const d = new Date(iso);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0'),
  ].join('-');
}

export function catalogue(rows: Listing[], currentInterests?: Map<string, string>) {
  const orgs = new Map<string, string>();
  const events = Array.from(new Map(rows.map((row) => [row.id, row])).values(), (row) => {
    const fields = empty();
    if (currentInterests) {
      for (const { interest_id } of row.event_interests ?? []) {
        const name = currentInterests.get(interest_id);
        if (name && !fields.Interest.includes(name)) fields.Interest.push(name);
      }
      fields.Interest.sort((a, b) => a.localeCompare(b));
    }
    for (const { kind, label_id } of currentInterests ? [] : row.event_labels ?? []) {
      if (
        !Object.prototype.hasOwnProperty.call(dictionary, label_id) ||
        !label_id.startsWith(kind + '_')
      )
        continue;
      const group = kind === 'interest' ? 'Interest' : 'Format';
      const value = dictionary[label_id as keyof typeof dictionary];
      if (!fields[group].includes(value)) fields[group].push(value);
    }
    fields.Attendance = [row.is_online ? 'Virtual' : 'In-Person'];
    if (!row.is_online && row.venue_city) fields.Location = [row.venue_city];
    if (row.organizations) {
      fields.Organization = [row.organizations.id];
      orgs.set(row.organizations.id, row.organizations.name);
    }
    return { ...row, fields, day: localDay(row.start_date) };
  });
  const choices = empty();
  const title = (group: Group, value: string) =>
    group === 'Organization' ? (orgs.get(value) ?? value) : value;
  for (const group of groups)
    choices[group] = [...new Set(events.flatMap((e) => e.fields[group]))].sort((a, b) =>
      title(group, a).localeCompare(title(group, b)),
    );
  return { events, choices, title };
}

export function match(events: Entry[], pick: Choices, search: string, skip?: Group) {
  const query = search.trim().toLowerCase();
  return events.filter(
    (e) =>
      (!query ||
        [e.name, e.description, e.venue_name, e.venue_city].some((x) =>
          x?.toLowerCase().includes(query),
        )) &&
      groups.every((g) => g === skip || !pick[g].length || pick[g].some((v) => e.fields[g].includes(v))),
  );
}

export function toggle(pick: Choices, group: Group, value: string) {
  const values = pick[group];
  return {
    ...pick,
    [group]: values.includes(value) ? values.filter((x) => x !== value) : [...values, value],
  };
}

export function restore(
  get: (key: string) => string | null,
  choices: Choices,
  legacy: { id: string; name: string }[],
  published = true,
) {
  const read = (name: string) => {
    const item = get(name);
    try {
      return item ? JSON.parse(item) : null;
    } catch {
      return null;
    }
  };
  const list = (x: unknown): string[] =>
    Array.isArray(x) ? [...new Set(x.filter((v) => typeof v === 'string'))] : [];
  const saved = read(key);
  const state = defaults(),
    reset: Group[] = [];
  const migrated = !!saved && typeof saved.pick === 'object' && saved.pick !== null;
  const search = migrated ? saved.search : read('searchValue');
  if (typeof search === 'string') state.search = search;
  if ((migrated ? saved.view : read('viewMode')) === 'calendar') state.view = 'calendar';
  if (migrated) {
    for (const g of groups) state.pick[g] = list(saved.pick[g]);
  } else {
    const pick = state.pick;
    const names = new Map(legacy.map((l) => [l.id, l.name]));
    const topics = list(read('selectedInterests')).map((id) => names.get(id) ?? id);
    const locations = list(read('selectedLocations'));
    const orgs = list(read('selectedOrgs'));
    pick.Organization = orgs.includes('all') ? [] : orgs;
    pick.Attendance = list(read('selectedEventTypes'));
    pick.Interest = topics;
    if (locations.includes('Virtual')) {
      if (locations.length === 1) pick.Attendance = ['Virtual'];
      else reset.push('Location');
    } else pick.Location = locations;
  }
  // Apply taxonomy changes only after publication, including choices saved during trial.
  if (published) {
    const topics = state.pick.Interest;
    if (topics.includes('Networking & Social Events')) {
      state.pick.Interest = [];
      if (topics.length === 1) state.pick.Format = ['Networking'];
      else reset.unshift('Interest');
    } else {
      state.pick.Interest = topics.map((topic) =>
        topic === 'Customer Discovery & Growth'
          ? dictionary.interest_2
          : topic === 'Fundraising & Investor Readiness'
            ? dictionary.interest_6
            : topic,
      );
    }
  }
  for (const g of groups) state.pick[g] = choices[g].filter((v) => state.pick[g].includes(v));
  return { state, reset };
}
export const total = (n: number) => n + ' event' + (n === 1 ? '' : 's');
