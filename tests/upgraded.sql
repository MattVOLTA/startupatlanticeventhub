set role service_role;
do $$
declare old_revision text:=(select revision from discovery_history where event_id='upgrade' and legacy_current);
begin
 assert (select revision from discovery_catalogue())=old_revision,'upgrade requeued existing work';
 update events set logo_url='reverted';
 assert not exists(select from discovery_legacy_due());
 assert (select count(*) from discovery_work() where complete)=1;
 assert not exists(select from discovery_work() where due);
 assert (select listing->>'logo_url' from discovery_history where event_id='upgrade' and legacy_current)='old';
 update discovery_assessments set attempted_at=now()-interval '1 day';
 assert (select array_agg(kind) from discovery_work() where due)=array['interest'];
 update events set name='Edited';
 assert (select count(*) from discovery_work() where due)=2;
 perform discovery_snapshot();
 assert not discovery_baseline('upgrade',(select revision from discovery_catalogue()),
   (select epoch from discovery_state),array['Customer Discovery & Growth','unknown']);
 assert not discovery_baseline('upgrade',(select revision from discovery_catalogue()),
   (select epoch from discovery_state),array['Customer Discovery & Growth','Customer Discovery & Growth']);
 assert (select count(*) from event_interests)=1;
end $$;
delete from events where id='upgrade';
reset role;
