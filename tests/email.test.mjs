import test from "node:test";
import assert from "node:assert/strict";
import { sendPasswordResetEmail } from "../src/email.mjs";

test("password reset email uses the configured provider and does not expose a link outside the message", async () => {
  let request;
  await sendPasswordResetEmail({
    to: "photographer@example.test",
    url: "https://streetframe.example/?reset=opaque-token",
    apiKey: "test-provider-key",
    from: "STREETFRAME <support@example.test>",
    fetchImpl: async (url, options) => {
      request = { url, options };
      return { ok: true, status: 200 };
    },
  });
  assert.equal(request.url, "https://api.resend.com/emails");
  assert.equal(request.options.headers.Authorization, "Bearer test-provider-key");
  const message = JSON.parse(request.options.body);
  assert.deepEqual(message.to, ["photographer@example.test"]);
  assert.match(message.html, /opaque-token/);
  assert.match(message.html, /expires in one hour/);
});

test("email delivery failures are surfaced to the caller", async () => {
  await assert.rejects(
    sendPasswordResetEmail({
      to: "person@example.test",
      url: "https://streetframe.example/reset",
      apiKey: "test-provider-key",
      from: "support@example.test",
      fetchImpl: async () => ({ ok: false, status: 503 }),
    }),
    /HTTP 503/,
  );
  await assert.rejects(
    sendPasswordResetEmail({ to: "person@example.test", url: "https://streetframe.example/reset", apiKey: "", from: "" }),
    /not configured/,
  );
});
