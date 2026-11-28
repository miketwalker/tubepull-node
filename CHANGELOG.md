# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.0] - 2026-11-28

### Added

- `TubePull` client for the TubePull Developer API v1, written in TypeScript with ESM and CJS builds. Node 18+, native `fetch`, no runtime dependencies.
- `download()`, `status()`, `waitFor()`, `metadata()`, `credits()` and `createKey()`, covering every v1 endpoint.
- `saveToFile()`, which streams a finished job's signed `download_url` to disk, writes a `.part` file and checks the size. Also exported as a standalone function.
- Response types (`QueuedJob`, `JobStatus`, `DoneJob`, `FailedJob`, `Metadata`, `Credits`, `ApiKey`, `RateLimit` and more).
- Error classes under `TubePullError`, including `RateLimitError.retryAfter` and the DMCA details on `ContentBlockedError`.
- Automatic 429 retries that honour `Retry-After`, and polling with backoff in `waitFor()`.
- Reads `TUBEPULL_API_KEY` and `TUBEPULL_API_BASE`. Sends `User-Agent: tubepull-node/<version>`.

[Unreleased]: https://github.com/miketwalker/tubepull-node/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/miketwalker/tubepull-node/releases/tag/v0.1.0
