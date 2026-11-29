-- STARGATE EDU sales workspace; each authenticated user owns exactly one snapshot.
begin;
create table if not exists public.stargate_sales_workspace (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 1 check (revision > 0),
  payload jsonb not null check (jsonb_typeof(payload) = 'object' and jsonb_typeof(payload->'events') = 'array' and jsonb_typeof(payload->'receipts') = 'array' and jsonb_typeof(payload->'goals') = 'object' and payload ?& array['events','receipts','goals'] and octet_length(payload::text) <= 5000000),
  updated_at timestamptz not null default now()
);
alter table public.stargate_sales_workspace enable row level security;
revoke all on public.stargate_sales_workspace from public, anon, authenticated;
grant select, insert, update on public.stargate_sales_workspace to authenticated;
create policy stargate_sales_select on public.stargate_sales_workspace for select to authenticated using ((select auth.uid()) = user_id and coalesce((select auth.jwt())->>'is_anonymous','false') = 'false');
create policy stargate_sales_insert on public.stargate_sales_workspace for insert to authenticated with check ((select auth.uid()) = user_id and coalesce((select auth.jwt())->>'is_anonymous','false') = 'false');
create policy stargate_sales_update on public.stargate_sales_workspace for update to authenticated using ((select auth.uid()) = user_id and coalesce((select auth.jwt())->>'is_anonymous','false') = 'false') with check ((select auth.uid()) = user_id and coalesce((select auth.jwt())->>'is_anonymous','false') = 'false');
commit;
