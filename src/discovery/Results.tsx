import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowUpRight, Calendar, ChevronLeft, ChevronRight, MapPin, Monitor, X } from 'lucide-react';
import { trackEvent } from '../utils/gtm';
import { total, localDay, type Entry, type Preference } from './catalogue';

const date = (value: string) =>
  new Date(value).toLocaleDateString('en-CA', { weekday: 'short', day: 'numeric', month: 'short' });
const time = (value: string) =>
  new Date(value)
    .toLocaleTimeString('en-CA', { hour: 'numeric', minute: '2-digit', hour12: true })
    .replace('a.m.', 'am')
    .replace('p.m.', 'pm');

export function Dialog({
  title,
  close,
  children,
  sheet = false,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
  sheet?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  useEffect(() => {
    ref.current!.scrollTop = 0;
    ref.current!.querySelector('button')?.focus();
  }, [title]);
  return (
    <dialog
      ref={ref}
      aria-label={title}
      className={sheet ? 'sheet' : 'detail'}
      onCancel={close}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const box = e.currentTarget.getBoundingClientRect();
          if (
            e.clientY < box.top ||
            e.clientY > box.bottom ||
            e.clientX < box.left ||
            e.clientX > box.right
          )
            close();
        }
      }}
    >
      <div className="panehead">
        {sheet ? <h2>{title}</h2> : <b>{title}</b>}
        <button className="x" aria-label={sheet ? 'Cancel' : 'Close'} onClick={close}>
          <X size={22} />
        </button>
      </div>
      {children}
    </dialog>
  );
}

function Artwork({ src, org }: { src: string | null; org?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!src) return;
    if (!window.IntersectionObserver) {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) {
        setVisible(true);
        observer.disconnect();
      }
    }, { rootMargin: '80px' });
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, [src]);
  return (
    <div className="hero" ref={box}>
      <span className="fallback">{org}</span>
      {visible && src && (
        <img src={src} alt="" onError={(ev) => (ev.currentTarget.hidden = true)} />
      )}
    </div>
  );
}

type CardProps = { event: Entry; state: Preference; expand?: () => void };
function Card({ event: e, state, expand }: CardProps) {
  const org = e.organizations?.name,
    place = e.venue_city || e.venue_name || 'See listing';
  const sorted = (group: 'Format' | 'Interest') =>
    [...e.fields[group]].sort(
      (a, b) => Number(state.pick[group].includes(b)) - Number(state.pick[group].includes(a)),
    );
  const topics = sorted('Interest');
  const limit = expand
    ? Math.max(2, topics.filter((t) => state.pick.Interest.includes(t)).length)
    : topics.length;
  const track = (action: string) =>
    trackEvent(action, {
      event_id: e.id,
      event_name: e.name,
      organization: org,
      event_type: e.fields.Attendance[0],
    });
  const link =
    e.url && /^https?:\/\//i.test(e.url)
      ? { href: e.url, target: '_blank', rel: 'noopener noreferrer' }
      : null;
  return (
    <>
      <Artwork key={e.logo_url} src={e.logo_url} org={org} />
      <div className="body">
        <div className="date">
          <Calendar size={16} />
          {date(e.start_date)} · {time(e.start_date)} –{' '}
          {localDay(e.end_date) !== e.day ? date(e.end_date) + ' · ' : ''}
          {time(e.end_date)}
        </div>
        {expand && link ? (
          <h3>
            <a className="title" {...link} onClick={() => track('event_card_click')}>
              {e.name}
            </a>
          </h3>
        ) : (
          <h2>{e.name}</h2>
        )}
        {org && <p className="org">By {org}</p>}
        {expand && <p className="teaser">{e.description}</p>}
        <div className="meta">
          {e.is_online ? (
            <>
              <Monitor size={16} />
              Virtual
            </>
          ) : (
            <>
              <MapPin size={16} />
              {place} · In-Person
            </>
          )}
        </div>
        {!e.is_online && (e.venue_address || e.venue_name !== place) && (
          <p className="place">
            {[e.venue_name !== place ? e.venue_name : null, e.venue_address].filter(Boolean).join(' · ')}
          </p>
        )}
        {!expand && <p>{e.description}</p>}
        <div className="tags">
          {sorted('Format').map((tag) => (
            <span className="tag format" key={tag}>
              {tag}
            </span>
          ))}
          {topics.slice(0, limit).map((tag) => (
            <span className="tag" key={tag}>
              {tag}
            </span>
          ))}
          {topics.length > limit && (
            <button className="tag more" aria-label={'See all interests for ' + e.name} onClick={expand}>
              +{topics.length - limit}
            </button>
          )}
        </div>
        <div className="actions">
          <b>{e.event_admission?.state ?? 'Check tickets'}</b>
          {link && (
            <a {...link} className="button" onClick={() => track('event_registration_click')}>
              Register <ArrowUpRight size={16} />
            </a>
          )}
        </div>
      </div>
    </>
  );
}

