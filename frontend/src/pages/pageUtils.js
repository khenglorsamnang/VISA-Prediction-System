import { useCallback, useEffect, useRef, useState } from "react";
import axios from "axios";
import { isBankStatementRequirement } from "../utils/documentProcessingPolicy.js";

export { isBankStatementRequirement } from "../utils/documentProcessingPolicy.js";

// API configuration
const businessApiBase = import.meta.env.VITE_API_BASE_URL || "/api";

const aiApiBase =
  import.meta.env.VITE_AI_API_BASE_URL ||
  (import.meta.env.DEV ? "http://127.0.0.1:8002" : "/api");

// Business API may need longer processing time.
// AI API keeps a separate timeout.
const BUSINESS_API_TIMEOUT = 120000;
const AI_API_TIMEOUT = 30000;

export const BANK_STATEMENT_MAX_FILE_SIZE = 50 * 1024 * 1024;

export function getRequirementMaxFileSize(
  requirement,
  hardLimit = Number.POSITIVE_INFINITY,
) {
  if (isBankStatementRequirement(requirement)) {
    return BANK_STATEMENT_MAX_FILE_SIZE;
  }

  return Math.min(
    Number(requirement?.maxFileSize) || 10 * 1024 * 1024,
    hardLimit,
  );
}

function normalizeBaseUrl(baseUrl, includeApiPrefix) {
  const normalized = String(baseUrl).replace(/\/+$/, "");

  if (!includeApiPrefix || normalized.endsWith("/api")) {
    return normalized;
  }

  return `${normalized}/api`;
}

export const getStoredAuthToken = () => {
  const token =
    localStorage.getItem("visadoc_token") ||
    localStorage.getItem("access_token") ||
    sessionStorage.getItem("visadoc_token") ||
    sessionStorage.getItem("access_token");

  return token || "";
};

function createApiClient(baseURL, timeout = BUSINESS_API_TIMEOUT) {
  const client = axios.create({
    baseURL,
    timeout,
    headers: {
      Accept: "application/json",
    },
  });

  // Attach the latest authentication token to each request.
  client.interceptors.request.use(
    (config) => {
      const isPublicAuthRequest =
        /\/auth\/(login|register|forgot-password|reset-password)\/?$/.test(
          config.url || "",
        );

      const token = isPublicAuthRequest ? "" : getStoredAuthToken();

      if (token) {
        config.headers = config.headers || {};
        config.headers.Authorization = `Bearer ${token}`;
      }

      return config;
    },
    (error) => Promise.reject(error),
  );

  client.interceptors.response.use(
    (response) => response,
    (error) => {
      // Do not convert intentional request cancellation into a network error.
      if (axios.isCancel(error) || error.code === "ERR_CANCELED") {
        return Promise.reject(error);
      }

      if (!error.response) {
        if (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT") {
          error.message = `Request timed out after ${timeout / 1000} seconds.`;
        } else {
          error.message = `Network error: unable to reach ${baseURL}.`;
        }

        return Promise.reject(error);
      }

      const requestUrl = error.config?.url || "";

      const isPublicAuthRequest =
        /\/auth\/(login|register|forgot-password|reset-password)\/?$/.test(
          requestUrl,
        );

      const status = error.response.status;
      const message = error.response.data?.message;

      const tokenExpired =
        status === 401 ||
        (status === 403 && message === "Invalid or expired token");

      const accountRevoked =
        status === 403 &&
        typeof message === "string" &&
        (
          message.includes("account has been deactivated") ||
          message.includes("account has been suspended") ||
          message.includes("login session has been revoked") ||
          message.includes("login session is not active")
        );

      if (!isPublicAuthRequest && tokenExpired) {
        localStorage.removeItem("visadoc_token");
        localStorage.removeItem("access_token");

        sessionStorage.removeItem("visadoc_token");
        sessionStorage.removeItem("access_token");

        window.dispatchEvent(new Event("visadoc:auth-expired"));
      }

      if (!isPublicAuthRequest && accountRevoked) {
        localStorage.removeItem("visadoc_token");
        localStorage.removeItem("access_token");
        sessionStorage.removeItem("visadoc_token");
        sessionStorage.removeItem("access_token");
        window.dispatchEvent(
          new CustomEvent("visadoc:account-revoked", {
            detail: { message },
          }),
        );
      }

      return Promise.reject(error);
    },
  );

  return client;
}

