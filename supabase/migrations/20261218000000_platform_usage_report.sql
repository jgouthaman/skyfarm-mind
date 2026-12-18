-- Mission Hub -> Configurations -> Usage Report: who used the platform, when
-- they were active, and what AI tokens and cost each feature and user ran up.
--
-- Platform_AiUsage: one row per billed LLM call, written by llmGateway.ts.
-- Platform_UserActivity: one row per user per UTC day, written by
-- apiAuth.ts's resolveUserId (any signed-in API request).
--
-- RLS is on with no policies: only the server (service role) reads or
-- writes, after a Mission Hub admin check.
--
-- Not auto-applied to the live project -- run manually in the Supabase SQL
-- editor, once, same as every other migration in this repo. Until it is run
-- nothing is recorded and the page says so; nothing else is affected.

begin;

create table public."Platform_AiUsage" (
  id uuid primary key default gen_random_uuid(),
  -- Kept (as null) when a user is deleted, so totals stay right.
  user_id uuid references auth.users(id) on delete set null,
  feature text not null,            -- key from src/lib/usage/usageFeatures.ts
  provider text,                    -- null on backfilled rows that never logged it
  model text,
  calls integer not null default 1, -- above 1 only on backfilled rows
  input_tokens bigint not null default 0,
  output_tokens bigint not null default 0,
  -- USD at the provider's list price on the day of the call, so a later price
  -- change doesn't rewrite history. Null = no known price for the model.
  cost_usd numeric(14,8),
  created_at timestamptz not null default now()
);
create index "Platform_AiUsage_created_idx" on public."Platform_AiUsage" (created_at);

create table public."Platform_UserActivity" (
  user_id uuid not null references auth.users(id) on delete cascade,
  activity_date date not null,
  last_seen_at timestamptz not null default now(),
  primary key (user_id, activity_date)
);

alter table public."Platform_AiUsage" enable row level security;
alter table public."Platform_UserActivity" enable row level security;
grant all on public."Platform_AiUsage", public."Platform_UserActivity" to service_role;

-- ── Backfill ─────────────────────────────────────────────────────────────
-- Past usage from the run logs that kept token counts: Mission, Concept,
-- Vehicle Design and Bernoulli. Other agents never logged tokens, so their
-- history starts now. Each block is skipped if its table isn't there.
do $$
begin
  if to_regclass('public."Hangar_agent_runs"') is not null then
    insert into public."Platform_AiUsage" (user_id, feature, calls, input_tokens, output_tokens, created_at)
    select m.user_id, 'mission',
           coalesce((r.output_snapshot->>'requestCount')::int, 1),
           (r.output_snapshot->'usage'->>'inputTokens')::bigint,
           (r.output_snapshot->'usage'->>'outputTokens')::bigint,
           r.created_at
    from public."Hangar_agent_runs" r
    join public."Hangar_missions" m on m.id = r.mission_id
    where r.status = 'success'
      and (r.output_snapshot->'usage'->>'inputTokens')::bigint > 0;
  end if;

  if to_regclass('public."Hangar_concept_runs"') is not null then
    insert into public."Platform_AiUsage" (user_id, feature, input_tokens, output_tokens, created_at)
    select c.user_id, 'concept',
           (r.output_snapshot->'usage'->>'inputTokens')::bigint,
           (r.output_snapshot->'usage'->>'outputTokens')::bigint,
           r.created_at
    from public."Hangar_concept_runs" r
    join public."Hangar_concepts" c on c.id = r.concept_id
    where r.status = 'success'
      and (r.output_snapshot->'usage'->>'inputTokens')::bigint > 0;
  end if;

  if to_regclass('public."Hangar_aircraft_design_runs"') is not null then
    insert into public."Platform_AiUsage" (user_id, feature, provider, input_tokens, output_tokens, created_at)
    select d.user_id, 'vehicle-design',
           r.output_snapshot->'generation'->>'provider',
           (r.output_snapshot->'generation'->'usage'->>'inputTokens')::bigint,
           (r.output_snapshot->'generation'->'usage'->>'outputTokens')::bigint,
           r.created_at
    from public."Hangar_aircraft_design_runs" r
    join public."Hangar_aircraft_designs" d on d.id = r.aircraft_design_id
    where r.status = 'success'
      and (r.output_snapshot->'generation'->'usage'->>'inputTokens')::bigint > 0;
  end if;

  if to_regclass('public."Hangar_BernoulliReview_runs"') is not null then
    insert into public."Platform_AiUsage" (user_id, feature, provider, calls, input_tokens, output_tokens, created_at)
    select b.user_id, 'bernoulli', p.key,
           (p.value->>'calls')::int,
           (p.value->>'inputTokens')::bigint,
           (p.value->>'outputTokens')::bigint,
           r.created_at
    from public."Hangar_BernoulliReview_runs" r
    join public."Hangar_BernoulliReviews" b on b.id = r.bernoulli_review_id
    cross join lateral jsonb_each(
      case when jsonb_typeof(r.output_snapshot->'usageByProvider') = 'object'
           then r.output_snapshot->'usageByProvider' else '{}'::jsonb end
    ) p
    where r.status = 'success';
  end if;
