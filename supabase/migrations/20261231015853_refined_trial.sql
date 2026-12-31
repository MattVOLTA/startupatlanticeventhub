begin;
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
 cross join (values ('decision-2/33e7da6c284c/da61725f6c54/0.80/')) r(rules)
 -- Keep only the prior results that are still current for both providers.
 -- The first batch included artwork in its revision. The second excluded it.
 left join lateral (
  select h.revision from public.discovery_history h
  where h.event_id=data.id and h.legacy_current
   and h.listing-'logo_url'=data.item-'logo_url'
   and h.revision=md5('decision-2/e0b834788370/da61725f6c54/0.80/'||
      (case when h.preserved_revision then h.listing else h.listing-'logo_url' end)::text)
   and 2=(select count(*) from public.discovery_assessments a
          where a.event_id=h.event_id and a.revision=h.revision and a.status='complete')
 ) previous on true
$$;
revoke execute on function public.discovery_catalogue() from public,anon,authenticated;
grant execute on function public.discovery_catalogue() to service_role;
commit;
