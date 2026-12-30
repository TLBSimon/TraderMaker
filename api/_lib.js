// api/_lib.js — zdieľané serverové pomôcky (Vercel serverless, CommonJS).
// Tajomstvá len z env premenných vo Verceli, nikdy v kóde.
const crypto = require("crypto");

function env(name) {
  const v = process.env[name];
  if (!v) {
    const e = new Error("Chýba env premenná " + name + " vo Vercel Environment Variables.");
    e.code = "missing_env";
    e.envName = name;
    throw e;
  }
  return v;
}

// Jednotná odpoveď pri chýbajúcej konfigurácii: zrozumiteľná chyba, nie pád.
function sendError(res, e) {
  if (e && e.code === "missing_env") {
    return res.status(500).json({ error: "config", message: e.message });
  }
  return res.status(500).json({ error: "server" });
}

async function sb(path, options) {
  const url = env("SUPABASE_URL").replace(/\/+$/, "");
  const key = env("SUPABASE_SERVICE_ROLE_KEY");
  const r = await fetch(url + "/rest/v1/" + path, {
    method: (options && options.method) || "GET",
    headers: {
      apikey: key,
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
      Prefer: (options && options.prefer) || "return=representation",
    },
    body: options && options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const t = await r.text();
  if (!r.ok) throw new Error("Supabase " + r.status + ": " + t.slice(0, 300));
  return t ? JSON.parse(t) : null;
}

async function findUserByEmail(email) {
  const rows = await sb(
    "tm_records?collection=eq.users&value->>email=eq." +
      encodeURIComponent(String(email).trim().toLowerCase()) +
      "&limit=5"
  );
  return rows && rows.length ? rows[0] : null;
}

function sha256hex(s) {
  return crypto.createHash("sha256").update(String(s), "utf8").digest("hex");
}

// Heslá: klient posiela SHA-256 hesla; server ho ukladá ako scrypt so soľou
// vo formáte scrypt$N$r$p$salt$hash. Staré záznamy (čistý SHA-256) sa pri
// úspešnom prihlásení automaticky prepíšu na scrypt (migrácia pri prihlásení).
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };
function upgradePasswordHash(sha256Value) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(sha256Value), salt, SCRYPT.keylen, SCRYPT);
  return ["scrypt", SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString("base64"), hash.toString("base64")].join("$");
}
function isLegacyHash(stored) {
  return /^[a-f0-9]{64}$/.test(String(stored || ""));
}
// Vráti { ok, needsUpgrade } pre heslo v čistom tvare.
function verifyPassword(password, stored) {
  const sha = sha256hex(password);
  if (isLegacyHash(stored)) {
    const a = Buffer.from(sha), b = Buffer.from(String(stored));
    const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
    return { ok, needsUpgrade: ok };
  }
  const parts = String(stored || "").split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return { ok: false, needsUpgrade: false };
  try {
    const expected = Buffer.from(parts[5], "base64");
    const actual = crypto.scryptSync(sha, Buffer.from(parts[4], "base64"), expected.length, {
      N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]),
    });
    return { ok: actual.length === expected.length && crypto.timingSafeEqual(actual, expected), needsUpgrade: false };
  } catch {
    return { ok: false, needsUpgrade: false };
  }
}

function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", env("SESSION_SECRET"))
    .update(body)
    .digest("base64url");
  return body + "." + sig;
}

function verify(token) {
  if (!token || token.indexOf(".") < 0) return null;
  const [body, sig] = token.split(".");
  const expected = crypto
    .createHmac("sha256", env("SESSION_SECRET"))
    .update(body)
    .digest("base64url");
  const a = Buffer.from(sig || "");
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function readCookie(req, name) {
  const raw = (req.headers && req.headers.cookie) || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name)
      return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function isEntitled(userValue) {
  if (!userValue) return false;
  return (
    userValue.paid === true ||
    userValue.role === "Admin" ||
    userValue.role === "Zamestnanec"
  );
}

module.exports = { env, sendError, sb, findUserByEmail, sha256hex, upgradePasswordHash, isLegacyHash, verifyPassword, sign, verify, readCookie, isEntitled };
