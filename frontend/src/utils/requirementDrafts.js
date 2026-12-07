let temporaryIdSequence = 0;

const createTemporaryId = () => {
  const randomId = globalThis.crypto?.randomUUID?.();
  return `draft-${randomId || `${Date.now()}-${++temporaryIdSequence}`}`;
};

export const createRequirementDraft = (item) => ({
  ...item,
  _draftId:
    item._draftId || (item._id ? `saved-${item._id}` : createTemporaryId()),
});

export const createRequirementDraftState = (items) => {
  const drafts = items.map(createRequirementDraft);
  return {
    drafts,
    expandedIds: new Set(
      drafts
        .filter((item) => !item.name?.trim())
        .map((item) => item._draftId),
    ),
  };
};

export const requirementDraftReducer = (state, action) => {
  switch (action.type) {
    case "add": {
      const draft = createRequirementDraft(action.item);
      const expandedIds = new Set(state.expandedIds);
      const activeDraft = state.drafts.find(
        (item) => item._draftId === action.collapseDraftId,
      );
      if (activeDraft?.name?.trim()) {
        expandedIds.delete(activeDraft._draftId);
      }
      expandedIds.add(draft._draftId);
      return {
        drafts: [...state.drafts, draft],
        expandedIds,
      };
    }
    case "replace":
      return createRequirementDraftState(action.items);
    case "update":
      return {
        ...state,
        drafts: state.drafts.map((item) =>
          item._draftId === action.draftId
            ? { ...action.item, _draftId: action.draftId }
            : item,
        ),
      };
    case "remove": {
      const expandedIds = new Set(state.expandedIds);
      expandedIds.delete(action.draftId);
      return {
        drafts: state.drafts.filter(
          (item) => item._draftId !== action.draftId,
        ),
        expandedIds,
      };
    }
    case "set-expanded": {
      const expandedIds = new Set(state.expandedIds);
      if (action.expanded) expandedIds.add(action.draftId);
      else expandedIds.delete(action.draftId);
      return { ...state, expandedIds };
    }
    default:
      return state;
  }
};
