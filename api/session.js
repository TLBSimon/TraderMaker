// api/session.js — serverové prihlásenie pre prémiový obsah.
// Overí e-mail + heslo voči tm_records (service role) a nastaví podpísanú
// HttpOnly cookie. Bez tejto cookie api/premium obsah nevydá.
const { findUserByEmail, verifyPassword, upgradePasswordHash, sha256hex, sign, isEntitled, sb, sendError } = require("./_lib");

module.exports = async (req, res) => {
  if (req.method === "DELETE") {
    res.setHeader("Set-Cookie", "tm_session=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0");
    return res.status(200).json({ ok: true });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  try {
    const { email, password } = req.body || {};
    if (!email || !password) return res.status(400).json({ error: "missing" });
    const row = await findUserByEmail(email);
    const value = row && row.value;
    const check = value && value.passwordHash ? verifyPassword(password, value.passwordHash) : { ok: false };
    if (!check.ok) {
      return res.status(401).json({ error: "credentials" });
    }
    if (check.needsUpgrade) {
      // Migrácia starého SHA-256 na scrypt so soľou; zlyhanie neblokuje prihlásenie.
      try {
        await sb("tm_records?id=eq." + encodeURIComponent(row.id), {
          method: "PATCH",
          body: { value: Object.assign({}, value, { passwordHash: upgradePasswordHash(sha256hex(password)) }) },
        });
      } catch {}
    }
    const entitled = isEntitled(value);
    const token = sign({
      email: String(email).trim().toLowerCase(),
      entitled,
      exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 30,
    });
    res.setHeader(
      "Set-Cookie",
      "tm_session=" + encodeURIComponent(token) +
        "; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=" + 60 * 60 * 24 * 30
    );
    return res.status(200).json({ ok: true, entitled });
  } catch (e) {
    return sendError(res, e);
  }
};
