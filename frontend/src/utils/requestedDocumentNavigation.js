export function claimRequestedDocumentNavigation(scrollKeyRef, navigationKey) {
  if (!navigationKey || scrollKeyRef.current === navigationKey) {
    return false;
  }

  scrollKeyRef.current = navigationKey;
  return true;
}
