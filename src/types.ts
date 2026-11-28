/**
 * Response types for the TubePull Developer API v1. Field names match the
 * JSON exactly (see https://tubepull.com/developers/openapi.json).
 */

export type Format = "video" | "audio";
export type Quality = "best" | "2160" | "1440" | "1080" | "720" | "480" | "360";
export type JobState = "queued" | "claimed" | "running" | "done" | "failed";
export type ContentKind = "video" | "reel" | "image" | "carousel" | "story" | "highlight" | "audio";

export const FORMATS: readonly Format[] = ["video", "audio"];
export const QUALITIES: readonly Quality[] = ["best", "2160", "1440", "1080", "720", "480", "360"];

/** `data` of `POST /video/download` (HTTP 202). */
export interface QueuedJob {
  request_token: string;
  status: "queued";
  /** Lowercase platform slug, e.g. `tiktok`. */
  platform: string;
  video_id: string | null;
  format: Format;
  quality: Quality;
  /** True when this job is billed past the monthly allowance. */
  overage: boolean;
}

/** `data` of `GET /video/status` while the job is in flight. */
export interface PendingJob {
  status: "queued" | "claimed" | "running";
  request_token: string;
  video_id: string | null;
}

/** `data` of `GET /video/status` when the file is ready. */
export interface DoneJob {
  status: "done";
  request_token: string;
  video_id: string | null;
  /** Signed link to the finished file. Fetch it without your API key. */
  download_url: string;
  /** Seconds `download_url` stays valid (3600). */
  expires_in: number;
  file_size_bytes: number;
  /** e.g. `video/mp4` or `audio/mpeg`. */
  file_mime: string | null;
}

/** `data` of `GET /video/status` when the job failed. Final for that URL. */
export interface FailedJob {
  status: "failed";
  request_token: string;
  video_id: string | null;
  /** Error bucket, e.g. `private_video`. */
  error: string;
  /** Human-readable reason. */
  message: string;
}

/** `data` of `GET /video/status`; narrow on `status`. */
export type JobStatus = PendingJob | DoneJob | FailedJob;

/** Any job shape returned by this SDK. */
export type Job = QueuedJob | JobStatus;

export interface QualityOption {
  /** e.g. `1080`, `720`, `audio`, `mp3`, `original`. */
  value: string;
  label: string;
  height?: number | null;
  [key: string]: unknown;
}

export interface QualitySelector {
  kind: ContentKind;
  options: QualityOption[];
  audio_available: boolean;
  shows_fps: boolean;
  shows_bitrate: boolean;
  /** True for stories and highlights, which need a linked account. */
  auth_required: boolean;
  supports_download_all: boolean;
  /** Carousel entries. */
  items: Record<string, unknown>[];
  /** Image posts only. */
  ext?: string | null;
}

/** `data` of `GET /video/metadata`. */
export interface Metadata {
  platform: string;
  video_id: string | null;
  title: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  thumbnail: string | null;
  /** The normalized URL TubePull will fetch. */
  url: string;
  content_kind: ContentKind;
  quality_selector: QualitySelector;
}

export interface Allowance {
  limit: number;
  used: number;
  remaining: number;
}

/** `data` of `GET /credits`. */
export interface Credits {
  plan: string;
  downloads: Allowance;
  metadata: Allowance;
  overage: { downloads: number; cents: number };
  period_start: string | null;
  period_end: string | null;
}

/** `data` of `POST /auth/key` (HTTP 201). `key` is shown once; store it securely. */
export interface ApiKey {
  key: string;
  key_prefix: string;
  label: string | null;
  created_at: string | null;
}

/**
 * Rate-limit and credit headers from the most recent API response. Read it
 * from `client.rateLimit` instead of hardcoding plan limits. A field is
 * `null` when the response didn't carry that header.
 */
export interface RateLimit {
  limit: number | null;
  remaining: number | null;
  /** Unix time when the window next frees a slot. */
  reset: number | null;
  /** Included download credits left this billing period. */
  creditsRemaining: number | null;
}
