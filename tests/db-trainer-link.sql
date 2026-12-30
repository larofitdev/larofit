-- Tries to break the trainer rules, against a throwaway database (see tests/db-trainer-link.sh).
\set QUIET on
\pset format unaligned
\pset tuples_only on
\set ON_ERROR_STOP on
create or replace function pg_temp.ck(name text, ok boolean) returns void language plpgsql as $$
begin raise notice '% %', case when ok then 'ok  ' else 'FAIL' end, name; end $$;
create or replace function pg_temp.be(who text) returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce((select id::text from auth.users where email = who || '@example.com'), ''), false);
end $$;
grant execute on all functions in schema pg_temp to public;
-- people
insert into auth.users (id, email, raw_user_meta_data)
select gen_random_uuid(), n || '@example.com', json_build_object('full_name', initcap(n) || ' Test', 'name', initcap(n))::jsonb
from unnest(array['tina','theo','cara','cole','nobody']) n;
insert into public.trainers (user_id, business_name) select id, 'Tina Fitness' from auth.users where email like 'tina@%';
insert into public.trainers (user_id, business_name) select id, 'Theo Strength' from auth.users where email like 'theo@%';
insert into public.workout_history (user_id, workout_date, name, session_data) select id, '2026-12-01', 'Legs', '{}' from auth.users;
insert into public.programs (user_id, name, is_active, program_data) select id, 'Current', false, json_build_object('days', json_build_object(to_char(now() + interval '3 days', 'YYYY-MM-DD'), '{}'::json))::jsonb from auth.users union all select id, 'Old', true, '{"days":{"2025-01-01":{}}}'::jsonb from auth.users;
insert into public.measurements (user_id, entry_date, weight_lbs) select id, '2026-12-01', 150 from auth.users;
create temp table ids as select split_part(email,'@',1) n, id from auth.users; grant select on ids to public;
create temp table inv (k text, code text); grant all on inv to public;

select pg_temp.be('nobody'); set role authenticated;
select pg_temp.ck('someone who is not a trainer cannot make an invite', public.create_trainer_invite()->>'reason' = 'not_a_trainer');
reset role; select pg_temp.be('tina'); set role authenticated;
insert into inv select 'a', public.create_trainer_invite()->>'code';
insert into inv select 'b', public.create_trainer_invite()->>'code';
insert into inv select 'old', public.create_trainer_invite()->>'code';
select pg_temp.ck('codes are 32 characters', (select bool_and(length(code)=32) from inv));
select pg_temp.ck('a trainer cannot join themselves', public.accept_trainer_invite((select code from inv where k='a'))->>'reason' = 'own_invite');
select pg_temp.ck('before anyone joins, a trainer sees only their own workouts', (select count(*) from public.workout_history) = 1);
reset role; update public.trainer_invites set expires_at = now() - interval '1 second' where code = (select code from inv where k='old');
select pg_temp.be('theo'); set role authenticated;
insert into inv select 't', public.create_trainer_invite()->>'code';

reset role; select pg_temp.be('-'); set role anon;
select pg_temp.ck('signed out: the invite shows the business name', public.invite_info((select code from inv where k='a'))->>'business_name' = 'Tina Fitness');
select pg_temp.ck('signed out: a made-up code shows nothing', public.invite_info('x')::text = '{"state" : "missing"}');
do $$ begin perform public.accept_trainer_invite('x'); perform pg_temp.ck('signed out: cannot accept', false); exception when insufficient_privilege then perform pg_temp.ck('signed out: cannot accept', true); end $$;
do $$ begin perform public.my_clients(); perform pg_temp.ck('signed out: no client list', false); exception when insufficient_privilege then perform pg_temp.ck('signed out: no client list', true); end $$;
select pg_temp.ck('signed out: no workouts', (select count(*) from public.workout_history) = 0);

reset role; select pg_temp.be('cara'); set role authenticated;
select pg_temp.ck('an expired invite is refused', public.accept_trainer_invite((select code from inv where k='old'))->>'reason' = 'expired');
select pg_temp.ck('Cara joins Tina', (public.accept_trainer_invite((select code from inv where k='a'))->>'ok')::boolean);
select pg_temp.ck('Cara cannot also join Theo', public.accept_trainer_invite((select code from inv where k='t'))->>'reason' = 'has_trainer');
select pg_temp.ck('Cara sees her trainer', public.my_trainer()->>'business_name' = 'Tina Fitness');
select pg_temp.ck('Cara sees no one else''s workouts', (select count(*) from public.workout_history) = 1);
select pg_temp.ck('Cara cannot see Tina''s program', (select count(*) from public.programs) = 2);
reset role; select pg_temp.be('cole'); set role authenticated;
select pg_temp.ck('a used invite is refused', public.accept_trainer_invite((select code from inv where k='a'))->>'reason' = 'used');
select pg_temp.ck('Theo''s invite survived Cara''s refused attempt; Cole joins', (public.accept_trainer_invite((select code from inv where k='t'), true)->>'ok')::boolean);

