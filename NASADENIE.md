# TraderMaker — nasadenie krok za krokom

Jedno nahratie a hotovo. Poradie krokov je dôležité.

## 1. Env premenné vo Verceli (pred nahraním)
Vercel → projekt TraderMaker → Settings → Environment Variables → Production.
Nastav presne tieto štyri názvy (hodnoty nikdy do chatu ani do kódu):

- `SUPABASE_URL` — Supabase → Project Settings → API → Project URL
- `SUPABASE_SERVICE_ROLE_KEY` — Supabase → Project Settings → API → service_role (tajný!)
- `SESSION_SECRET` — dlhý náhodný reťazec, ktorý si vymyslíš (min. 32 znakov)
- `STRIPE_WEBHOOK_SECRET` — z kroku 3, môžeš doplniť až po ňom a redeployovať

Voliteľné: `SUPABASE_PUBLISHABLE_KEY` (anon/publishable kľúč) — nový kód ho
nepotrebuje, používa ho len starý endpoint `/api/config`. Ak chýba niektorá
z povinných premenných, funkcie vrátia zrozumiteľnú chybu
„Chýba env premenná …“, web nespadne.

## 2. Nahrať balík
Nahraj celý obsah zipu na Vercel (produkčné nasadenie). Potom skontroluj:
- domovská stránka sa načíta,
- Schodíky majú obrázky,
- `/emocie.html` bez prihlásenia presmeruje na registráciu,
- `/test-obrazky.html` presmeruje domov,
- prihlásenie a Denníček fungujú.

## 3. Stripe webhook
Stripe → Developers → Webhooks → Add endpoint:
- URL: `https://www.tradermaker.app/api/stripe-webhook`
- Udalosti: `checkout.session.completed`, `invoice.paid`,
  `customer.subscription.deleted`, `invoice.payment_failed`
- Signing secret z webhooku vlož vo Verceli ako `STRIPE_WEBHOOK_SECRET`
  a redeployuj.
- Payment link musí zbierať e-mail zhodný s registráciou na webe,
  inak sa prístup po platbe neodomkne automaticky.

## 4. SQL migrácia (až po overení kroku 2)
1. Zálohuj tabuľku `tm_records` (Supabase → Table Editor → export, alebo cez Muse).
2. Supabase → SQL Editor → spusti obsah súboru
   `supabase/migrations/20261230_lock_tm_records.sql`.
   Tým sa zruší anonymný prístup k dátam; web už chodí cez server.
3. Znova otestuj prihlásenie, Denníček a prémiové mapy.

## 5. Čerstvé dáta Počasia, Veštice a sviečok
Dáta v balíku sú z 11. 12. 2026 a stránky to poctivo ukazujú s varovaním.
Obnoví ich denný GitHub workflow (o 6:00) po pushi do GitHubu, alebo ho
spusti ručne: GitHub → repozitár TraderMaker → Actions → denný workflow →
Run workflow. Workflow potrebuje v GitHub Secrets kľúče
`TWELVE_DATA_API_KEY` a `GEMINI_API_KEY`.

## Poznámky
- Heslá sa na serveri ukladajú ako scrypt so soľou; existujúce účty sa
  prepíšu automaticky pri najbližšom prihlásení.
- Rolu Zamestnanec treba zatiaľ nastaviť ručne v Supabase (tabuľka
  `tm_records`, kolekcia `users`, pole `role`).
