import { api } from "./pageUtils";

const CACHE_TTL_MS = 30_000;
const userCache = new Map();
const pendingRequests = new Map();

function getCacheKey(profile) {
  return String(profile?._id || profile?.id || profile?.email || "admin");
}

export function getCachedManagementUsers(profile) {
  return userCache.get(getCacheKey(profile))?.users ?? null;
}

export function fetchManagementUsers(profile) {
  const cacheKey = getCacheKey(profile);
  const cached = userCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CACHE_TTL_MS) {
    return Promise.resolve(cached.users);
  }

  const pendingRequest = pendingRequests.get(cacheKey);
  if (pendingRequest) return pendingRequest;

  const request = api
    .get("/users/management")
    .then(({ data }) => {
      if (!Array.isArray(data.users)) {
        throw new Error("User list response is invalid.");
      }
      userCache.set(cacheKey, { users: data.users, fetchedAt: Date.now() });
      return data.users;
    })
    .finally(() => {
      pendingRequests.delete(cacheKey);
    });

  pendingRequests.set(cacheKey, request);
  return request;
}

export function updateCachedManagementUser(profile, updatedUser) {
  const cacheKey = getCacheKey(profile);
  const cached = userCache.get(cacheKey);
  if (!cached) return;

  const updatedId = String(updatedUser._id || updatedUser.email);
  userCache.set(cacheKey, {
    users: cached.users.map((user) =>
      String(user._id || user.email) === updatedId
        ? {
            ...user,
            role: updatedUser.role,
            status: updatedUser.status,
            isActive: updatedUser.isActive,
          }
        : user,
    ),
    fetchedAt: Date.now(),
  });
}
