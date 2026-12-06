-- ============================================================================
-- BSE Nexus — Additive Timestamp Index + Filing Event Subscriptions & Outbox
-- Migration: 20261206000001_filing_timestamp_and_push_outbox.sql
--
-- IMPORTANT:
--   1. Additive only. Safe to re-run (IF NOT EXISTS).
--   2. Do NOT run an unindexed full-table UPDATE inside this migration on prod.
--      Use the bounded backfill procedure below in small chunks (5,000 rows/batch).
--   3. All new tables have RLS enabled with ZERO anon/authenticated access;
--      only server-side service_role may read/write.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- PART 1: Canonical official publication timestamp column & keyset index
--         for bounded projected MCP company reads (PR 1)
-- ----------------------------------------------------------------------------
alter table public.announcements
  add column if not exists exchange_published_at timestamptz;

-- Descending keyset index with stable tie-breaker (scrip_cd, exchange_published_at DESC, id ASC).
-- In production with large tables, operators may prefer CREATE INDEX CONCURRENTLY
-- outside a transaction block.
create index if not exists announcements_scrip_published_id_idx
  on public.announcements (scrip_cd, exchange_published_at desc nulls last, id asc);

-- Bounded backfill helper (operator-invoked in batches; NEVER auto-executed here):
-- Usage (repeat until returned count = 0):
--   select public.backfill_announcements_exchange_published_at(5000);
create or replace function public.backfill_announcements_exchange_published_at(p_batch_size int default 5000)
returns int
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_updated int := 0;
  v_limit int := greatest(1, least(coalesce(p_batch_size, 5000), 10000));
begin
  with candidates as (
    select id,
           data->>'exchangePublishedAt' as canonical_iso
    from public.announcements
    where exchange_published_at is null
      and data ? 'exchangePublishedAt'
      and nullif(data->>'exchangePublishedAt', '') is not null
      and (data->>'exchangePublishedAt') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$'
    order by id
    limit v_limit
  )
  update public.announcements a
  set exchange_published_at = c.canonical_iso::timestamptz
  from candidates c
  where a.id = c.id;

  get diagnostics v_updated = row_count;
  return v_updated;
end;
$$;

revoke all on function public.backfill_announcements_exchange_published_at(int) from public, anon, authenticated;
grant execute on function public.backfill_announcements_exchange_published_at(int) to service_role;

-- ----------------------------------------------------------------------------
-- PART 2: Opt-in Filing Event Subscriptions (exact 6-digit BSE scrip or watchlist)
-- ----------------------------------------------------------------------------
create table if not exists public.filing_event_subscriptions (
  id text primary key,
  uid text not null references public.users(uid) on delete cascade,
  event_mode text not null check (event_mode in ('all_filings', 'verified_results')),
  scope_type text not null check (scope_type in ('company', 'watchlist')),
  scrip_code text,
  company_name text,
  watchlist_id text,
  delay_minutes int not null default 0 check (delay_minutes in (0, 5)),
  channels jsonb not null default '{"inbox":true,"telegram":false,"webPush":false}'::jsonb,
  active boolean not null default true,
  subscribed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint filing_sub_scope_check check (
    (scope_type = 'company' and scrip_code ~ '^\d{6}$' and watchlist_id is null) or
    (scope_type = 'watchlist' and watchlist_id is not null and length(trim(watchlist_id)) > 0 and scrip_code is null)
  )
);

create index if not exists filing_subs_company_active_idx
  on public.filing_event_subscriptions (scrip_code, event_mode)
  where active = true and scope_type = 'company';

create index if not exists filing_subs_watchlist_active_idx
  on public.filing_event_subscriptions (watchlist_id, event_mode)
  where active = true and scope_type = 'watchlist';

create index if not exists filing_subs_uid_idx
  on public.filing_event_subscriptions (uid, active, subscribed_at desc);

-- ----------------------------------------------------------------------------
-- PART 3: Canonical Normalized Filing Events (durable unique dedupe key)
-- ----------------------------------------------------------------------------
create table if not exists public.filing_canonical_events (
  event_id text primary key,
  source_exchange text not null default 'BSE',
  event_name text not null check (event_name in ('bse.filing.published', 'bse.result.verified')),
  scrip_code text not null check (scrip_code ~ '^\d{6}$'),
  filing_id text not null,
  category text not null default 'OTHER',
  headline text not null default '',
  exchange_published_at timestamptz,
  exchange_published_at_raw text,
  exchange_published_at_source text not null default 'unknown',
  exchange_published_at_precision text not null default 'unknown',
  source_observed_at timestamptz,
  verified_at timestamptz not null default now(),
  ingested_at timestamptz,
  source_url text,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  constraint filing_canonical_unique_identity unique (source_exchange, event_name, scrip_code, filing_id)
);

