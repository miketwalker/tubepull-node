# TubePull Node.js SDK (`tubepull-api`)

[![npm](https://img.shields.io/npm/v/tubepull-api.svg)](https://www.npmjs.com/package/tubepull-api)
[![CI](https://github.com/miketwalker/tubepull-node/actions/workflows/ci.yml/badge.svg)](https://github.com/miketwalker/tubepull-node/actions/workflows/ci.yml)
[![types](https://img.shields.io/npm/types/tubepull-api.svg)](https://www.npmjs.com/package/tubepull-api)

**`tubepull-api` is the official Node.js and TypeScript SDK for the [TubePull video download API](https://tubepull.com/developers).** Give it a public YouTube, TikTok, Instagram, X (Twitter), Twitch, Facebook or Vimeo URL and it returns a finished MP4 or MP3 file on a signed download link. TubePull does the fetching, merging and transcoding. Your code takes three calls: `download()`, `waitFor()`, `saveToFile()`.

```ts
import { TubePull } from "tubepull-api";

const tp = new TubePull(); // reads TUBEPULL_API_KEY

const job = await tp.download("https://www.tiktok.com/@scout2015/video/6718335390845095173");
const done = await tp.waitFor(job);
console.log(await tp.saveToFile(done, "downloads/")); // downloads/<request_token>.mp4
```

- Written in TypeScript, with full types for every response and an error class for every API error
- ESM and CommonJS builds. Node 18+ with native `fetch` and no runtime dependencies
- Polling with backoff, `Retry-After` handling on 429s, and file saving that streams to disk and checks the size

## Install

```bash
npm install tubepull-api
```

Get an API key from the [TubePull Developer portal](https://tubepull.com/developers) and export it:

```bash
export TUBEPULL_API_KEY="tp_live_your_api_key_here"
```

The key is a Bearer token, so keep it in an environment variable or a secrets manager, not in source code. You can also pass it directly: `new TubePull({ apiKey: "tp_live_..." })`.

CommonJS works too:

```js
const { TubePull } = require("tubepull-api");
```

## Quickstart

### Download a video as MP4

```ts
import { TubePull } from "tubepull-api";

const tp = new TubePull();

const job = await tp.download("https://www.youtube.com/watch?v=dQw4w9WgXcQ", { quality: "1080" });
console.log(job.request_token, job.status); // 9f8c...  queued

const done = await tp.waitFor(job, { timeoutMs: 15 * 60_000 }); // polls GET /video/status with backoff
console.log(done.download_url, done.expires_in, done.file_size_bytes, done.file_mime);

const path = await tp.saveToFile(done, "downloads/"); // streams the signed file to disk
```

`format` is `"video"` (MP4, the default) or `"audio"` (MP3). `quality` is a maximum height (`"2160"`, `"1440"`, `"1080"`, `"720"`, `"480"`, `"360"`) or `"best"`, the default.

### Extract audio as MP3

```ts
const done = await tp.waitFor(await tp.download("https://soundcloud.com/artist/track", { format: "audio" }));
await tp.saveToFile(done, "podcast.mp3");
```

### Check a link before spending a download credit

```ts
const meta = await tp.metadata("https://www.instagram.com/reel/REEL_ID/");
console.log(meta.platform, meta.title, meta.duration, meta.content_kind);
for (const option of meta.quality_selector.options) console.log(option.value, option.label);
```

`metadata()` uses your metadata allowance, not a download credit, and no file is fetched.

### Check your credits and rate limit

```ts
const credits = await tp.credits(); // free to call
console.log(credits.plan, credits.downloads.remaining, credits.metadata.remaining);

console.log(tp.rateLimit); // { limit, remaining, reset, creditsRemaining } from the last response
```

The SDK doesn't hardcode plan limits. `tp.rateLimit` reflects the `X-RateLimit-*` and `X-Credits-Remaining` headers on the most recent response.

## API

| Method | Endpoint | Returns |
|---|---|---|
| `download(url, { format?, quality? })` | `POST /video/download` | `QueuedJob` |
| `status(jobOrToken)` | `GET /video/status` | `JobStatus` (narrow on `status`) |
| `waitFor(jobOrToken, { timeoutMs?, pollIntervalMs?, maxIntervalMs?, backoff?, signal? })` | polls `GET /video/status` | `DoneJob` |
| `metadata(url)` | `GET /video/metadata` | `Metadata` |
| `credits()` | `GET /credits` | `Credits` |
| `createKey(label?)` | `POST /auth/key` | `ApiKey` |
| `saveToFile(job, path = ".", { signal? })` | signed `download_url` | `Promise<string>` (the file path) |

`saveToFile` is also exported as a standalone function: `saveToFile(job, path, { fetch?, signal? })`.

Response objects use the API's own field names (`request_token`, `download_url`, `file_size_bytes` and so on), so they match the [API reference](https://tubepull.com/developers/docs) one to one.

Downloads run asynchronously. A job moves through `queued`, `claimed` and `running` to `done` or `failed`. When it is `done`, `download_url` is a signed link valid for `expires_in` seconds (one hour). If the link expires, call `status()` again with the same token for a fresh one.

`saveToFile()` takes a file path or a directory. In a directory, or with a path ending in `/`, the file is named `<request_token>.<ext>` from `file_mime`. It writes to a `.part` file and renames it only when the size matches `file_size_bytes`. The signed link is fetched without your API key.

Client options: `new TubePull({ apiKey?, baseUrl?, timeoutMs = 30000, maxRetries = 2, maxRetryWaitMs = 60000, fetch? })`. `baseUrl` defaults to `process.env.TUBEPULL_API_BASE` or `https://tubepull.com/api/v1`. Requests send `User-Agent: tubepull-node/<version>`.

## Supported platforms

Each platform page covers the URL formats it accepts and its quirks:

- [YouTube download API](https://tubepull.com/developers/youtube-download-api): `youtube.com`, `youtu.be` and `music.youtube.com`, up to 4K
- [TikTok download API](https://tubepull.com/developers/tiktok-download-api): full and short links, watermark-free MP4
- [Instagram download API](https://tubepull.com/developers/instagram-download-api): public Reels, posts and carousels. Stories and highlights need a one-time account link
- [X (Twitter) video download API](https://tubepull.com/developers/twitter-video-download-api): `x.com`, `twitter.com` and `t.co` links
- [Twitch download API](https://tubepull.com/developers/twitch-download-api): clips and VODs
- [Facebook video download API](https://tubepull.com/developers/facebook-video-download-api): public videos and reels
- [Audio extraction API](https://tubepull.com/developers/audio-extraction-api): turn a video URL into an MP3, for example for transcription

Vimeo, Dailymotion, SoundCloud, Bandcamp, Mixcloud, Pinterest and Streamable are supported too. The [API reference](https://tubepull.com/developers/docs) has the current list.

## Error handling

Every error extends `TubePullError`. Errors from the API itself (`APIError` and its subclasses) carry `status`, `code`, `message`, `details` and `headers`.

| Class | HTTP | `code` | What to do |
|---|---|---|---|
| `InvalidRequestError` | 400 | `invalid_request` | Fix the request (missing URL or bad token) |
| `UnsupportedPlatformError` | 400 | `unsupported_platform` | Skip the link. No credit was spent |
| `AuthError` | 401 | `unauthorized` | Check the API key. Also thrown by the constructor when no key is set |
| `QuotaExceededError` | 402 | `download_quota_exceeded`, `metadata_quota_exceeded`, `hard_cap_reached` | Stop the batch. Upgrade or raise your overage cap |
| `NotFoundError` | 404 | `not_found` | Unknown token, or a token from another account |
| `RateLimitError` | 429 | `rate_limited` | Wait `err.retryAfter` seconds |
| `ContentBlockedError` | 451 | `content_blocked_dmca` | Don't retry. See `referenceId` and `counterNoticeUrl` |
| `ServerError` | 5xx | `enqueue_failed`, `metadata_unavailable`, `delivery_failed`, `key_create_failed` | Retry later. For `delivery_failed`, queue a new download |
| `JobFailedError` | n/a | `err.error` bucket | Thrown by `waitFor()` when a job ends `failed`. Final for that URL |
| `WaitTimeoutError` | n/a | n/a | `waitFor()` ran out of time |
| `DownloadError` | n/a | n/a | `saveToFile()` failed, the link expired or the size didn't match |
| `APIConnectionError` | n/a | n/a | Network problem. No HTTP response |

```ts
import { QuotaExceededError, RateLimitError, TubePull, TubePullError } from "tubepull-api";

const tp = new TubePull();
for (const url of urls) {
  try {
    await tp.saveToFile(await tp.waitFor(await tp.download(url)), "downloads/");
  } catch (err) {
    if (err instanceof QuotaExceededError) break; // out of credits or at the overage cap
    if (err instanceof RateLimitError) {
      console.log(`rate limited, retry in ${err.retryAfter}s`);
      break;
    }
    if (err instanceof TubePullError) console.log(`skipped ${url}: ${err.message}`);
    else throw err;
  }
}
```

Retries: the client retries `429 rate_limited` on its own, up to `maxRetries` times, when `Retry-After` is no longer than `maxRetryWaitMs`. Longer waits throw `RateLimitError` straight away so you can decide what to do. Other errors aren't retried, because a failed download request may already have spent a credit. During `waitFor()`, a 429 sleeps for `Retry-After` when that still fits inside `timeoutMs`.

## Links

- [Developer portal and API keys](https://tubepull.com/developers)
- [API reference](https://tubepull.com/developers/docs)
- [OpenAPI 3.1 spec](https://tubepull.com/developers/openapi.json)
- [npm package (`tubepull-api`)](https://www.npmjs.com/package/tubepull-api)
- [Python SDK (`tubepull` on PyPI)](https://pypi.org/project/tubepull/) ([source](https://github.com/miketwalker/tubepull-python))
- [Examples: cURL, Python, Node.js, PHP, Go](https://github.com/miketwalker/tubepull-video-download-api)
- [Postman workspace](https://www.postman.com/tubepull/tubepull-developer-api/overview)
- [RapidAPI Hub listing](https://rapidapi.com/tubepull-tubepull-default/api/tubepull-video-download)
- [Apify Store Actor](https://apify.com/tubepull/video-downloader)
- [Node.js and TypeScript REST API tutorial](https://tubepull.com/blog/download-social-videos-nodejs-typescript-api)

## Acceptable use

Only download content you own, have permission or a licence to use, or that is in the public domain, and follow each platform's terms. Use of the API is governed by [Section 8 (Developer API) of the TubePull Terms](https://tubepull.com/legal/terms#developer-api). URLs blocked under a copyright takedown return `451` (`ContentBlockedError`).

## License

[MIT](LICENSE) © Moondust Studios
