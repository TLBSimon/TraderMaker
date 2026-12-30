(function () {
  "use strict";
  // Dáta tečú cez serverové /api/db (service role na serveri).
  // Prehliadač nemá žiadny Supabase kľúč a anon prístup do DB neexistuje.

  function request(method, url, body) {
    return fetch(url, {
      method: method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }).then(function (r) {
      return r.text().then(function (t) {
        if (!r.ok) throw new Error("TMDB " + r.status + ": " + t);
        return t ? JSON.parse(t) : null;
      });
    });
  }

  window.TMDB = {
    create: function (collection, value, idempotencyKey) {
      function insert() {
        return request("POST", "/api/db", {
          collection: collection,
          value: value,
          idempotency_key: idempotencyKey || undefined,
        });
      }
      if (!idempotencyKey) return insert();
      return request(
        "GET",
        "/api/db?collection=" + encodeURIComponent(collection) +
          "&field=idempotency_key&value=" + encodeURIComponent(idempotencyKey)
      ).then(function (rows) {
        return rows && rows.length ? rows[0] : insert();
      }).catch(insert);
    },
    list: function (collection) {
      var PAGE = 1000, MAX_PAGES = 50, all = [];
      function next(page) {
        return request(
          "GET",
          "/api/db?collection=" + encodeURIComponent(collection) + "&offset=" + page * PAGE
        ).then(function (rows) {
          rows = rows || [];
          all = all.concat(rows);
          if (rows.length < PAGE || page + 1 >= MAX_PAGES) return all;
          return next(page + 1);
        });
      }
      return next(0);
    },
    find: function (collection, field, value) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(field))) {
        return Promise.reject(new Error("Neplatné pole: " + field));
      }
      return request(
        "GET",
        "/api/db?collection=" + encodeURIComponent(collection) +
          "&field=" + encodeURIComponent(field) +
          "&value=" + encodeURIComponent(String(value))
      );
    },
    replace: function (id, value) {
      return request("PATCH", "/api/db", { id: id, value: value }).then(function (row) {
        if (!row) throw new Error("Záznam sa nenašiel alebo naň nemáš právo.");
        return row;
      });
    },
    remove: function () {
      return Promise.reject(new Error("Mazanie záznamov cez web nie je povolené."));
    },
  };
})();
