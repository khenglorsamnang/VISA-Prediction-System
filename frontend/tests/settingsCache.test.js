import test from "node:test";
import assert from "node:assert/strict";

import {
  clearSettingsCacheScope,
  getSettingsCacheScope,
  setSettingsCacheScope,
} from "../src/pages/settingsCacheState.js";

test("settings cache scope changes isolate accounts and logout clears scope", () => {
  setSettingsCacheScope("admin-1:session-1");
  assert.equal(getSettingsCacheScope(), "admin-1:session-1");

  setSettingsCacheScope("staff-1:session-2");
  assert.equal(getSettingsCacheScope(), "staff-1:session-2");

  clearSettingsCacheScope();
  assert.equal(getSettingsCacheScope(), "");
});
