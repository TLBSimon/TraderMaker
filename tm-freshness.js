(function () {
  "use strict";
  // Viditeľný dátum dát + pokojné upozornenie, keď sú dáta staré.
  // Použitie: <script src="/tm-freshness.js" data-src="/pocasie-data.json" data-lang="sk"></script>
  var script = document.currentScript;
  if (!script) return;
  var src = script.getAttribute("data-src");
  var en = script.getAttribute("data-lang") === "en";
  if (!src) return;
  fetch(src, { cache: "no-store" })
    .then(function (r) { return r.json(); })
    .then(function (d) {
      var raw = d.aktualizovane || d.updatedAt || d.updated || d.datum || d.date;
      if (!raw) return;
      var when = new Date(raw);
      if (isNaN(when)) return;
      var days = Math.floor((Date.now() - when.getTime()) / 86400000);
      var label = when.toLocaleDateString(en ? "en-GB" : "sk-SK");
      var bar = document.createElement("div");
      bar.setAttribute("role", "note");
      bar.style.cssText =
        "position:sticky;top:0;z-index:50;padding:10px 16px;text-align:center;" +
        "font:600 14px/1.5 system-ui,sans-serif;background:#142019;color:#e2bd55;" +
        "border-bottom:1px solid rgba(226,189,85,.4)";
      bar.textContent =
        (en ? "Data updated: " : "Dáta aktualizované: ") + label +
        (days > 3
          ? en
            ? " — this is older than usual, treat it as a look back, not today's weather."
            : " — je to staršie než zvyčajne, ber to ako pohľad späť, nie dnešné počasie."
          : "");
      document.body.insertBefore(bar, document.body.firstChild);
    })
    .catch(function () {});
})();
