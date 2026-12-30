begin;
-- All working data, history and RPCs are service only. Only event_labels is public.
create table public.discovery_state (
  singleton boolean primary key default true check (singleton),
  mode text not null check (mode in ('legacy','trial','live')),
  epoch uuid not null default gen_random_uuid(),
  decision text
);
insert into public.discovery_state(mode) values ('trial');

create table public.discovery_assessments (
  event_id text references public.events on delete cascade,
  kind text check (kind in ('interest','format')),
  revision text not null,
  attempt_id uuid not null,
  epoch uuid not null,
  attempted_at timestamptz not null,
  status text not null check (status in ('started','failed','complete')),
  pending_since timestamptz,
  scores jsonb, -- last complete, even across a failed revision
  attempted_scores jsonb,
  primary key (event_id,kind)
);
create index discovery_attempt_lookup on public.discovery_assessments(attempt_id);

-- No event FK. Keep the evidence even after a cancellation or expiry.
create table public.discovery_history (
  event_id text,
  revision text,
  listing jsonb not null,
  original text[],
  baseline text[],
  legacy_current boolean not null default false,
  candidates jsonb not null default '{}',
  recorded_at timestamptz not null default now(),
  primary key (event_id,revision)
);

-- Append only numerical evidence. No event FK, listing text or raw provider response.
create table public.discovery_scores (
  event_id text not null,
  revision text not null,
  kind text not null check (kind in ('interest','format')),
  attempt_id uuid not null,
  complete boolean not null,
  scores jsonb not null,
  primary key (attempt_id,kind)
);

create table public.event_labels (
  event_id text references public.events on delete cascade,
  kind text not null check (kind in ('interest','format')),
  label_id text not null,
  check (label_id ~ ('^'||kind||'_'||case kind when 'interest' then '([0-9]|1[013-9])' else '[0-7]' end||'$')),
  primary key(event_id,kind,label_id)
);
alter table public.discovery_state enable row level security;
alter table public.discovery_assessments enable row level security;
alter table public.discovery_history enable row level security;
alter table public.discovery_scores enable row level security;
alter table public.event_labels enable row level security;
-- Block all ordinary roles even if a later grant or permissive policy is added.
-- Only the processor bypasses row security through its service role.
create policy "Processor only" on public.discovery_state as restrictive for all using (false) with check (false);
create policy "Processor only" on public.discovery_assessments as restrictive for all using (false) with check (false);
create policy "Processor only" on public.discovery_history as restrictive for all using (false) with check (false);
create policy "Processor only" on public.discovery_scores as restrictive for all using (false) with check (false);
revoke all on public.discovery_state, public.discovery_assessments, public.discovery_history,
 public.discovery_scores, public.event_labels from public, anon, authenticated, service_role;
grant select,insert on public.discovery_scores to service_role;
grant select,update on public.discovery_state to service_role;
grant select,insert,update on public.discovery_assessments,public.discovery_history to service_role;
grant select,insert,delete on public.event_labels to service_role;
grant select on public.event_labels to anon,authenticated;
create policy "Published event labels" on public.event_labels for select to anon,authenticated
 using (exists(select 1 from public.events e where e.id=event_id and e.is_shareable and e.end_date>=now()));

-- Keep the public evidence projection explicit. Revisions cover every material import
-- field and organizer name, never timestamps maintained by the sync.
create function public.discovery_catalogue()
returns table(event_id text, revision text, listing jsonb)
language sql stable security invoker set search_path='' set timezone='UTC' as $$
 select id, md5('decision-2/e0b834788370/da61725f6c54/0.80/'||item::text), item
 from (
  select e.id, jsonb_build_object(
    'id',e.id,'name',e.name,'description',e.description,'detailed_summary',e.detailed_summary,
    'organization_id',e.organization_id,'organization_name',o.name,'is_online',e.is_online,
    'is_free',e.is_free,'start_date',e.start_date,'end_date',e.end_date,'status',e.status,
    'venue_city',e.venue_city,'venue_name',e.venue_name,'venue_address',e.venue_address,
    'url',e.url,'logo_url',e.logo_url,'is_shareable',e.is_shareable) item
  from public.events e left join public.organizations o on o.id=e.organization_id
  where e.is_shareable and e.end_date>=now()
 ) data
$$;

