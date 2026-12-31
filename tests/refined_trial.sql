set role service_role;
do $$
declare
  rules text := 'decision-2/33e7da6c284c/da61725f6c54/0.80/';
  prior text;
begin
  assert (select count(*) from discovery_work() where complete)=4;
  assert not exists(select from discovery_legacy_due());
  update events set logo_url='changed picture';
  assert discovery_claim() is null, 'Do not repeat completed assessments';
  assert not exists(select from discovery_legacy_due());
  select revision into prior from discovery_catalogue() where event_id='with-art';
  update events set description='new agenda' where id='with-art';
  insert into events(id,name,is_shareable,end_date)
    values('new-session','Existing',true,now()+interval '1 day');
  assert (select count(*) from discovery_work() where due)=4;
  assert (select count(*) from discovery_catalogue()
    where event_id in ('new-session','with-art') and revision=md5(rules||(listing-'logo_url')::text))=2,
    'New and edited events must use the refined questions';
  perform discovery_snapshot();
  assert (select count(*) from discovery_legacy_due())=2;
  assert not discovery_baseline('with-art',prior,(select epoch from discovery_state),
    array['Customer Discovery & Growth']);
  assert exists(select from discovery_history where event_id='with-art' and revision=prior);
  assert not exists(select from event_labels);
end $$;
reset role;
truncate events,discovery_history,discovery_scores cascade;
