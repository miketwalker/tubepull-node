import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  APIConnectionError,
  AuthError,
  ContentBlockedError,
  DownloadError,
  InvalidRequestError,
  JobFailedError,
  NotFoundError,
  QuotaExceededError,
  RateLimitError,
  ServerError,
  TubePull,
  TubePullError,
  UnsupportedPlatformError,
  VERSION,
  WaitTimeoutError,
  saveToFile,
  type DoneJob,
  type QueuedJob,
} from "../src/index.js";

const BASE = "https://tubepull.test/api/v1";
const TOKEN = "9f8c1a2b3d4e5f60718293a4b5c6d7e8";
const KEY = `tp_live_${"0".repeat(32)}`;

const QUEUED: QueuedJob = {
  request_token: TOKEN,
  status: "queued",
  platform: "tiktok",
  video_id: null,
  format: "video",
  quality: "1080",
  overage: false,
};
const RUNNING = { status: "running", request_token: TOKEN, video_id: null };
const DONE: DoneJob = {
  status: "done",
  request_token: TOKEN,
  video_id: null,
  download_url: "https://dl.tubepull.test/d/file?sig=abc",
  expires_in: 3600,
  file_size_bytes: 11,
  file_mime: "video/mp4",
};
const FAILED = {
  status: "failed",
  request_token: TOKEN,
  video_id: null,
  error: "private_video",
  message: "The download failed.",
};

const ok = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ success: true, data }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
const err = (status: number, code: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify({ success: false, error: { code, message: "nope", ...extra } }), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

type Call = { url: string; init: RequestInit };

function mockFetch(...responses: (Response | Error)[]) {
  const calls: Call[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    calls.push({ url: String(input), init });
    const next = responses.length > 1 ? responses.shift()! : responses[0]!;
    if (next instanceof Error) throw next;
    return next.clone();
  });
  return { fetch: fn as unknown as typeof fetch, calls };
}

class TestClient extends TubePull {
  sleeps: number[] = [];
  clock = 0;
  protected override sleep = async (ms: number) => {
    this.sleeps.push(ms);
    this.clock += ms;
  };
  protected override now = () => this.clock;
}

function client(f: typeof fetch, opts: Record<string, unknown> = {}) {
  return new TestClient({ apiKey: KEY, baseUrl: BASE, fetch: f, ...opts });
}

const header = (c: Call, name: string) => (c.init.headers as Record<string, string>)[name];

describe("configuration", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("reads TUBEPULL_API_KEY and TUBEPULL_API_BASE and sends auth + user agent", async () => {
    process.env.TUBEPULL_API_KEY = KEY;
    process.env.TUBEPULL_API_BASE = `${BASE}/`;
    const m = mockFetch(ok({ plan: "free" }));
    const tp = new TubePull({ fetch: m.fetch });
    expect(tp.baseUrl).toBe(BASE);
    await tp.credits();
    expect(m.calls[0]!.url).toBe(`${BASE}/credits`);
    expect(header(m.calls[0]!, "Authorization")).toBe(`Bearer ${KEY}`);
    expect(header(m.calls[0]!, "User-Agent")).toBe(`tubepull-node/${VERSION}`);
  });

  it("throws AuthError without a key", () => {
    delete process.env.TUBEPULL_API_KEY;
    expect(() => new TubePull()).toThrow(AuthError);
  });
});