// Business API: 120-second timeout.
export const api = createApiClient(
  normalizeBaseUrl(businessApiBase, true),
  BUSINESS_API_TIMEOUT,
);

// AI API: separate 30-second timeout.
export const aiApi = createApiClient(
  normalizeBaseUrl(aiApiBase, false),
  AI_API_TIMEOUT,
);

// Wait until document OCR processing finishes.
export async function waitForDocumentOcr(
  apiClient,
  documentId,
  onProgress,
  timeoutMs = 900000,
) {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const response = await apiClient.get(
      `/documents/${encodeURIComponent(documentId)}/processing`,
    );

    const progress = response.data;

    onProgress?.(progress);

    const status = String(progress.ocrStatus || "").toUpperCase();

    if (status === "OCR_COMPLETED" || status === "NOT_REQUIRED") {
      return progress;
    }

    if (status === "OCR_PARTIAL") {
      throw new Error(
        progress.message ||
          "Some pages could not be read. Retry OCR before verification.",
      );
    }

    if (status === "OCR_FAILED") {
      throw new Error(
        progress.error ||
          progress.message ||
          "Document reading failed. Please retry.",
      );
    }

    await new Promise((resolve) => window.setTimeout(resolve, 750));
  }

  throw new Error("Document reading is taking longer than expected.");
}

export function formatNumber(value) {
  return Number(value ?? 0).toFixed(1);
}

// Secure data loading hook.
// Supports AbortController and prevents stale requests
// from overwriting newer data.
export function useSecureData(fetcher, defaultValue = []) {
  const [data, setData] = useState(defaultValue);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetcherRef = useRef(fetcher);
  const activeControllerRef = useRef(null);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(false);

  // Keep the latest fetcher without changing reload's identity.
  fetcherRef.current = fetcher;

  const reload = useCallback(async () => {
    // Cancel the previous request if another reload starts.
    if (activeControllerRef.current) {
      activeControllerRef.current.abort();
    }

    const controller = new AbortController();
    activeControllerRef.current = controller;

    const currentRequestId = ++requestIdRef.current;

    setLoading(true);
    setError("");

    const isCurrentRequest = () =>
      mountedRef.current &&
      !controller.signal.aborted &&
      requestIdRef.current === currentRequestId;

    try {
      const result = await fetcherRef.current(controller.signal);

      if (!isCurrentRequest()) {
        return undefined;
      }

      setData(result);

      return result;
    } catch (err) {
      // Ignore intentional cancellation.
      if (
        axios.isCancel(err) ||
        err?.code === "ERR_CANCELED" ||
        controller.signal.aborted
      ) {
        return undefined;
      }

      if (!isCurrentRequest()) {
        return undefined;
      }

      const status = err?.response?.status;
      const serverMessage = err?.response?.data?.message;

      if (status === 401) {
        setError("Authentication is required. Please sign in again.");
      } else if (status === 403) {
        setError("You do not have permission to view verification reports.");
      } else if (status === 404) {
        setError("Verification reports endpoint not found.");
      } else if (status === 503) {
        setError(
          serverMessage || "Verification reports are temporarily unavailable.",
        );
      } else if (status >= 500) {
        setError(
          serverMessage || "The server could not load verification reports.",
        );
      } else if (err?.code === "ECONNABORTED" || err?.code === "ETIMEDOUT") {
        setError("The request timed out. Please try again.");
      } else if (!err?.response) {
        setError(
          err?.message ||
            "Network error: unable to reach the verification reports service.",
        );
      } else {
        setError(serverMessage || "Unable to load verification reports.");
      }

      throw err;
    } finally {
      if (isCurrentRequest()) {
        setLoading(false);
        activeControllerRef.current = null;
      }
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;

    void reload().catch(() => {});

    return () => {
      mountedRef.current = false;

      if (activeControllerRef.current) {
        activeControllerRef.current.abort();
        activeControllerRef.current = null;
      }
    };
  }, [reload]);

  return {
    data,
    loading,
    error,

    // Keep the existing reload API compatible with current pages.
    reload: () => reload().catch(() => {}),
  };
}
