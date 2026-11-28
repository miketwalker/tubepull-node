/**
 * Error classes for the TubePull Developer API.
 *
 * Every API error response uses one envelope:
 *   { "success": false, "error": { "code": "...", "message": "..." } }
 * `errorFromResponse` maps the HTTP status and `error.code` onto the classes
 * below so callers can branch with `instanceof`.
 */

import type { FailedJob } from "./types.js";

/** Base class for every error thrown by this package. */
export class TubePullError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The request never got an HTTP response (DNS, TLS, timeout, reset). */
export class APIConnectionError extends TubePullError {}

export interface APIErrorInit {
  status: number;
  code: string;
  details?: Record<string, unknown>;
  headers?: Headers;
}

/** The API answered with `success: false`. */
export class APIError extends TubePullError {
  /** HTTP status code. */
  readonly status: number;
  /** Machine-readable error code, e.g. `download_quota_exceeded`. */
  readonly code: string;
  /** Extra keys on the `error` object (e.g. DMCA details). */
  readonly details: Record<string, unknown>;
  /** Response headers. */
  readonly headers: Headers;

  constructor(message: string, init: APIErrorInit) {
    super(message);
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? {};
    this.headers = init.headers ?? new Headers();
  }
}

/** 400 `invalid_request`: a required parameter is missing or malformed. */
export class InvalidRequestError extends APIError {}

/** 400 `unsupported_platform`: the URL is not on a supported platform. No credit was spent. */
export class UnsupportedPlatformError extends APIError {}

/** 401 `unauthorized`: the API key is missing, malformed or revoked. */
export class AuthError extends APIError {}

/**
 * 402 `download_quota_exceeded`, `metadata_quota_exceeded` or `hard_cap_reached`.
 * A budget signal: retrying won't help until the period resets, the plan is
 * upgraded or the overage cap is raised.
 */
export class QuotaExceededError extends APIError {}

/** 404 `not_found`: no job with that token exists for this account. */
export class NotFoundError extends APIError {}

/** 429 `rate_limited`: the key's request limit was reached. */
export class RateLimitError extends APIError {
  /** Seconds to wait, from the `Retry-After` header, or `null` if absent. */
  readonly retryAfter: number | null;

  constructor(message: string, init: APIErrorInit & { retryAfter: number | null }) {
    super(message, init);
    this.retryAfter = init.retryAfter;
  }
}

/** 451 `content_blocked_dmca`: the URL is blocked under a copyright takedown. */
export class ContentBlockedError extends APIError {
  get referenceId(): string | null {
    return str(this.details.reference_id);
  }
  get counterNoticeUrl(): string | null {
    return str(this.details.counter_notice_url);
  }
  get contactEmail(): string | null {
    return str(this.details.contact_email);
  }
}

/** 5xx, e.g. `enqueue_failed`, `metadata_unavailable`, `delivery_failed`, `key_create_failed`. */
export class ServerError extends APIError {}

/** `waitFor()` saw the job finish with `status: "failed"`. */
export class JobFailedError extends TubePullError {
  readonly job: FailedJob;
  /** The API's error bucket, e.g. `private_video`. */
  readonly error: string;

  constructor(job: FailedJob) {
    const bucket = job.error ?? "failed";
    super(`job ${job.request_token} failed: ${bucket}${job.message ? `: ${job.message}` : ""}`);
    this.job = job;
    this.error = bucket;
  }
}

/** `waitFor()` gave up before the job reached `done` or `failed`. */
export class WaitTimeoutError extends TubePullError {
  readonly requestToken: string;
  readonly timeoutMs: number;

  constructor(requestToken: string, timeoutMs: number) {
    super(`job ${requestToken} not finished after ${timeoutMs}ms`);
    this.requestToken = requestToken;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Fetching the signed `download_url` failed or returned a short file. The link
 * is valid for `expires_in` seconds; call `status()` again for a fresh one.
 */
export class DownloadError extends TubePullError {
  /** HTTP status from the file host, or `null` for a size mismatch or network error. */
  readonly status: number | null;

  constructor(message: string, status: number | null = null, options?: { cause?: unknown }) {
    super(message, options);
    this.status = status;
  }
}

function str(v: unknown): string | null {
  return v === undefined || v === null ? null : String(v);
}

export function parseRetryAfter(value: string | null): number | null {
  if (value === null || value.trim() === "") return null;
  const n = Number(value.trim());
  return Number.isFinite(n) ? Math.max(0, n) : null;
}

/** Build the right `APIError` subclass for an error response. */
export function errorFromResponse(status: number, body: unknown, headers: Headers): APIError {
  const err =
    body && typeof body === "object" && "error" in body && body.error && typeof body.error === "object"
      ? (body.error as Record<string, unknown>)
      : {};
  const code = typeof err.code === "string" && err.code ? err.code : "unknown_error";
  const message = typeof err.message === "string" && err.message ? err.message : `HTTP ${status}`;
  const details: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(err)) if (k !== "code" && k !== "message") details[k] = v;
  const init: APIErrorInit = { status, code, details, headers };

  if (code === "unsupported_platform") return new UnsupportedPlatformError(message, init);
  if (code === "content_blocked_dmca") return new ContentBlockedError(message, init);
  if (status >= 500) return new ServerError(message, init);
  switch (status) {
    case 400:
      return new InvalidRequestError(message, init);
    case 401:
      return new AuthError(message, init);
    case 402:
      return new QuotaExceededError(message, init);
    case 404:
      return new NotFoundError(message, init);
    case 429:
      return new RateLimitError(message, { ...init, retryAfter: parseRetryAfter(headers.get("retry-after")) });
    case 451:
      return new ContentBlockedError(message, init);
    default:
      return new APIError(message, init);
  }
}
