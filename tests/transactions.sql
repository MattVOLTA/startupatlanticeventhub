begin;
insert into events(id,name,is_shareable,end_date) values('transient','Test',true,now()+interval '1 day');
do $$
declare
 task jsonb; accepted uuid; previous_revision text;
 expected_scores jsonb;
begin
 perform public.discovery_switch('trial','local trial');
 task := public.discovery_claim();
 assert task->'listing'->>'id'='transient';
 begin
  perform discovery_switch('live','not ready');
  raise exception 'Incomplete publication allowed';
 exception when raise_exception then
  if sqlerrm<>'Incomplete coverage' then raise; end if;
 end;
 update events set name='changed' where id='transient';
 assert not discovery_finish((task->>'attempt')::uuid,'interest',false,'{}');
 task := public.discovery_claim();
 accepted := (task->>'attempt')::uuid;
 select revision into previous_revision from discovery_assessments where attempt_id=accepted limit 1;
 select jsonb_object_agg('format_'||n,0.8) into expected_scores from generate_series(0,7)n;
 assert discovery_finish((task->>'attempt')::uuid,'format',true,expected_scores);
 assert not discovery_finish((task->>'attempt')::uuid,'format',true,expected_scores);
 assert discovery_finish((task->>'attempt')::uuid,'interest',false,'{"interest_6":0.8}');
 assert not exists(select from public.discovery_assessments where event_id='transient' and kind='interest' and discovery_assessments.scores is not null);
 assert exists(select from public.discovery_assessments where event_id='transient' and kind='interest' and attempted_scores is not null);
 update discovery_assessments set attempted_at=now()-interval '1 day';
 task := discovery_claim();
 assert discovery_finish((task->>'attempt')::uuid,'interest',false,'{"interest_6":0.7999}');
 update events set name='changed again' where id='transient';
 task := discovery_claim();
 assert discovery_finish((task->>'attempt')::uuid,'format',true,jsonb_set(expected_scores,'{format_0}','0.1'));
 update events set is_shareable=false where id='transient';
 assert not discovery_finish((task->>'attempt')::uuid,'interest',false,'{}');
 delete from events where id='transient';
 assert not discovery_finish((task->>'attempt')::uuid,'interest',false,'{}');
 set local role service_role;
 assert (select count(*) from public.discovery_scores where event_id='transient')=4;
 assert exists(select from discovery_scores d where d.event_id='transient' and d.revision=previous_revision and d.attempt_id=accepted and d.kind='format' and d.complete and d.scores=expected_scores);
 assert exists(select from discovery_scores d where d.event_id='transient' and d.revision=previous_revision and d.attempt_id=accepted and d.kind='interest' and not d.complete and d.scores='{"interest_6":0.8}');
 assert exists(select from discovery_scores d where d.event_id='transient' and d.revision=previous_revision and d.attempt_id<>accepted and d.kind='interest' and not d.complete and d.scores='{"interest_6":0.7999}');
 assert exists(select from discovery_scores d where d.event_id='transient' and d.revision<>previous_revision and d.kind='format' and d.complete and d.scores->>'format_0'='0.1');
 reset role;
 assert exists(select from discovery_history where event_id='transient');
 assert not exists(select from discovery_assessments where event_id='transient');
end $$;
rollback;