describe("endpoints", () => {
  it("download posts JSON and returns the queued job", async () => {
    const m = mockFetch(ok(QUEUED, 202));
    const job = await client(m.fetch).download("https://www.tiktok.com/@u/video/1", { quality: "1080" });
    expect(m.calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(m.calls[0]!.init.body as string)).toEqual({
      url: "https://www.tiktok.com/@u/video/1",
      format: "video",
      quality: "1080",
    });
    expect(job).toEqual(QUEUED);
  });

  it("download validates format and quality locally", async () => {
    const m = mockFetch(ok(QUEUED));
    const tp = client(m.fetch);
    // @ts-expect-error invalid on purpose
    await expect(tp.download("https://x.com/a/status/1", { format: "mp4" })).rejects.toThrow(TypeError);
    // @ts-expect-error invalid on purpose
    await expect(tp.download("https://x.com/a/status/1", { quality: "4k" })).rejects.toThrow(TypeError);
    expect(m.calls).toHaveLength(0);
  });

  it("status sends the token as a query parameter", async () => {
    const m = mockFetch(ok(DONE));
    const job = await client(m.fetch).status(QUEUED);
    expect(new URL(m.calls[0]!.url).searchParams.get("token")).toBe(TOKEN);
    expect(job.status).toBe("done");
  });

  it("metadata encodes the url", async () => {
    const data = {
      platform: "youtube",
      video_id: "dQw4w9WgXcQ",
      title: "t",
      duration: 213,
      thumbnail: null,
      url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
      content_kind: "video",
      quality_selector: {
        kind: "video",
        options: [{ value: "1080", label: "1080p", height: 1080 }],
        audio_available: true,
        shows_fps: true,
        shows_bitrate: true,
        auth_required: false,
        supports_download_all: false,
        items: [],
      },
    };
    const m = mockFetch(ok(data));
    const meta = await client(m.fetch).metadata("https://youtu.be/dQw4w9WgXcQ?t=1&x=2");
    expect(new URL(m.calls[0]!.url).searchParams.get("url")).toBe("https://youtu.be/dQw4w9WgXcQ?t=1&x=2");
    expect(meta.quality_selector.options[0]!.height).toBe(1080);
  });

  it("credits exposes rate-limit headers", async () => {
    const m = mockFetch(
      ok({ plan: "dev100" }, 200, {
        "X-RateLimit-Limit": "30",
        "X-RateLimit-Remaining": "29",
        "X-RateLimit-Reset": "1780000000",
        "X-Credits-Remaining": "99",
      }),
    );
    const tp = client(m.fetch);
    expect((await tp.credits()).plan).toBe("dev100");
    expect(tp.rateLimit).toEqual({ limit: 30, remaining: 29, reset: 1780000000, creditsRemaining: 99 });
  });

  it("createKey sends the label", async () => {
    const m = mockFetch(ok({ key: "tp_live_x", key_prefix: "tp_live_x", label: "ci", created_at: null }, 201));
    const key = await client(m.fetch).createKey("ci");
    expect(JSON.parse(m.calls[0]!.init.body as string)).toEqual({ label: "ci" });
    expect(key.label).toBe("ci");
  });
});

describe("errors", () => {
  it.each([
    [400, "invalid_request", InvalidRequestError],
    [400, "unsupported_platform", UnsupportedPlatformError],
    [401, "unauthorized", AuthError],
    [402, "download_quota_exceeded", QuotaExceededError],
    [402, "metadata_quota_exceeded", QuotaExceededError],
    [402, "hard_cap_reached", QuotaExceededError],
    [404, "not_found", NotFoundError],
    [451, "content_blocked_dmca", ContentBlockedError],
    [502, "enqueue_failed", ServerError],
    [502, "metadata_unavailable", ServerError],
    [502, "delivery_failed", ServerError],
    [502, "key_create_failed", ServerError],
  ] as const)("%i %s", async (status, code, cls) => {
    const m = mockFetch(err(status, code));
    const e = await client(m.fetch).status(TOKEN).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(cls);
    expect(e).toBeInstanceOf(TubePullError);
    expect(e).toMatchObject({ status, code, message: "nope" });
    expect(m.calls).toHaveLength(1);
  });

  it("exposes DMCA details", async () => {
    const m = mockFetch(
      err(451, "content_blocked_dmca", {
        reason: "dmca_takedown",
        reference_id: "REF-1",
        counter_notice_url: "/legal/dmca#counter",
        contact_email: "dmca@tubepull.com",
      }),
    );
    const e = (await client(m.fetch).download("https://vimeo.com/1").catch((x: unknown) => x)) as ContentBlockedError;
    expect(e.referenceId).toBe("REF-1");
    expect(e.counterNoticeUrl).toBe("/legal/dmca#counter");
    expect(e.contactEmail).toBe("dmca@tubepull.com");
  });

  it("retries 429 after Retry-After", async () => {
    const m = mockFetch(err(429, "rate_limited", {}, { "Retry-After": "7" }), ok({ plan: "free" }));
    const tp = client(m.fetch);
    expect((await tp.credits()).plan).toBe("free");
    expect(tp.sleeps).toEqual([7000]);
  });

  it("throws RateLimitError at once when Retry-After is too long", async () => {
    const m = mockFetch(err(429, "rate_limited", {}, { "Retry-After": "1800" }));
    const tp = client(m.fetch);
    const e = await tp.credits().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RateLimitError);
    expect((e as RateLimitError).retryAfter).toBe(1800);
    expect(tp.sleeps).toEqual([]);
  });

  it("gives up after maxRetries", async () => {
    const m = mockFetch(err(429, "rate_limited", {}, { "Retry-After": "1" }));
    const tp = client(m.fetch, { maxRetries: 1 });
    await expect(tp.credits()).rejects.toBeInstanceOf(RateLimitError);
    expect(m.calls).toHaveLength(2);
  });

  it("handles a non-JSON error body", async () => {
    const m = mockFetch(new Response("<html>bad gateway</html>", { status: 504 }));
    const e = await client(m.fetch).credits().catch((x: unknown) => x);
    expect(e).toBeInstanceOf(ServerError);
    expect((e as ServerError).code).toBe("invalid_response");
  });

  it("wraps network failures", async () => {
    const m = mockFetch(new TypeError("fetch failed"));
    await expect(client(m.fetch).credits()).rejects.toBeInstanceOf(APIConnectionError);
  });
});

