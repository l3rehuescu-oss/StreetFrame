import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID, createHmac } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import sharp from "sharp";
import { hashToken } from "../src/domain.mjs";

async function unusedPort() {
  const probe = createServer();
  probe.listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function waitForServer(url, child) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (child.exitCode !== null) throw new Error("STREETFRAME server exited before becoming ready.");
    try {
      const response = await fetch(`${url}/api/config`);
      if (response.ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("STREETFRAME server did not start in time.");
}

function cookieFrom(response) {
  return response.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
}

async function request(base, path, { cookie, ...options } = {}) {
  const response = await fetch(`${base}${path}`, {
    ...options,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(options.body && !(options.body instanceof Buffer) ? { "Content-Type": "application/json" } : {}),
      ...options.headers,
    },
  });
  const contentType = response.headers.get("content-type") || "";
  const body = contentType.includes("application/json") ? await response.json() : await response.arrayBuffer();
  return { response, body, cookie: cookieFrom(response) };
}

test("photographer access is isolated and private gallery originals stay locked before verified payment", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "streetframe-test-"));
  const port = await unusedPort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ["--experimental-sqlite", "src/server.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: {
      ...process.env,
      PORT: String(port),
      BASE_URL: base,
      DATA_DIR: join(root, "data"),
      STORAGE_DIR: join(root, "storage"),
      STREETFRAME_ADMIN_EMAIL: "admin@example.test",
      STREETFRAME_ADMIN_PASSWORD: "a-very-long-test-password",
      RESEND_API_KEY: "",
      STREETFRAME_FROM_EMAIL: "",
      SUPPORT_EMAIL: "",
      STRIPE_SECRET_KEY: "",
      STRIPE_WEBHOOK_SECRET: "whsec_integration_test_secret",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  t.after(async () => {
    child.kill("SIGTERM");
    await new Promise((resolve) => child.once("exit", resolve));
    await rm(root, { recursive: true, force: true });
  });
  await waitForServer(base, child);
  const homepage = await request(base, "/");
  assert.equal(homepage.response.status, 200);
  assert.match(new TextDecoder().decode(homepage.body), /STREETFRAME — keep the moment/);
  assert.match(homepage.response.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await request(base, "/api/admin/overview")).response.status, 401);
  assert.deepEqual((await request(base, "/api/packages")).body.packages.map(({ priceCents }) => priceCents), [500, 1000, 3000, 5000]);
  assert.equal((await request(base, "/locales/es.json")).body["nav.how"], "Cómo funciona");

  const adminLogin = await request(base, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "admin@example.test", password: "a-very-long-test-password" }),
  });
  assert.equal(adminLogin.response.status, 200);
  const adminCookie = adminLogin.cookie;
  const settings = await request(base, "/api/admin/settings", {
    method: "PATCH", cookie: adminCookie,
    body: JSON.stringify({ galleryRetentionDays: "21", photoDeletionGraceDays: "7", supportEmail: "support@example.test", defaultLanguage: "es" }),
  });
  assert.equal(settings.response.status, 200);
  const config = await request(base, "/api/config");
  assert.equal(config.body.supportEmail, "support@example.test");
  assert.equal(config.body.defaultLanguage, "es");
  assert.equal((await request(base, "/api/admin/settings", {
    method: "PATCH", cookie: adminCookie, body: JSON.stringify({ galleryRetentionDays: 0 }),
  })).response.status, 400);

  const registerOne = await request(base, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: "one@example.test", displayName: "Photographer One", password: "first-long-test-password" }),
  });
  assert.equal(registerOne.response.status, 201);
  const photographerOne = registerOne.body.user.id;
  assert.equal((await request(base, "/api/photographer/sessions", {
    method: "POST", cookie: registerOne.cookie, body: JSON.stringify({ title: "Not approved" }),
  })).response.status, 403);

  const registerTwo = await request(base, "/api/auth/register", {
    method: "POST",
    body: JSON.stringify({ email: "two@example.test", displayName: "Photographer Two", password: "second-long-test-password" }),
  });
  assert.equal(registerTwo.response.status, 201);
  const photographerTwo = registerTwo.body.user.id;

  for (const id of [photographerOne, photographerTwo]) {
    const approval = await request(base, `/api/admin/photographers/${id}`, {
      method: "PATCH", cookie: adminCookie, body: JSON.stringify({ status: "approved" }),
    });
    assert.equal(approval.response.status, 200);
  }

  const twoLogin = await request(base, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "two@example.test", password: "second-long-test-password" }),
  });
  const oneLogin = await request(base, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "one@example.test", password: "first-long-test-password" }),
  });
  const oneCookie = oneLogin.cookie;
  const profile = await request(base, "/api/photographer/profile", { cookie: oneCookie });
  assert.equal(profile.body.profile.contactInfo, "");
  const profileUpdate = await request(base, "/api/photographer/profile", {
    method: "PATCH", cookie: oneCookie,
    body: JSON.stringify({ displayName: "Photographer One Updated", contactInfo: "hello@example.test" }),
  });
  assert.equal(profileUpdate.response.status, 200);
  const avatarBytes = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#ae7650" } }).png().toBuffer();
  const avatarUpload = await request(base, "/api/photographer/profile/photo", {
    method: "POST", cookie: oneCookie, headers: { "Content-Type": "image/png" }, body: avatarBytes,
  });
  assert.equal(avatarUpload.response.status, 200);
  const avatar = await request(base, "/api/photographer/profile/photo", { cookie: oneCookie });
  assert.equal(avatar.response.headers.get("content-type"), "image/jpeg");
  assert.equal((await request(base, "/api/photographer/profile/photo", { cookie: twoLogin.cookie })).response.status, 404);
  const create = await request(base, "/api/photographer/sessions", {
    method: "POST", cookie: oneCookie, body: JSON.stringify({ title: "Barcelona morning", location: "Barcelona" }),
  });
  assert.equal(create.response.status, 201);
  assert.match(create.body.accessCode, /^SF-/);
  assert.equal((await request(base, `/api/photographer/sessions?q=${encodeURIComponent(create.body.accessCode)}`, { cookie: oneCookie })).body.sessions.length, 1);
  const rename = await request(base, `/api/photographer/sessions/${create.body.session.id}`, {
    method: "PATCH", cookie: oneCookie, body: JSON.stringify({ title: "Barcelona sunrise", location: "Gothic Quarter" }),
  });
  assert.equal(rename.response.status, 200);

  const anotherPhotographersSessions = await request(base, "/api/photographer/sessions", { cookie: twoLogin.cookie });
  assert.deepEqual(anotherPhotographersSessions.body.sessions, []);
  const crossOwnerUpload = await request(base, `/api/photographer/sessions/${create.body.session.id}/photos`, {
    method: "POST", cookie: twoLogin.cookie, headers: { "Content-Type": "image/jpeg" }, body: Buffer.from([0xff, 0xd8, 0xff, 0xd9]),
  });
  assert.equal(crossOwnerUpload.response.status, 404);
  assert.equal((await request(base, "/api/photographer/sessions", { cookie: adminCookie })).response.status, 403);
  const archived = await request(base, "/api/photographer/sessions", {
    method: "POST", cookie: oneCookie, body: JSON.stringify({ title: "Test archive" }),
  });
  assert.equal(archived.response.status, 201);
  assert.equal((await request(base, `/api/photographer/sessions/${archived.body.session.id}/archive`, {
    method: "POST", cookie: oneCookie,
  })).response.status, 200);
  assert.equal((await request(base, `/api/photographer/sessions/${archived.body.session.id}/publish`, {
    method: "POST", cookie: oneCookie,
  })).response.status, 409);

  const image = await sharp({ create: { width: 120, height: 100, channels: 3, background: "#4b6755" } }).jpeg().toBuffer();
  const upload = await request(base, `/api/photographer/sessions/${create.body.session.id}/photos`, {
    method: "POST",
    cookie: oneCookie,
    headers: { "Content-Type": "image/jpeg", "X-File-Name": "street.jpg" },
    body: image,
  });
  assert.equal(upload.response.status, 201, upload.body.error);
  const publish = await request(base, `/api/photographer/sessions/${create.body.session.id}/publish`, {
    method: "POST", cookie: oneCookie,
  });
  assert.equal(publish.response.status, 200);

  const galleryAccess = await request(base, "/api/gallery/access", {
    method: "POST", body: JSON.stringify({ code: create.body.accessCode }),
  });
  assert.equal(galleryAccess.response.status, 200);
  const galleryCookie = galleryAccess.cookie;
  const gallery = await request(base, "/api/gallery", { cookie: galleryCookie });
  assert.equal(gallery.body.gallery.photos.length, 1);
  assert.equal(gallery.body.gallery.photos[0].id, upload.body.photo.id);
  assert.equal((await request(base, gallery.body.gallery.photos[0].previewUrl)).response.status, 401);
  const preview = await request(base, gallery.body.gallery.photos[0].previewUrl, { cookie: galleryCookie });
  assert.equal(preview.response.status, 200);
  assert.equal(preview.response.headers.get("content-type"), "image/jpeg");
  assert.notDeepEqual(Buffer.from(preview.body), image);
  const { data: previewPixels } = await sharp(Buffer.from(preview.body)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.ok(Math.max(...previewPixels) > 200, "watermark should add bright text to the preview");

  const prematureDownload = await request(base, `/api/photos/${upload.body.photo.id}/download`, { cookie: galleryCookie });
  assert.equal(prematureDownload.response.status, 403);
  const unavailableCheckout = await request(base, "/api/checkout", {
    method: "POST", cookie: galleryCookie,
    body: JSON.stringify({ packageId: "single", photoIds: [upload.body.photo.id] }),
  });
  assert.equal(unavailableCheckout.response.status, 503);

  const database = new DatabaseSync(join(root, "data", "streetframe.sqlite"));
  const photographerId = database.prepare("SELECT photographer_id AS id FROM photo_sessions WHERE id = ?")
    .get(create.body.session.id).id;
  const orderId = randomUUID();
  database.prepare(
    `INSERT INTO orders (id, photographer_id, session_id, package_id, status, total_cents, commission_cents, photographer_cents, stripe_checkout_session_id)
     VALUES (?, ?, ?, 'single', 'pending', 500, 50, 450, 'cs_test_paid')`,
  ).run(orderId, photographerId, create.body.session.id);
  database.prepare("INSERT INTO order_items (order_id, photo_id) VALUES (?, ?)").run(orderId, upload.body.photo.id);
  database.close();

  const signEvent = (event) => {
    const raw = Buffer.from(JSON.stringify(event));
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", "whsec_integration_test_secret")
      .update(`${timestamp}.`).update(raw).digest("hex");
    return request(base, "/api/stripe/webhook", {
      method: "POST",
      headers: { "Content-Type": "application/json", "Stripe-Signature": `t=${timestamp},v1=${signature}` },
      body: raw,
    });
  };
  const paymentEvent = {
    id: "evt_integration_payment",
    type: "checkout.session.completed",
    data: { object: {
      id: "cs_test_paid", payment_status: "paid", amount_total: 500, currency: "eur",
      payment_intent: "pi_test_paid", metadata: { order_id: orderId },
    } },
  };
  const forgedEvent = await request(base, "/api/stripe/webhook", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": "t=1,v1=bad" },
    body: Buffer.from(JSON.stringify(paymentEvent)),
  });
  assert.equal(forgedEvent.response.status, 400);
  const payment = await signEvent(paymentEvent);
  assert.equal(payment.response.status, 200);
  const duplicate = await signEvent(paymentEvent);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal((await request(base, `/api/checkout/${orderId}/status`, { cookie: galleryCookie })).body.status, "paid");
  assert.deepEqual((await request(base, `/api/checkout/${orderId}/items`, { cookie: galleryCookie })).body.photoIds, [upload.body.photo.id]);
  const financeBeforeRefund = await request(base, "/api/photographer/finance", { cookie: oneCookie });
  assert.equal(financeBeforeRefund.body.summary.salesCents, 500);
  assert.equal(financeBeforeRefund.body.summary.commissionCents, 50);
  assert.equal(financeBeforeRefund.body.summary.earningsCents, 450);
  const feeEvent = await signEvent({
    id: "evt_integration_charge_fee",
    type: "charge.succeeded",
    data: { object: { payment_intent: "pi_test_paid", balance_transaction: { id: "txn_test", fee: 35 } } },
  });
  assert.equal(feeEvent.response.status, 200);
  const financeWithFee = await request(base, "/api/photographer/finance", { cookie: oneCookie });
  assert.equal(financeWithFee.body.summary.processingFeesCents, 35);
  assert.deepEqual(
    Buffer.from((await request(base, `/api/photos/${upload.body.photo.id}/download`, { cookie: galleryCookie })).body),
    image,
  );
  const refund = await signEvent({
    id: "evt_integration_refund",
    type: "charge.refunded",
    data: { object: { payment_intent: "pi_test_paid", amount: 500, amount_refunded: 500 } },
  });
  assert.equal(refund.response.status, 200);
  assert.equal((await request(base, `/api/photos/${upload.body.photo.id}/download`, { cookie: galleryCookie })).response.status, 403);
  const financeAfterRefund = await request(base, "/api/photographer/finance", { cookie: oneCookie });
  assert.equal(financeAfterRefund.body.summary.salesCents, 0);
  assert.equal(financeAfterRefund.body.summary.commissionCents, 0);
  const adminOverview = await request(base, "/api/admin/overview", { cookie: adminCookie });
  assert.equal(adminOverview.response.status, 200);
  assert.equal(adminOverview.body.revenue.salesCents, 0);
  assert.equal(adminOverview.body.sessions.length, 2);
  const earlyDelete = await request(base, `/api/admin/sessions/${create.body.session.id}/purge`, {
    method: "POST", cookie: adminCookie,
  });
  assert.equal(earlyDelete.response.status, 409);
  assert.equal((await request(base, `/api/admin/sessions/${create.body.session.id}/purge`, {
    method: "POST", cookie: oneCookie,
  })).response.status, 403);
  const deletionDb = new DatabaseSync(join(root, "data", "streetframe.sqlite"));
  deletionDb.prepare("UPDATE photo_sessions SET status = 'expired', delete_after = ? WHERE id = ?")
    .run(new Date(Date.now() - 1000).toISOString(), create.body.session.id);
  deletionDb.close();
  const deleted = await request(base, `/api/admin/sessions/${create.body.session.id}/purge`, {
    method: "POST", cookie: adminCookie,
  });
  assert.equal(deleted.response.status, 200);
  assert.equal(deleted.body.deletedPhotos, 1);
  const verifyDeletionDb = new DatabaseSync(join(root, "data", "streetframe.sqlite"));
  const deletedPhoto = verifyDeletionDb.prepare("SELECT original_path, preview_path, deleted_at FROM photos WHERE id = ?")
    .get(upload.body.photo.id);
  assert.equal(deletedPhoto.original_path, null);
  assert.equal(deletedPhoto.preview_path, null);
  assert.ok(deletedPhoto.deleted_at);
  verifyDeletionDb.close();

  const invalidCode = await request(base, "/api/gallery/access", {
    method: "POST", body: JSON.stringify({ code: "SF-NOT-A-SESSION" }),
  });
  assert.equal(invalidCode.response.status, 404);
  assert.equal((await request(base, "/api/auth/password-reset", {
    method: "POST", body: JSON.stringify({ email: "one@example.test" }),
  })).response.status, 503);
  assert.equal((await request(base, "/api/auth/password-reset/confirm", {
    method: "POST", body: JSON.stringify({ token: "invalid-reset-token", password: "a-different-long-password" }),
  })).response.status, 400);

  const recoveryToken = "integration-only-once-token";
  const recoveryDb = new DatabaseSync(join(root, "data", "streetframe.sqlite"));
  recoveryDb.prepare("INSERT INTO password_reset_tokens (token_hash, user_id, expires_at) VALUES (?, ?, ?)")
    .run(hashToken(recoveryToken), photographerTwo, new Date(Date.now() + 60_000).toISOString());
  recoveryDb.close();
  const reset = await request(base, "/api/auth/password-reset/confirm", {
    method: "POST",
    body: JSON.stringify({ token: recoveryToken, password: "new-long-test-password-for-user-two" }),
  });
  assert.equal(reset.response.status, 200);
  assert.equal((await request(base, "/api/photographer/finance", { cookie: twoLogin.cookie })).response.status, 401);
  assert.equal((await request(base, "/api/auth/password-reset/confirm", {
    method: "POST", body: JSON.stringify({ token: recoveryToken, password: "another-new-long-password" }),
  })).response.status, 400);
  assert.equal((await request(base, "/api/auth/login", {
    method: "POST",
    body: JSON.stringify({ email: "two@example.test", password: "new-long-test-password-for-user-two" }),
  })).response.status, 200);
});
