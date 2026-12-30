// api/premium.js — vydá prémiovú stránku len s platnou session cookie
// a nárokom (paid / Admin / Zamestnanec). Stránky žijú v api/_protected,
// nie sú verejne dostupné ako statické súbory.
const fs = require("fs");
const path = require("path");
const { verify, readCookie, findUserByEmail, isEntitled, sendError } = require("./_lib");

const PAGES = {
  emocie: "emocie.html",
  xau: "xau.html",
  vesmir: "vesmir.html",
  "en/emocie": "en/emocie.html",
  "en/xau": "en/xau.html",
  "en/vesmir": "en/vesmir.html",
};

module.exports = async (req, res) => {
  const page = String((req.query && req.query.page) || "");
  const file = PAGES[page];
  if (!file) return res.status(404).send("Not found");
  let session;
  try {
    session = verify(readCookie(req, "tm_session"));
  } catch (e) {
    return sendError(res, e);
  }
  const en = page.startsWith("en/");
  if (!session) {
    res.setHeader("Location", (en ? "/en/" : "/") + "#registracia");
    return res.status(302).end();
  }
  try {
    // Nárok overujeme čerstvo v databáze, nie len z cookie.
    const row = await findUserByEmail(session.email);
    if (!row || !isEntitled(row.value)) {
      res.setHeader("Location", (en ? "/en/" : "/") + "#registracia");
      return res.status(302).end();
    }
  } catch (e) {
    return sendError(res, e);
  }
  const html = fs.readFileSync(path.join(__dirname, "_protected", file), "utf8");
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  return res.status(200).send(html);
};
