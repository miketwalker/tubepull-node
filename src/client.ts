import { createWriteStream } from "node:fs";
import { mkdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream as WebReadableStream } from "node:stream/web";

import {
  APIConnectionError,
  AuthError,
  DownloadError,
  errorFromResponse,
  JobFailedError,
  RateLimitError,
  TubePullError,
  WaitTimeoutError,
} from "./errors.js";
import {
  FORMATS,
  QUALITIES,
  type ApiKey,
  type Credits,
  type DoneJob,
  type Format,
  type Job,
  type JobStatus,
  type Metadata,
  type Quality,
  type QueuedJob,
  type RateLimit,
} from "./types.js";
import { VERSION } from "./version.js";

export const DEFAULT_BASE_URL = "https://tubepull.com/api/v1";
export const USER_AGENT = `tubepull-node/${VERSION}`;

type FetchLike = typeof globalThis.fetch;

export interface TubePullOptions {
  /** Your `tp_live_...` key. Defaults to `process.env.TUBEPULL_API_KEY`. */
  apiKey?: string;
  /** API root. Defaults to `process.env.TUBEPULL_API_BASE` or `https://tubepull.com/api/v1`. */
  baseUrl?: string;
  /** Per-request timeout for API calls, in ms. Default 30000. */
  timeoutMs?: number;
  /**
   * How many times to retry a `429 rate_limited` response. Default 2. Only
   * 429s are retried: other failures may already have spent a credit.
   */
  maxRetries?: number;
  /** Longest `Retry-After` worth sleeping through automatically, in ms. Default 60000. */
  maxRetryWaitMs?: number;
  /** Custom fetch implementation (proxies, tests). Defaults to the global `fetch`. */
  fetch?: FetchLike;
}

export interface DownloadOptions {
  /** `video` (MP4, default) or `audio` (MP3). */
  format?: Format;
  /** Maximum height, or `best` (default). */
  quality?: Quality;
}

export interface WaitOptions {
  /** Give up after this many ms. Default 900000 (15 minutes). */
  timeoutMs?: number;
  /** First gap between polls, in ms. Default 5000. */
  pollIntervalMs?: number;
  /** Largest gap between polls, in ms. Default 60000. */
  maxIntervalMs?: number;
  /** Multiply the gap by this after each poll. Default 2. */
  backoff?: number;
  /** Abort waiting early. */
  signal?: AbortSignal;
}

export interface SaveOptions {
  /** Custom fetch implementation. Defaults to the global `fetch`. */
  fetch?: FetchLike;
  /** Abort the transfer. */
  signal?: AbortSignal;
}

export type JobRef = string | Pick<Job, "request_token">;

const EXTENSIONS: Record<string, string> = {
  "video/mp4": ".mp4",
  "audio/mpeg": ".mp3",
  "audio/mp4": ".m4a",
  "image/jpeg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "application/zip": ".zip",
};

function env(name: string): string | undefined {
  return typeof process !== "undefined" ? process.env?.[name] : undefined;
}

function tokenOf(job: JobRef): string {
  return typeof job === "string" ? job : job.request_token;
}

