#!/usr/bin/env node
'use strict';

/* ============================================================================
 * TraderMaker – scripts/update-market.js  (KROK 2: stav trhu z Twelve Data)
 *
 * - Bez externých balíčkov, len Node 18+ (globálny fetch). npm ci netreba.
 * - Kľúč len z env TWELVE_DATA_API_KEY. Nikdy sa nevypisuje ani nezapisuje.
 * - Výstup: data/market-state.json (bez surových cien a sviečok, len odvodené čísla).
 * - Stav trhu je čisto deterministický výpočet, bez AI.
 * - KROK 3: po stave trhu napíše Vešticu cez Gemini (env GEMINI_API_KEY, GEMINI_MODEL)
 *   do vestica-data.json (root), blok "denna". Fixný prompt je konštanta v kóde.
 *   EN je preklad toho istého SK textu. Zakázané slová a čísla v texte kontroluje kód.
 *   Ak zlyhá, vestica-data.json sa nezmení (fallback na včerajšok pridá KROK 4).
 * - KROK 4: FALLBACK NA VČERAJŠOK. Ak sa dnes nepodarí obnoviť market-state.json (Twelve Data)
 *   alebo vestica-data.json (Gemini), skript ponechá posledné platné dáta, pridá do súboru
 *   fallback:true, poznamka, poznamka_en a fallbackDatum (dnešný dátum) a nikdy nezapíše prázdny
 *   súbor ani nespadne. Fallback sa rieši po súboroch: ak Twelve Data prešlo a zlyhal len Gemini,
 *   market-state.json ostáva čerstvý a fallback dostane len vestica-data.json.
 *   Pri ďalšom úspešnom behu sa príznaky fallbacku samy zmažú.
 *
 * ZDROJ DÁT
 *   Symboly: BTC/USD, EUR/USD, XAU/USD, SPY, QQQ
 *   Sviečky: 1h, 500 kusov, 1 volanie time_series na symbol (1 kredit).
 *   Povinné oneskorenie: sviečka sa použije až keď jej close čas
 *   (open + 1 hodina) je starší ako now - 15 minút.
 *   Volania idú za sebou s odstupom 8 s (free plán: 8 kreditov / min, 800 / deň).
 *
 * a) VOLATILITA 0 až 100  (VZOREC)
 *    Pre každú sviečku i:  TR_i  = max( high-low, |high - close_(i-1)|, |low - close_(i-1)| )
 *                          TR%_i = TR_i / close_i * 100
 *    ATR24% = priemer TR% z posledných 24 sviečok (24 sviečok po 1 h = 24 h;
 *             pri SPY a QQQ je to posledných 24 obchodovaných hodín, nie kalendárnych).
 *    Skóre symbolu = PERCENTIL (0 až 100) posledného ATR24% medzi všetkými
 *             kĺzavými 24-sviečkovými ATR24% z tých istých ~500 sviečok.
 *             Percentil kvôli tomu, že BTC a EUR/USD majú úplne inú bežnú
 *             hybnosť; každý symbol sa meria voči vlastnej nedávnej histórii.
 *    Volatilita trhu = priemer skóre použitých symbolov, zaokrúhlený.
 *    Mapovanie: 0-25 KĽUD/CALM, 26-50 OBLAK/CLOUD, 51-75 DÁŽĎ/RAIN, 76-100 BÚRKA/STORM
 *
 * b) POMER NÁKUPNÝ / PREDAJNÝ TLAK  (VZOREC)
 *    Pre každý symbol: skóre = (RSI14 > 50 ? +1 : RSI14 < 50 ? -1 : 0)
 *                            + (close > SMA20 ? +1 : close < SMA20 ? -1 : 0)
 *    skóre > 0 = prevláda nákupný tlak, skóre < 0 = prevláda predajný tlak,
 *    skóre = 0 (RSI a SMA si odporujú) = bez jasného tlaku (do pomeru sa nepočíta).
 *    buyPercent  = nákupné / (nákupné + predajné) * 100, zaokrúhlené
 *    sellPercent = 100 - buyPercent
 *    Ak nemá jasný tlak ani jeden symbol: 50/50 a príznak bezJasnehoTlaku = true.
 *    RSI14 = Wilderovo vyhladzovanie na všetkých stiahnutých close. SMA20 = posledných 20 close.
 *    Pomer sa vždy zapisuje aj s rozpisom po symboloch.
 *
 * c) EMÓCIA (pravidlá v tomto poradí, prvé platné vyhráva)
 *    1. vysoká volatilita (51-100) a predaj > nákup        = STRACH / FEAR
 *    2. nízka volatilita (0-25) a nákup >= 80 %            = CHAMTIVOSŤ / GREED
 *    3. nízka volatilita (0-25) a nákup >= predaj          = KĽUD / CALM
 *    4. stredná volatilita (26-50) a nákup 40-60 %         = NEISTOTA / UNCERTAINTY
 *    5. všetko ostatné                                     = NEISTOTA / UNCERTAINTY
 *
 * POISTKY
 *    - Symbol sa použije len ak má aspoň 100 sviečok po oneskorení a posledná
 *      sviečka nie je staršia ako 5 dní.
 *    - Treba aspoň 3 použité symboly z 5, inak sa nič nezapíše (pridá KROK 4).
 *    - Súbor sa nikdy nezapíše prázdny ani napoly (zápis cez dočasný súbor).
 * ========================================================================== */

