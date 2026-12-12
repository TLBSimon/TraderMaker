// scripts/update-candles.js — zapisuje data/market-candles.json pre Rozhľadňu (M1 / H1 / D1).
// Bez externých balíčkov (Node fetch). Kľúč len z env: TWELVE_DATA_API_KEY.
// Každý symbol má 3 intervaly: 1min, 1h, 1day (500 sviečok), oneskorenie 15 min.
// Limity Twelve Data: odstup 8 s medzi volaniami => max 7,5 kreditu / min; 15 volaní na beh (+ max 3 skúšobné pri Brente).
// Pri chybe jedného intervalu: zostane jeho predošlá hodnota s fallback:true (nikdy nevymyslená sviečka).
// BRENT: skript skúša symboly v poradí BRENT, BRENT/USD, BRN, UKOIL a použije prvý, ktorý vráti dáta.
// Použitý symbol sa zapíše do logu aj do JSON (symbols.BRENT.resolved). Ak neprejde žiadny, Brent ostane fallback:true.
const fs = require('fs');
const path = require('path');

const KEY = process.env.TWELVE_DATA_API_KEY;
const OUT = path.join(__dirname, '..', 'data', 'market-candles.json');
const DELAY_MS = 15 * 60 * 1000;
const GAP_MS = 8000;
// key = kľúč v JSON (podľa neho číta Rozhľadňa), tries = symboly pre Twelve Data v poradí skúšania
const SYMBOLS = [
  { key: 'BTC/USD', tries: ['BTC/USD'] },
  { key: 'EUR/USD', tries: ['EUR/USD'] },
  { key: 'BRENT', tries: ['BRENT', 'BRENT/USD', 'BRN', 'UKOIL'] },
  { key: 'SPY', tries: ['SPY'] },
  { key: 'XAU/USD', tries: ['XAU/USD'] }
];
const INTERVALS = ['1min', '1h', '1day'];

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastCall = 0;
async function gap() {               // 8 s odstup medzi KAŽDÝM volaním API
  const wait = lastCall + GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  lastCall = Date.now();
}

async function fetchCandles(sym, interval, retry = true) {
  await gap();
  const url = 'https://api.twelvedata.com/time_series?symbol=' + encodeURIComponent(sym) +
    '&interval=' + interval + '&outputsize=500&timezone=UTC&apikey=' + KEY;
  const res = await fetch(url);
  const j = await res.json();
  if (!res.ok || j.status === 'error' || !Array.isArray(j.values)) {
    const msg = (j && j.message) || ('HTTP ' + res.status);
    if (retry && /credits|rate limit|too many/i.test(msg)) { await sleep(61000); return fetchCandles(sym, interval, false); }
    throw new Error(String(msg).replace(KEY, '***'));
  }
  const limit = Date.now() - DELAY_MS;
  const candles = j.values
    .map(v => ({ t: Date.parse(v.datetime.length > 10 ? v.datetime.replace(' ', 'T') + 'Z' : v.datetime + 'T00:00:00Z'), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
    .filter(c => Number.isFinite(c.t) && [c.o, c.h, c.l, c.c].every(Number.isFinite) && c.t <= limit)
    .sort((a, b) => a.t - b.t)
    .slice(-500);
  if (!candles.length) throw new Error('prázdna odpoveď');
  return candles;
}

(async () => {
  if (!KEY) { console.error('Chýba env TWELVE_DATA_API_KEY'); process.exit(1); }
  let old = {};
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')).symbols || {}; } catch (e) {}
  const symbols = {};
  let anyFallback = false;
  for (const def of SYMBOLS) {
    const key = def.key, prev = old[key] || {};
    const out = symbols[key] = {};
    // posledný použitý symbol skúsime ako prvý, nech neplytváme volaniami
    const tries = prev.resolved && def.tries.includes(prev.resolved)
      ? [prev.resolved, ...def.tries.filter(t => t !== prev.resolved)] : def.tries.slice();
    let resolved = null;
    for (let k = 0; k < INTERVALS.length; k++) {
      const iv = INTERVALS[k];
      let candles = null, lastErr = 'bez pokusu';
      if (k === 0 || resolved) {
        for (const sym of (resolved ? [resolved] : tries)) {
          try { candles = await fetchCandles(sym, iv); resolved = sym; break; }
          catch (e) { lastErr = e.message; console.error(key + ' ' + iv + ' [' + sym + ']: ' + e.message); }
        }
      }
      if (candles) {
        out[iv] = { fallback: false, candles };
        console.log(key + ' ' + iv + ' [' + resolved + ']: ' + candles.length + ' sviečok');
      } else {
        anyFallback = true;
        console.error(key + ' ' + iv + ': fallback (' + lastErr + ')');
        const p = prev[iv];
        out[iv] = { fallback: true, candles: (p && p.candles) || [] };
      }
    }
    if (resolved) out.resolved = resolved;
    if (key === 'BRENT') {
      console.log(resolved ? '::notice::BRENT: použitý symbol ' + resolved : '::warning::BRENT: žiadny zo symbolov (' + def.tries.join(', ') + ') nevrátil dáta, Brent ostáva fallback:true');
    }
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), fallback: anyFallback, delayMinutes: 15, intervals: INTERVALS, symbols }));
  console.log('market-candles.json zapísaný');
})();
