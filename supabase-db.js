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
    list: function (collection) {
      return request("GET", "?collection=eq." + enc(collection) + "&order=created_at.asc");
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
