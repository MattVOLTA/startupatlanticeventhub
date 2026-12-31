begin;
insert into events(id,is_shareable,end_date) values ('visible',true,now()+interval '1 day'),('hidden',false,now()+interval '1 day'),
 ('past',true,now()-interval '1 day'),('stale',true,now()+interval '1 day'),('missing',true,now()+interval '1 day');
set local role service_role;
insert into event_admission select id,'Free',(now() at time zone 'UTC'-interval '5 minutes')::date-(id='stale')::int from events where id<>'missing';
do $$
declare today date:=(now() at time zone 'UTC'-interval '5 minutes')::date;
begin
 assert (select count(*) from event_admission)=4;
 begin
  perform import_occurrence('{"id":"visible","name":"Stale"}',true,'Paid',today-1);
  raise exception 'stale accepted';
 exception when invalid_parameter_value then null; end;
 begin
  perform import_occurrence('{"id":"visible","name":"Invalid"}',true,'Unrecognized',today);
  raise exception 'invalid accepted';
 exception when check_violation then null; end;
 assert (select name is null from events where id='visible');
end $$;
reset role;
do $$
declare actor uuid; editor uuid:=gen_random_uuid(); stmt text; audience text;
begin
 insert into admin_profiles(id) values(editor);
 foreach actor in array array[null::uuid,editor,gen_random_uuid()] loop
  audience:=case when actor is null then 'anon' else 'authenticated' end;
  perform set_config('request.jwt.claims',json_build_object('role',audience,'sub',actor)::text,true);
  execute format('set local role %I',audience);
  assert (select array_agg(event_id||state) from event_admission)=array['visibleFree'];
  assert (select array_agg(column_name::text order by column_name) from information_schema.columns
    where table_name='event_admission')=array['event_id','state'];
  foreach stmt in array array[
    'select verified_slot from event_admission','insert into event_admission default values',
    'update event_admission set state=''Paid''','delete from event_admission',
    'select import_occurrence(null,true,null,current_date)','select remove_missing(null,null,null)',
    'select refresh_backlog()','select discovery_catalogue()','select discovery_baseline(null,null,null,null)'] loop
   begin execute stmt; raise exception 'unexpected authorization %',stmt;
   exception when insufficient_privilege then null; end;
  end loop;
  raise notice '% saw only eligible event ID and state. Writes, slot, processing and private results denied.',case when actor=editor then 'editor' else audience end;
  reset role;
 end loop;
end $$;
delete from events where id='visible';
do $$ begin assert not exists(select from event_admission where event_id='visible'); end $$;
rollback;

-- Movement or expiry between scanning and committing must stop cleanup.
begin;
insert into events(id,organization_id,end_date)
 select n::text,id,now()+interval '1 day' from organizations,generate_series(1,5)n;
set local role service_role;
do $$
declare owner uuid:=(select id from organizations limit 1);
begin
 begin
  perform remove_missing(owner,array['1','2','3','4'],array['1','2','3']);
  raise exception 'Unnoticed added membership';
 exception when raise_exception then if sqlerrm<>'Membership changed' then raise; end if; end;
 begin
  perform remove_missing(owner,array['1','2','3','4','5'],array['1','2']);
  raise exception 'Over limit removal';
 exception when raise_exception then if sqlerrm<>'Unsafe removal' then raise; end if; end;
 update events set end_date=now()-interval '1 second' where id='5';
 begin
  perform remove_missing(owner,array['1','2','3','4','5'],array['1','2','3']);
  raise exception 'Unexpected expiry ignored';
 exception when raise_exception then if sqlerrm<>'Membership changed' then raise; end if; end;
 assert (select count(*) from events)=5;
end $$;
rollback;
