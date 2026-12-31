begin;
-- Freeze at most one existing identity per current occurrence. Other matching
-- historical images must never take its place, even on a logo reversion.
alter table public.discovery_history add column preserved_revision boolean not null default false;
with selected as (
 select distinct on (c.event_id) h.event_id,h.revision
 from public.discovery_catalogue() c join public.discovery_history h using(event_id)
 where h.listing-'logo_url'=c.listing-'logo_url'
 and h.revision=md5('decision-2/e0b834788370/da61725f6c54/0.80/'||h.listing::text)
 order by c.event_id,exists(select from public.discovery_assessments a
  where a.event_id=h.event_id and a.revision=h.revision) desc,
  h.legacy_current desc,(c.revision=h.revision) desc,h.recorded_at desc,h.revision
)
update public.discovery_history h set preserved_revision=true from selected s
where (h.event_id,h.revision)=(s.event_id,s.revision);

create or replace function public.discovery_catalogue()
returns table(event_id text, revision text, listing jsonb)
language sql stable security invoker set search_path='' set timezone='UTC' as $$
 select id,coalesce(previous.revision,
   md5(rules||(item-'logo_url')::text)), item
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
 cross join (values ('decision-2/e0b834788370/da61725f6c54/0.80/')) r(rules)
 -- Preserve only matching historical revisions computed by the previous rules.
 left join lateral (
  select h.revision from public.discovery_history h
  where h.event_id=id and h.preserved_revision and h.listing-'logo_url'=item-'logo_url'
   and h.revision=md5(rules||h.listing::text)
 ) previous on true
$$;

create or replace function public.discovery_baseline(occurrence text,source_revision text,expected_epoch uuid,names text[])
returns boolean language plpgsql security invoker set search_path='' as $$
begin
 perform 1 from public.discovery_state where mode<>'live' and epoch=expected_epoch for update;
 if not found or names is null or cardinality(names)=0
    or cardinality(names)<>(select count(distinct n) from unnest(names) n)
    or cardinality(names)<>(select count(distinct name) from public.interests where name=any(names)) then return false; end if;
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

-- Count every eligible occurrence and every incomplete group, even if not yet due.
create function public.refresh_backlog()
returns jsonb language sql stable security invoker set search_path='' as $$
 with pending as (
  select 'public' kind,c.event_id from public.discovery_catalogue() c
  left join public.discovery_history h using(event_id,revision)
  where (select mode from public.discovery_state)<>'live' and
   (h.legacy_current is not true or not exists(select from public.event_interests i where i.event_id=c.event_id))
  union all
  select w.kind,w.event_id from public.discovery_work() w
  where not w.complete and (select mode from public.discovery_state)<>'legacy'
 )
 select jsonb_build_object(
  'public',array(select event_id from pending where kind='public' order by event_id),
  'interests',array(select event_id from pending where kind='interest' order by event_id),
  'types',array(select event_id from pending where kind='format' order by event_id))
$$;
revoke execute on function public.discovery_catalogue(),public.discovery_baseline(text,text,uuid,text[]),
 public.refresh_backlog() from public,anon,authenticated;
grant execute on function public.discovery_catalogue(),public.discovery_baseline(text,text,uuid,text[]),
 public.refresh_backlog() to service_role;
commit;
