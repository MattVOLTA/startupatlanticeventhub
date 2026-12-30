-- Empty disposable cluster only. Mimic permissive Supabase defaults.
do $$
begin
 if inet_server_addr() is not null or current_database() in ('postgres','template1') then
  raise exception 'Run using a local socket on an empty disposable database';
 end if;
 if not exists(select from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create table discovery_test_fixture(id int primary key);
grant select on discovery_test_fixture to service_role;
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant execute on functions to anon,authenticated,service_role;
create table admin_profiles(id uuid primary key,email text);
create table organizations(id uuid primary key default gen_random_uuid(),name text,eventbrite_id text);
create table events(id text primary key, name text, description text, detailed_summary text, start_date timestamptz,
 end_date timestamptz, url text,status text,is_online boolean,is_free boolean,is_shareable boolean,venue_name text,
 venue_address text,venue_city text,logo_url text,organization_id uuid references organizations, updated_at timestamptz default now());
create table interests(id uuid primary key default gen_random_uuid(),name text,description text);
create table event_interests(event_id text references events on delete cascade, interest_id uuid references interests,primary key(event_id,interest_id));
insert into organizations(name,eventbrite_id) values ('Test org','1');
insert into interests(name) values ('Customer Discovery & Growth');