const fs = require('fs');
const path = require('path');

// ---- Konštanty --------------------------------------------------------------
const SYMBOLS = ['BTC/USD', 'EUR/USD', 'XAU/USD', 'SPY', 'QQQ'];
const INTERVAL = '1h';
const INTERVAL_MS = 60 * 60 * 1000;
const OUTPUTSIZE = 500;
const DELAY_MINUTES = 15;          // povinné oneskorenie
const ATR_WINDOW = 24;             // sviečok
const RSI_PERIOD = 14;
const SMA_PERIOD = 20;
const MIN_CANDLES = 100;
const MIN_SYMBOLS = 3;
const MAX_AGE_DAYS = 5;
const PACE_MS = 8000;              // odstup medzi volaniami (limit 8 / min)
const RETRY_WAIT_MS = 61000;       // pri 429 počkať minútu a skúsiť raz znova
const TZ = 'Europe/Bratislava';
const OUT_FILE = path.join(__dirname, '..', 'data', 'market-state.json');
const VESTICA_FILE = path.join(__dirname, '..', 'vestica-data.json');
const ANALYST_PAGE = path.join(__dirname, '..', 'vestica.html');
const TAGS_FILE = path.join(__dirname, '..', 'data', 'ai-znacky.json');
const ALARMS_FILE = path.join(__dirname, '..', 'data', 'lesenie-budiky.json');

// ---- Pomocné ----------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function redact(text, key) {
  let s = String(text == null ? '' : text);
  if (key) s = s.split(key).join('***');
  return s;
}

function bratislavaDate(d) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

// ---- Twelve Data ------------------------------------------------------------
async function fetchSeries(symbol, key) {
  const url = new URL('https://api.twelvedata.com/time_series');
  url.searchParams.set('symbol', symbol);
  url.searchParams.set('interval', INTERVAL);
  url.searchParams.set('outputsize', String(OUTPUTSIZE));
  url.searchParams.set('timezone', 'UTC');
  url.searchParams.set('order', 'asc');
  url.searchParams.set('apikey', key);

  for (let attempt = 0; attempt < 2; attempt++) {
    let res, body;
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(20000) });
      body = await res.json();
    } catch (e) {
      throw new Error(symbol + ': sieť alebo JSON (' + redact(e && e.message, key) + ')');
    }
    if (body && body.status === 'error') {
      if (Number(body.code) === 429 && attempt === 0) { await sleep(RETRY_WAIT_MS); continue; }
      throw new Error(symbol + ': Twelve Data ' + body.code + ': ' + redact(body.message, key));
    }
    if (!res.ok || !body || !Array.isArray(body.values)) {
      throw new Error(symbol + ': neočakávaná odpoveď (HTTP ' + res.status + ')');
    }
    return parseCandles(body.values);
  }
  throw new Error(symbol + ': limit požiadaviek, ani po opakovaní');
}

function parseCandles(values) {
  const out = [];
  for (const v of values) {
    const t = Date.parse(String(v.datetime).replace(' ', 'T') + 'Z');   // timezone=UTC
    const o = Number(v.open), h = Number(v.high), l = Number(v.low), c = Number(v.close);
    if ([t, o, h, l, c].every(Number.isFinite) && h >= l && c > 0) out.push({ t, o, h, l, c });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

// Povinné oneskorenie: close čas = open + 1 h musí byť starší ako now - 15 min.
function applyDelay(candles, nowMs) {
  const limit = nowMs - DELAY_MINUTES * 60 * 1000;
  return candles.filter((k) => k.t + INTERVAL_MS <= limit);
}

// ---- Výpočty ----------------------------------------------------------------
function rsiWilder(closes, period) {
  if (closes.length <= period) return null;
  let gain = 0, loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d; else loss -= d;
  }
  let avgGain = gain / period, avgLoss = loss / period;
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    avgGain = (avgGain * (period - 1) + (d > 0 ? d : 0)) / period;
    avgLoss = (avgLoss * (period - 1) + (d < 0 ? -d : 0)) / period;
  }
  if (avgLoss === 0) return avgGain === 0 ? 50 : 100;
  return 100 - 100 / (1 + avgGain / avgLoss);
}

function smaLast(closes, period) {
  if (closes.length < period) return null;
  let s = 0;
  for (let i = closes.length - period; i < closes.length; i++) s += closes[i];
  return s / period;
}

// Percentil posledného 24-sviečkového ATR% medzi všetkými kĺzavými oknami.
function volatilityScore(candles) {
  const trPct = [];
  for (let i = 1; i < candles.length; i++) {
    const k = candles[i], pc = candles[i - 1].c;
    const tr = Math.max(k.h - k.l, Math.abs(k.h - pc), Math.abs(k.l - pc));
    trPct.push((tr / k.c) * 100);
  }
  if (trPct.length < ATR_WINDOW + 10) return null;
  const windows = [];
  let sum = 0;
  for (let i = 0; i < trPct.length; i++) {
    sum += trPct[i];
    if (i >= ATR_WINDOW) sum -= trPct[i - ATR_WINDOW];
    if (i >= ATR_WINDOW - 1) windows.push(sum / ATR_WINDOW);
  }
  const latest = windows[windows.length - 1];
  const notAbove = windows.filter((w) => w <= latest).length;
  return Math.round((notAbove / windows.length) * 100);
}

