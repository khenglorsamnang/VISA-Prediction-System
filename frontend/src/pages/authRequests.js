export async function requestPasswordReset(apiClient, email) {
  return apiClient.post("/auth/forgot-password", { email });
}

export function getPasswordResetRetryMinutes(error) {
  const headers = error?.response?.headers;
  const retryAfter =
    headers?.["retry-after"] ??
    (typeof headers?.get === "function" ? headers.get("retry-after") : "");
  const seconds = Number(retryAfter);
  if (Number.isFinite(seconds) && seconds > 0) {
    return Math.ceil(seconds / 60);
  }
  return 15;
}

export function getForgotPasswordResponseKind(responseOrError) {
  const status =
    responseOrError?.response?.status ?? responseOrError?.status;
  const code =
    responseOrError?.response?.data?.code ??
    responseOrError?.data?.code;
  if (status === 404) return "unregistered";
  if (status === 202) return "success";
  if (status === 429) return "rate_limited";
  if (status === 503 && code === "email_delivery_failed") {
    return "delivery_failed";
  }
  if (status === 503 && code === "email_not_configured") {
    return "unavailable";
  }
  return "failed";
}