function Month({
  events,
  month,
  move,
  open,
}: {
  events: Entry[];
  month: Date;
  move: (n: number) => void;
  open: (events: Entry[]) => void;
}) {
  const y = month.getFullYear(),
    m = month.getMonth();
  const slots = events.filter((e) => e.day.slice(0, 7) === localDay(month.toISOString()).slice(0, 7));
  const max = new Date(y, m + 1, 0).getDate();
  return (
    <div className="box">
      <div className="navmonth">
        <button className="x" aria-label="Previous month" onClick={() => move(-1)}>
          <ChevronLeft />
        </button>
        <div className="text-center">
          <h2>{month.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' })}</h2>
          <small>{total(slots.length)} this month</small>
        </div>
        <button className="x" aria-label="Next month" onClick={() => move(1)}>
          <ChevronRight />
        </button>
      </div>
      <div className="daygrid">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => (
          <b className="dow" key={day}>
            {day}
          </b>
        ))}
        {Array.from({ length: month.getDay() }, (_, i) => (
          <div key={-i - 1} className="day blank" />
        ))}
        {Array.from({ length: max }, (_, i) => {
          const day = i + 1;
          const items = slots.filter((e) => Number(e.day.slice(-2)) === day);
          return items.length ? (
            <button
              className="day"
              key={day}
              aria-label={items[0].day + ' · ' + total(items.length)}
              onClick={() => open(items)}
            >
              {day}
              <span className="num">{items.length}</span>
              {items.slice(0, 2).map((e) => (
                <span key={e.id}>{e.name}</span>
              ))}
              {items.length > 2 && <span>+{items.length - 2} more</span>}
            </button>
          ) : (
            <div className="day" key={day}>
              {day}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function Results({ events, state }: { events: Entry[]; state: Preference }) {
  const [detail, setDetail] = useState<Entry>();
  const [day, setDay] = useState<Entry[]>();
  const [month, setMonth] = useState(() => {
    const d = new Date(events[0].start_date);
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  return (
    <>
      {state.view === 'list' ? (
        <div id="results" className="grid">
          {events.map((e) => (
            <article className="card" key={e.id}>
              <Card event={e} state={state} expand={() => setDetail(e)} />
            </article>
          ))}
        </div>
      ) : (
        <Month
          month={month}
          move={(n) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))}
          events={events}
          open={setDay}
        />
      )}
      {(day || detail) && (
        <Dialog
          title={detail ? 'Event details' : date(day![0].start_date) + ' · ' + total(day!.length)}
          close={() => {
            setDetail(undefined);
            setDay(undefined);
          }}
        >
          {detail ? (
            <>
              {day && (
                <button className="link" onClick={() => setDetail(undefined)}>
                  ‹ Back to day
                </button>
              )}
              <Card state={state} event={detail} />
            </>
          ) : (
            <div className="panel">
              {day!.map((e) => (
                <button className="slot" key={e.id} onClick={() => setDetail(e)}>
                  <small>
                    {time(e.start_date)} · {e.organizations?.name}
                  </small>
                  {e.name}
                </button>
              ))}
            </div>
          )}
        </Dialog>
      )}
    </>
  );
}