function volatilityState(level) {
  if (level <= 25) return { stav: 'KĽUD', stav_en: 'CALM', pasmo: 'nizka' };
  if (level <= 50) return { stav: 'OBLAK', stav_en: 'CLOUD', pasmo: 'stredna' };
  if (level <= 75) return { stav: 'DÁŽĎ', stav_en: 'RAIN', pasmo: 'vysoka' };
  return { stav: 'BÚRKA', stav_en: 'STORM', pasmo: 'vysoka' };
}

function pressureOf(rsi, close, sma) {
  const a = rsi > 50 ? 1 : rsi < 50 ? -1 : 0;
  const b = close > sma ? 1 : close < sma ? -1 : 0;
  const s = a + b;
  if (s > 0) return { tlak: 'nákupný', tlak_en: 'buying', znak: 1 };
  if (s < 0) return { tlak: 'predajný', tlak_en: 'selling', znak: -1 };
  return { tlak: 'bez jasného tlaku', tlak_en: 'no clear pressure', znak: 0 };
}

function analyseSymbol(symbol, rawCandles, nowMs) {
  const candles = applyDelay(rawCandles, nowMs);
  if (candles.length < MIN_CANDLES) throw new Error(symbol + ': málo sviečok po oneskorení (' + candles.length + ')');
  const last = candles[candles.length - 1];
  const closeTime = last.t + INTERVAL_MS;
  if (nowMs - closeTime > MAX_AGE_DAYS * 24 * 3600 * 1000) throw new Error(symbol + ': posledná sviečka je staršia ako ' + MAX_AGE_DAYS + ' dní');
  const closes = candles.map((k) => k.c);
  const rsi = rsiWilder(closes, RSI_PERIOD);
  const sma = smaLast(closes, SMA_PERIOD);
  const vol = volatilityScore(candles);
  if (rsi === null || sma === null || vol === null) throw new Error(symbol + ': nedá sa vypočítať indikátor');
  const p = pressureOf(rsi, last.c, sma);
  return {
    symbol,
    volatilita: vol,
    rsi14: Math.round(rsi * 10) / 10,
    nadSMA20: last.c > sma,
    tlak: p.tlak,
    tlak_en: p.tlak_en,
    poslednaSviecka: new Date(closeTime).toISOString(),
    _znak: p.znak,
  };
}

function decideEmotion(level, pasmo, buy, sell) {
  if (pasmo === 'vysoka' && sell > buy)
    return { n: 1, sk: 'STRACH', en: 'FEAR', pravidlo_sk: 'vysoká volatilita a prevláda predajný tlak', pravidlo_en: 'high volatility and selling pressure prevails' };
  if (pasmo === 'nizka' && buy >= 80)
    return { n: 2, sk: 'CHAMTIVOSŤ', en: 'GREED', pravidlo_sk: 'nízka volatilita a silný nákupný tlak', pravidlo_en: 'low volatility and strong buying pressure' };
  if (pasmo === 'nizka' && buy >= sell)
    return { n: 3, sk: 'KĽUD', en: 'CALM', pravidlo_sk: 'nízka volatilita a nákupný tlak aspoň vyrovnaný', pravidlo_en: 'low volatility and buying pressure at least even' };
  if (pasmo === 'stredna' && buy >= 40 && buy <= 60)
    return { n: 4, sk: 'NEISTOTA', en: 'UNCERTAINTY', pravidlo_sk: 'stredná volatilita a vyrovnaný pomer', pravidlo_en: 'medium volatility and a balanced ratio' };
  return { n: 5, sk: 'NEISTOTA', en: 'UNCERTAINTY', pravidlo_sk: 'žiadne z jasných pravidiel nesedí', pravidlo_en: 'none of the clear rules fits' };
}

function buildMarketState(analysed, failed, nowMs) {
  const volLevel = Math.round(analysed.reduce((s, a) => s + a.volatilita, 0) / analysed.length);
  const vs = volatilityState(volLevel);
  const buyN = analysed.filter((a) => a._znak > 0).length;
  const sellN = analysed.filter((a) => a._znak < 0).length;
  const decided = buyN + sellN;
  const noPressure = decided === 0;
  const buyPercent = noPressure ? 50 : Math.round((buyN / decided) * 100);
  const sellPercent = 100 - buyPercent;
  const em = decideEmotion(volLevel, vs.pasmo, buyPercent, sellPercent);

  return {
    datum: bratislavaDate(new Date(nowMs)),
    aktualizovane: new Date(nowMs).toISOString(),
    zdroj: 'Twelve Data',
    oneskorenieMinut: DELAY_MINUTES,
    verejne: process.env.MARKET_STATE_PUBLIC === 'true',
    volatilita: { uroven: volLevel, stav: vs.stav, stav_en: vs.stav_en },
    sellBuy: {
      buyPercent,
      sellPercent,
      bezJasnehoTlaku: noPressure,
      pouziteSymboly: analysed.length,
      rozpisPoSymboloch: analysed.map((a) => ({
        symbol: a.symbol,
        tlak: a.tlak,
        tlak_en: a.tlak_en,
        rsi14: a.rsi14,
        nadSMA20: a.nadSMA20,
        volatilita: a.volatilita,
        poslednaSviecka: a.poslednaSviecka,
      })),
      nepouziteSymboly: failed.map((f) => f.symbol),
    },
    emocia: {
      sk: em.sk,
      en: em.en,
      dovod:
        'Volatilita ' + volLevel + ' (' + vs.stav + '), nákupný tlak ' + buyPercent + ' % / predajný ' + sellPercent +
        ' %. Pravidlo ' + em.n + ': ' + em.pravidlo_sk + '.',
      dovod_en:
        'Volatility ' + volLevel + ' (' + vs.stav_en + '), buying pressure ' + buyPercent + '% / selling ' + sellPercent +
        '%. Rule ' + em.n + ': ' + em.pravidlo_en + '.',
    },
    fallback: false,
  };
}

