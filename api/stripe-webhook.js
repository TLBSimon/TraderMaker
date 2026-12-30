// api/stripe-webhook.js — Stripe potvrdzuje platbu na serveri.
// Overí podpis (STRIPE_WEBHOOK_SECRET), nájde používateľa podľa e-mailu
// a nastaví paid=true/false v tm_records cez service role.
// Nastavenie v Stripe: Developers -> Webhooks -> endpoint
// https://www.tradermaker.app/api/stripe-webhook
// udalosti: checkout.session.completed, invoice.paid,
// customer.subscription.deleted, invoice.payment_failed
const crypto = require("crypto");
const { env, sb, findUserByEmail, sendError } = require("./_lib");

function readRaw(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function verifySignature(raw, header, secret) {
  if (!header) return false;
  const parts = Object.fromEntries(
    header.split(",").map((p) => {
      const i = p.indexOf("=");
      return [p.slice(0, i), p.slice(i + 1)];
    })
  );
  if (!parts.t || !parts.v1) return false;
  if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(parts.t + "." + raw.toString("utf8"))
    .digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(parts.v1);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function setPaid(email, paid, extra) {
  if (!email) return false;
  const row = await findUserByEmail(email);
  if (!row) return false;
  const value = Object.assign({}, row.value, extra || {}, { paid });
  await sb("tm_records?id=eq." + encodeURIComponent(row.id), {
    method: "PATCH",
    body: { value },
  });
  return true;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "method" });
  let raw;
  try {
    raw = await readRaw(req);
  } catch {
    return res.status(400).json({ error: "body" });
  }
  let secret;
  try {
    secret = env("STRIPE_WEBHOOK_SECRET");
  } catch (e) {
    return sendError(res, e);
  }
  if (!verifySignature(raw, req.headers["stripe-signature"], secret)) {
    return res.status(400).json({ error: "signature" });
  }
  let event;
  try {
    event = JSON.parse(raw.toString("utf8"));
  } catch {
    return res.status(400).json({ error: "json" });
  }
  const obj = (event.data && event.data.object) || {};
  const email =
    (obj.customer_details && obj.customer_details.email) ||
    obj.customer_email ||
    (obj.metadata && obj.metadata.email) ||
    null;
  try {
    if (event.type === "checkout.session.completed" || event.type === "invoice.paid") {
      await setPaid(email, true, { paidAt: new Date().toISOString(), stripeEvent: event.id });
    } else if (
      event.type === "customer.subscription.deleted" ||
      event.type === "invoice.payment_failed"
    ) {
      await setPaid(email, false, { unpaidAt: new Date().toISOString(), stripeEvent: event.id });
    }
  } catch (e) {
    return res.status(500).json({ error: "server" });
  }
  return res.status(200).json({ received: true });
};

module.exports.config = { api: { bodyParser: false } };
