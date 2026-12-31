-- Simulate results saved before and after the change to ignore artwork.
insert into events(id,name,is_shareable,end_date,logo_url)
select id,'Existing',true,now()+interval '1 day','image'
from (values ('with-art'),('without-art')) test(id);
select discovery_snapshot();
update discovery_history set
 revision=md5('decision-2/e0b834788370/da61725f6c54/0.80/'||listing::text),
 preserved_revision=true where event_id='with-art';
update discovery_history set legacy_current=true
 where event_id in ('with-art','without-art');
insert into event_interests select e.id,i.id from events e cross join interests i;
insert into discovery_assessments(event_id,kind,revision,attempt_id,epoch,attempted_at,status,scores)
 select h.event_id,k.kind,h.revision,gen_random_uuid(),s.epoch,now(),'complete','{}'
 from discovery_history h cross join discovery_state s
 cross join (values('interest'),('format')) k(kind)
 where h.event_id in ('with-art','without-art');
