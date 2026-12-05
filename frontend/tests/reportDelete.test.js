import assert from "node:assert/strict";
import { test } from "node:test";
import { deleteReportOptimistically } from "../src/pages/reportDelete.js";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function createState() {
  return {
    hiddenIds: new Set(),
    pendingIds: { current: new Set() },
    setHiddenIds(update) {
      this.hiddenIds = update(this.hiddenIds);
    },
    setPendingIds(update) {
      this.pendingState = update;
    },
  };
}

function runDelete(state, id, deleteRequest) {
  return deleteReportOptimistically({
    id,
    pendingIds: state.pendingIds,
    setPendingIds: state.setPendingIds.bind(state),
    setHiddenIds: state.setHiddenIds.bind(state),
    deleteRequest,
  });
}

test("hides a report immediately and keeps it hidden after successful deletion", async () => {
  const state = createState();
  const request = deferred();
  let requestCount = 0;

  const deletion = runDelete(state, "application-1", () => {
    requestCount += 1;
    return request.promise;
  });

  assert.equal(state.hiddenIds.has("application-1"), true);
  assert.equal(state.pendingIds.current.has("application-1"), true);
  assert.equal(requestCount, 1);

  request.resolve();
  assert.deepEqual(await deletion, { status: "deleted" });
  assert.equal(state.hiddenIds.has("application-1"), true);
  assert.equal(state.pendingIds.current.has("application-1"), false);
});

test("restores a failed deletion without changing the source row order", async () => {
  const state = createState();
  const rows = [{ id: "first" }, { id: "target" }, { id: "last" }];
  const request = deferred();
  const visibleRows = () =>
    rows.filter((row) => !state.hiddenIds.has(row.id));

  const deletion = runDelete(state, "target", () => request.promise);

  assert.deepEqual(visibleRows().map((row) => row.id), ["first", "last"]);

  const error = new Error("request failed");
  request.reject(error);
  assert.deepEqual(await deletion, { status: "failed", error });
  assert.deepEqual(visibleRows().map((row) => row.id), [
    "first",
    "target",
    "last",
  ]);
});

test("allows concurrent deletions but ignores a duplicate request for the same report", async () => {
  const state = createState();
  const firstRequest = deferred();
  const secondRequest = deferred();
  const requests = [];

  const firstDelete = runDelete(state, "first", () => {
    requests.push("first");
    return firstRequest.promise;
  });
  const duplicateDelete = await runDelete(state, "first", () => {
    requests.push("duplicate");
  });
  const secondDelete = runDelete(state, "second", () => {
    requests.push("second");
    return secondRequest.promise;
  });

  assert.deepEqual(duplicateDelete, { status: "duplicate" });
  assert.deepEqual(requests, ["first", "second"]);
  assert.deepEqual([...state.hiddenIds].sort(), ["first", "second"]);

  firstRequest.resolve();
  secondRequest.reject(new Error("second failed"));
  assert.deepEqual(await firstDelete, { status: "deleted" });
  assert.equal((await secondDelete).status, "failed");
  assert.equal(state.hiddenIds.has("first"), true);
  assert.equal(state.hiddenIds.has("second"), false);
});