// ---- Zápis ------------------------------------------------------------------
function writeJsonAtomic(file, obj) {
  const text = JSON.stringify(obj, null, 2) + '\n';
  if (!text || text.length < 50) throw new Error('Odmietam zapísať prázdny súbor.');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text, 'utf8');
  fs.renameSync(tmp, file);
}

// ---- KROK 3: Veštica cez Gemini ---------------------------------------------
const DEFAULT_GEMINI_MODEL = 'gemini-3.6-flash';   // prepíše env GEMINI_MODEL, nikdy sa nemení sám

// FIXNÝ PROMPT. Je to konštanta v kóde, AI ho nemení. Dopĺňajú sa len 5 hodnôt z market-state.json.
const VESTICA_PROMPT =
  'Napíš 1 krátku metaforu / učenie na dnešný deň pre TraderMaker. ' +
  'Vstup: stav trhu je {stav}, volatilita {uroven}, pomer sell/buy {sell}/{buy}, emócia {emocia}. ' +
  'Len pocit, ako v Záhrade a Počasí. Nie predpoveď, nie signál, nie BUY/SELL, nie cena, nie dátum kedy kúpiť. ' +
  'Max 3 vety. Tón: kľudný, bez flexu. ' +
  'Na konci vždy veta: Toto nie je odporúčanie, len metafora na učenie.';

// Preklad toho istého SK textu (EN nie je nová veštba).
const PREKLAD_PROMPT =
  'Translate the following Slovak text into English. Keep the meaning, the calm tone and the number of sentences. ' +
  'Do not add or remove anything. Output only the translation, without quotes or comments.\n\n{text}';

// Záverečná veta sa nikdy nenecháva na AI: odstráni sa z textu modelu a pridá sa presne takto.
const CLOSING_SK = 'Toto nie je odporúčanie, len metafora na učenie.';
const CLOSING_EN = 'This is not a recommendation, just a metaphor for learning.';

// KROK 4: text fallbacku (SK presne podľa zadania, EN je preklad tej istej vety)
const FALLBACK_NOTE_SK = 'Dnes sa neaktualizovalo, použité včerajšie dáta.';
const FALLBACK_NOTE_EN = 'Not updated today, yesterday\'s data is used.';

const MAX_BODY_SENTENCES = 3;
const MAX_BODY_CHARS = 450;
const GEMINI_PACE_MS = 6000;
const GEMINI_RETRY_WAIT_MS = 15000;

class GeminiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function fillPrompt(state) {
  return VESTICA_PROMPT
    .replace('{stav}', state.volatilita.stav)
    .replace('{uroven}', String(state.volatilita.uroven))
    .replace('{sell}', String(state.sellBuy.sellPercent))
    .replace('{buy}', String(state.sellBuy.buyPercent))
    .replace('{emocia}', state.emocia.sk);
}

async function callGemini(prompt, key, model, opts) {
  const o = opts || {};
  const retryWait = o.retryWaitMs === undefined ? GEMINI_RETRY_WAIT_MS : o.retryWaitMs;
  const name = String(model).replace(/^models\//, '');
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(name) + ':generateContent';
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.8, maxOutputTokens: 4096 },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    let res, data;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30000),
      });
      data = await res.json().catch(() => null);
    } catch (e) {
      throw new GeminiError('Gemini: sieť (' + redact(e && e.message, key) + ')', 0);
    }
    if ((res.status === 429 || res.status >= 500) && attempt === 0) { await sleep(retryWait); continue; }
    if (!res.ok) {
      const msg = data && data.error && data.error.message ? ': ' + redact(data.error.message, key) : '';
      throw new GeminiError('Gemini HTTP ' + res.status + msg, res.status);
    }
    if (data && data.promptFeedback && data.promptFeedback.blockReason) {
      throw new GeminiError('Gemini zablokoval prompt (' + data.promptFeedback.blockReason + ')', 0);
    }
    const cand = data && data.candidates && data.candidates[0];
    const parts = (cand && cand.content && cand.content.parts) || [];
    // Berie sa len POSLEDNÁ nemyšlienková časť odpovede. Zlepovanie všetkých častí pustilo do textu aj
    // pracovné poznámky modelu (napr. "Finalizing the Text (Slovak): ...").
    const textParts = parts.filter((p) => p && !p.thought && typeof p.text === 'string' && p.text.trim());
    const text = textParts.length ? textParts[textParts.length - 1].text.trim() : '';
    if (!text) throw new GeminiError('Gemini: prázdna odpoveď (finishReason ' + (cand && cand.finishReason) + ')', 0);
    return text;
  }
  throw new GeminiError('Gemini: limit požiadaviek, ani po opakovaní', 429);
}

