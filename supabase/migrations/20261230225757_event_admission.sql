begin;

create table public.event_admission (
 event_id text primary key references public.events(id) on delete cascade,
 state text not null check (state in ('Free','Paid','Free and paid options','Check tickets')),
 verified_slot date not null
);
alter table public.event_admission enable row level security;
revoke all on public.event_admission from public,anon,authenticated,service_role;
grant select(event_id,state) on public.event_admission to anon,authenticated;
grant select,insert,update on public.event_admission to service_role;
create policy "Current public admissions" on public.event_admission for select to anon,authenticated
 using (verified_slot=((now() at time zone 'UTC')-interval '5 minutes')::date
  and exists(select from public.events e where e.id=event_id and e.is_shareable and e.end_date>=now()));

-- Refresh ticket evidence even on a quiet day without firing the event update trigger.
create function public.import_occurrence(listing jsonb, changed boolean, admission text, slot date)
returns void language plpgsql security invoker set search_path='' as $$
declare e public.events:=jsonb_populate_record(null::public.events,listing);
begin
 if slot is distinct from ((clock_timestamp() at time zone 'UTC')-interval '5 minutes')::date then
  raise exception 'Outside current slot' using errcode='22023';
 end if;
 if changed then
  insert into public.events(id,name,description,detailed_summary,start_date,end_date,url,status,is_online,
   is_free,is_shareable,venue_name,venue_address,venue_city,logo_url,organization_id)
  values(e.id,e.name,e.description,e.detailed_summary,e.start_date,e.end_date,e.url,e.status,e.is_online,
   e.is_free,e.is_shareable,e.venue_name,e.venue_address,e.venue_city,e.logo_url,e.organization_id)
  on conflict(id) do update set
   name=e.name,description=e.description,detailed_summary=e.detailed_summary,start_date=e.start_date,
   end_date=e.end_date,url=e.url,status=e.status,is_online=e.is_online,is_free=e.is_free,
   is_shareable=e.is_shareable,venue_name=e.venue_name,venue_address=e.venue_address,
   venue_city=e.venue_city,logo_url=e.logo_url,organization_id=e.organization_id;
 else
  perform 1 from public.events where id=e.id and organization_id=e.organization_id for share;
  if not found then raise exception 'Occurrence changed'; end if;
 end if;
 insert into public.event_admission as a values(e.id,admission,slot)
 on conflict(event_id) do update set state=excluded.state,verified_slot=slot
 where a.verified_slot<=slot;
 if not found then raise exception 'Superseded'; end if;
end $$;

-- The provider response must still agree with the complete committed owner roster.
create function public.remove_missing(owner_id uuid, expected text[], observed text[])
returns integer language plpgsql security invoker set search_path='' as $$
declare members text[]; missing text[]; removed int;
begin
 lock table public.events in share row exclusive mode;
 select array_agg(id order by id) into members from public.events
 where organization_id=owner_id and end_date>=clock_timestamp();
 if members is distinct from (select array_agg(id order by id) from unnest(expected) id) then
  raise exception 'Membership changed';
 end if;
 missing:=array(select unnest(members) except select unnest(observed));
 if coalesce(cardinality(observed),0)=0 or cardinality(missing)*5>cardinality(members)*2 then
  raise exception 'Unsafe removal';
 end if;
 delete from public.events where organization_id=owner_id and end_date>=clock_timestamp() and id=any(missing);
 get diagnostics removed=row_count;
 if removed<>cardinality(missing) then raise exception 'Membership changed'; end if;
 return removed;
end $$;
revoke execute on function public.import_occurrence(jsonb,boolean,text,date),public.remove_missing(uuid,text[],text[])
 from public,anon,authenticated;
grant execute on function public.import_occurrence(jsonb,boolean,text,date),public.remove_missing(uuid,text[],text[])
 to service_role;
commit;