end $$;

-- Cost of the backfilled rows. These agents use Claude Sonnet 5 ($2 in / $10
-- out per 1M tokens) or Groq gpt-oss-120b ($0.33 / $0.71). Rows that never
-- logged a provider (Mission, Concept) are priced as Claude, so their cost is
-- an upper limit: many, above all since Groq became the first choice on
-- 2026-11-17, were really answered by Groq.
update public."Platform_AiUsage"
set cost_usd = case when provider = 'groq'
  then (input_tokens * 0.33 + output_tokens * 0.71) / 1000000
  else (input_tokens * 2 + output_tokens * 10) / 1000000.0
end;

-- A past AI call is also proof the user was active that day.
insert into public."Platform_UserActivity" (user_id, activity_date, last_seen_at)
select user_id, (created_at at time zone 'UTC')::date, max(created_at)
from public."Platform_AiUsage"
where user_id is not null
group by 1, 2;

-- ── Report ───────────────────────────────────────────────────────────────
-- Summed in the database and returned as one JSON value, so the API's row
-- cap can't silently truncate the totals. p_from null = all time.
create function public.platform_usage_report(p_from timestamptz default null)
returns jsonb
language sql
stable
set search_path = ''
as $$
  select jsonb_build_object(
    'usage', coalesce((
      select jsonb_agg(u) from (
        select user_id, feature,
               sum(calls) as calls,
               sum(input_tokens) as input_tokens,
               sum(output_tokens) as output_tokens,
               coalesce(sum(cost_usd), 0) as cost_usd,
               coalesce(sum(calls) filter (where cost_usd is null), 0) as unpriced_calls
        from public."Platform_AiUsage"
        where p_from is null or created_at >= p_from
        group by user_id, feature
      ) u), '[]'::jsonb),
    'activity', coalesce((
      select jsonb_agg(a) from (
        select user_id,
               max(last_seen_at) as last_seen_at, -- all time, whatever the period
               coalesce(
                 jsonb_agg(activity_date order by activity_date desc)
                   filter (where p_from is null or last_seen_at >= p_from),
                 '[]'::jsonb) as active_dates
        from public."Platform_UserActivity"
        group by user_id
      ) a), '[]'::jsonb),
    -- What the spend produced: missions and concepts started in the period
    -- that the user has finalized.
    'finalized', coalesce((
      select jsonb_agg(f) from (
        select user_id, count(*) as finalized
        from (
          select user_id, status, created_at from public."Hangar_missions"
          union all
          select user_id, status, created_at from public."Hangar_concepts"
        ) work
        where status = 'finalized' and (p_from is null or created_at >= p_from)
        group by user_id
      ) f), '[]'::jsonb)
  );
$$;

revoke execute on function public.platform_usage_report(timestamptz) from public, anon, authenticated;
grant execute on function public.platform_usage_report(timestamptz) to service_role;

commit;

notify pgrst, 'reload schema';
