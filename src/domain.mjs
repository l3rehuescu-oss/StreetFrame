import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const PACKAGES = Object.freeze([
  { id: "single", label: "1 photograph", photoCount: 1, priceCents: 500 },
  { id: "three", label: "3 photographs", photoCount: 3, priceCents: 1000 },
  { id: "ten", label: "10 photographs", photoCount: 10, priceCents: 3000 },
  { id: "complete", label: "Complete session (~40 photographs)", photoCount: null, priceCents: 5000 },
]);

export function newAccessCode() {
  return `SF-${randomBytes(10).toString("base64url").toUpperCase()}`;
}

export function hashAccessCode(code) {
  return createHash("sha256").update(String(code).trim().toUpperCase()).digest("hex");
}

export function createOrderAmounts(packageId, selectedPhotoIds, sessionPhotoIds) {
  const pack = PACKAGES.find(({ id }) => id === packageId);
  if (!pack) throw new Error("Choose one of the available packages.");
  if (!Array.isArray(selectedPhotoIds) || !Array.isArray(sessionPhotoIds)) {
    throw new Error("Photo selection is invalid.");
  }
  const selected = new Set(selectedPhotoIds);
  const allPhotos = new Set(sessionPhotoIds);
  if (selected.size !== selectedPhotoIds.length || selected.size === 0) {
    throw new Error("Choose the photographs you want to purchase.");
  }
  if ([...selected].some((id) => !allPhotos.has(id))) {
    throw new Error("Your selection contains a photograph outside this gallery.");
  }
  if (pack.photoCount === null) {
    if (selected.size !== allPhotos.size || allPhotos.size === 0) {
      throw new Error("The complete-session package includes every photograph.");
    }
  } else if (selected.size !== pack.photoCount) {
    throw new Error(`This package requires exactly ${pack.photoCount} photograph(s).`);
  }

  const commissionCents = Math.round((pack.priceCents * 10) / 100);
  return Object.freeze({
    packageId: pack.id,
    totalCents: pack.priceCents,
    commissionCents,
    photographerCents: pack.priceCents - commissionCents,
    photoIds: [...selected],
  });
}

export function verifyStripeSignature(rawBody, signatureHeader, secret, now = Date.now()) {
  if (typeof signatureHeader !== "string" || !secret) return false;
  const parts = signatureHeader.split(",").map((part) => part.split("=", 2));
  const timestamp = Number(parts.find(([key]) => key === "t")?.[1]);
  if (!Number.isInteger(timestamp) || Math.abs(now / 1000 - timestamp) > 300) return false;
  const signatures = parts.filter(([key]) => key === "v1").map(([, value]) => value);
  if (signatures.length === 0) return false;
  const expected = createHmac("sha256", secret)
    .update(`${timestamp}.`)
    .update(rawBody)
    .digest();
  return signatures.some((signature) => {
    if (!/^[\da-f]{64}$/i.test(signature)) return false;
    const candidate = Buffer.from(signature, "hex");
    return candidate.length === expected.length && timingSafeEqual(candidate, expected);
  });
}

export function makeOpaqueToken() {
  return randomBytes(32).toString("base64url");
}

export function hashToken(token) {
  return createHash("sha256").update(token).digest("hex");
}
