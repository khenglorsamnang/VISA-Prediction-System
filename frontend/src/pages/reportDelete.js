export async function deleteReportOptimistically({
  id,
  pendingIds,
  setPendingIds,
  setHiddenIds,
  deleteRequest,
}) {
  const reportId = String(id || "");
  if (!reportId || pendingIds.current.has(reportId)) {
    return { status: "duplicate" };
  }

  pendingIds.current.add(reportId);
  setPendingIds(new Set(pendingIds.current));
  setHiddenIds((current) => new Set(current).add(reportId));

  try {
    await deleteRequest(reportId);
    return { status: "deleted" };
  } catch (error) {
    setHiddenIds((current) => {
      const restored = new Set(current);
      restored.delete(reportId);
      return restored;
    });
    return { status: "failed", error };
  } finally {
    pendingIds.current.delete(reportId);
    setPendingIds(new Set(pendingIds.current));
  }
}
