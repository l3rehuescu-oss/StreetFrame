import { createServer } from "node:http";
import {
  randomBytes, randomUUID, scryptSync, timingSafeEqual,
} from "node:crypto";
import {
  chmodSync, mkdirSync, readFileSync, writeFileSync, unlinkSync, statSync, readdirSync, createReadStream,
} from "node:fs";
import { resolve, join, basename } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { openDatabase, bootstrapAdmin } from "./db.mjs";
import { sendPasswordResetEmail } from "./email.mjs";
import {
  PACKAGES, createOrderAmounts, hashAccessCode, hashToken, makeOpaqueToken,
  newAccessCode, verifyStripeSignature,
} from "./domain.mjs";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WEB_ROOT = join(ROOT, "public");
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const AUTH_COOKIE = "sf_auth";
const GALLERY_COOKIE = "sf_gallery";

function loadEnvFile() {
  try {
    const lines = readFileSync(resolve(".env"), "utf8").split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (!match || Object.hasOwn(process.env, match[1])) continue;
      process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, "$2");
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}
loadEnvFile();

const dataDir = resolve(process.env.DATA_DIR || "./data");
const storageDir = resolve(process.env.STORAGE_DIR || "./storage");
const retentionDays = Number(process.env.GALLERY_RETENTION_DAYS || 30);
const deletionGraceDays = Number(process.env.PHOTO_DELETION_GRACE_DAYS || 30);
for (const [name, value] of [["GALLERY_RETENTION_DAYS", retentionDays], ["PHOTO_DELETION_GRACE_DAYS", deletionGraceDays]]) {
  if (!Number.isInteger(value) || value < 1 || value > 3650) throw new Error(`${name} must be a whole number between 1 and 3650.`);
}
mkdirSync(storageDir, { recursive: true, mode: 0o700 });
chmodSync(storageDir, 0o700);
const db = openDatabase(dataDir);
bootstrapAdmin(db, process.env.STREETFRAME_ADMIN_EMAIL, process.env.STREETFRAME_ADMIN_PASSWORD);
for (const pack of PACKAGES) {
  db.prepare(
    "INSERT OR IGNORE INTO packages (id, label, photo_count, price_cents) VALUES (?, ?, ?, ?)",
  ).run(pack.id, pack.label, pack.photoCount, pack.priceCents);
}
for (const [key, value] of [
  ["gallery_retention_days", retentionDays],
  ["photo_deletion_grace_days", deletionGraceDays],
  ["support_email", process.env.SUPPORT_EMAIL || ""],
  ["default_language", "en"],
]) {
  db.prepare("INSERT OR IGNORE INTO platform_settings (key, value) VALUES (?, ?)").run(key, String(value));
}
db.prepare(
  "UPDATE photo_sessions SET status = 'expired', updated_at = ? WHERE status = 'published' AND expires_at <= ?",
).run(new Date().toISOString(), new Date().toISOString());
const expiryTimer = setInterval(() => {
  const now = new Date().toISOString();
  db.prepare("UPDATE photo_sessions SET status = 'expired', updated_at = ? WHERE status = 'published' AND expires_at <= ?").run(now, now);
}, 60 * 60 * 1000);
expiryTimer.unref();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const rateBuckets = new Map();
const rateBucketCleanup = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) {
    if (bucket.resetAt <= now) rateBuckets.delete(key);
  }
}, 60_000);
rateBucketCleanup.unref();

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) throw new HttpError(429, "Too many attempts. Please wait a moment and try again.");
}

function parseCookies(request) {
  return Object.fromEntries((request.headers.cookie || "").split(";").map((part) => {
    const separator = part.indexOf("=");
    if (separator < 0) return ["", ""];
    const rawValue = part.slice(separator + 1).trim();
    try {
      return [part.slice(0, separator).trim(), decodeURIComponent(rawValue)];
    } catch {
      return ["", ""];
    }
  }).filter(([key]) => key));
}

function setCookie(response, name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax"];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${options.maxAge}`);
  if (process.env.COOKIE_SECURE === "true") parts.push("Secure");
  const current = response.getHeader("Set-Cookie");
  response.setHeader("Set-Cookie", current ? [...[].concat(current), parts.join("; ")] : parts.join("; "));
}

function json(response, status, value) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  response.end(JSON.stringify(value));
}

async function readBody(request, limit) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, "Request is too large.");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function readJson(request) {
  let body;
  try {
    body = JSON.parse((await readBody(request, MAX_JSON_BYTES)).toString("utf8"));
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, "Invalid JSON request.");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new HttpError(400, "Invalid request.");
  }
  return body;
}

function requireSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  try {
    if (new URL(origin).host !== request.headers.host) throw new Error();
  } catch {
    throw new HttpError(403, "Request origin was not accepted.");
  }
}

function getUser(request) {
  const token = parseCookies(request)[AUTH_COOKIE];
  if (!token) return null;
  const session = db.prepare(
    `SELECT u.id, u.email, u.display_name AS displayName, u.role, u.status,
            u.stripe_account_id AS stripeAccountId,
            u.stripe_onboarding_complete AS stripeOnboardingComplete
     FROM auth_sessions a JOIN users u ON u.id = a.user_id
     WHERE a.token_hash = ? AND a.expires_at > ?`,
  ).get(hashToken(token), new Date().toISOString());
  return session || null;
}

function requireUser(request, role) {
  const user = getUser(request);
  if (!user) throw new HttpError(401, "Please log in to continue.");
  if (user.status === "suspended" || user.status === "rejected") {
    throw new HttpError(403, "This account cannot access the dashboard.");
  }
  if (role && user.role !== role) throw new HttpError(403, "You do not have permission to do that.");
  return user;
}

function getGallery(request) {
  const token = parseCookies(request)[GALLERY_COOKIE];
  if (!token) return null;
  return db.prepare(
    `SELECT s.id, s.title, s.location, s.photographer_id AS photographerId,
            s.expires_at AS expiresAt, s.status, u.display_name AS photographerName
     FROM gallery_tokens g JOIN photo_sessions s ON s.id = g.session_id
     JOIN users u ON u.id = s.photographer_id
     WHERE g.token_hash = ? AND g.expires_at > ? AND s.expires_at > ?
       AND s.status = 'published' AND u.status = 'approved'`,
  ).get(hashToken(token), new Date().toISOString(), new Date().toISOString()) || null;
}

function logAudit(actorId, action, targetType, targetId, details = {}) {
  db.prepare(
    "INSERT INTO audit_logs (id, actor_id, action, target_type, target_id, details) VALUES (?, ?, ?, ?, ?, ?)",
  ).run(randomUUID(), actorId || null, action, targetType, targetId || null, JSON.stringify(details));
}

function getSetting(key) {
  return db.prepare("SELECT value FROM platform_settings WHERE key = ?").get(key)?.value;
}

function getNumberSetting(key, fallback) {
  const value = Number(getSetting(key) ?? fallback);
  return Number.isInteger(value) && value >= 1 && value <= 3650 ? value : fallback;
}

function safeUser(user) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.display_name ?? user.displayName,
    role: user.role,
    status: user.status,
    stripeOnboardingComplete: Boolean(user.stripe_onboarding_complete ?? user.stripeOnboardingComplete),
  };
}