describe("waitFor", () => {
  it("polls with backoff until done", async () => {
    const m = mockFetch(ok(RUNNING), ok(RUNNING), ok(RUNNING), ok(DONE));
    const tp = client(m.fetch);
    const job = await tp.waitFor(QUEUED, { pollIntervalMs: 5000, backoff: 2, maxIntervalMs: 15000 });
    expect(job.download_url).toBe(DONE.download_url);
    expect(tp.sleeps).toEqual([5000, 10000, 15000]);
  });

  it("throws JobFailedError on failed", async () => {
    const m = mockFetch(ok(FAILED));
    const e = (await client(m.fetch).waitFor(TOKEN).catch((x: unknown) => x)) as JobFailedError;
    expect(e).toBeInstanceOf(JobFailedError);
    expect(e.error).toBe("private_video");
  });

  it("throws WaitTimeoutError", async () => {
    const m = mockFetch(ok(RUNNING));
    await expect(
      client(m.fetch).waitFor(TOKEN, { timeoutMs: 30000, pollIntervalMs: 10000, backoff: 1 }),
    ).rejects.toBeInstanceOf(WaitTimeoutError);
  });

  it("sleeps through a 429 that fits in the timeout", async () => {
    const m = mockFetch(err(429, "rate_limited", {}, { "Retry-After": "120" }), ok(DONE));
    const tp = client(m.fetch);
    expect((await tp.waitFor(TOKEN)).status).toBe("done");
    expect(tp.sleeps).toEqual([120000]);
  });
});

describe("saveToFile", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "tubepull-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("streams into a directory without the API key", async () => {
    const m = mockFetch(new Response("hello world"));
    const path = await client(m.fetch).saveToFile(DONE, dir);
    expect(path).toBe(join(dir, `${TOKEN}.mp4`));
    expect(await readFile(path, "utf8")).toBe("hello world");
    expect(m.calls[0]!.url).toBe(DONE.download_url);
    expect(JSON.stringify(m.calls[0]!.init.headers)).not.toContain("Bearer");
    expect(await readdir(dir)).toEqual([`${TOKEN}.mp4`]);
  });

  it("writes to an explicit file path and creates parents", async () => {
    const m = mockFetch(new Response("hello world"));
    const target = join(dir, "nested", "clip.mp4");
    expect(await saveToFile(DONE, target, { fetch: m.fetch })).toBe(target);
  });

  it("rejects a size mismatch and cleans up", async () => {
    const m = mockFetch(new Response("short"));
    await expect(saveToFile(DONE, dir, { fetch: m.fetch })).rejects.toBeInstanceOf(DownloadError);
    expect(await readdir(dir)).toEqual([]);
  });

  it("reports an expired link", async () => {
    const m = mockFetch(new Response("", { status: 403 }));
    const e = (await saveToFile(DONE, dir, { fetch: m.fetch }).catch((x: unknown) => x)) as DownloadError;
    expect(e).toBeInstanceOf(DownloadError);
    expect(e.status).toBe(403);
  });

  it("requires a done job", async () => {
    await expect(saveToFile(QUEUED, dir)).rejects.toBeInstanceOf(TypeError);
  });
});