function num(headers: Headers, name: string): number | null {
  const v = headers.get(name);
  if (v === null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function rateLimitFrom(headers: Headers): RateLimit | null {
  const rl: RateLimit = {
    limit: num(headers, "x-ratelimit-limit"),
    remaining: num(headers, "x-ratelimit-remaining"),
    reset: num(headers, "x-ratelimit-reset"),
    creditsRemaining: num(headers, "x-credits-remaining"),
  };
  return Object.values(rl).every((v) => v === null) ? null : rl;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const t = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(t);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Client for the TubePull Developer API v1. */
export class TubePull {
  readonly baseUrl: string;
  readonly maxRetries: number;
  readonly maxRetryWaitMs: number;
  readonly timeoutMs: number;
  /** Rate-limit and credit headers from the most recent API response. */
  rateLimit: RateLimit | null = null;

  readonly #apiKey: string;
  readonly #fetch: FetchLike;

  /** @internal Overridable in tests. */
  protected sleep: (ms: number, signal?: AbortSignal) => Promise<void> = sleep;
  /** @internal Overridable in tests. */
  protected now: () => number = () => Date.now();

  constructor(options: TubePullOptions = {}) {
    const key = options.apiKey ?? env("TUBEPULL_API_KEY");
    if (!key) {
      throw new AuthError(
        "No API key. Pass { apiKey } or set the TUBEPULL_API_KEY environment variable. " +
          "Create a key at https://tubepull.com/settings/api-keys.",
        { status: 0, code: "missing_api_key" },
      );
    }
    this.#apiKey = key;
    this.baseUrl = (options.baseUrl ?? env("TUBEPULL_API_BASE") ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxRetries = Math.max(0, options.maxRetries ?? 2);
    this.maxRetryWaitMs = options.maxRetryWaitMs ?? 60_000;
    const f = options.fetch ?? globalThis.fetch;
    if (typeof f !== "function") throw new TubePullError("No fetch implementation available; use Node 18+");
    this.#fetch = f;
  }

  /** Queue a download (`POST /video/download`). Spends one download credit. */
  async download(url: string, options: DownloadOptions = {}): Promise<QueuedJob> {
    const format = options.format ?? "video";
    const quality = options.quality ?? "best";
    if (!FORMATS.includes(format)) throw new TypeError(`format must be one of ${FORMATS.join(", ")}`);
    if (!QUALITIES.includes(quality)) throw new TypeError(`quality must be one of ${QUALITIES.join(", ")}`);
    return this.request<QueuedJob>("POST", "/video/download", { body: { url, format, quality } });
  }

  /**
   * Read a job's state (`GET /video/status`). When `status` is `done`, the
   * job carries a fresh signed `download_url` valid for `expires_in` seconds.
   */
  async status(job: JobRef): Promise<JobStatus> {
    return this.request<JobStatus>("GET", "/video/status", { query: { token: tokenOf(job) } });
  }

  /**
   * Poll `status()` with backoff until the job is `done`. Every poll is an
   * API request. A 429 while polling sleeps for `Retry-After` when that still
   * fits inside `timeoutMs`.
   *
   * @throws JobFailedError if the job ends `failed`.
   * @throws WaitTimeoutError if `timeoutMs` passes first.
   */
  async waitFor(job: JobRef, options: WaitOptions = {}): Promise<DoneJob> {
    const token = tokenOf(job);
    const timeoutMs = options.timeoutMs ?? 900_000;
    const maxInterval = options.maxIntervalMs ?? 60_000;
    const backoff = options.backoff ?? 2;
    const deadline = this.now() + timeoutMs;
    let delay = options.pollIntervalMs ?? 5_000;

    for (;;) {
      let current: JobStatus;
      try {
        current = await this.status(token);
      } catch (err) {
        if (err instanceof RateLimitError) {
          const waitMs = err.retryAfter !== null ? err.retryAfter * 1000 : delay;
          if (this.now() + waitMs > deadline) throw err;
          await this.sleep(waitMs, options.signal);
          continue;
        }
        throw err;
      }
      if (current.status === "done") return current;
      if (current.status === "failed") throw new JobFailedError(current);
      const remaining = deadline - this.now();
      if (remaining <= 0) throw new WaitTimeoutError(token, timeoutMs);
      await this.sleep(Math.min(delay, remaining), options.signal);
      delay = Math.min(delay * backoff, maxInterval);
    }
  }

  /** Title, duration, thumbnail and quality ladder (`GET /video/metadata`). Spends one metadata credit. */
  async metadata(url: string): Promise<Metadata> {
    return this.request<Metadata>("GET", "/video/metadata", { query: { url } });
  }

  /** Current billing-period plan, allowances and usage (`GET /credits`). Free to call. */
  async credits(): Promise<Credits> {
    return this.request<Credits>("GET", "/credits");
  }

  /** Mint another API key for this account (`POST /auth/key`). The raw key is returned once. */
  async createKey(label?: string): Promise<ApiKey> {
    return this.request<ApiKey>("POST", "/auth/key", { body: label ? { label } : {} });
  }

  /**
   * Stream a finished job's file to disk and resolve with its path. See
   * {@link saveToFile}.
   */
  async saveToFile(job: Job, path = ".", options: Omit<SaveOptions, "fetch"> = {}): Promise<string> {
    return saveToFile(job, path, { ...options, fetch: this.#fetch });
  }

  private async request<T>(
    method: "GET" | "POST",
    path: string,
    opts: { query?: Record<string, string>; body?: unknown } = {},
  ): Promise<T> {
    let url = this.baseUrl + path;
    if (opts.query) url += `?${new URLSearchParams(opts.query).toString()}`;
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.#apiKey}`,
      Accept: "application/json",
      "User-Agent": USER_AGENT,
    };
    if (opts.body !== undefined) headers["Content-Type"] = "application/json";

    for (let attempt = 0; ; attempt++) {
      let res: Response;
      try {
        res = await this.#fetch(url, {
          method,
          headers,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
          signal: AbortSignal.timeout(this.timeoutMs),
        });
      } catch (cause) {
        throw new APIConnectionError(`${method} ${path}: ${(cause as Error)?.message ?? String(cause)}`, { cause });
      }

      const text = await res.text();
      let body: unknown = null;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = null;
      }
      this.rateLimit = rateLimitFrom(res.headers) ?? this.rateLimit;

      if (res.ok && body && typeof body === "object" && (body as { success?: unknown }).success === true) {
        return (body as { data: T }).data;
      }
      if (!body || typeof body !== "object" || !("error" in body)) {
        body = { error: { code: "invalid_response", message: `HTTP ${res.status}: ${text.slice(0, 200)}`.trim() } };
      }
      const err = errorFromResponse(res.status, body, res.headers);
      if (err instanceof RateLimitError && attempt < this.maxRetries) {
        const waitMs = (err.retryAfter ?? 2 ** attempt) * 1000;
        if (waitMs <= this.maxRetryWaitMs) {
          await this.sleep(waitMs);
          continue;
        }
      }
      throw err;
    }
  }
}

/**
 * Stream a finished job's signed `download_url` to disk.
 *
 * `path` may be a file path or a directory (existing, or ending in `/`); in a
 * directory the file is named `<request_token>.<ext>`. The body is written to
 * `<name>.part` and renamed only once its size matches `file_size_bytes`. No
 * API key is sent: the link is pre-signed.
 */
export async function saveToFile(job: Job, path = ".", options: SaveOptions = {}): Promise<string> {
  if (job.status !== "done" || !("download_url" in job) || !job.download_url) {
    throw new TypeError(`job ${job.request_token} is "${job.status}"; call waitFor() first`);
  }
  const target = await targetPath(job, path);
  await mkdir(dirname(target), { recursive: true });
  const partial = `${target}.part`;
  const f = options.fetch ?? globalThis.fetch;

  let res: Response;
  try {
    res = await f(job.download_url, { headers: { "User-Agent": USER_AGENT }, signal: options.signal });
  } catch (cause) {
    throw new DownloadError(`file download failed: ${(cause as Error)?.message ?? String(cause)}`, null, { cause });
  }
  if (!res.ok || !res.body) {
    throw new DownloadError(
      `file download failed with HTTP ${res.status}; the link may have expired, call status() for a fresh one`,
      res.status,
    );
  }
  try {
    await pipeline(Readable.fromWeb(res.body as WebReadableStream<Uint8Array>), createWriteStream(partial));
  } catch (cause) {
    await unlink(partial).catch(() => undefined);
    throw new DownloadError(`file download failed: ${(cause as Error)?.message ?? String(cause)}`, null, { cause });
  }
  const { size } = await stat(partial);
  if (job.file_size_bytes && size !== job.file_size_bytes) {
    await unlink(partial).catch(() => undefined);
    throw new DownloadError(`size mismatch: got ${size} bytes, expected ${job.file_size_bytes}`);
  }
  await rename(partial, target);
  return target;
}

async function targetPath(job: DoneJob, path: string): Promise<string> {
  let isDir = path.endsWith("/") || path.endsWith("\\");
  if (!isDir) {
    isDir = await stat(path).then(
      (s) => s.isDirectory(),
      () => false,
    );
  }
  if (!isDir) return path;
  const mime = (job.file_mime ?? "").split(";")[0]!.trim();
  return join(path, `${job.request_token}${EXTENSIONS[mime] ?? ".bin"}`);
}