// Pomocné úpravy textu z modelu
function cleanModelText(t) {
  const raw = String(t == null ? '' : t);
  // Model may concatenate a work note and a final answer. Keep only the final segment.
  const parts = raw.split(/(?:^|\n)\s*(?:Finalizing\s+the\s+Text\s*\(\s*(?:Slovak|English)\s*\)|izing\s+the\s+Text\s*\(\s*(?:Slovak|English)\s*\)|(?:Slovak|English|Translation)\s*:)/i);
  const last = parts.length > 1 ? parts[parts.length - 1] : raw;
  return String(last)
    .replace(/[*_`#>]/g, '')
    .replace(/["„“”«»]/g, '')
    .replace(/^['\s]+|['\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}
function stripClosingSk(t) {
  return t.replace(/Toto nie je odporúčanie[^.!?]*[.!?]?/gi, '').replace(/\s+/g, ' ').trim();
}
function splitSentences(t) {
  return t.split(/(?<=[.!?…])\s+/).map((x) => x.trim()).filter(Boolean);
}

// Kontrola textu v kóde (nie hádanie AI). Vráti dôvod zamietnutia alebo null.
const FORBIDDEN_STEMS_SK = ['buy', 'sell', 'kúp', 'kup', 'nakúp', 'nakup', 'predaj', 'predať', 'predat', 'predáv', 'odporúč', 'odporuc', 'signál', 'signal'];
const FORBIDDEN_EN = /\b(buy|buying|sell|selling|long|short|purchase|signal|signals|recommend\w*|advice)\b/i;
function validateBody(body, lang) {
  if (!body) return 'prázdny text';
  if (/[0-9$€£¥%]/.test(body)) return 'obsahuje číslo alebo menu';
  if (body.length > MAX_BODY_CHARS) return 'príliš dlhý';
  const n = splitSentences(body).length;
  if (n < 1 || n > MAX_BODY_SENTENCES) return 'počet viet ' + n;
  // Pracovné poznámky modelu, popisky a zátvorky nepatria do textu (napr. "Finalizing the Text (Slovak):").
  if (/[:()\[\]{}<>\n\r]/.test(body)) return 'obsahuje dvojbodku, zátvorku alebo nový riadok (popisok / poznámka modelu)';
  if (/\b(the|slovak|english|translation|translate|finaliz\w*|draft|version|output|sentences?)\b/i.test(body) && lang === 'sk') return 'obsahuje anglické pracovné slovo';
  if (/\b(slovak|english|translation|translate|finaliz\w*|draft|version|output)\b/i.test(body) && lang === 'en') return 'contains a working note word';
  const low = body.toLowerCase();
  if (lang === 'sk') {
    const hit = FORBIDDEN_STEMS_SK.find((w) => low.includes(w));
    if (hit) return 'zakázané slovo (' + hit + ')';
    if (/\b(long|short)\b/i.test(body)) return 'zakázané slovo (long/short)';
  } else {
    const m = body.match(FORBIDDEN_EN);
    if (m) return 'forbidden word (' + m[0] + ')';
  }
  return null;
}

async function generateVestica(state, key, model, opts) {
  const o = opts || {};
  const pace = o.paceMs === undefined ? GEMINI_PACE_MS : o.paceMs;
  const callOpts = { retryWaitMs: o.retryWaitMs };

  let bodySk = null, lastWhy = '';
  for (let attempt = 0; attempt < 2 && !bodySk; attempt++) {
    const raw = await callGemini(fillPrompt(state), key, model, callOpts);
    const cand = cleanModelText(stripClosingSk(cleanModelText(raw)));
    const why = validateBody(cand, 'sk');
    if (!why) bodySk = cand; else { lastWhy = why; console.log('::warning::Veštica SK zamietnutá kódom (' + why + '), pokus ' + (attempt + 1) + ' z 2.'); }
    if (!bodySk && pace > 0) await sleep(pace);
  }
  if (!bodySk) throw new Error('Gemini nevrátil text, ktorý prešiel kontrolou (' + lastWhy + ').');

  if (pace > 0) await sleep(pace);
  let bodyEn = null;
  for (let attempt = 0; attempt < 2 && !bodyEn; attempt++) {
    const raw = await callGemini(PREKLAD_PROMPT.replace('{text}', bodySk), key, model, callOpts);
    const cand = cleanModelText(raw);
    let why = validateBody(cand, 'en');
    if (!why && splitSentences(cand).length !== splitSentences(bodySk).length) why = 'iný počet viet ako v SK';
    if (!why) bodyEn = cand; else { lastWhy = why; console.log('::warning::Veštica EN zamietnutá kódom (' + why + '), pokus ' + (attempt + 1) + ' z 2.'); }
    if (!bodyEn && pace > 0) await sleep(pace);
  }
  if (!bodyEn) throw new Error('Preklad nepresiel kontrolou (' + lastWhy + ').');

  return {
    datum: state.datum,
    text: { sk: bodySk + ' ' + CLOSING_SK, en: bodyEn + ' ' + CLOSING_EN },
    metafora: { sk: bodySk, en: bodyEn },
    pocit: { sk: state.emocia.sk, en: state.emocia.en },
    marketStateRef: state.datum,
  };
}

function writeCompanionData(state, generatedTags, nowMs) {
  const meta = { datum: state.datum, aktualizovane: state.aktualizovane, fallback: state.fallback === true, verejne: state.verejne === true };
  const symbols = SYMBOLS;
  const rows = new Map((generatedTags && generatedTags.znacky || []).map((x) => [x.symbol, x]));
  const tags = Object.assign({}, meta, { fallback: !!(generatedTags && generatedTags.fallback), znacky: symbols.map((symbol) => {
    const x = rows.get(symbol);
    if (!x) return { symbol, volatilitaStav: { sk: '', en: '' }, pocit: { sk: '', en: '' }, zdroje: { sk: '', en: '' }, text: { sk: '', en: '' }, metafora: { sk: '', en: '' } };
    return { symbol, volatilitaStav: x.volatilitaStav, pocit: x.pocit, zdroje: x.zdroje, text: x.text, metafora: x.metafora };
  }) });
  const alarms = Object.assign({}, meta, {
    volatilita: { uroven: state.volatilita.uroven, stav: { sk: state.volatilita.stav, en: state.volatilita.stav_en } },
    tlak: { buyPercent: state.sellBuy.buyPercent, sellPercent: state.sellBuy.sellPercent }
  });
  writeJsonAtomic(TAGS_FILE, tags); writeJsonAtomic(ALARMS_FILE, alarms);
  return { tags, alarms };
}

const AI_TAGS_PROMPT = (state) => {
  const rows = state.sellBuy.rozpisPoSymboloch.map((x) => ({ symbol: x.symbol, volatilityScore: x.volatilita }));
  return 'Return JSON only with a top-level znacky array, exactly five objects for BTC/USD, EUR/USD, XAU/USD, SPY, QQQ. Each object has only symbol, text:{sk,en}, metafora:{sk,en}. Create a short, neutral educational metaphor in Slovak and English for each symbol using only this input: ' + JSON.stringify(rows) + '. Do not invent observations for a missing symbol. Do not include numbers, prices, calls to action, trading advice, entry or exit language. No headings or prose outside the JSON.';
};

async function generateAiTags(state, key, model, opts) {
  const seen = new Set((state.sellBuy.rozpisPoSymboloch || []).map((x) => x.symbol));
  if (SYMBOLS.some((x) => !seen.has(x))) throw new Error('Nie je čerstvý vstup pre všetkých päť symbolov; značky ostávajú fallback.');
  const callOpts = { retryWaitMs: opts && opts.retryWaitMs };
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const raw = String(await callGemini(AI_TAGS_PROMPT(state), key, model, callOpts));
      const noFences = raw.replace(/```(?:json)?/gi, '').trim();
      const matches = [...noFences.matchAll(/\{\s*"znacky"\s*:/g)];
      if (!matches.length) throw new Error('odpoveď neobsahuje JSON značiek');
      const parsed = JSON.parse(noFences.slice(matches[matches.length - 1].index));
      if (!parsed || !Array.isArray(parsed.znacky) || parsed.znacky.length !== SYMBOLS.length) throw new Error('nesprávny počet značiek');
      const sourceBySymbol = new Map(state.sellBuy.rozpisPoSymboloch.map((x) => [x.symbol, x]));
      const expected = new Set(SYMBOLS);
      const znacky = parsed.znacky.map((x) => {
        if (!expected.delete(x.symbol)) throw new Error('symbol chýba alebo sa opakuje');
        for (const field of ['text','metafora']) if (!x[field] || typeof x[field].sk !== 'string' || typeof x[field].en !== 'string' || !x[field].sk.trim() || !x[field].en.trim()) throw new Error('chýba ' + field + ' pre ' + x.symbol);
        const prose = ['text','metafora'].flatMap((f) => [x[f].sk,x[f].en]).join(' ');
        if (/[0-9$€£¥%]|[:()\[\]{}]/.test(prose) || /\b(buy|buying|sell|selling|long|short|signal|recommend\w*|advice|slovak|translation|finalizing)\b/i.test(prose) || /\b(kúp|kup|predaj|odporúč|signál|vstup|výstup|cenový cieľ)\w*/i.test(prose)) throw new Error('značka obsahuje nepovolený text');
        const level = sourceBySymbol.get(x.symbol).volatilita;
        const state = level <= 25 ? ['KĽUD','CALM'] : level <= 50 ? ['OBLAK','CLOUD'] : level <= 75 ? ['DÁŽĎ','RAIN'] : ['BÚRKA','STORM'];
        return { symbol: x.symbol, volatilitaStav: { sk: state[0], en: state[1] }, pocit: { sk: '', en: '' }, zdroje: { sk: 'Zdroj: Twelve Data; vzdelávací text vytvorila AI.', en: 'Source: Twelve Data; educational text generated by AI.' }, text: x.text, metafora: x.metafora };
      });
      if (expected.size) throw new Error('chýbajú symboly');
      // Market mood is the same deterministic mood for every symbol.
      znacky.forEach((x) => { x.pocit = { sk: state.emocia.sk, en: state.emocia.en }; });
      return { znacky, fallback: false };
    } catch (e) { lastError = e; console.log('::warning::AI značky zamietnuté (' + e.message + '), pokus ' + (attempt + 1) + ' z 2.'); }
  }
  throw new Error('AI značky sa nepodarilo vygenerovať: ' + (lastError && lastError.message));
}

