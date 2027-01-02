export async function requestActivityLogout({
  token,
  sessionId,
  post,
}) {
  if (!token) return false;
  try {
    await post(
      "/activity/logout",
      { sessionId },
      { headers: { Authorization: `Bearer ${token}` } },
    );
    return true;
  } catch {
    return false;
  }
}
