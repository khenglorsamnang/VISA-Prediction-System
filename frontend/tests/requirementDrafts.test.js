import assert from "node:assert/strict";
import test from "node:test";

import {
  createRequirementDraft,
  createRequirementDraftState,
  requirementDraftReducer,
} from "../src/utils/requirementDrafts.js";

const update = (state, draftId, values) =>
  requirementDraftReducer(state, {
    type: "update",
    draftId,
    item: { ...state.drafts.find((item) => item._draftId === draftId), ...values },
  });

test("adding a draft collapses the active filled requirement and expands the new card", () => {
  const [existing] = createRequirementDraftState([
    { _id: "saved-1", name: "Passport", weight: "20" },
  ]).drafts;
  let state = createRequirementDraftState([existing]);
  state = requirementDraftReducer(state, {
    type: "set-expanded",
    draftId: existing._draftId,
    expanded: true,
  });

  const newDraft = createRequirementDraft({ name: "", weight: "" });
  state = requirementDraftReducer(state, {
    type: "add",
    item: newDraft,
    collapseDraftId: existing._draftId,
  });

  assert.deepEqual(state.drafts.map((item) => item._draftId), [
    existing._draftId,
    newDraft._draftId,
  ]);
  assert.equal(state.expandedIds.has(existing._draftId), false);
  assert.equal(state.expandedIds.has(newDraft._draftId), true);
});

test("adding a draft leaves other expanded cards open", () => {
  let state = createRequirementDraftState([
    { _id: "saved-1", name: "Passport" },
    { _id: "saved-2", name: "Bank statement" },
  ]);
  const [first, second] = state.drafts;
  state = requirementDraftReducer(state, {
    type: "set-expanded",
    draftId: first._draftId,
    expanded: true,
  });
  state = requirementDraftReducer(state, {
    type: "set-expanded",
    draftId: second._draftId,
    expanded: true,
  });

  const newDraft = createRequirementDraft({ name: "", weight: "" });
  state = requirementDraftReducer(state, {
    type: "add",
    item: newDraft,
    collapseDraftId: first._draftId,
  });

  assert.equal(state.expandedIds.has(first._draftId), false);
  assert.equal(state.expandedIds.has(second._draftId), true);
  assert.equal(state.expandedIds.has(newDraft._draftId), true);
});

test("editing two drafts retains each card's independent values", () => {
  let state = createRequirementDraftState([
    { _id: "saved-1", name: "Passport", weight: "20" },
    { _id: "saved-2", name: "Bank statement", weight: "30" },
  ]);
  const [first, second] = state.drafts;

  state = update(state, first._draftId, { name: "Updated passport", weight: "25" });
  state = update(state, second._draftId, {
    name: "Updated bank statement",
    weight: "35",
  });

  assert.deepEqual(
    state.drafts.map(({ name, weight }) => ({ name, weight })),
    [
      { name: "Updated passport", weight: "25" },
      { name: "Updated bank statement", weight: "35" },
    ],
  );
});

test("removing one unsaved draft does not alter other drafts or expansion state", () => {
  let state = createRequirementDraftState([
    { _id: "saved-1", name: "Passport" },
  ]);
  const existing = state.drafts[0];
  const removed = createRequirementDraft({ name: "", weight: "" });
  const retained = createRequirementDraft({ name: "", weight: "" });
  state = requirementDraftReducer(state, { type: "add", item: removed });
  state = requirementDraftReducer(state, { type: "add", item: retained });
  state = requirementDraftReducer(state, {
    type: "set-expanded",
    draftId: existing._draftId,
    expanded: true,
  });
  state = requirementDraftReducer(state, {
    type: "remove",
    draftId: removed._draftId,
  });

  assert.deepEqual(
    state.drafts.map((item) => item._draftId),
    [existing._draftId, retained._draftId],
  );
  assert.equal(state.expandedIds.has(existing._draftId), true);
  assert.equal(state.expandedIds.has(removed._draftId), false);
  assert.equal(state.expandedIds.has(retained._draftId), true);
});

test("saved requirement draft IDs stay stable and temporary IDs are unique", () => {
  const first = createRequirementDraft({ _id: "saved-1", name: "Passport" });
  const reloaded = createRequirementDraft({ _id: "saved-1", name: "Passport" });
  const temporary = createRequirementDraft({ name: "" });
  const anotherTemporary = createRequirementDraft({ name: "" });

  assert.equal(first._draftId, reloaded._draftId);
  assert.notEqual(temporary._draftId, anotherTemporary._draftId);
});