// Číta karty analytikov z vložených dát v vestica.html (<script id="vesData">).
// Karty sú zdroj pravdy pre pole "karty" - workflow ich len preberá, neprepisuje ich AI.
// Ak sa vestica.html nedá prečítať, vezme karty z existujúceho vestica-data.json, inak [].
function loadAnalystCards(pagePath, nowMs) {
  try {
    const html = fs.readFileSync(pagePath, 'utf8');
    const m = html.match(/<script[^>]*id=["']vesData["'][^>]*>([\s\S]*?)<\/script>/);
    if (m) {
      const data = JSON.parse(m[1]);
      if (data && Array.isArray(data.karty) && data.karty.length) return data.karty;
    }
  } catch (_) {}
  try {
    const existing = JSON.parse(fs.readFileSync(VESTICA_FILE, 'utf8'));
    if (existing && Array.isArray(existing.karty) && existing.karty.length) return existing.karty;
  } catch (_) {}
  return [];
}

// Zapíše blok "denna" do vestica-data.json. Všetko ostatné (cards[], updated, ...) ostáva bajt po bajte.
function writeVestica(file, denna, model, nowMs) {
  let existing = {};
  try { existing = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) {}
  const archive = Array.isArray(existing.cards) ? existing.cards : [];
  const karty = loadAnalystCards(ANALYST_PAGE, nowMs);
  const out = {
    updatedAt: new Date(nowMs).toISOString(), datum: denna.datum, zdroj: 'Gemini + Twelve Data',
    model: String(model).replace(/^models\//, ''), fallback: false, kartyDatum: denna.datum, denna,
    karty, cards: archive, maxFreshDays: 2, staleDays: 3, updated: denna.datum
  };
  writeJsonAtomic(file, out);
  return out;
}

function geminiHint(e, model) {
  const st = e && e.status;
  if (st === 404) return ' Model "' + model + '" nie je dostupný (404). Napíš mi to, iný model natvrdo nedávam.';
  if (st === 403) return ' Kľúč nemá prístup k modelu "' + model + '" (403). Skontroluj kľúč v AI Studiu.';
  if (st === 429) return ' Free tier pre model "' + model + '" je vyčerpaný alebo nedostupný (429). Napíš mi to, iný model natvrdo nedávam.';
  if (st === 400) return ' Požiadavka bola zamietnutá (400). Skontroluj názov modelu "' + model + '" a kľúč.';
  return '';
}

// ---- KROK 4: fallback na včerajšok ------------------------------------------
// Vloží príznaky fallbacku do objektu. Ak tam už sú, zostanú na svojom mieste (menší diff v Gite),
// inak sa vložia na začiatok. Ostatné kľúče ostávajú nedotknuté.
function withFallbackFlags(existing, flags) {
  const NEW = ['fallback', 'poznamka', 'poznamka_en', 'fallbackDatum'];
  const out = {};
  let placed = false;
  for (const k of Object.keys(existing)) {
    if (NEW.indexOf(k) !== -1) { if (!placed) { Object.assign(out, flags); placed = true; } continue; }
    out[k] = existing[k];
  }
  return placed ? out : Object.assign({}, flags, out);
}

// Ponechá posledné platné dáta a označí ich ako fallback. Nikdy nevyhodí chybu, nikdy nevytvorí prázdny súbor.
function applyFallback(file, label, nowMs) {
  try {
    if (!fs.existsSync(file)) {
      console.log('::warning::Fallback ' + label + ': súbor neexistuje, nie je čo kopírovať, nič sa nezapisuje.');
      return false;
    }
    const existing = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!existing || typeof existing !== 'object' || Array.isArray(existing) || Object.keys(existing).length === 0) {
      console.log('::warning::Fallback ' + label + ': súbor má neočakávaný tvar, nechávam ho tak.');
      return false;
    }
    const out = withFallbackFlags(existing, {
      fallback: true,
      poznamka: FALLBACK_NOTE_SK,
      poznamka_en: FALLBACK_NOTE_EN,
      fallbackDatum: bratislavaDate(new Date(nowMs)),
    });
    writeJsonAtomic(file, out);
    const ref = existing.datum || (existing.denna && existing.denna.datum) || existing.updated || 'neznámy';
    console.log('::warning::Fallback ' + label + ': dnes sa neaktualizovalo, ponechané posledné dáta (z ' + ref + '), fallback:true.');
    return true;
  } catch (e) {
    console.log('::warning::Fallback ' + label + ' sa nepodaril: ' + (e && e.message) + '. Súbor ostáva bez zmeny.');
    return false;
  }
}

function syncCompanionsFromMarket() {
  try {
    const state = JSON.parse(fs.readFileSync(OUT_FILE, 'utf8'));
    let previous = {}; try { previous = JSON.parse(fs.readFileSync(TAGS_FILE, 'utf8')); } catch (_) {}
    writeCompanionData(state, { znacky: Array.isArray(previous.znacky) ? previous.znacky : [], fallback: true }, Date.now());
  } catch (e) { console.log('::warning::Budíky sa nesynchronizovali so stavom fallbacku: ' + (e && e.message)); }
}

function applyFallbacks(status, nowMs) {
  if (!status.market) applyFallback(OUT_FILE, 'market-state.json', nowMs);
  if (!status.vestica) {
    try {
      const old = JSON.parse(fs.readFileSync(VESTICA_FILE, 'utf8'));
      if (old && old.denna) writeVestica(VESTICA_FILE, old.denna, old.model || DEFAULT_GEMINI_MODEL, nowMs);
    } catch (e) { console.log('::warning::Analytické karty sa nepodarilo obnoviť: ' + (e && e.message)); }
    applyFallback(VESTICA_FILE, 'vestica-data.json', nowMs);
  }
}

// ---- Hlavný beh -------------------------------------------------------------
async function runMarketState(key, opts) {
  const o = opts || {};
  const pace = o.paceMs === undefined ? PACE_MS : o.paceMs;
  const analysed = [], failed = [];
  for (let i = 0; i < SYMBOLS.length; i++) {
    const symbol = SYMBOLS[i];
    try {
      const raw = await fetchSeries(symbol, key);
      analysed.push(analyseSymbol(symbol, raw, Date.now()));
    } catch (e) {
      failed.push({ symbol, dovod: redact(e && e.message, key) });
      console.log('::warning::' + redact(e && e.message, key));
    }
    if (i < SYMBOLS.length - 1 && pace > 0) await sleep(pace);
  }
  if (analysed.length < MIN_SYMBOLS) {
    return { ok: false, dovod: 'Použiteľné len ' + analysed.length + ' z ' + SYMBOLS.length + ' symbolov (treba ' + MIN_SYMBOLS + ').', failed };
  }
  return { ok: true, state: buildMarketState(analysed, failed, Date.now()), failed };
}

function redactAll(text) {
  let m = String(text == null ? '' : text);
  [process.env.TWELVE_DATA_API_KEY, process.env.GEMINI_API_KEY].filter(Boolean).forEach((x) => { m = redact(m, x); });
  return m;
}

async function main() {
  const status = { market: false, vestica: false };   // true = dnes sa súbor naozaj obnovil
  let state = null;

  // --- KROK 2: stav trhu ---
  try {
    const tdKey = process.env.TWELVE_DATA_API_KEY;
    if (!tdKey) {
      console.log('::warning::TWELVE_DATA_API_KEY chýba, market-state.json sa dnes neobnovil.');
    } else {
      const r = await runMarketState(tdKey);
      if (!r.ok) {
        console.log('::warning::' + r.dovod + ' market-state.json sa dnes neobnovil.');
      } else {
        state = r.state;
        let generatedTags;
        const tagsKey = process.env.GEMINI_API_KEY;
        const tagsModel = (process.env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
        if (tagsKey) {
          try { generatedTags = await generateAiTags(state, tagsKey, tagsModel); }
          catch (e) { console.log('::warning::' + redactAll(e && e.message)); }
        }
        if (!generatedTags) {
          let prior = [];
          try { const old = JSON.parse(fs.readFileSync(TAGS_FILE, 'utf8')); if (Array.isArray(old.znacky)) prior = old.znacky; } catch (_) {}
          generatedTags = { znacky: prior, fallback: true };
        }
        writeJsonAtomic(OUT_FILE, state);
        writeCompanionData(state, generatedTags, Date.now());
        status.market = true;
        console.log('market-state.json zapísaný: volatilita ' + state.volatilita.uroven + ' (' + state.volatilita.stav + '), nákup ' +
          state.sellBuy.buyPercent + ' % / predaj ' + state.sellBuy.sellPercent + ' %, emócia ' + state.emocia.sk +
          ', použité symboly ' + state.sellBuy.pouziteSymboly + '/' + SYMBOLS.length + '.');
      }
    }
  } catch (e) {
    console.log('::warning::Stav trhu zlyhal: ' + redactAll(e && e.message));
  }

  // --- KROK 3: Veštica ---
  const gKey = process.env.GEMINI_API_KEY;
  const model = (process.env.GEMINI_MODEL || '').trim() || DEFAULT_GEMINI_MODEL;
  if (!state) {
    console.log('::warning::Veštica sa dnes negeneruje, chýba dnešný stav trhu.');
  } else if (!gKey) {
    console.log('::warning::GEMINI_API_KEY chýba, Veštica sa dnes negeneruje.');
  } else {
    try {
      const denna = await generateVestica(state, gKey, model);
      writeVestica(VESTICA_FILE, denna, model, Date.now());
      status.vestica = true;
      console.log('vestica-data.json aktualizovaný: blok denna z ' + denna.datum + ', model ' + model + ', cards[] bez zmeny.');
    } catch (e) {
      console.log('::warning::Veštica sa nezapísala: ' + redactAll(e && e.message) + geminiHint(e, model));
    }
  }

  // --- KROK 4: fallback pre všetko, čo sa dnes neobnovilo ---
  applyFallbacks(status, Date.now());
  if (!status.market) syncCompanionsFromMarket();
  return 0;
}

module.exports = {
  SYMBOLS, parseCandles, applyDelay, rsiWilder, smaLast, volatilityScore, volatilityState,
  pressureOf, analyseSymbol, decideEmotion, buildMarketState, runMarketState, writeJsonAtomic,
  VESTICA_PROMPT, PREKLAD_PROMPT, CLOSING_SK, CLOSING_EN, fillPrompt, callGemini, cleanModelText, stripClosingSk,
  validateBody, generateVestica, writeVestica, writeCompanionData, syncCompanionsFromMarket, generateAiTags, AI_TAGS_PROMPT, withFallbackFlags, applyFallback, applyFallbacks, FALLBACK_NOTE_SK, FALLBACK_NOTE_EN,
};

if (require.main === module) {
  main().then((code) => process.exit(code), (e) => {
    const k = [process.env.TWELVE_DATA_API_KEY, process.env.GEMINI_API_KEY].filter(Boolean);
    let msg = String(e && e.message);
    k.forEach((x) => { msg = redact(msg, x); });
    console.log('::warning::Neočakávaná chyba: ' + msg);
    process.exit(0);
  });
}