create index if not exists filing_canonical_scrip_created_idx
  on public.filing_canonical_events (scrip_code, created_at desc);

create index if not exists filing_canonical_created_idx
  on public.filing_canonical_events (created_at);

-- ----------------------------------------------------------------------------
-- PART 4: Durable Delivery Outbox & Receipts (deduped per event/user/channel)
-- ----------------------------------------------------------------------------
create table if not exists public.filing_delivery_outbox (
  id text primary key,
  event_id text not null references public.filing_canonical_events(event_id) on delete cascade,
  uid text not null references public.users(uid) on delete cascade,
  channel text not null check (channel in ('inbox', 'telegram', 'web_push', 'mcp_webhook')),
  idempotency_key text not null unique,
  matched_subscription_ids text[] not null default '{}'::text[],
  status text not null check (status in ('matched', 'queued', 'provider_accepted', 'failed', 'unknown')),
  delay_minutes int not null default 0 check (delay_minutes in (0, 5)),
  due_at timestamptz not null default now(),
  is_late boolean not null default false,
  late_reason text,
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  expires_at timestamptz not null,
  queued_at timestamptz,
  provider_accepted_at timestamptz,
  provider_ref text,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint filing_outbox_recipient_channel_unique unique (event_id, uid, channel)
);

create index if not exists filing_outbox_due_idx
  on public.filing_delivery_outbox (status, due_at, next_attempt_at)
  where status in ('matched', 'queued');

create index if not exists filing_outbox_uid_created_idx
  on public.filing_delivery_outbox (uid, created_at desc);

create index if not exists filing_outbox_retention_idx
  on public.filing_delivery_outbox (created_at);

-- ----------------------------------------------------------------------------
-- PART 5: Durable Post-Commit Reconciliation Cursor (crash recovery)
-- ----------------------------------------------------------------------------
create table if not exists public.filing_event_reconcile_cursor (
  worker_name text primary key,
  last_fetched_at bigint not null default 0,
  last_filing_id text not null default '',
  updated_at timestamptz not null default now()
);

-- ----------------------------------------------------------------------------
-- PART 6: Short Retention Cleanup RPC (30 days events / 14 days terminal receipts)
-- ----------------------------------------------------------------------------
create or replace function public.prune_filing_push_history(
  p_receipt_retention_days int default 14,
  p_event_retention_days int default 30
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_receipts int := 0;
  v_events int := 0;
begin
  delete from public.filing_delivery_outbox
  where status in ('provider_accepted', 'failed', 'unknown')
    and created_at < now() - make_interval(days => greatest(1, least(coalesce(p_receipt_retention_days, 14), 90)));
  get diagnostics v_receipts = row_count;

  delete from public.filing_canonical_events e
  where e.created_at < now() - make_interval(days => greatest(7, least(coalesce(p_event_retention_days, 30), 90)))
    and not exists (
      select 1 from public.filing_delivery_outbox o where o.event_id = e.event_id
    );
  get diagnostics v_events = row_count;

  return jsonb_build_object('prunedReceipts', v_receipts, 'prunedEvents', v_events);
end;
$$;

-- ----------------------------------------------------------------------------
-- PART 7: Row Level Security (server service_role only)
-- ----------------------------------------------------------------------------
do $$
declare
  t text;
begin
  foreach t in array array[
    'filing_event_subscriptions',
    'filing_canonical_events',
    'filing_delivery_outbox',
    'filing_event_reconcile_cursor'
  ] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant all on public.%I to service_role', t);
  end loop;
end $$;

revoke all on function public.prune_filing_push_history(int, int) from public, anon, authenticated;
grant execute on function public.prune_filing_push_history(int, int) to service_role;

-- ============================================================================
-- ROLLBACK PLAN (manual operator execution only; never drop during normal deploy):
--   drop function if exists public.prune_filing_push_history(int, int);
--   drop function if exists public.backfill_announcements_exchange_published_at(int);
--   drop table if exists public.filing_event_reconcile_cursor;
--   drop table if exists public.filing_delivery_outbox;
--   drop table if exists public.filing_canonical_events;
--   drop table if exists public.filing_event_subscriptions;
--   drop index if exists public.announcements_scrip_published_id_idx;
--   alter table public.announcements drop column if exists exchange_published_at;
-- ============================================================================
