import { useEffect, useRef, useState } from 'react';
import {
  Building2,
  Calendar,
  ChevronDown,
  Layers,
  LayoutGrid,
  MapPin,
  Monitor,
  Search,
  SlidersHorizontal,
  Star,
  X,
} from 'lucide-react';
import { Logo } from '../components/Logo';
import { supabase } from '../lib/supabase';
import { initDataLayer, trackEvent, trackPageView } from '../utils/gtm';
import {
  total,
  catalogue,
  defaults,
  empty,
  groups,
  key,
  match,
  restore,
  toggle,
  type Choices,
  type Group,
  type Listing,
  type Preference,
} from './catalogue';
import { Dialog, Results } from './Results';
import './discovery.css';

const groupLabel = (group: Group) => (group === 'Format' ? 'Event Type' : group);
const icons = {
  Interest: Star,
  Format: Layers,
  Attendance: Monitor,
  Location: MapPin,
  Organization: Building2,
};
function save(state: Preference) {
  try {
    localStorage.setItem(key, JSON.stringify(state));
  } catch {
    /* Browsing still works with storage disabled. */
  }
}

// Only a separately approved build may use the published discovery labels.
const published = import.meta.env.VITE_EVENT_DISCOVERY === 'published';
const assignments = published ? 'event_labels(kind,label_id)' : 'event_interests(interest_id)';

async function load() {
  const now = new Date().toISOString();
  const rows: Listing[] = [];
  const { data: legacy, error } = await supabase.from('interests').select('id,name');
  if (error || !legacy) throw Error('Interest list unavailable');
  let count: number | null = null;
  let admission = true;
  while (true) {
    const page = await supabase
      .from('events')
      .select(
        `id,name,description,start_date,end_date,url,is_online,is_free,venue_name,venue_address,venue_city,logo_url,organization_id,organizations!events_organization_id_fkey(id,name),${assignments}${admission ? ",event_admission(state)" : ""}`,
        { count: 'exact' },
      )
      .eq('is_shareable', true)
      .gte('end_date', now)
      .order('start_date')
      .order('id')
      .range(rows.length, rows.length + 499);
    if (admission && page.error) {
      // Admission may have been withdrawn while this build was cached.
      admission = false;
      rows.length = 0;
      count = null;
      continue;
    }
    if (page.error || !page.data || (!page.data.length && (rows.length || page.count)))
      throw Error('Events unavailable');
    count = page.count;
    rows.push(...(page.data as unknown as Listing[]));
    if (count === null || rows.length >= count) break;
  }
  const data = catalogue(rows, published ? undefined : new Map(legacy.map(({ id, name }) => [id, name])));
  if (data.events.length !== rows.length || (count !== null && rows.length !== count))
    throw Error('Event catalogue changed while loading');
  try {
    const prefs = restore((k) => localStorage.getItem(k), data.choices, legacy, published);
    // A cached client can still browse after labels are withdrawn. Preserve its saved
    // preferences until a user chooses new ones or public labels return.
    if (data.choices.Interest.length || data.choices.Format.length) save(prefs.state);
    return { ...data, ...prefs };
  } catch {
    return { ...data, state: defaults(), reset: [], storageUnavailable: true };
  }
}

export function Discovery() {
  const [data, setData] = useState<Awaited<ReturnType<typeof load>>>();
  const [error, setError] = useState(false);
  const [refresh, retry] = useState(0);
  useEffect(() => {
    let active = true;
    initDataLayer();
    trackPageView('Event Hub Home');
    Promise.resolve().then(async () => {
      if (!active) return;
      try {
        const result = await load();
        if (active) setData(result);
      } catch {
        if (active) setError(true);
      }
    });
    return () => {
      active = false;
    };
  }, [refresh]);
  return (
    <div className="discovery">
      {data ? (
        <Browse data={data} />
      ) : (
        <div className="wrap empty">
          {error ? (
            <>
              <h1>Events couldn’t load</h1>
              <button
                className="button"
                onClick={() => {
                  setError(false);
                  retry((n) => n + 1);
                }}
              >
                Try again
              </button>
            </>
          ) : (
            <p>Loading events…</p>
          )}
        </div>
      )}
    </div>
  );
}

