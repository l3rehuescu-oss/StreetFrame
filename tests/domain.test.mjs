import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  PACKAGES, createOrderAmounts, hashAccessCode, newAccessCode, verifyStripeSignature,
} from "../src/domain.mjs";

test("the four server-side packages retain the specified euro prices", () => {
  assert.deepEqual(PACKAGES.map(({ id, photoCount, priceCents }) => [id, photoCount, priceCents]), [
    ["single", 1, 500],
    ["three", 3, 1000],
    ["ten", 10, 3000],
    ["complete", null, 5000],
  ]);
});

test("order selection enforces package quantity, gallery ownership, and integer-cent commission", () => {
  const ids = Array.from({ length: 10 }, (_, index) => `photo-${index}`);
  assert.deepEqual(createOrderAmounts("single", ["photo-2"], ids), {
    packageId: "single", totalCents: 500, commissionCents: 50, photographerCents: 450, photoIds: ["photo-2"],
  });
  assert.equal(createOrderAmounts("three", ids.slice(0, 3), ids).photographerCents, 900);
  assert.equal(createOrderAmounts("ten", ids, ids).commissionCents, 300);
  assert.equal(createOrderAmounts("complete", ids, ids).photographerCents, 4500);
  assert.throws(() => createOrderAmounts("three", ids.slice(0, 2), ids), /exactly 3/);
  assert.throws(() => createOrderAmounts("single", ["not-in-gallery"], ids), /outside this gallery/);
  assert.throws(() => createOrderAmounts("single", ["photo-1", "photo-1"], ids), /Choose the photographs/);
  assert.throws(() => createOrderAmounts("complete", ids.slice(0, 9), ids), /every photograph/);
  assert.throws(() => createOrderAmounts("unknown", [], ids), /available packages/);
});

test("session codes are high-entropy, unique, and compared case-insensitively", () => {
  const codes = Array.from({ length: 1000 }, newAccessCode);
  assert.equal(new Set(codes).size, codes.length);
  assert.ok(codes.every((code) => /^SF-[A-Z0-9_-]{13,14}$/.test(code)));
  assert.equal(hashAccessCode(codes[0]), hashAccessCode(codes[0].toLowerCase()));
});

test("Stripe webhook signatures require a valid timestamp, secret and raw body", () => {
  const body = Buffer.from('{"id":"evt_test","type":"checkout.session.completed"}');
  const secret = "whsec_test_secret";
  const timestamp = Math.floor(Date.now() / 1000);
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(body).digest("hex");
  assert.equal(verifyStripeSignature(body, `t=${timestamp},v1=${digest}`, secret), true);
  assert.equal(verifyStripeSignature(Buffer.from("{}"), `t=${timestamp},v1=${digest}`, secret), false);
  assert.equal(verifyStripeSignature(body, `t=${timestamp - 301},v1=${digest}`, secret), false);
  assert.equal(verifyStripeSignature(body, `t=${timestamp},v1=${digest}`, "wrong_secret"), false);
});