-- Run before import and again before legacy analysis. A missing output stays NULL.
create function public.discovery_snapshot()
returns void language sql security invoker set search_path='' as $$
 insert into public.discovery_history(event_id,revision,listing,original)
 select c.event_id,c.revision,c.listing,(
   select array_agg(i.name order by i.name) from public.event_interests ei
   join public.interests i on i.id=ei.interest_id where ei.event_id=c.event_id
 ) from public.discovery_catalogue() c on conflict do nothing
$$;

-- Existing assignments are historical evidence, not fresh comparison results.
select public.discovery_snapshot();
update public.discovery_history set legacy_current=true where original is not null;

create function public.discovery_legacy_due()
returns table(revision text,listing jsonb) language sql stable security invoker set search_path='' as $$
 select c.revision,c.listing from public.discovery_catalogue() c
 join public.discovery_history h using(event_id,revision)
 where not h.legacy_current or not exists(select from public.event_interests i where i.event_id=c.event_id)
 order by h.recorded_at,c.event_id
$$;

create function public.discovery_work()
returns table(event_id text,revision text,listing jsonb,kind text,complete boolean,due boolean,
 pending_since timestamptz,failed boolean,empty_group boolean)
language sql stable security invoker set search_path='' as $$
 select c.event_id,c.revision,c.listing,k.kind,
   coalesce(a.revision=c.revision and a.status='complete',false),
   a.event_id is null or a.revision<>c.revision or
    (a.status<>'complete' and (a.attempted_at at time zone 'UTC')::date < (now() at time zone 'UTC')::date),
   a.pending_since,coalesce(a.revision=c.revision and a.status='failed',false),
   not exists(select from jsonb_each_text(a.scores) r where r.value::numeric>=0.8)
 from public.discovery_catalogue() c cross join (values('interest'),('format')) k(kind)
 left join public.discovery_assessments a on a.event_id=c.event_id and a.kind=k.kind
$$;

create function public.discovery_report()
returns jsonb language sql stable security invoker set search_path='' as $$
 select jsonb_build_object('eligible',count(distinct event_id),'complete',count(*) filter(where complete),
   'pending',count(*) filter(where not complete),'due',count(*) filter(where due),
   'failed',count(*) filter(where failed),'oldestRetry',min(pending_since),
   'empty',count(*) filter(where complete and empty_group))
 from public.discovery_work()
$$;