reset role; select pg_temp.be('tina'); set role authenticated;
select pg_temp.ck('Tina''s client list is Cara alone', (select string_agg(name, ',') from public.my_clients()) = 'Cara Test');
select pg_temp.ck('Tina reads Cara''s workout', (select count(*) from public.workout_history where user_id = (select id from ids where n='cara')) = 1);
select pg_temp.ck('Tina cannot read Cole''s workout', (select count(*) from public.workout_history where user_id = (select id from ids where n='cole')) = 0);
select pg_temp.ck('Tina gets the name of Cara''s current program, not the finished one', (select string_agg(name, ',') from public.client_programs((select id from ids where n='cara'))) = 'Current');
select pg_temp.ck('...and cannot open the programs themselves', (select count(*) from public.programs where user_id = (select id from ids where n='cara')) = 0);
select pg_temp.ck('Tina gets no program names of Cole''s', (select count(*) from public.client_programs((select id from ids where n='cole'))) = 0);
select pg_temp.ck('measurements hidden by default', (select count(*) from public.measurements where user_id = (select id from ids where n='cara')) = 0);
select pg_temp.ck('profile hidden (email, birth date, goals)', (select count(*) from public.profiles where id = (select id from ids where n='cara')) = 0);
select pg_temp.ck('voice logs hidden', (select count(*) from public.voice_logs) = 0);
with u as (update public.workout_history set name = 'hacked' where user_id = (select id from ids where n='cara') returning 1) select pg_temp.ck('Tina cannot change Cara''s workout', (select count(*) from u) = 0);
with u as (delete from public.workout_history where user_id = (select id from ids where n='cara') returning 1) select pg_temp.ck('Tina cannot delete Cara''s workout', (select count(*) from u) = 0);
with u as (update public.programs set name = 'hacked' where user_id = (select id from ids where n='cara') returning 1) select pg_temp.ck('Tina cannot change Cara''s program', (select count(*) from u) = 0);
do $$ begin insert into public.workout_history (user_id, workout_date, session_data) select id, '2026-12-02', '{}' from ids where n='cara'; perform pg_temp.ck('Tina cannot add a workout to Cara', false); exception when insufficient_privilege then perform pg_temp.ck('Tina cannot add a workout to Cara', true); end $$;
do $$ begin insert into public.trainer_clients (trainer_id, client_id) select (select id from ids where n='tina'), id from ids where n='nobody'; perform pg_temp.ck('Tina cannot add a client by hand', false); exception when insufficient_privilege then perform pg_temp.ck('Tina cannot add a client by hand', true); end $$;
do $$ begin perform * from public.trainer_invites; perform pg_temp.ck('invites cannot be read directly', false); exception when insufficient_privilege then perform pg_temp.ck('invites cannot be read directly', true); end $$;
do $$ begin insert into public.trainers (user_id, business_name) select id, 'x' from ids where n='nobody'; perform pg_temp.ck('nobody can make themselves a trainer', false); exception when insufficient_privilege then perform pg_temp.ck('nobody can make themselves a trainer', true); end $$;
select pg_temp.ck('Tina cannot end Theo''s client', not public.end_client((select id from ids where n='cole')));

reset role; select pg_temp.be('theo'); set role authenticated;
select pg_temp.ck('Theo sees Cole and not Cara', (select string_agg(name, ',') from public.my_clients()) = 'Cole Test');
select pg_temp.ck('Theo cannot read Cara''s workout', (select count(*) from public.workout_history where user_id = (select id from ids where n='cara')) = 0);
select pg_temp.ck('Theo reads the measurements Cole shared', (select count(*) from public.measurements where user_id = (select id from ids where n='cole')) = 1);
reset role; select pg_temp.be('cole'); set role authenticated;
select pg_temp.ck('Cole stops sharing measurements', public.set_measurement_sharing(false));
reset role; select pg_temp.be('theo'); set role authenticated;
select pg_temp.ck('...and Theo loses them at once', (select count(*) from public.measurements where user_id = (select id from ids where n='cole')) = 0);

reset role; select pg_temp.be('cara'); set role authenticated;
select pg_temp.ck('Cara leaves', public.leave_trainer());
select pg_temp.ck('Cara keeps her workout and programs', (select count(*) from public.workout_history) = 1 and (select count(*) from public.programs) = 2);
select pg_temp.ck('her old invite cannot be used again', public.accept_trainer_invite((select code from inv where k='a'))->>'reason' = 'used');
reset role; select pg_temp.be('tina'); set role authenticated;
select pg_temp.ck('Tina loses access at once', (select count(*) from public.workout_history) = 1 and (select count(*) from public.my_clients()) = 0);
reset role; select pg_temp.be('cara'); set role authenticated;
select pg_temp.ck('Cara can join again with a new invite', (public.accept_trainer_invite((select code from inv where k='b'))->>'ok')::boolean);
reset role; update public.trainers set active = false where business_name = 'Tina Fitness';
select pg_temp.be('tina'); set role authenticated;
select pg_temp.ck('a switched-off trainer sees nothing and cannot invite', (select count(*) from public.workout_history) = 1 and (select count(*) from public.my_clients()) = 0 and public.create_trainer_invite()->>'reason' = 'not_a_trainer');
reset role; delete from auth.users where email = 'cole@example.com';
select pg_temp.ck('deleting an account removes its trainer link', (select count(*) from public.trainer_clients where client_id = (select id from ids where n='cole')) = 0);
delete from auth.users where email = 'tina@example.com';
select pg_temp.ck('deleting a trainer keeps the client and their workouts', (select count(*) from public.workout_history where user_id = (select id from ids where n='cara')) = 1);
