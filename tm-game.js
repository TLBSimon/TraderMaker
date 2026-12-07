/* ===== tm-game.js: TraderMaker body, inventár, obchod (spoločné pre index.html aj záhradu) =====
   Jedna kolekcia v tm_records: "garden", jeden záznam na hráča:
   { v:1, userId, points, inventory:{kvet,plot,strom,lampa}, items:[] }   (items sa plnia až v Bricku 2)
   Bez účtu / demo: nič sa neukladá natrvalo, body žijú len v pamäti stránky. */
(function () {
  'use strict';
  if (window.TMGAME) return;

  /* ---------- NASTAVENIA (tu meň) ---------- */
  var COLLECTION = 'garden';
  var PRICE = { kvet: 5, plot: 8, strom: 15, lampa: 20 };
  var ORDER = ['kvet', 'plot', 'strom', 'lampa'];
  var AWARD = { trade: 10, comment: 1 };    // zverejnenie obchodu / článku = +10, komentár = +1
  var DEMO_POINTS = 20;                      // OPEN-3: štartovacie body v demo ukážke (zatiaľ len moja hodnota)
  var SESSION_KEY = 'tm-user';               // sessionStorage kľúč, ktorý zapisuje index.html pri prihlásení (funkcia E)
  /* ---------- /NASTAVENIA ---------- */

  var state = null, rowId = null, mode = 'demo';
  var loading = null, queue = Promise.resolve(), pending = false, listeners = [];

  /* ===== OPEN-1: DB adapter. Jediné miesto, ktoré závisí od podpisov v supabase-db.js ===== */
  function rowValue(r) { return (r && r.value !== undefined) ? r.value : r; }
  function dbFind(uid) {
    return Promise.resolve(TMDB.find(COLLECTION, 'userId', uid)).then(function (rows) {
      return rows && rows.length ? { id: rows[0].id, value: rowValue(rows[0]) } : null;
    });
  }
  function dbCreate(value) { return Promise.resolve(TMDB.create(COLLECTION, value, 'garden-' + value.userId)); }
  function dbReplace(id, value) { return Promise.resolve(TMDB.replace(id, value)); }
  /* ===== /OPEN-1 ===== */

  /* Prihlásený používateľ = sessionStorage 'tm-user' { recordId, email, demo }. Demo alebo bez recordId = demo režim. */
  function sessionUser() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      var u = raw && JSON.parse(raw);
      return u && u.recordId && !u.demo ? { id: u.recordId } : null;
    } catch (e) { return null; }
  }

  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function empty() {
    var inv = {};
    ORDER.forEach(function (t) { inv[t] = 0; });
    return { v: 1, userId: null, points: 0, inventory: inv, items: [] };
  }
  function num(n) { return Math.max(0, Math.floor(Number(n) || 0)); }
  function normalize(v) {
    var s = empty();
    v = v || {};
    s.userId = v.userId || null;
    s.points = num(v.points);
    ORDER.forEach(function (t) { s.inventory[t] = num(v.inventory && v.inventory[t]); });
    s.items = Array.isArray(v.items) ? v.items : [];
    return s;
  }
  function get() { return state ? clone(state) : null; }
  function emit() { listeners.forEach(function (f) { try { f(get()); } catch (e) {} }); }

  function load() {
    if (loading) return loading;
    var u = sessionUser();
    if (!u) {
      mode = 'demo';
      state = empty();
      state.points = DEMO_POINTS;
      loading = Promise.resolve(state);
      return loading;
    }
    var uid = String(u.id || u.email);
    mode = 'account';
    loading = dbFind(uid).then(function (found) {
      if (found) { rowId = found.id; state = normalize(found.value); return state; }
      state = empty();
      state.userId = uid;
      return dbCreate(clone(state)).then(function (row) { rowId = row && row.id; return state; });
    }).catch(function (e) { loading = null; throw e; });
    return loading;
  }

  function save() {
    if (mode !== 'account') return Promise.resolve();
    var snap = clone(state);
    var p = queue.catch(function () {}).then(function () { return dbReplace(rowId, snap); });
    queue = p;
    return p;
  }

  function buy(type) {
    return load().then(function () {
      var price = PRICE[type];
      if (!price) return { ok: false, error: 'unknown' };
      if (pending) return { ok: false, error: 'busy' };
      if (state.points < price) return { ok: false, missing: price - state.points };
      var before = clone(state);
      pending = true;
      state.points -= price;
      state.inventory[type] += 1;
      emit();
      return save().then(function () {
        pending = false;
        return { ok: true };
      }, function () {
        pending = false;
        state = before;
        emit();
        return { ok: false, error: 'save' };
      });
    }, function () { return { ok: false, error: 'load' }; });
  }

  /* award('trade') = +10, award('comment') = +1. Nikdy nehodí chybu, aby nerozbila denníček. */
  function award(kind) {
    var n = AWARD[kind];
    if (!n) return Promise.resolve({ ok: false, error: 'unknown' });
    return load().then(function () {
      if (mode !== 'account') return { ok: true, demo: true };
      state.points += n;
      emit();
      return save().then(function () { return { ok: true, added: n }; }, function () {
        state.points -= n;
        emit();
        return { ok: false, error: 'save' };
      });
    }, function () { return { ok: false, error: 'load' }; });
  }

  /* ---------- Brick 2: voľné umiestnenie (place / move / remove) ---------- */
  var opQueue = Promise.resolve();
  function acquire() {            // počká, kým nebeží buy alebo iná zmena (jedna zmena naraz)
    return new Promise(function (res) {
      (function tick() { if (!pending) { pending = true; res(); } else setTimeout(tick, 25); })();
    });
  }
  function commit(fn) {           // fn(state) zmení state a vráti { ok:true }; uloží sa rovnako ako pri buy
    var p = opQueue.then(function () { return load(); }).then(function () {
      return acquire().then(function () {
        var before = clone(state), r;
        try { r = fn(state); } catch (e) { r = { ok: false, error: 'fail' }; }
        if (!r.ok) { state = before; pending = false; return r; }
        emit();
        return save().then(function () { pending = false; return r; }, function () {
          pending = false;
          state = before;
          emit();
          return { ok: false, error: 'save' };
        });
      });
    }, function () { return { ok: false, error: 'load' }; });
    opQueue = p.catch(function () {});
    return p;
  }
  function pct(n) { return Math.round(Math.min(100, Math.max(0, Number(n) || 0)) * 100) / 100; }
  function newId() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function itemIndex(s, id) {
    for (var i = 0; i < s.items.length; i++) if (s.items[i].id === id) return i;
    return -1;
  }
  function place(type, x, y) {    // zoberie 1 ks z inventára, pridá { id, type, x, y } do items (x, y v %)
    return commit(function (s) {
      if (ORDER.indexOf(type) < 0) return { ok: false, error: 'unknown' };
      if (!(s.inventory[type] > 0)) return { ok: false, error: 'none' };
      var it = { id: newId(), type: type, x: pct(x), y: pct(y) };
      s.inventory[type] -= 1;
      s.items.push(it);
      return { ok: true, id: it.id };
    });
  }
  function move(id, x, y) {       // len prepíše x, y
    return commit(function (s) {
      var i = itemIndex(s, id);
      if (i < 0) return { ok: false, error: 'missing' };
      s.items[i].x = pct(x);
      s.items[i].y = pct(y);
      return { ok: true };
    });
  }
  function remove(id) {           // vráti 1 ks do inventára a zmaže z items
    return commit(function (s) {
      var i = itemIndex(s, id), t;
      if (i < 0) return { ok: false, error: 'missing' };
      t = s.items[i].type;
      if (ORDER.indexOf(t) > -1) s.inventory[t] += 1;
      s.items.splice(i, 1);
      return { ok: true };
    });
  }
  /* ---------- /Brick 2 ---------- */

  window.TMGAME = {
    PRICE: PRICE, ORDER: ORDER, AWARD: AWARD,
    load: load, get: get, buy: buy, award: award,
    place: place, move: move, remove: remove,
    mode: function () { return mode; },
    onChange: function (f) { listeners.push(f); }
  };
})();
