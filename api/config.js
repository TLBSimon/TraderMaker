// api/config.js — Vercel serverless funkcia (Node, CommonJS)
// Vracia LEN dva verejné údaje: SUPABASE_URL a SUPABASE_PUBLISHABLE_KEY.
// Nič iné z process.env sa sem NIKDY nepridáva.

function jwtRole(token) {
  try {
    var part = String(token).split(".")[1];
    if (!part) return null;
    var json = Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
    return JSON.parse(json).role || null;
  } catch (e) {
    return null;
  }
}

module.exports = function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    res.status(405).json({ error: "Method not allowed" });
    return;
  }

  var url = process.env.SUPABASE_URL;
  var key = process.env.SUPABASE_PUBLISHABLE_KEY;

  if (!url || !key) {
    res.status(500).json({ error: "Chýba SUPABASE_URL alebo SUPABASE_PUBLISHABLE_KEY vo Vercel Environment Variables." });
    return;
  }

  // Poistka: ak by sa tam omylom dostal tajný kľúč, funkcia ho nevydá.
  if (/^sb_secret_/.test(key) || jwtRole(key) === "service_role") {
    res.status(500).json({ error: "Zlý kľúč vo Vercel Env: tajný kľúč sa nesmie dávať do SUPABASE_PUBLISHABLE_KEY." });
    return;
  }

  res.setHeader("Cache-Control", "no-store");
  res.status(200).json({
    SUPABASE_URL: url,
    SUPABASE_PUBLISHABLE_KEY: key
  });
};
