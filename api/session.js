// api/session.js — serverové prihlásenie pre prémiový obsah.
// Overí e-mail + heslo voči tm_records (service role) a nastaví podpísanú
// HttpOnly cookie. Bez tejto cookie api/premium obsah nevydá.
const { findUserByEmail, sha256hex, sign, isEntitled } = require("./_lib");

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
    if (!value || !value.passwordHash || value.passwordHash !== sha256hex(password)) {
      return res.status(401).json({ error: "credentials" });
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
    return res.status(500).json({ error: "server" });
  }
};
