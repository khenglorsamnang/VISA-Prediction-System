import { api, getStoredAuthToken } from "./pageUtils";
import { requestActivityLogout } from "./authLogout";

const ONLINE_POLL_INTERVAL_MS = 60_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

let onlineUsersCache = [];
let onlineUsersRequest = null;
let onlinePollTimer = null;
let heartbeatTimer = null;
let heartbeatOwnerCount = 0;
let heartbeatInFlight = false;
let heartbeatStopped = false;
let stopHeartbeatListeners = null;
const onlineUserSubscribers = new Set();
const onlineUsersSubscribers = new Set();

async function refreshOnlineUsers() {
  if (!getStoredAuthToken() || document.visibilityState === "hidden") {
    return onlineUsersCache;
  }
  if (onlineUsersRequest) return onlineUsersRequest;

  onlineUsersRequest = api
    .get("/activity/online-users")
    .then(({ data }) => {
      const users = Array.isArray(data.users) ? data.users : [];
      onlineUsersCache = users;
      onlineUsersSubscribers.forEach((callback) => callback(users));
      onlineUserSubscribers.forEach((subscriber) => {
        const own = users.find(
          (user) => String(user._id || "") === String(subscriber.profileId),
        );
        if (own) subscriber.callback(own.onlineStatus || "offline");
      });
      return users;
    })
    .catch(() => onlineUsersCache)
    .finally(() => {
      onlineUsersRequest = null;
    });

  return onlineUsersRequest;
}

function stopOnlinePolling() {
  if (onlinePollTimer) {
    window.clearInterval(onlinePollTimer);
    onlinePollTimer = null;
  }
}

function startOnlinePolling() {
  stopOnlinePolling();
  if (
    document.visibilityState === "hidden" ||
    (!onlineUserSubscribers.size && !onlineUsersSubscribers.size)
  ) {
    return;
  }
  onlinePollTimer = window.setInterval(
    () => void refreshOnlineUsers(),
    ONLINE_POLL_INTERVAL_MS,
  );
}

export function subscribeOnlineUsers(callback) {
  if (typeof callback !== "function") return () => {};
  onlineUsersSubscribers.add(callback);
  if (onlineUsersCache.length) callback(onlineUsersCache);
  void refreshOnlineUsers();
  startOnlinePolling();
  return () => {
    onlineUsersSubscribers.delete(callback);
    if (!onlineUserSubscribers.size && !onlineUsersSubscribers.size) {
      stopOnlinePolling();
    }
  };
}

export function subscribeOnlineUserStatus(profileId, callback) {
  if (!profileId || typeof callback !== "function") return () => {};
  const subscriber = { profileId: String(profileId), callback };
  onlineUserSubscribers.add(subscriber);
  const own = onlineUsersCache.find(
    (user) => String(user._id || "") === String(profileId),
  );
  if (own) callback(own.onlineStatus || "offline");
  void refreshOnlineUsers();
  startOnlinePolling();
  return () => {
    onlineUserSubscribers.delete(subscriber);
    if (!onlineUserSubscribers.size && !onlineUsersSubscribers.size) {
      stopOnlinePolling();
    }
  };
}

function handleOnlineVisibility() {
  if (document.visibilityState === "hidden") {
    stopOnlinePolling();
  } else {
    void refreshOnlineUsers();
    startOnlinePolling();
  }
}

document.addEventListener("visibilitychange", handleOnlineVisibility);

export function getActivitySessionId() {
  let sessionId = sessionStorage.getItem("visadoc_activity_session");
  if (!sessionId) {
    sessionId =
      globalThis.crypto?.randomUUID?.() ||
      `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
  sessionStorage.setItem("visadoc_activity_session", sessionId);
  return sessionId;
}

export function createNewActivitySessionId() {
  const sessionId =
    globalThis.crypto?.randomUUID?.() ||
    `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  sessionStorage.setItem("visadoc_activity_session", sessionId);
  return sessionId;
}

export function stopActivityTracking() {
  heartbeatStopped = true;
  if (heartbeatTimer) {
    window.clearInterval(heartbeatTimer);
    heartbeatTimer = null;
  }
  heartbeatOwnerCount = 0;
  stopOnlinePolling();
  if (stopHeartbeatListeners) {
    stopHeartbeatListeners();
    stopHeartbeatListeners = null;
  }
  onlineUsersCache = [];
  onlineUsersRequest = null;
  heartbeatInFlight = false;
  sessionStorage.removeItem("visadoc_activity_session");
}

export function startActivityTracking(onStatus, profileId = "") {
  heartbeatStopped = false;
  const sessionId = getActivitySessionId();
  let lastActivityAt = new Date();
  const unsubscribeStatus = subscribeOnlineUserStatus(profileId, onStatus);

  const markActivity = () => {
    lastActivityAt = new Date();
  };
  const activityEvents = ["mousemove", "mousedown", "keydown", "touchstart", "scroll"];
  const heartbeat = async () => {
    if (
      heartbeatStopped ||
      heartbeatInFlight ||
      !navigator.onLine ||
      !getStoredAuthToken()
    ) return;
    heartbeatInFlight = true;
    try {
      await api.post("/activity/heartbeat", {
        sessionId,
        lastActivityAt: lastActivityAt.toISOString(),
        deviceInfo: {
          platform: navigator.platform || "",
          mobile: /Mobi|Android/i.test(navigator.userAgent),
        },
        browserInfo: {
          language: navigator.language || "",
          userAgent: navigator.userAgent || "",
        },
      });
      await refreshOnlineUsers();
    } catch {
      // Preserve the last known status during temporary network interruptions.
    } finally {
      heartbeatInFlight = false;
    }
  };

  const handleVisibility = () => {
    if (document.visibilityState === "visible") void heartbeat();
  };
  const ownsHeartbeatRuntime = heartbeatOwnerCount === 0;
  heartbeatOwnerCount += 1;
  if (ownsHeartbeatRuntime) {
    activityEvents.forEach((eventName) =>
      window.addEventListener(eventName, markActivity, { passive: true }),
    );
    window.addEventListener("click", markActivity, true);
    document.addEventListener("visibilitychange", handleVisibility);
    void heartbeat();
    heartbeatTimer = window.setInterval(
      () => void heartbeat(),
      HEARTBEAT_INTERVAL_MS,
    );
    stopHeartbeatListeners = () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      activityEvents.forEach((eventName) =>
        window.removeEventListener(eventName, markActivity),
      );
      window.removeEventListener("click", markActivity, true);
      stopHeartbeatListeners = null;
    };
  }

  return () => {
    unsubscribeStatus();
    heartbeatOwnerCount = Math.max(0, heartbeatOwnerCount - 1);
    if (heartbeatOwnerCount === 0) {
      if (heartbeatTimer) {
        window.clearInterval(heartbeatTimer);
        heartbeatTimer = null;
      }
      document.removeEventListener("visibilitychange", handleVisibility);
      activityEvents.forEach((eventName) =>
        window.removeEventListener(eventName, markActivity),
      );
      window.removeEventListener("click", markActivity, true);
    }
  };
}

export async function logoutActivitySession() {
  const token = getStoredAuthToken();
  if (!token) return;
  const sessionId = getActivitySessionId();
  stopActivityTracking();
  await requestActivityLogout({
    token,
    sessionId,
    post: api.post.bind(api),
  });
}
