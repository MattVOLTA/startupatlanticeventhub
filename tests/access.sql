begin;
insert into events(id,is_shareable,end_date) values ('visible',true,now()+interval '1 day'),('hidden',false,now()+interval '1 day'),('past',true,now()-interval '1 day');
set local role service_role;
insert into event_labels select id,'interest','interest_6' from events;
reset role;
do $$
declare audience text; obj text; stmt text; n int; cols text[]; actor uuid; editor uuid := gen_random_uuid();
begin
 insert into admin_profiles(id,email) values(editor,'editor@example.invalid');
 foreach actor in array array[null::uuid,editor,gen_random_uuid()] loop
  audience := case when actor is null then 'anon' else 'authenticated' end;
  perform set_config('request.jwt.claims',json_build_object('role',audience,'sub',actor)::text,true);
  execute format('set local role %I',audience);
  if actor is not null then
   assert (exists(select from admin_profiles where id=(current_setting('request.jwt.claims')::jsonb->>'sub')::uuid))=(actor=editor);
  end if;
  select count(*) into n from event_labels;
  assert n=1 and (select event_id='visible' from event_labels);
  select array_agg(column_name::text order by column_name) into cols from information_schema.columns where table_name='event_labels';
  assert cols=array['event_id','kind','label_id'];
  assert (select count(*) from events where id in ('visible','hidden','past'))=3;
  foreach obj in array array['event_labels','discovery_state','discovery_assessments','discovery_history','discovery_scores'] loop
   foreach stmt in array array['insert into '||obj||' default values','update '||obj||' set '||case when obj='discovery_state' then 'mode=mode' else 'event_id=event_id' end||' where false','delete from '||obj||' where false','select * from '||obj,'select * from events, '||obj] loop
    if obj='event_labels' and stmt like 'select%' then continue; end if;
    begin
     execute stmt;
     raise exception 'unexpected access % %', audience,stmt;
    exception when insufficient_privilege then null; end;
   end loop;
  end loop;
  assert not exists(select from pg_proc where proname like 'discovery\_%' and has_function_privilege(current_user,oid,'execute'));
  begin
   perform discovery_claim();
   raise exception 'unauthorized claim';
  exception when insufficient_privilege then null; end;
  raise notice '% saw only one public label and no private data or control',case when actor=editor then 'editor' else audience end;
  reset role;
 end loop;
end $$;
rollback;

-- Even a future over-broad read grant and allow rule must not expose trial data.
begin;
grant select on discovery_state to authenticated;
create policy accidental_read on discovery_state for select to authenticated using (true);
set local role authenticated;
do $$ begin
  assert not exists(select from discovery_state), 'Trial controls exposed';
end $$;
reset role;
do $$ begin
  assert (select count(distinct tablename) from pg_policies
    where schemaname='public' and tablename in
      ('discovery_state','discovery_assessments','discovery_history','discovery_scores')
      and permissive='RESTRICTIVE' and cmd='ALL' and qual='false' and with_check='false')=4;
end $$;
rollback;
