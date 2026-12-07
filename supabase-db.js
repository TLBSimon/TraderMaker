(function () {
  "use strict";

  var TABLE = "tm_records";
  var cfgPromise = null;

  function enc(v) {
    return encodeURIComponent(v);
  }

  function getConfig() {
    if (!cfgPromise) {
      cfgPromise = fetch("/api/config", { cache: "no-store" })
        .then(function (r) {
          if (!r.ok) throw new Error("/api/config vrátil chybu " + r.status);
          return r.json();
        })
        .then(function (c) {
          if (!c.SUPABASE_URL || !c.SUPABASE_PUBLISHABLE_KEY) {
            throw new Error("/api/config nevrátil SUPABASE_URL alebo SUPABASE_PUBLISHABLE_KEY");
          }
          return {
            url: String(c.SUPABASE_URL).replace(/\/+$/, ""),
            key: c.SUPABASE_PUBLISHABLE_KEY
          };
        })
        .catch(function (e) {
          cfgPromise = null;
          throw e;
        });
    }
    return cfgPromise;
  }

  function request(method, query, body, prefer) {
    return getConfig().then(function (c) {
      var headers = { apikey: c.key, "Content-Type": "application/json" };
      if (prefer) headers.Prefer = prefer;
      return fetch(c.url + "/rest/v1/" + TABLE + query, {
        method: method,
        headers: headers,
        body: body === undefined ? undefined : JSON.stringify(body)
      }).then(function (r) {
        return r.text().then(function (t) {
          if (!r.ok) throw new Error("Supabase " + r.status + ": " + t);
          return t ? JSON.parse(t) : null;
        });
      });
    });
  }

  window.TMDB = {
    create: function (collection, value, idempotencyKey) {
      function insert() {
        var row = { collection: collection, value: value };
        if (idempotencyKey) row.idempotency_key = idempotencyKey;
        return request("POST", "", row, "return=representation").then(function (rows) {
          return rows[0];
        });
      }
      if (!idempotencyKey) return insert();
      return request(
        "GET",
        "?collection=eq." + enc(collection) + "&idempotency_key=eq." + enc(idempotencyKey) + "&limit=1"
      ).then(function (rows) {
        return rows.length ? rows[0] : insert();
      });
    },
    // Načíta VŠETKY záznamy kolekcie po stránkach po 1000 (PostgREST vráti naraz max 1000).
    list: function (collection) {
      var PAGE = 1000, MAX_PAGES = 50, all = [];
      function next(page) {
        return request(
          "GET",
          "?collection=eq." + enc(collection) + "&order=created_at.asc,id.asc&limit=" + PAGE + "&offset=" + page * PAGE
        ).then(function (rows) {
          rows = rows || [];
          all = all.concat(rows);
          if (rows.length < PAGE || page + 1 >= MAX_PAGES) return all;
          return next(page + 1);
        });
      }
      return next(0);
    },
    // Nájde záznamy podľa jedného poľa vo value, napr. TMDB.find("users", "email", "meno@email.sk").
    find: function (collection, field, value) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(field))) {
        return Promise.reject(new Error("Neplatné pole: " + field));
      }
      return request(
        "GET",
        "?collection=eq." + enc(collection) + "&" + enc("value->>" + field) + "=eq." + enc(String(value)) + "&order=created_at.asc,id.asc&limit=50"
      );
    },
    replace: function (id, value) {
      return request("PATCH", "?id=eq." + enc(id), { value: value }, "return=representation").then(function (rows) {
        if (!rows.length) throw new Error("Záznam sa nenašiel alebo naň nemáš právo.");
        return rows[0];
      });
    },
    remove: function (id) {
      return request("DELETE", "?id=eq." + enc(id), undefined, "return=representation").then(function (rows) {
        if (!rows.length) throw new Error("Záznam sa nenašiel alebo naň nemáš právo.");
        return true;
      });
    }
  };
})();
