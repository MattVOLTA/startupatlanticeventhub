insert into events(id,name,is_shareable,end_date,logo_url)
 values('upgrade','Original',true,now()+interval '1 day','old');
select discovery_snapshot();
insert into event_interests select 'upgrade',id from interests;
update discovery_history set legacy_current=true where event_id='upgrade';
do $$
declare task jsonb:=discovery_claim();
begin
 assert discovery_finish((task->>'attempt')::uuid,'format',true,
  (select jsonb_object_agg('format_'||n,0.8) from generate_series(0,7)n));
 assert discovery_finish((task->>'attempt')::uuid,'interest',false,'{}');
end $$;
update events set logo_url='first edit';

insert into discovery_history(event_id,listing,revision)
select event_id,old,md5('decision-2/e0b834788370/da61725f6c54/0.80/'||old::text)
from (select event_id,jsonb_set(listing,'{logo_url}','"reverted"') old from discovery_history where event_id='upgrade') h;
