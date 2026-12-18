-- Academy is retired: its pages are gone from the site. This closes the
-- browser's access to its tables and functions, which otherwise stay
-- reachable with the site's public key.
--
-- No data is deleted: courses, students, enrolments, quiz attempts and the
-- waitlist all stay, readable in the Supabase dashboard and by the service
-- role. To undo, grant the same privileges back.
--
-- Run manually in the Supabase SQL editor AFTER the site without Academy is
-- deployed -- running it earlier breaks the live Academy pages.

begin;

do $$
declare
  obj record;
begin
  for obj in
    select c.oid::regclass as name
    from pg_class c
    where c.relnamespace = 'public'::regnamespace
      and c.relkind in ('r', 'p', 'v', 'm')
      and c.relname like 'academy\_%'
  loop
    execute format('revoke all on %s from public, anon, authenticated', obj.name);
  end loop;

  for obj in
    select p.oid::regprocedure as name
    from pg_proc p
    where p.pronamespace = 'public'::regnamespace
      and p.proname in ('verify_academy_user', 'enroll_waitlist_user')
  loop
    execute format('revoke execute on function %s from public, anon, authenticated', obj.name);
  end loop;
end $$;

commit;
