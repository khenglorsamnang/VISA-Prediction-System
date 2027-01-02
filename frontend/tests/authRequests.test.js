import assert from "node:assert/strict";
import { test } from "node:test";

import {
  getForgotPasswordResponseKind,
  getPasswordResetRetryMinutes,
  requestPasswordReset,
} from "../src/pages/authRequests.js";

test("successful forgot-password request posts the email", async () => {
  let request;
  const response = await requestPasswordReset(
    {
      post: async (...args) => {
        request = args;
        return { status: 202 };
      },
    },
    "staff@example.test",
  );
  assert.deepEqual(request, [
    "/auth/forgot-password",
    { email: "staff@example.test" },
  ]);
  assert.equal(response.status, 202);
});

test("429 retry timing uses Retry-After and falls back to 15 minutes", () => {
  assert.equal(
    getPasswordResetRetryMinutes({
      response: { headers: { "retry-after": "900" } },
    }),
    15,
  );
  assert.equal(
    getPasswordResetRetryMinutes({
      response: { headers: { "retry-after": "61" } },
    }),
    2,
  );
  assert.equal(getPasswordResetRetryMinutes({}), 15);
});

test("forgot-password response mapping distinguishes account and delivery states", () => {
  assert.equal(getForgotPasswordResponseKind({ status: 202 }), "success");
  assert.equal(
    getForgotPasswordResponseKind({
      response: { status: 404, data: {} },
    }),
    "unregistered",
  );
  assert.equal(
    getForgotPasswordResponseKind({
      response: {
        status: 503,
        data: { code: "email_delivery_failed" },
      },
    }),
    "delivery_failed",
  );
  assert.equal(
    getForgotPasswordResponseKind({
      response: {
        status: 503,
        data: { code: "email_not_configured" },
      },
    }),
    "unavailable",
  );
  assert.equal(
    getForgotPasswordResponseKind({
      response: { status: 429, data: {} },
    }),
    "rate_limited",
  );
});
