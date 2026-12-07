import assert from "node:assert/strict";
import test from "node:test";

import {
  countUserRoles,
  normalizeUserRole,
  USER_ROLES,
} from "../src/pages/userRoles.js";

test("user management supports only Admin and Staff roles", () => {
  assert.deepEqual(USER_ROLES, ["ADMIN", "STAFF"]);
  assert.equal(normalizeUserRole("admin"), "ADMIN");
  assert.equal(normalizeUserRole("staff"), "STAFF");
  assert.equal(normalizeUserRole("unsupported"), "");
});

test("role statistics count only supported roles", () => {
  assert.deepEqual(
    countUserRoles([
      { role: "ADMIN" },
      { role: "staff" },
      { role: "unsupported" },
      {},
    ]),
    { ADMIN: 1, STAFF: 1 },
  );
});
