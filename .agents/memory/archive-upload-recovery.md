---
name: Archive.org upload recovery
description: Cancellation cleanup, terminal failure handling, and the no-retry policy for Archive.org jobs.
---

Archive.org uploads must never be retried or resumed after a file/job fails or the server restarts. Do not expose Retry or Resume controls. Keep successful files, make interrupted jobs terminal, clear their local active-job reference after handling the result, and suppress stale failure toasts after refresh. Cancellation must abort active requests and clear saved multipart checkpoints; when credentials are available, abort the remote multipart sessions too.

**Why:** The user explicitly does not want Archive.org retries or retry buttons, and repeated terminal failure notices persisted across page refreshes.

**How to apply:** Show a terminal result only when the current page observed the upload, then clear the active job pointer. On startup, finalize interrupted jobs instead of resuming them and clean saved multipart sessions. Archive.org's S3-like API may omit part ETags; use each part's quoted MD5 in completion XML, keep part concurrency bounded, send `x-archive-queue-derive: 0` on multipart completion, and use `Expect: 100-continue` for body uploads that may redirect with HTTP 307.
