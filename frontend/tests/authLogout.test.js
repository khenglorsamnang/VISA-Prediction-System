import assert from "node:assert/strict";
import { test } from "node:test";

import { requestActivityLogout } from "../src/pages/authLogout.js";

test("missing-token logout skips the logout API", async () => {
  let calls = 0;
  const result = await requestActivityLogout({
    token: "",
    sessionId: "session-1",
    post: async () => {
      calls += 1;
    },
  });
  assert.equal(result, false);
  assert.equal(calls, 0);
});

test("logout sends the stored token as a Bearer token", async () => {
  let request;
  const result = await requestActivityLogout({
    token: "access-token",
    sessionId: "session-1",
    post: async (...args) => {
      request = args;
    },
  });
  assert.equal(result, true);
  assert.deepEqual(request, [
    "/activity/logout",
    { sessionId: "session-1" },
    { headers: { Authorization: "Bearer access-token" } },
  ]);
});

test("expired-session logout is safe and does not reject", async () => {
  const result = await requestActivityLogout({
    token: "expired-token",
    sessionId: "session-1",
    post: async () => {
      const error = new Error("expired");
      error.response = { status: 401 };
      throw error;
    },
  });
  assert.equal(result, false);
});
