-- TraderMaker: zrušiť anonymný prístup k tm_records.
-- APLIKOVAŤ AŽ PO nasadení balíka v2 na Vercel a nastavení env
-- SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY + SESSION_SECRET
-- + STRIPE_WEBHOOK_SECRET. Nový kód chodí do DB len cez /api/db
-- a /api/session so service role, anon kľúč už nepotrebuje.
-- Pred aplikáciou: záloha tabuľky tm_records.

drop policy if exists tm_select on public.tm_records;
drop policy if exists tm_insert on public.tm_records;
drop policy if exists tm_update on public.tm_records;
drop policy if exists tm_delete on public.tm_records;

-- RLS zostáva zapnuté; bez politík majú prístup len service_role
-- a postgres. anon a authenticated nevidia nič.
alter table public.tm_records enable row level security;
revoke all on public.tm_records from anon, authenticated;
