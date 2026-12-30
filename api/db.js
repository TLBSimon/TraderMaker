// api/db.js — serverový proxy prístup k tm_records.
// Prehliadač už nechodí priamo do Supabase s anon kľúčom; po nasadení
// tohto balíka sa anon politiky zrušia (supabase/migrations) a dáta
// tečú len cez túto funkciu so service role.
// Pravidlá: whitelist kolekcií, passwordHash sa nikdy nevracia,
// paid/role si klient nevie nastaviť sám.
const { sb, sendError, upgradePasswordHash, isLegacyHash } = require("./_lib");

const COLLECTIONS = ["users", "trades", "checklists", "comments", "teams", "garden"];

function sanitize(row) {
  if (!row || row.collection !== "users" || !row.value) return row;
  const value = Object.assign({}, row.value);
  delete value.passwordHash;
  return Object.assign({}, row, { value });
}

function guardValue(collection, value, existing) {
  const v = Object.assign({}, value || {});
  if (collection === "users") {
    // Platbu potvrdzuje len Stripe webhook, rolu len server/admin zásah.
    v.paid = existing ? existing.paid === true : false;
    v.role = existing ? existing.role || "Klient" : "Klient";
    if (existing && !v.passwordHash) v.passwordHash = existing.passwordHash || "";
    else if (isLegacyHash(v.passwordHash) && (!existing || v.passwordHash !== existing.passwordHash)) {
      // Nové heslo od klienta (SHA-256) server uloží ako scrypt so soľou.
      v.passwordHash = upgradePasswordHash(v.passwordHash);
    } else if (existing && v.passwordHash !== existing.passwordHash) {
      // Klient nesmie nastaviť vlastný hash vo formáte scrypt ani iný cudzí tvar.
      v.passwordHash = existing.passwordHash || "";
    } else if (!existing && v.passwordHash && !isLegacyHash(v.passwordHash)) {
      v.passwordHash = "";
    }
  }
  return v;
}

module.exports = async (req, res) => {
  try {
    if (req.method === "GET") {
      const collection = String(req.query.collection || "");
      if (!COLLECTIONS.includes(collection)) return res.status(400).json({ error: "collection" });
      let q = "tm_records?collection=eq." + encodeURIComponent(collection) +
        "&order=created_at.asc,id.asc&limit=1000";
      if (req.query.field && req.query.value !== undefined) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(req.query.field)))
          return res.status(400).json({ error: "field" });
        q += (req.query.field === "idempotency_key" ? "&idempotency_key=eq." : "&value->>" + req.query.field + "=eq.") + encodeURIComponent(String(req.query.value));
      }
      if (req.query.offset) q += "&offset=" + Math.max(0, parseInt(req.query.offset, 10) || 0);
      const rows = await sb(q);
      return res.status(200).json((rows || []).map(sanitize));
    }
    if (req.method === "POST") {
      const { collection, value, idempotency_key } = req.body || {};
      if (!COLLECTIONS.includes(collection)) return res.status(400).json({ error: "collection" });
      const row = { collection, value: guardValue(collection, value, null) };
      if (idempotency_key) row.idempotency_key = String(idempotency_key);
      const rows = await sb("tm_records", { method: "POST", body: row });
      return res.status(200).json(sanitize(rows && rows[0]));
    }
    if (req.method === "PATCH") {
      const { id, value } = req.body || {};
      if (!id) return res.status(400).json({ error: "id" });
      const existingRows = await sb("tm_records?id=eq." + encodeURIComponent(id) + "&limit=1");
      const existing = existingRows && existingRows[0];
      if (!existing) return res.status(404).json({ error: "not found" });
      const rows = await sb("tm_records?id=eq." + encodeURIComponent(id), {
        method: "PATCH",
        body: { value: guardValue(existing.collection, value, existing.value) },
      });
      return res.status(200).json(sanitize(rows && rows[0]));
    }
    return res.status(405).json({ error: "method" });
  } catch (e) {
    return sendError(res, e);
  }
};
