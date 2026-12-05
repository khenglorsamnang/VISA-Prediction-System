import assert from "node:assert/strict";
import test from "node:test";
import { claimRequestedDocumentNavigation } from "../src/utils/requestedDocumentNavigation.js";

test("requested document scroll runs only once for the same route and refresh", () => {
  const scrollKeyRef = { current: "" };

  assert.equal(
    claimRequestedDocumentNavigation(scrollKeyRef, "app-1:doc-1"),
    true,
  );
  assert.equal(
    claimRequestedDocumentNavigation(scrollKeyRef, "app-1:doc-1"),
    false,
  );
});

test("requested document scroll runs again for a different application or document", () => {
  const scrollKeyRef = { current: "app-1:doc-1" };

  assert.equal(
    claimRequestedDocumentNavigation(scrollKeyRef, "app-1:doc-2"),
    true,
  );
  assert.equal(
    claimRequestedDocumentNavigation(scrollKeyRef, "app-2:doc-2"),
    true,
  );
});