function passwordMatches(user, password) {
  const candidate = scryptSync(password, user.password_salt, 64);
  const expected = Buffer.from(user.password_hash, "hex");
  return candidate.length === expected.length && timingSafeEqual(candidate, expected);
}

function publicPhotoRows(sessionId) {
  return db.prepare(
    "SELECT id, original_name AS name FROM photos WHERE session_id = ? AND deleted_at IS NULL ORDER BY created_at, id",
  ).all(sessionId);
}

function sendPrivateFile(response, filePath, downloadName) {
  const file = statSync(filePath);
  response.writeHead(200, {
    "Content-Type": "image/jpeg",
    "Content-Length": file.size,
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
    "Content-Disposition": `${downloadName ? "attachment" : "inline"}; filename="${downloadName || "preview.jpg"}"`,
  });
  createReadStream(filePath).pipe(response);
}

async function stripeRequest(endpoint, params, method = "POST", idempotencyKey) {
  if (!process.env.STRIPE_SECRET_KEY) throw new HttpError(503, "Online payments are not configured yet.");
  const response = await fetch(`https://api.stripe.com/v1/${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.STRIPE_SECRET_KEY}`,
      ...(params ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
    },
    body: params ? params.toString() : undefined,
  });
  const result = await response.json();
  if (!response.ok) {
    console.error("Stripe request failed:", result.error?.type || response.status);
    throw new HttpError(502, "The payment provider could not complete this request.");
  }
  return result;
}

function storageUsage(directory) {
  let total = 0;
  const walk = (path) => {
    for (const entry of readdirSync(path, { withFileTypes: true })) {
      const child = join(path, entry.name);
      if (entry.isDirectory()) walk(child);
      else total += statSync(child).size;
    }
  };
  walk(directory);
  return total;
}