function Browse({ data }: { data: Awaited<ReturnType<typeof load>> }) {
  const { choices, events, title } = data;
  const [state, setState] = useState(data.state);
  const { pick, search, view } = state;
  const [draft, setDraft] = useState<Choices>();
  const [open, setOpen] = useState<Group>();
  const container = useRef<HTMLDivElement>(null),
    popup = useRef<HTMLElement>(null),
    query = useRef<HTMLInputElement>(null);
  const visibleGroups = groups.filter((g) => choices[g].length > 0);
  const results = match(events, pick, search);
  const count = groups.reduce((n, g) => n + pick[g].length, 0);
  const active = count > 0 || !!search;
  const lastSearch = useRef(search);
  useEffect(() => {
    if (search === lastSearch.current) return;
    lastSearch.current = search;
    if (!search) return;
    const timer = setTimeout(() => trackEvent('search', { search_term: search }), 1000);
    return () => clearTimeout(timer);
  }, [search]);
  const apply = (change: Partial<Preference>) => {
    const next = { ...state, ...change };
    if (!('storageUnavailable' in data)) save(next);
    if (next.view !== view) trackEvent('view_mode_change', { mode: next.view });
    if (next.pick !== pick)
      for (const group of groups) {
        for (const value of new Set([...next.pick[group], ...pick[group]])) {
          const added = next.pick[group].includes(value);
          if (added !== pick[group].includes(value))
            trackEvent('filter_change', {
              filter_type: group === 'Attendance' ? 'event_type' : group.toLowerCase(),
              filter_value: value,
              action: added ? 'select' : 'deselect',
              ...(group === 'Organization' ? { organization_name: title(group, value) } : {}),
            });
        }
      }
    setState(next);
  };
  const clear = () => {
    setOpen(undefined);
    apply({ search: '', pick: empty() });
  };
  const dismiss = () => {
    container.current?.querySelector<HTMLButtonElement>('[aria-expanded=true]')?.focus();
    setOpen(undefined);
  };
  useEffect(() => {
    if (!open) return;
    const panel = popup.current!;
    const button = container.current!.querySelector<HTMLElement>('[aria-expanded=true]')!;
    const resize = () => {
      if (!button.offsetWidth) {
        setOpen(undefined);
        return;
      }
      panel.style.left =
        Math.min(button.offsetLeft, container.current!.clientWidth - panel.offsetWidth) + 'px';
    };
    resize();
    panel.querySelector<HTMLElement>('input')?.focus({ preventScroll: true });
    const outside = (e: Event) => {
      if (!container.current?.contains(e.target as Node)) setOpen(undefined);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') dismiss();
    };
    window.addEventListener('resize', resize);
    document.addEventListener('keydown', esc);
    document.addEventListener('pointerdown', outside);
    return () => {
      window.removeEventListener('resize', resize);
      document.removeEventListener('keydown', esc);
      document.removeEventListener('pointerdown', outside);
    };
  }, [open]);
  const options = (group: Group, selection: Choices) => {
    const base = match(events, selection, search, group);
    return (
      <div className="options">
        {choices[group].map((value) => {
          const checked = selection[group].includes(value);
          return (
            <label key={value} className="option">
              <input
                type="checkbox"
                checked={checked}
                onChange={() => {
                  const next = toggle(selection, group, value);
                  if (draft) setDraft(next);
                  else apply({ pick: next });
                }}
              />
              {title(group, value)}
              <small>{base.filter((e) => e.fields[group].includes(value)).length}</small>
            </label>
          );
        })}
      </div>
    );
  };
  return (
    <>
      <header>
        <div className="wrap">
          <nav>
            <div className="brand">
              <Logo />
              <strong>Event Hub</strong>
            </div>
            <div className="find">
              <Search size={18} />
              <input
                ref={query}
                type="text"
                aria-label="Search events"
                placeholder="Search events…"
                value={search}
                onChange={(e) => {
                  setOpen(undefined);
                  apply({ search: e.target.value });
                }}
              />
              {search && (
                <button
                  className="x"
                  aria-label="Clear search"
                  onClick={() => {
                    apply({ search: '' });
                    query.current?.focus();
                    trackEvent('clear_search');
                  }}
                >
                  <X size={18} />
                </button>
              )}
            </div>
            <button className={'mobile ' + (count ? 'chosen' : '')} onClick={() => setDraft(pick)}>
              <SlidersHorizontal size={18} />
              Filters{count > 0 && <span className="badge">{count}</span>}
            </button>
          </nav>
          <div id="groups" ref={container}>
            <div className="chooser">
              {visibleGroups.map((g) => {
                const Icon = icons[g],
                  n = pick[g].length;
                return (
                  <div className="group" key={g}>
                    <button
                      className={'trigger ' + (n ? 'chosen' : '')}
                      aria-expanded={open === g}
                      onClick={() => setOpen(open === g ? undefined : g)}
                    >
                      <span>
                        <Icon size={18} />
                        {groupLabel(g)}
                        {n > 0 && <b className="badge">{n}</b>}
                      </span>
                      <ChevronDown size={15} />
                    </button>
                  </div>
                );
              })}
            </div>
            {open && (
              <section className="popover" ref={popup}>
                <div className="panehead">
                  <b>{groupLabel(open)}</b>
                  <button className="link" onClick={() => apply({ pick: { ...pick, [open]: [] } })}>
                    Clear group
                  </button>
                </div>
                {options(open, pick)}
                <div className="panefoot">
                  <small>Choose one or more</small>
                  <button className="button primary" onClick={dismiss}>
                    Done · {total(results.length)}
                  </button>
                </div>
              </section>
            )}
          </div>
        </div>
      </header>
      <main className="wrap">
        {data.reset.length > 0 && (
          <p className="notice" role="status">
            We reset {data.reset.map(groupLabel).join(' and ')} because your saved choices now span separate filters.
            Your other preferences are unchanged.
          </p>
        )}
        <div className="active">
          {groups.map((g) =>
            pick[g].map((v) => (
              <button
                className="chip"
                key={g + v}
                aria-label={'Remove ' + title(g, v)}
                onClick={() => apply({ pick: toggle(pick, g, v) })}
              >
                {title(g, v)}
                <X size={14} />
              </button>
            )),
          )}
          {active && (
            <button className="link" onClick={clear}>
              Clear all
            </button>
          )}
        </div>
        <div className="summary">
          <div>
            <h1 aria-live="polite">{active ? total(results.length) : 'Upcoming events'}</h1>
            <small>
              {!active && total(results.length) + ' · '}Times in{' '}
              {Intl.DateTimeFormat().resolvedOptions().timeZone.split('/').pop()?.replace(/_/g, ' ')}
            </small>
          </div>
          <div className="switch">
            {(['list', 'calendar'] as const).map((v) => {
              const name = v === 'list' ? 'List' : 'Calendar',
                Icon = v === 'list' ? LayoutGrid : Calendar;
              return (
                <button
                  key={v}
                  aria-label={name + ' view'}
                  aria-pressed={view === v}
                  onClick={() => apply({ view: v })}
                >
                  <Icon size={18} />
                  <span>{name}</span>
                </button>
              );
            })}
          </div>
        </div>
        {results.length ? (
          <Results key={JSON.stringify([pick, search])} state={state} events={results} />
        ) : (
          <div className="empty box">
            <h2>{active ? 'No events match your filters' : 'No upcoming events'}</h2>
            {active && (
              <>
                <p>Remove a selection or clear your search and filters to start again.</p>
                <button className="button" onClick={clear}>
                  Clear all
                </button>
              </>
            )}
          </div>
        )}
      </main>
      {draft && (
        <Dialog sheet title="Filters" close={() => setDraft(undefined)}>
          <div className="sections">
            {visibleGroups.map((g) => (
              <details key={g}>
                <summary>
                  <span>
                    {groupLabel(g)}
                    {draft[g].length > 0 ? ' (' + draft[g].length + ')' : ''}
                  </span>
                  <ChevronDown size={18} />
                </summary>
                {options(g, draft)}
              </details>
            ))}
          </div>
          <div className="panefoot">
            <button className="link" onClick={() => setDraft(empty())}>
              Reset filters
            </button>
            <button
              className="button primary"
              onClick={() => {
                apply({ pick: draft });
                setDraft(undefined);
              }}
            >
              Show {total(match(events, draft, search).length)}
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}
