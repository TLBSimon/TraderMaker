// scripts/update-candles.js — zapisuje data/market-candles.json pre Rozhľadňu (M1 / H1 / D1).
// Bez externých balíčkov (Node fetch). Kľúč len z env: TWELVE_DATA_API_KEY.
// Každý symbol má 3 intervaly: 1min, 1h, 1day (500 sviečok), oneskorenie 15 min.
// Limity Twelve Data: 15 volaní na jeden beh (5 symbolov x 3 intervaly), odstup 8 s => max 7,5 kreditu / min, 15 kreditov / deň.
// Pri chybe jedného intervalu: zostane jeho predošlá hodnota s fallback:true (nikdy nevymyslená sviečka).
const fs = require('fs');
const path = require('path');

const KEY = process.env.TWELVE_DATA_API_KEY;
const OUT = path.join(__dirname, '..', 'data', 'market-candles.json');
const DELAY_MS = 15 * 60 * 1000;
const GAP_MS = 8000;
// BRENT: over v Twelve Data názov symbolu a či ho dovoľuje tvoj plán. Kým nie je overený, skončí ako fallback.
const SYMBOLS = ['BTC/USD', 'EUR/USD', 'BRENT', 'SPY', 'XAU/USD'];
const INTERVALS = ['1min', '1h', '1day'];

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchCandles(sym, interval) {
  const url = 'https://api.twelvedata.com/time_series?symbol=' + encodeURIComponent(sym) +
    '&interval=' + interval + '&outputsize=500&timezone=UTC&apikey=' + KEY;
  const res = await fetch(url);
  const j = await res.json();
  if (!res.ok || j.status === 'error' || !Array.isArray(j.values)) {
    throw new Error((j && j.message) || ('HTTP ' + res.status));
  }
  const limit = Date.now() - DELAY_MS;
  return j.values
    .map(v => ({ t: Date.parse(v.datetime.length > 10 ? v.datetime.replace(' ', 'T') + 'Z' : v.datetime + 'T00:00:00Z'), o: +v.open, h: +v.high, l: +v.low, c: +v.close }))
    .filter(c => Number.isFinite(c.t) && [c.o, c.h, c.l, c.c].every(Number.isFinite) && c.t <= limit)
    .sort((a, b) => a.t - b.t)
    .slice(-500);
}

(async () => {
  if (!KEY) { console.error('Chýba env TWELVE_DATA_API_KEY'); process.exit(1); }
  let old = {};
  try { old = JSON.parse(fs.readFileSync(OUT, 'utf8')).symbols || {}; } catch (e) {}
  const symbols = {};
  let anyFallback = false, first = true;
  for (const s of SYMBOLS) {
    symbols[s] = {};
    for (const iv of INTERVALS) {
      if (!first) await sleep(GAP_MS);
      first = false;
      try {
        const candles = await fetchCandles(s, iv);
        if (!candles.length) throw new Error('prázdna odpoveď');
        symbols[s][iv] = { fallback: false, candles };
        console.log(s + ' ' + iv + ': ' + candles.length + ' sviečok');
      } catch (e) {
        anyFallback = true;
        console.error(s + ' ' + iv + ': chyba (' + e.message + ') — fallback');
        const prev = old[s] && old[s][iv];
        symbols[s][iv] = { fallback: true, candles: (prev && prev.candles) || [] };
      }
    }
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ updated: new Date().toISOString(), fallback: anyFallback, delayMinutes: 15, intervals: INTERVALS, symbols }));
  console.log('market-candles.json zapísaný');
})();