-- Claim one occurrence (both due groups) before spending quota. Even an interrupted
-- request can be retried on the following UTC day. A changed revision is new work.
create function public.discovery_claim(expected_epoch uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 state public.discovery_state;
 job record;
 ticket uuid := gen_random_uuid();
begin
 select * into state from public.discovery_state for update;
 if state.mode='legacy' or expected_epoch is distinct from state.epoch and expected_epoch is not null then return null; end if;
 select w.event_id,w.revision,w.listing,array_agg(w.kind order by w.kind) kinds
 into job from public.discovery_work() w where w.due
 group by w.event_id,w.revision,w.listing
 order by min(w.pending_since) nulls last,w.event_id limit 1;
 if not found then return null; end if;
 insert into public.discovery_history(event_id,revision,listing)
 values(job.event_id,job.revision,job.listing) on conflict do nothing;
 insert into public.discovery_assessments as prev(event_id,kind,revision,attempt_id,epoch,attempted_at,status,pending_since)
 select job.event_id,unnest(job.kinds),job.revision,ticket,state.epoch,now(),'started',now()
 on conflict(event_id,kind) do update set revision=excluded.revision,attempt_id=ticket,
 epoch=state.epoch,attempted_at=now(),status='started',attempted_scores=null,
 pending_since=coalesce(prev.pending_since,now());
 return jsonb_build_object('attempt',ticket,'listing',job.listing,'kinds',job.kinds);
end $$;

-- One group per transaction. The caller may report partial scores for evidence,
-- but a full valid key set is required to replace the public group.
create function public.discovery_finish(attempt uuid,which text,valid boolean,returned jsonb)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
 state public.discovery_state;
 job public.discovery_assessments;
 qualified text[];
begin
 select * into state from public.discovery_state for update;
 select * into job from public.discovery_assessments
 where attempt_id=attempt and kind=which and epoch=state.epoch and status='started';
 if not found or state.mode='legacy' then return false; end if;
 perform 1 from public.events where id=job.event_id for share;
 perform 1 from public.organizations where id=(select organization_id from public.events where id=job.event_id) for share;
 if not exists(select from public.discovery_catalogue() c where c.event_id=job.event_id and c.revision=job.revision) then
  return false;
 end if;
 if returned is null or jsonb_typeof(returned)<>'object' or exists(
   select from jsonb_each(returned) s where jsonb_typeof(s.value)<>'number'
    or not (s.value::numeric between 0 and 1)
    or s.key !~ ('^'||which||'_'||case which when 'interest' then '([0-9]|1[013-9])' else '[0-7]' end||'$')
 ) then raise exception 'Invalid assessment'; end if;
 valid := coalesce(valid,false) and (select count(*) from jsonb_each(returned))=case which when 'interest' then 19 else 8 end;
 if returned<>'{}'::jsonb then
  insert into public.discovery_scores(event_id,revision,kind,attempt_id,complete,scores)
  values(job.event_id,job.revision,which,attempt,valid,returned);
 end if;
 update public.discovery_assessments set attempted_scores=returned,
  status=case when valid then 'complete' else 'failed' end,
  scores=case when valid then returned else scores end,
  pending_since=case when valid then null else pending_since end
 where event_id=job.event_id and kind=which;
 if valid then
  qualified := array(select key from jsonb_each_text(returned) where value::numeric >= 0.80 order by key);
  update public.discovery_history set candidates=candidates||jsonb_build_object(which,qualified)
   where event_id=job.event_id and revision=job.revision;
  if state.mode='live' then
   delete from public.event_labels where event_id=job.event_id and kind=which;
   insert into public.event_labels select job.event_id,which,unnest(qualified);
  end if;
 end if;
 return true;
end $$;

-- Explicit operator action only. Never exposed by the scheduled handler.
create function public.discovery_switch(target text,decision_ref text)
returns void language plpgsql security invoker set search_path='' as $$
declare previous text;
begin
 select mode into previous from public.discovery_state for update;
 if nullif(trim(decision_ref),'') is null then raise exception 'Decision reference required'; end if;
 if target='live' then
  if previous<>'trial' then raise exception 'Trial required'; end if;
  lock table public.events, public.organizations in share mode;
  if not exists(select from public.discovery_work()) or exists(select from public.discovery_work() where not complete) then
   raise exception 'Incomplete coverage';
  end if;
 end if;
 update public.discovery_state set mode=target,epoch=gen_random_uuid(),decision=decision_ref;
 delete from public.event_labels;
 if target='live' then
  insert into public.event_labels
  select a.event_id,a.kind,s.key from public.discovery_assessments a
  join public.discovery_catalogue() c using(event_id,revision)
  cross join lateral jsonb_each_text(a.scores) s where s.value::numeric>=0.80;
 end if;
end $$;

-- Save a baseline only against the exact source revision that was evaluated.
create function public.discovery_baseline(occurrence text,source_revision text,expected_epoch uuid,names text[])
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.discovery_state where mode<>'live' and epoch=expected_epoch for update;
 if not found or names is null or cardinality(names)=0 then return false; end if;
 perform 1 from public.events where id=occurrence for share;
 perform 1 from public.organizations where id=(select organization_id from public.events where id=occurrence) for share;
 if not exists(select from public.discovery_catalogue() c where c.event_id=occurrence and c.revision=source_revision) then return false; end if;
 update public.discovery_history set legacy_current=false where event_id=occurrence and legacy_current;
 update public.discovery_history set baseline=coalesce(baseline,names),legacy_current=true where event_id=occurrence and revision=source_revision;
 if not found then return false; end if;
 delete from public.event_interests where event_id=occurrence;
 insert into public.event_interests select occurrence,id from public.interests where name=any(names);
 if not found then raise exception 'Missing baseline labels'; end if;
 return true;
end $$;

revoke execute on function public.discovery_catalogue(), public.discovery_snapshot(), public.discovery_work(),
 public.discovery_legacy_due(), public.discovery_report(), public.discovery_claim(uuid),
 public.discovery_finish(uuid,text,boolean,jsonb), public.discovery_switch(text,text),
 public.discovery_baseline(text,text,uuid,text[]) from public,anon,authenticated;
grant execute on function public.discovery_catalogue(), public.discovery_snapshot(), public.discovery_work(),
 public.discovery_legacy_due(), public.discovery_report(), public.discovery_claim(uuid),
 public.discovery_finish(uuid,text,boolean,jsonb), public.discovery_switch(text,text),
 public.discovery_baseline(text,text,uuid,text[]) to service_role;
commit;