async function handleWebhook(request, response) {
  if (!process.env.STRIPE_WEBHOOK_SECRET) throw new HttpError(503, "Stripe webhooks are not configured.");
  const rawBody = await readBody(request, 1024 * 1024);
  if (!verifyStripeSignature(rawBody, request.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET)) {
    throw new HttpError(400, "Invalid Stripe signature.");
  }
  let event;
  try {
    event = JSON.parse(rawBody.toString("utf8"));
  } catch {
    throw new HttpError(400, "Invalid webhook event.");
  }
  if (!event.id || !event.type) throw new HttpError(400, "Invalid webhook event.");
  const object = event.data?.object || {};
  let stripeFeeCents = null;
  if (event.type === "charge.succeeded" && object.payment_intent && object.balance_transaction) {
    if (typeof object.balance_transaction === "object") {
      stripeFeeCents = Number.isInteger(object.balance_transaction.fee) ? object.balance_transaction.fee : null;
    } else if (process.env.STRIPE_SECRET_KEY) {
      const balanceTransaction = await stripeRequest(`balance_transactions/${object.balance_transaction}`, null, "GET");
      stripeFeeCents = Number.isInteger(balanceTransaction.fee) ? balanceTransaction.fee : null;
    }
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const inserted = db.prepare(
      "INSERT OR IGNORE INTO webhook_events (stripe_event_id, event_type) VALUES (?, ?)",
    ).run(event.id, event.type);
    if (inserted.changes === 0) {
      db.exec("COMMIT");
      return json(response, 200, { received: true, duplicate: true });
    }

    if (["checkout.session.completed", "checkout.session.async_payment_succeeded"].includes(event.type) && object.payment_status === "paid") {
      const orderId = object.metadata?.order_id;
      const order = orderId && db.prepare("SELECT * FROM orders WHERE id = ?").get(orderId);
      if (order && order.status === "pending") {
        if (object.amount_total !== order.total_cents || object.currency !== "eur") {
          throw new Error("Stripe checkout total does not match the stored order.");
        }
        db.prepare(
          `UPDATE orders SET status = 'paid', stripe_payment_intent_id = ?, updated_at = ?
           WHERE id = ? AND status = 'pending'`,
        ).run(object.payment_intent || null, new Date().toISOString(), order.id);
        db.prepare(
          `INSERT OR IGNORE INTO payments
           (id, order_id, stripe_event_id, event_type, gross_cents, commission_cents, photographer_cents)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).run(randomUUID(), order.id, event.id, event.type, order.total_cents, order.commission_cents, order.photographer_cents);
        if (order.stripe_fee_cents !== null) db.prepare("UPDATE payments SET stripe_fee_cents = ? WHERE order_id = ?")
          .run(order.stripe_fee_cents, order.id);
      }
    } else if (event.type === "charge.succeeded" && stripeFeeCents !== null) {
      const order = db.prepare("SELECT id FROM orders WHERE stripe_payment_intent_id = ?").get(object.payment_intent);
      if (order) {
        db.prepare("UPDATE orders SET stripe_fee_cents = ? WHERE id = ?").run(stripeFeeCents, order.id);
        db.prepare("UPDATE payments SET stripe_fee_cents = ? WHERE order_id = ?").run(stripeFeeCents, order.id);
      }
    } else if (event.type === "checkout.session.async_payment_failed") {
      const orderId = object.metadata?.order_id;
      if (orderId) db.prepare(
        "UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'",
      ).run(new Date().toISOString(), orderId);
    } else if (event.type === "checkout.session.expired") {
      const orderId = object.metadata?.order_id;
      if (orderId) db.prepare(
        "UPDATE orders SET status = 'cancelled', updated_at = ? WHERE id = ? AND status = 'pending'",
      ).run(new Date().toISOString(), orderId);
    } else if (event.type === "charge.refunded") {
      const paymentIntentId = object.payment_intent;
      const order = paymentIntentId && db.prepare("SELECT * FROM orders WHERE stripe_payment_intent_id = ?").get(paymentIntentId);
      if (order) {
        const refundItems = object.refunds?.data?.length
          ? object.refunds.data
          : [{ id: event.id, amount: object.amount_refunded || object.amount || order.total_cents }];
        const insertRefund = db.prepare(
          "INSERT OR IGNORE INTO refunds (id, order_id, stripe_refund_id, amount_cents, status) VALUES (?, ?, ?, ?, 'succeeded')",
        );
        const updateRefund = db.prepare(
          "UPDATE refunds SET status = 'succeeded' WHERE stripe_refund_id = ? AND order_id = ?",
        );
        for (const refund of refundItems) {
          if (!refund.id || !Number.isInteger(refund.amount) || refund.amount <= 0) continue;
          insertRefund.run(randomUUID(), order.id, refund.id, refund.amount);
          updateRefund.run(refund.id, order.id);
        }
        const refundedCents = db.prepare(
          "SELECT COALESCE(SUM(amount_cents), 0) AS total FROM refunds WHERE order_id = ? AND status = 'succeeded'",
        ).get(order.id).total;
        if (refundedCents >= order.total_cents) {
          db.prepare("UPDATE orders SET status = 'refunded', updated_at = ? WHERE id = ?")
            .run(new Date().toISOString(), order.id);
        }
      }
    } else if (event.type === "charge.dispute.created") {
      const paymentIntentId = object.payment_intent;
      if (paymentIntentId) db.prepare(
        "UPDATE orders SET status = 'disputed', updated_at = ? WHERE stripe_payment_intent_id = ?",
      ).run(new Date().toISOString(), paymentIntentId);
    } else if (event.type === "charge.dispute.closed") {
      const paymentIntentId = object.payment_intent;
      if (paymentIntentId && object.status === "won") db.prepare(
        "UPDATE orders SET status = 'paid', updated_at = ? WHERE stripe_payment_intent_id = ? AND status = 'disputed'",
      ).run(new Date().toISOString(), paymentIntentId);
    } else if (event.type === "transfer.created" || event.type === "transfer.reversed") {
      const orderId = object.transfer_group;
      const order = orderId && db.prepare("SELECT id FROM orders WHERE id = ?").get(orderId);
      if (order && object.id) {
        db.prepare(
          `INSERT INTO transfers (id, order_id, stripe_transfer_id, amount_cents, status)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(stripe_transfer_id) DO UPDATE SET status = excluded.status`,
        ).run(randomUUID(), order.id, object.id, object.amount, event.type === "transfer.reversed" ? "reversed" : "pending");
      }
    } else if (["payout.created", "payout.paid", "payout.failed"].includes(event.type)) {
      const photographer = event.account && db.prepare("SELECT id FROM users WHERE stripe_account_id = ?").get(event.account);
      const statuses = { "payout.created": "pending", "payout.paid": "paid", "payout.failed": "failed" };
      if (photographer && object.id) {
        db.prepare(
          `INSERT INTO payouts (id, photographer_id, stripe_payout_id, amount_cents, status)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(stripe_payout_id) DO UPDATE SET amount_cents = excluded.amount_cents, status = excluded.status`,
        ).run(randomUUID(), photographer.id, object.id, object.amount, statuses[event.type]);
      }
    } else if (event.type === "account.updated") {
      const account = db.prepare("SELECT id FROM users WHERE stripe_account_id = ?").get(object.id);
      if (account) {
        const complete = object.details_submitted && object.charges_enabled && object.payouts_enabled;
        db.prepare("UPDATE users SET stripe_onboarding_complete = ? WHERE id = ?").run(complete ? 1 : 0, account.id);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  json(response, 200, { received: true });
}

async function handleApi(request, response, url) {
  const method = request.method || "GET";
  const pathname = url.pathname;
  if (method !== "GET") requireSameOrigin(request);

  if (pathname === "/api/stripe/webhook" && method === "POST") {
    return handleWebhook(request, response);
  }
  if (pathname === "/api/config" && method === "GET") {
    return json(response, 200, {
      stripeEnabled: Boolean(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_WEBHOOK_SECRET),
      supportEmail: getSetting("support_email") || "",
      defaultLanguage: getSetting("default_language") || "en",
    });
  }
  if (pathname === "/api/packages" && method === "GET") {
    return json(response, 200, { packages: PACKAGES });
  }

  if (pathname === "/api/auth/register" && method === "POST") {
    rateLimit(`register:${request.socket.remoteAddress}`, 6, 60 * 60 * 1000);
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    const displayName = String(body.displayName || "").trim();
    const password = String(body.password || "");
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new HttpError(400, "Enter a valid email address.");
    if (displayName.length < 2 || displayName.length > 80) throw new HttpError(400, "Your display name must be 2–80 characters.");
    if (password.length < 12 || password.length > 256) throw new HttpError(400, "Use a password with at least 12 characters.");
    if (db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) throw new HttpError(409, "An account with that email already exists.");
    const salt = randomBytes(16).toString("hex");
    const passwordHash = scryptSync(password, salt, 64).toString("hex");
    const userId = randomUUID();
    db.prepare(
      `INSERT INTO users (id, email, display_name, password_hash, password_salt, role, status)
       VALUES (?, ?, ?, ?, ?, 'photographer', 'pending')`,
    ).run(userId, email, displayName, passwordHash, salt);
    logAudit(userId, "photographer_registered", "user", userId);
    const authToken = makeOpaqueToken();
    db.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(authToken), userId, new Date(Date.now() + 7 * 86400000).toISOString(),
    );
    setCookie(response, AUTH_COOKIE, authToken, { maxAge: 7 * 86400 });
    return json(response, 201, { user: { id: userId, email, displayName, role: "photographer", status: "pending" } });
  }

  if (pathname === "/api/auth/login" && method === "POST") {
    rateLimit(`login:${request.socket.remoteAddress}`, 10, 15 * 60 * 1000);
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");
    const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (!user || !passwordMatches(user, password)) throw new HttpError(401, "Email or password is incorrect.");
    const token = makeOpaqueToken();
    db.prepare("INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token), user.id, new Date(Date.now() + 7 * 86400000).toISOString(),
    );
    setCookie(response, AUTH_COOKIE, token, { maxAge: 7 * 86400 });
    return json(response, 200, { user: safeUser(user) });
  }

  if (pathname === "/api/auth/password-reset" && method === "POST") {
    rateLimit(`password-reset:${request.socket.remoteAddress}`, 4, 60 * 60 * 1000);
    if (!process.env.RESEND_API_KEY || !process.env.STREETFRAME_FROM_EMAIL) {
      throw new HttpError(503, "Password recovery email is not configured. Contact the platform administrator.");
    }
    const body = await readJson(request);
    const email = String(body.email || "").trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw new HttpError(400, "Enter a valid email address.");
    const user = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (user) {
      const token = makeOpaqueToken();
      db.prepare("DELETE FROM password_reset_tokens WHERE user_id = ?").run(user.id);
      db.prepare("INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
        .run(hashToken(token), user.id, new Date(Date.now() + 60 * 60 * 1000).toISOString());
      const baseUrl = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
      try {
        await sendPasswordResetEmail({
          to: email,
          url: `${baseUrl}/?reset=${encodeURIComponent(token)}`,
          apiKey: process.env.RESEND_API_KEY,
          from: process.env.STREETFRAME_FROM_EMAIL,
        });
      } catch (error) {
        db.prepare("DELETE FROM password_reset_tokens WHERE token_hash = ?").run(hashToken(token));
        console.error("Password reset email delivery failed:", error.message);
      }
    }
    return json(response, 202, {
      message: "If an account exists, reset instructions will be delivered when email service is available.",
    });
  }

  if (pathname === "/api/auth/password-reset/confirm" && method === "POST") {
    rateLimit(`password-reset-confirm:${request.socket.remoteAddress}`, 10, 60 * 60 * 1000);
    const body = await readJson(request);
    const token = String(body.token || "");
    const password = String(body.password || "");
    if (password.length < 12 || password.length > 256) throw new HttpError(400, "Use a password with at least 12 characters.");
    const reset = db.prepare(
      "SELECT user_id FROM password_reset_tokens WHERE token_hash = ? AND used_at IS NULL AND expires_at > ?",
    ).get(hashToken(token), new Date().toISOString());
    if (!reset) throw new HttpError(400, "This reset link is invalid or has expired. Request a new one.");
    const salt = randomBytes(16).toString("hex");
    const passwordHash = scryptSync(password, salt, 64).toString("hex");
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare("UPDATE users SET password_hash = ?, password_salt = ? WHERE id = ?")
        .run(passwordHash, salt, reset.user_id);
      db.prepare("UPDATE password_reset_tokens SET used_at = ? WHERE token_hash = ?")
        .run(new Date().toISOString(), hashToken(token));
      db.prepare("DELETE FROM auth_sessions WHERE user_id = ?").run(reset.user_id);
      db.prepare("DELETE FROM password_reset_tokens WHERE user_id = ? AND token_hash != ?")
        .run(reset.user_id, hashToken(token));
      logAudit(reset.user_id, "password_reset", "user", reset.user_id);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/auth/logout" && method === "POST") {
    const token = parseCookies(request)[AUTH_COOKIE];
    if (token) db.prepare("DELETE FROM auth_sessions WHERE token_hash = ?").run(hashToken(token));
    setCookie(response, AUTH_COOKIE, "", { maxAge: 0 });
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/me" && method === "GET") {
    const user = getUser(request);
    return json(response, 200, { user: user ? safeUser(user) : null });
  }

  if (pathname === "/api/photographer/profile" && method === "GET") {
    const user = requireUser(request, "photographer");
    const profile = db.prepare(
      "SELECT display_name AS displayName, email, contact_info AS contactInfo, profile_photo_path AS profilePhotoPath FROM users WHERE id = ?",
    ).get(user.id);
    return json(response, 200, {
      profile: {
        displayName: profile.displayName,
        email: profile.email,
        contactInfo: profile.contactInfo,
        profilePhotoUrl: profile.profilePhotoPath ? "/api/photographer/profile/photo" : null,
      },
    });
  }

  if (pathname === "/api/photographer/profile" && method === "PATCH") {
    const user = requireUser(request, "photographer");
    const body = await readJson(request);
    const displayName = String(body.displayName || "").trim();
    const contactInfo = String(body.contactInfo || "").trim();
    if (displayName.length < 2 || displayName.length > 80) throw new HttpError(400, "Display name must be 2–80 characters.");
    if (contactInfo.length > 500) throw new HttpError(400, "Contact information must be 500 characters or fewer.");
    db.prepare("UPDATE users SET display_name = ?, contact_info = ? WHERE id = ?")
      .run(displayName, contactInfo, user.id);
    logAudit(user.id, "profile_updated", "user", user.id);
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/photographer/profile/photo" && method === "GET") {
    const user = requireUser(request, "photographer");
    const profile = db.prepare("SELECT profile_photo_path FROM users WHERE id = ?").get(user.id);
    if (!profile.profile_photo_path) throw new HttpError(404, "No profile photograph has been uploaded.");
    return sendPrivateFile(response, profile.profile_photo_path);
  }

  if (pathname === "/api/photographer/profile/photo" && method === "POST") {
    const user = requireUser(request, "photographer");
    const contentType = request.headers["content-type"]?.split(";")[0];
    if (!["image/jpeg", "image/png"].includes(contentType)) throw new HttpError(415, "Upload a JPEG or PNG profile photograph.");
    const image = await readBody(request, 5 * 1024 * 1024);
    try {
      const metadata = await sharp(image, { limitInputPixels: 25_000_000 }).metadata();
      if (!["jpeg", "png"].includes(metadata.format)) throw new HttpError(400, "This file is not a valid JPEG or PNG image.");
      const avatar = await sharp(image, { limitInputPixels: 25_000_000 })
        .rotate().resize(512, 512, { fit: "cover" }).jpeg({ quality: 82 }).toBuffer();
      const avatarDirectory = join(storageDir, user.id, "profile");
      mkdirSync(avatarDirectory, { recursive: true, mode: 0o700 });
      chmodSync(avatarDirectory, 0o700);
      const avatarPath = join(avatarDirectory, `${randomUUID()}.jpg`);
      writeFileSync(avatarPath, avatar, { mode: 0o600, flag: "wx" });
      const oldPath = db.prepare("SELECT profile_photo_path FROM users WHERE id = ?").get(user.id).profile_photo_path;
      db.prepare("UPDATE users SET profile_photo_path = ? WHERE id = ?").run(avatarPath, user.id);
      if (oldPath) {
        try { unlinkSync(oldPath); } catch (error) { if (error.code !== "ENOENT") console.error("Old profile photo cleanup failed."); }
      }
      logAudit(user.id, "profile_photo_updated", "user", user.id);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, "We couldn't process this profile photograph.");
    }
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/gallery/access" && method === "POST") {
    rateLimit(`gallery:${request.socket.remoteAddress}`, 8, 10 * 60 * 1000);
    const { code } = await readJson(request);
    const cleanCode = String(code || "").trim();
    if (cleanCode.length < 8 || cleanCode.length > 32) throw new HttpError(404, "We couldn't find that gallery. Check the code and try again.");
    const session = db.prepare("SELECT id, status, expires_at FROM photo_sessions WHERE access_code_hash = ?").get(hashAccessCode(cleanCode));
    if (!session || session.status !== "published" || session.expires_at <= new Date().toISOString()) {
      throw new HttpError(404, "We couldn't find that gallery. Check the code and try again.");
    }
    const token = makeOpaqueToken();
    db.prepare("INSERT INTO gallery_tokens (token_hash, session_id, expires_at) VALUES (?, ?, ?)").run(
      hashToken(token), session.id, new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString(),
    );
    setCookie(response, GALLERY_COOKIE, token, { maxAge: 2 * 60 * 60 });
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/gallery" && method === "GET") {
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const photos = publicPhotoRows(gallery.id).map((photo) => ({
      id: photo.id,
      name: photo.name,
      previewUrl: `/api/photos/${photo.id}/preview`,
    }));
    return json(response, 200, {
      gallery: {
        id: gallery.id,
        title: gallery.title,
        location: gallery.location,
        photographer: gallery.photographerName,
        expiresAt: gallery.expiresAt,
        photos,
      },
    });
  }

  if (pathname === "/api/photographer/sessions" && method === "GET") {
    const user = requireUser(request, "photographer");
    const search = String(url.searchParams.get("q") || "").trim();
    const accessCodeHash = search.toUpperCase().startsWith("SF-") ? hashAccessCode(search) : "";
    const sessions = db.prepare(
      `SELECT s.id, s.title, s.location, s.code_suffix AS codeSuffix, s.status,
              s.publish_deadline AS publishDeadline, s.expires_at AS expiresAt, s.created_at AS createdAt,
              (SELECT COUNT(*) FROM photos p WHERE p.session_id = s.id AND p.deleted_at IS NULL) AS photoCount,
              (SELECT COALESCE(SUM(o.total_cents), 0) FROM orders o WHERE o.session_id = s.id AND o.status = 'paid') AS salesCents
       FROM photo_sessions s WHERE s.photographer_id = ?
         AND (? = '' OR s.title LIKE ? OR s.location LIKE ? OR s.created_at LIKE ? OR s.code_suffix LIKE ? OR s.access_code_hash = ?)
       ORDER BY s.created_at DESC`,
    ).all(user.id, search, `%${search}%`, `%${search}%`, `%${search}%`, `%${search.slice(-4)}%`, accessCodeHash);
    return json(response, 200, { sessions });
  }

  if (pathname === "/api/photographer/sessions" && method === "POST") {
    const user = requireUser(request, "photographer");
    if (user.status !== "approved") throw new HttpError(403, "Your photographer application must be approved before creating sessions.");
    const body = await readJson(request);
    const title = String(body.title || "").trim();
    const location = String(body.location || "").trim();
    if (title.length < 2 || title.length > 100) throw new HttpError(400, "Session name must be 2–100 characters.");
    if (location.length > 100) throw new HttpError(400, "Location must be 100 characters or fewer.");
    const retentionDaysSetting = getNumberSetting("gallery_retention_days", retentionDays);
    const deletionGraceDaysSetting = getNumberSetting("photo_deletion_grace_days", deletionGraceDays);
    const id = randomUUID();
    let accessCode;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      accessCode = newAccessCode();
      try {
        db.prepare(
          `INSERT INTO photo_sessions
           (id, photographer_id, title, location, access_code_hash, code_suffix, status, publish_deadline, expires_at, delete_after)
           VALUES (?, ?, ?, ?, ?, ?, 'created', ?, ?, ?)`,
        ).run(
          id, user.id, title, location, hashAccessCode(accessCode), accessCode.slice(-4),
          new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString(),
          new Date(Date.now() + retentionDaysSetting * 86400000).toISOString(),
          new Date(Date.now() + (retentionDaysSetting + deletionGraceDaysSetting) * 86400000).toISOString(),
        );
        break;
      } catch (error) {
        if (attempt === 3 || !String(error.message).includes("UNIQUE")) throw error;
      }
    }
    logAudit(user.id, "session_created", "session", id);
    return json(response, 201, { session: { id, title, location, status: "created" }, accessCode });
  }

  const uploadMatch = pathname.match(/^\/api\/photographer\/sessions\/([0-9a-f-]{36})\/photos$/i);
  if (uploadMatch && method === "POST") {
    const user = requireUser(request, "photographer");
    const session = db.prepare("SELECT * FROM photo_sessions WHERE id = ? AND photographer_id = ?").get(uploadMatch[1], user.id);
    if (!session) throw new HttpError(404, "Session not found.");
    if (session.status === "published" || session.status === "archived" || session.status === "expired") {
      throw new HttpError(409, "This session is not accepting uploads.");
    }
    if (request.headers["content-type"]?.split(";")[0] !== "image/jpeg") {
      throw new HttpError(415, "Upload a JPEG photograph.");
    }
    const image = await readBody(request, MAX_IMAGE_BYTES);
    if (image.length < 4 || image[0] !== 0xff || image[1] !== 0xd8 || image.at(-2) !== 0xff || image.at(-1) !== 0xd9) {
      throw new HttpError(400, "This file is not a valid JPEG photograph.");
    }
    const id = randomUUID();
    const photographerFolder = resolve(storageDir, user.id, session.id);
    if (!photographerFolder.startsWith(`${storageDir}${process.platform === "win32" ? "\\" : "/"}`)) {
      throw new HttpError(400, "Invalid storage path.");
    }
    const originals = join(photographerFolder, "originals");
    const previews = join(photographerFolder, "previews");
    mkdirSync(originals, { recursive: true, mode: 0o700 });
    mkdirSync(previews, { recursive: true, mode: 0o700 });
    const originalPath = join(originals, `${id}.jpg`);
    const previewPath = join(previews, `${id}.jpg`);
    db.prepare("UPDATE photo_sessions SET status = 'processing', updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), session.id);
    try {
      const metadata = await sharp(image, { limitInputPixels: 100_000_000 }).metadata();
      if (metadata.format !== "jpeg") throw new HttpError(400, "This file is not a valid JPEG photograph.");
      const { data: resized, info } = await sharp(image, { limitInputPixels: 100_000_000 })
        .rotate()
        .resize({ width: 1400, height: 1400, fit: "inside", withoutEnlargement: true })
        .jpeg({ quality: 76 })
        .toBuffer({ resolveWithObject: true });
      const tileWidth = Math.min(420, info.width);
      const tileHeight = Math.min(160, info.height);
      const fontSize = Math.max(7, Math.min(32, tileWidth / 10));
      const watermark = Buffer.from(
        `<svg width="${tileWidth}" height="${tileHeight}" xmlns="http://www.w3.org/2000/svg"><g transform="rotate(-24 ${tileWidth / 2} ${tileHeight / 2})" fill="white" fill-opacity=".78" font-family="Arial,sans-serif" font-size="${fontSize}" font-weight="700" letter-spacing="1"><text x="3" y="${tileHeight * 0.42}">STREETFRAME</text><text x="3" y="${tileHeight * 0.78}">PREVIEW ONLY</text></g></svg>`,
      );
      const preview = await sharp(resized)
        .composite([{ input: watermark, tile: true, blend: "over" }])
        .jpeg({ quality: 76 })
        .toBuffer();
      writeFileSync(originalPath, image, { mode: 0o600, flag: "wx" });
      writeFileSync(previewPath, preview, { mode: 0o600, flag: "wx" });
      const originalName = String(request.headers["x-file-name"] || "photograph.jpg")
        .replace(/[^\p{L}\p{N}._ -]/gu, "").slice(0, 120) || "photograph.jpg";
      db.prepare(
        "INSERT INTO photos (id, session_id, original_path, preview_path, original_name, byte_size) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(id, session.id, originalPath, previewPath, originalName, image.length);
      db.prepare("UPDATE photo_sessions SET status = 'awaiting_upload', updated_at = ? WHERE id = ?")
        .run(new Date().toISOString(), session.id);
      logAudit(user.id, "photo_uploaded", "photo", id, { sessionId: session.id, bytes: image.length });
    } catch (error) {
      db.prepare("UPDATE photo_sessions SET status = ?, updated_at = ? WHERE id = ?")
        .run(session.status, new Date().toISOString(), session.id);
      for (const path of [originalPath, previewPath]) {
        try { unlinkSync(path); } catch (cleanupError) { if (cleanupError.code !== "ENOENT") console.error("Photo cleanup failed."); }
      }
      if (error instanceof HttpError) throw error;
      console.error("Photo processing failed:", error.message);
      throw new HttpError(500, "We couldn't process this photograph. Please retry the upload.");
    }
    return json(response, 201, { photo: { id, previewUrl: `/api/photos/${id}/preview` } });
  }

  const publishMatch = pathname.match(/^\/api\/photographer\/sessions\/([0-9a-f-]{36})\/publish$/i);
  if (publishMatch && method === "POST") {
    const user = requireUser(request, "photographer");
    const session = db.prepare("SELECT * FROM photo_sessions WHERE id = ? AND photographer_id = ?").get(publishMatch[1], user.id);
    if (!session) throw new HttpError(404, "Session not found.");
    if (["archived", "expired"].includes(session.status)) throw new HttpError(409, "Archived or expired sessions cannot be published.");
    const photoCount = db.prepare("SELECT COUNT(*) AS count FROM photos WHERE session_id = ?").get(session.id).count;
    if (photoCount < 1) throw new HttpError(400, "Upload at least one photograph before publishing.");
    db.prepare("UPDATE photo_sessions SET status = 'published', published_at = ?, updated_at = ? WHERE id = ?")
      .run(new Date().toISOString(), new Date().toISOString(), session.id);
    logAudit(user.id, "session_published", "session", session.id);
    return json(response, 200, { ok: true });
  }

  const editSessionMatch = pathname.match(/^\/api\/photographer\/sessions\/([0-9a-f-]{36})$/i);
  if (editSessionMatch && method === "PATCH") {
    const user = requireUser(request, "photographer");
    const session = db.prepare("SELECT * FROM photo_sessions WHERE id = ? AND photographer_id = ?").get(editSessionMatch[1], user.id);
    if (!session) throw new HttpError(404, "Session not found.");
    if (session.status === "archived" || session.status === "expired") throw new HttpError(409, "This session can no longer be edited.");
    const body = await readJson(request);
    const title = String(body.title || "").trim();
    const location = String(body.location || "").trim();
    if (title.length < 2 || title.length > 100) throw new HttpError(400, "Session name must be 2–100 characters.");
    if (location.length > 100) throw new HttpError(400, "Location must be 100 characters or fewer.");
    db.prepare("UPDATE photo_sessions SET title = ?, location = ?, updated_at = ? WHERE id = ? AND photographer_id = ?")
      .run(title, location, new Date().toISOString(), session.id, user.id);
    logAudit(user.id, "session_updated", "session", session.id);
    return json(response, 200, { ok: true });
  }

  const archiveMatch = pathname.match(/^\/api\/photographer\/sessions\/([0-9a-f-]{36})\/archive$/i);
  if (archiveMatch && method === "POST") {
    const user = requireUser(request, "photographer");
    const graceDays = getNumberSetting("photo_deletion_grace_days", deletionGraceDays);
    const deleteAfter = new Date(Date.now() + graceDays * 86400000).toISOString();
    const result = db.prepare(
      "UPDATE photo_sessions SET status = 'archived', delete_after = ?, updated_at = ? WHERE id = ? AND photographer_id = ? AND status != 'archived'",
    ).run(deleteAfter, new Date().toISOString(), archiveMatch[1], user.id);
    if (!result.changes) throw new HttpError(404, "Session not found.");
    logAudit(user.id, "session_archived", "session", archiveMatch[1]);
    return json(response, 200, { ok: true });
  }

  const previewMatch = pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/preview$/i);
  if (previewMatch && method === "GET") {
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const photo = db.prepare("SELECT preview_path FROM photos WHERE id = ? AND session_id = ? AND deleted_at IS NULL").get(previewMatch[1], gallery.id);
    if (!photo) throw new HttpError(404, "Photograph not found.");
    return sendPrivateFile(response, photo.preview_path);
  }

  const checkoutStatusMatch = pathname.match(/^\/api\/checkout\/([0-9a-f-]{36})\/status$/i);
  if (checkoutStatusMatch && method === "GET") {
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const order = db.prepare("SELECT id, status FROM orders WHERE id = ? AND session_id = ?").get(checkoutStatusMatch[1], gallery.id);
    if (!order) throw new HttpError(404, "Order not found.");
    return json(response, 200, { status: order.status });
  }

  const checkoutItemsMatch = pathname.match(/^\/api\/checkout\/([0-9a-f-]{36})\/items$/i);
  if (checkoutItemsMatch && method === "GET") {
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const order = db.prepare("SELECT id FROM orders WHERE id = ? AND session_id = ? AND status = 'paid'")
      .get(checkoutItemsMatch[1], gallery.id);
    if (!order) throw new HttpError(403, "Verified payment is required.");
    const items = db.prepare("SELECT photo_id AS photoId FROM order_items WHERE order_id = ?").all(order.id);
    return json(response, 200, { photoIds: items.map(({ photoId }) => photoId) });
  }

  const downloadMatch = pathname.match(/^\/api\/photos\/([0-9a-f-]{36})\/download$/i);
  if (downloadMatch && method === "GET") {
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const photo = db.prepare(
      `SELECT p.original_path, p.original_name FROM photos p
       JOIN order_items i ON i.photo_id = p.id JOIN orders o ON o.id = i.order_id
       WHERE p.id = ? AND p.session_id = ? AND o.session_id = ? AND o.status = 'paid' AND p.deleted_at IS NULL
       LIMIT 1`,
    ).get(downloadMatch[1], gallery.id, gallery.id);
    if (!photo) throw new HttpError(403, "This original is available only after verified payment for this photograph.");
    const safeName = basename(photo.original_name).replace(/[^\x20-\x7e]|["\r\n]/g, "_");
    return sendPrivateFile(response, photo.original_path, safeName);
  }

  if (pathname === "/api/checkout" && method === "POST") {
    if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
      throw new HttpError(503, "Payments are unavailable until Stripe Checkout and webhooks are configured.");
    }
    const gallery = getGallery(request);
    if (!gallery) throw new HttpError(401, "Enter your session code to view this private gallery.");
    const body = await readJson(request);
    const photoIds = publicPhotoRows(gallery.id).map(({ id }) => id);
    let amounts;
    try {
      amounts = createOrderAmounts(body.packageId, body.photoIds, photoIds);
    } catch (error) {
      throw new HttpError(400, error.message);
    }
    const photographer = db.prepare("SELECT * FROM users WHERE id = ?").get(gallery.photographerId);
    if (!photographer || photographer.status !== "approved" || !photographer.stripe_account_id || !photographer.stripe_onboarding_complete) {
      throw new HttpError(503, "This photographer is not ready to accept online payments.");
    }
    const customerEmail = body.email ? String(body.email).trim().toLowerCase() : null;
    if (customerEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail)) throw new HttpError(400, "Enter a valid email address.");
    const orderId = randomUUID();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        `INSERT INTO orders (id, photographer_id, session_id, package_id, customer_email, status, total_cents, commission_cents, photographer_cents)
         VALUES (?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      ).run(orderId, gallery.photographerId, gallery.id, amounts.packageId, customerEmail, amounts.totalCents, amounts.commissionCents, amounts.photographerCents);
      const insertItem = db.prepare("INSERT INTO order_items (order_id, photo_id) VALUES (?, ?)");
      for (const photoId of amounts.photoIds) insertItem.run(orderId, photoId);
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    const pack = PACKAGES.find(({ id }) => id === amounts.packageId);
    const baseUrl = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
    const params = new URLSearchParams({
      mode: "payment",
      success_url: `${baseUrl}/?payment=success&order=${orderId}`,
      cancel_url: `${baseUrl}/?payment=cancel&order=${orderId}`,
      "line_items[0][price_data][currency]": "eur",
      "line_items[0][price_data][unit_amount]": String(amounts.totalCents),
      "line_items[0][price_data][product_data][name]": pack.label,
      "line_items[0][quantity]": "1",
      "payment_intent_data[application_fee_amount]": String(amounts.commissionCents),
      "payment_intent_data[transfer_data][destination]": photographer.stripe_account_id,
      "payment_intent_data[transfer_group]": orderId,
      "payment_intent_data[metadata][order_id]": orderId,
      "metadata[order_id]": orderId,
      ...(customerEmail ? { customer_email: customerEmail } : {}),
    });
    try {
      const checkout = await stripeRequest("checkout/sessions", params);
      db.prepare("UPDATE orders SET stripe_checkout_session_id = ? WHERE id = ?").run(checkout.id, orderId);
      return json(response, 201, { url: checkout.url });
    } catch (error) {
      db.prepare("UPDATE orders SET status = 'failed', updated_at = ? WHERE id = ? AND status = 'pending'")
        .run(new Date().toISOString(), orderId);
      throw error;
    }
  }

  const connectMatch = pathname === "/api/photographer/connect" && method === "POST";
  if (connectMatch) {
    const user = requireUser(request, "photographer");
    if (user.status !== "approved") throw new HttpError(403, "Your application must be approved before payment onboarding.");
    const accountParams = new URLSearchParams({
      type: "express",
      country: "ES",
      email: user.email,
      "capabilities[card_payments][requested]": "true",
      "capabilities[transfers][requested]": "true",
    });
    let accountId = user.stripeAccountId;
    if (!accountId) {
      const account = await stripeRequest("accounts", accountParams);
      accountId = account.id;
      db.prepare("UPDATE users SET stripe_account_id = ? WHERE id = ?").run(accountId, user.id);
    }
    const baseUrl = (process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
    const link = await stripeRequest("account_links", new URLSearchParams({
      account: accountId,
      refresh_url: `${baseUrl}/?connect=refresh`,
      return_url: `${baseUrl}/?connect=return`,
      type: "account_onboarding",
    }));
    return json(response, 200, { url: link.url });
  }

  if (pathname === "/api/photographer/finance" && method === "GET") {
    const user = requireUser(request, "photographer");
    const summary = db.prepare(
      `SELECT COUNT(DISTINCT p.order_id) AS orderCount,
              COALESCE(SUM(p.gross_cents - COALESCE(r.refunded_cents, 0)), 0) AS salesCents,
              COALESCE(SUM(p.commission_cents - CAST((COALESCE(r.refunded_cents, 0) * p.commission_cents + p.gross_cents / 2) / p.gross_cents AS INTEGER)), 0) AS commissionCents,
              COALESCE(SUM(p.photographer_cents - CAST((COALESCE(r.refunded_cents, 0) * p.photographer_cents + p.gross_cents / 2) / p.gross_cents AS INTEGER)), 0) AS earningsCents,
              COALESCE(SUM(p.stripe_fee_cents), 0) AS processingFeesCents
       FROM payments p JOIN orders o ON o.id = p.order_id
       LEFT JOIN (SELECT order_id, SUM(amount_cents) AS refunded_cents FROM refunds WHERE status = 'succeeded' GROUP BY order_id) r ON r.order_id = o.id
       WHERE o.photographer_id = ?`,
    ).get(user.id);
    const history = db.prepare(
      `SELECT o.id,
              COALESCE(p.gross_cents - COALESCE(r.refunded_cents, 0), 0) AS totalCents,
              COALESCE(p.commission_cents - CAST((COALESCE(r.refunded_cents, 0) * p.commission_cents + p.gross_cents / 2) / p.gross_cents AS INTEGER), 0) AS commissionCents,
              COALESCE(p.photographer_cents - CAST((COALESCE(r.refunded_cents, 0) * p.photographer_cents + p.gross_cents / 2) / p.gross_cents AS INTEGER), 0) AS photographerCents,
              p.stripe_fee_cents AS stripeFeeCents,
              o.status, o.created_at AS createdAt,
              s.title AS sessionTitle
       FROM orders o JOIN photo_sessions s ON s.id = o.session_id
       LEFT JOIN payments p ON p.order_id = o.id
       LEFT JOIN (SELECT order_id, SUM(amount_cents) AS refunded_cents FROM refunds WHERE status = 'succeeded' GROUP BY order_id) r ON r.order_id = o.id
       WHERE o.photographer_id = ? ORDER BY o.created_at DESC LIMIT 100`,
    ).all(user.id);
    const payouts = db.prepare(
      `SELECT COALESCE(SUM(CASE WHEN status = 'pending' THEN amount_cents ELSE 0 END), 0) AS pendingCents,
              COALESCE(SUM(CASE WHEN status = 'paid' THEN amount_cents ELSE 0 END), 0) AS completedCents
       FROM payouts WHERE photographer_id = ?`,
    ).get(user.id);
    return json(response, 200, { summary, history, payouts });
  }

  if (pathname === "/api/admin/overview" && method === "GET") {
    requireUser(request, "admin");
    const photographers = db.prepare(
      `SELECT id, email, display_name AS displayName, status, created_at AS createdAt,
              stripe_onboarding_complete AS stripeOnboardingComplete FROM users WHERE role = 'photographer' ORDER BY created_at DESC`,
    ).all();
    const sessions = db.prepare(
      `SELECT s.id, s.title, s.location, s.status, s.created_at AS createdAt,
              s.publish_deadline AS publishDeadline, s.expires_at AS expiresAt,
              s.expires_at AS expiresAt, s.delete_after AS deleteAfter,
              u.display_name AS photographer, (SELECT COUNT(*) FROM photos p WHERE p.session_id = s.id AND p.deleted_at IS NULL) AS photoCount,
              (SELECT COALESCE(SUM(o.total_cents - COALESCE((SELECT SUM(r.amount_cents) FROM refunds r WHERE r.order_id = o.id AND r.status = 'succeeded'), 0)), 0)
               FROM orders o WHERE o.session_id = s.id AND EXISTS (SELECT 1 FROM payments pay WHERE pay.order_id = o.id)) AS salesCents
       FROM photo_sessions s JOIN users u ON u.id = s.photographer_id ORDER BY s.created_at DESC LIMIT 200`,
    ).all();
    const orders = db.prepare(
      `SELECT o.id, o.total_cents AS totalCents, o.commission_cents AS commissionCents, o.status,
              o.created_at AS createdAt, u.display_name AS photographer, s.title AS sessionTitle
       FROM orders o JOIN users u ON u.id = o.photographer_id JOIN photo_sessions s ON s.id = o.session_id
       ORDER BY o.created_at DESC LIMIT 200`,
    ).all();
    const revenue = db.prepare(
      `SELECT COALESCE(SUM(p.gross_cents - COALESCE(r.refunded_cents, 0)), 0) AS salesCents,
              COALESCE(SUM(p.commission_cents - CAST((COALESCE(r.refunded_cents, 0) * p.commission_cents + p.gross_cents / 2) / p.gross_cents AS INTEGER)), 0) AS commissionCents
       FROM payments p JOIN orders o ON o.id = p.order_id
       LEFT JOIN (SELECT order_id, SUM(amount_cents) AS refunded_cents FROM refunds WHERE status = 'succeeded' GROUP BY order_id) r ON r.order_id = o.id`,
    ).get();
    const pendingPayouts = db.prepare(
      "SELECT COALESCE(SUM(amount_cents), 0) AS cents FROM payouts WHERE status = 'pending'",
    ).get().cents;
    const activity = db.prepare(
      `SELECT a.action, a.target_type AS targetType, a.target_id AS targetId,
              a.created_at AS createdAt, u.display_name AS actor
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
       ORDER BY a.created_at DESC LIMIT 100`,
    ).all();
    const settings = Object.fromEntries(db.prepare("SELECT key, value FROM platform_settings").all().map(({ key, value }) => [key, value]));
    return json(response, 200, {
      photographers, sessions, orders, revenue, pendingPayouts, activity, settings,
      emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.STREETFRAME_FROM_EMAIL),
      storageBytes: storageUsage(storageDir),
    });
  }

  const photographerStatus = pathname.match(/^\/api\/admin\/photographers\/([0-9a-f-]{36})$/i);
  if (photographerStatus && method === "PATCH") {
    const admin = requireUser(request, "admin");
    const { status } = await readJson(request);
    if (!["approved", "rejected", "suspended"].includes(status)) throw new HttpError(400, "Choose an allowed account status.");
    const updated = db.prepare("UPDATE users SET status = ? WHERE id = ? AND role = 'photographer'").run(status, photographerStatus[1]);
    if (!updated.changes) throw new HttpError(404, "Photographer not found.");
    logAudit(admin.id, `photographer_${status}`, "user", photographerStatus[1]);
    return json(response, 200, { ok: true });
  }

  if (pathname === "/api/admin/settings" && method === "PATCH") {
    const admin = requireUser(request, "admin");
    const body = await readJson(request);
    const updates = [];
    if (Object.hasOwn(body, "galleryRetentionDays")) {
      const days = Number(body.galleryRetentionDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError(400, "Gallery retention must be 1–3650 days.");
      updates.push(["gallery_retention_days", String(days)]);
    }
    if (Object.hasOwn(body, "photoDeletionGraceDays")) {
      const days = Number(body.photoDeletionGraceDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650) throw new HttpError(400, "Deletion grace must be 1–3650 days.");
      updates.push(["photo_deletion_grace_days", String(days)]);
    }
    if (Object.hasOwn(body, "supportEmail")) {
      const email = String(body.supportEmail || "").trim().toLowerCase();
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new HttpError(400, "Enter a valid support email address.");
      updates.push(["support_email", email]);
    }
    if (Object.hasOwn(body, "defaultLanguage")) {
      if (!["en", "es"].includes(body.defaultLanguage)) throw new HttpError(400, "Choose English or Spanish.");
      updates.push(["default_language", body.defaultLanguage]);
    }
    if (!updates.length) throw new HttpError(400, "Choose a setting to update.");
    const save = db.prepare(
      "INSERT INTO platform_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
    );
    for (const [key, value] of updates) save.run(key, value, new Date().toISOString());
    logAudit(admin.id, "platform_settings_updated", "platform", null, { keys: updates.map(([key]) => key) });
    return json(response, 200, { ok: true });
  }

  const purgeMatch = pathname.match(/^\/api\/admin\/sessions\/([0-9a-f-]{36})\/purge$/i);
  if (purgeMatch && method === "POST") {
    const admin = requireUser(request, "admin");
    const session = db.prepare("SELECT id, status, delete_after AS deleteAfter FROM photo_sessions WHERE id = ?").get(purgeMatch[1]);
    if (!session) throw new HttpError(404, "Session not found.");
    if (!["expired", "archived"].includes(session.status) || session.deleteAfter > new Date().toISOString()) {
      throw new HttpError(409, "Photographs are still in their retention period and cannot be deleted yet.");
    }
    const photos = db.prepare(
      "SELECT id, original_path AS originalPath, preview_path AS previewPath, byte_size AS byteSize FROM photos WHERE session_id = ? AND deleted_at IS NULL",
    ).all(session.id);
    for (const photo of photos) {
      for (const filePath of [photo.originalPath, photo.previewPath]) {
        if (!filePath) continue;
        try { unlinkSync(filePath); } catch (error) {
          if (error.code !== "ENOENT") throw new HttpError(500, "Storage cleanup failed. No database records were removed.");
        }
      }
    }
    const deletedAt = new Date().toISOString();
    db.exec("BEGIN IMMEDIATE");
    try {
      db.prepare(
        "UPDATE photos SET original_path = NULL, preview_path = NULL, deleted_at = ? WHERE session_id = ? AND deleted_at IS NULL",
      ).run(deletedAt, session.id);
      logAudit(admin.id, "session_photos_deleted", "session", session.id, { photoCount: photos.length });
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    return json(response, 200, { deletedPhotos: photos.length });
  }

  const refundMatch = pathname.match(/^\/api\/admin\/orders\/([0-9a-f-]{36})\/refund$/i);
  if (refundMatch && method === "POST") {
    const admin = requireUser(request, "admin");
    const order = db.prepare("SELECT * FROM orders WHERE id = ?").get(refundMatch[1]);
    if (!order) throw new HttpError(404, "Order not found.");
    if (order.status !== "paid" || !order.stripe_payment_intent_id) {
      throw new HttpError(409, "Only verified, paid orders can be refunded.");
    }
    const params = new URLSearchParams({
      payment_intent: order.stripe_payment_intent_id,
      reverse_transfer: "true",
      refund_application_fee: "true",
      reason: "requested_by_customer",
    });
    const refund = await stripeRequest("refunds", params, "POST", `streetframe-refund-${order.id}`);
    db.prepare(
      "INSERT OR IGNORE INTO refunds (id, order_id, stripe_refund_id, amount_cents, status) VALUES (?, ?, ?, ?, ?)",
    ).run(randomUUID(), order.id, refund.id, refund.amount, refund.status === "succeeded" ? "succeeded" : "pending");
    logAudit(admin.id, "refund_requested", "order", order.id, { stripeRefundId: refund.id, amountCents: refund.amount });
    return json(response, 202, { status: refund.status, amountCents: refund.amount });
  }

  throw new HttpError(404, "Not found.");
}

function sendStatic(response, pathname) {
  const allowed = new Map([
    ["/", ["index.html", "text/html; charset=utf-8"]],
    ["/app.css", ["app.css", "text/css; charset=utf-8"]],
    ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
    ["/locales/en.json", ["locales/en.json", "application/json; charset=utf-8"]],
    ["/locales/es.json", ["locales/es.json", "application/json; charset=utf-8"]],
  ]);
  const file = allowed.get(pathname);
  if (!file) return false;
  response.writeHead(200, {
    "Content-Type": file[1],
    "Cache-Control": "no-cache",
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "strict-origin-when-cross-origin",
    "X-Frame-Options": "DENY",
    "X-Robots-Tag": "noindex, nofollow",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  });
  response.end(readFileSync(join(WEB_ROOT, file[0])));
  return true;
}

const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, `http://${request.headers.host || "localhost"}`);
    if (url.pathname.startsWith("/api/")) {
      await handleApi(request, response, url);
    } else if (request.method === "GET" && sendStatic(response, url.pathname)) {
      return;
    } else {
      throw new HttpError(404, "Not found.");
    }
  } catch (error) {
    if (response.headersSent) {
      response.destroy();
      return;
    }
    const status = error instanceof HttpError ? error.status : 500;
    if (status === 500 || status === 502) console.error("Request failed:", error.message);
    json(response, status, { error: status === 500 ? "Something went wrong. Please try again." : error.message });
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, "0.0.0.0", () => {
  console.log(`STREETFRAME listening on http://localhost:${port}`);
  if (!process.env.STRIPE_SECRET_KEY || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.log("Stripe is not configured; checkout and Connect onboarding are disabled.");
  }
});

process.on("SIGINT", () => {
  server.close(() => {
    clearInterval(expiryTimer);
    clearInterval(rateBucketCleanup);
    db.close();
    process.exit(0);
  });
});
process.on("SIGTERM", () => {
  server.close(() => {
    clearInterval(expiryTimer);
    clearInterval(rateBucketCleanup);
    db.close();
    process.exit(0);
  });
});
