import { createReadStream, statSync } from "fs";
import { createHash } from "crypto";
import https from "https";
import type { ClientRequest, IncomingMessage, RequestOptions } from "http";
import type {
  ArchiveMultipartPart,
  ArchiveMultipartSession,
  ArchivePlaylistMetadata,
} from "./state-store";

const DEFAULT_ENDPOINT = "https://s3.us.archive.org";
const DEFAULT_MULTIPART_THRESHOLD_BYTES = 16 * 1024 * 1024;
const DEFAULT_PART_SIZE_BYTES = 16 * 1024 * 1024;
const DEFAULT_PART_CONCURRENCY = 2;
const MAX_MULTIPART_PARTS = 10_000;
const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 90_000;
const PROGRESS_STREAM_HIGH_WATER_MARK = 1024 * 1024;

export interface ArchiveUploadCredentials {
  access: string;
  secret: string;
}

export interface ArchiveUploadInput {
  filePath: string;
  conversionId: number;
  identifier: string;
  remoteFilename: string;
  title: string;
  itemMetadata?: ArchivePlaylistMetadata;
  /** Playlist MP3s need the Archive player/derivation task; plain backups do not. */
  queueDerive?: boolean;
  credentials: ArchiveUploadCredentials;
  mimeType: string;
  signal?: AbortSignal;
  checkpoint?: ArchiveMultipartSession | null;
  onProgress?: (fraction: number) => void;
  onCheckpoint?: (checkpoint: ArchiveMultipartSession | null) => Promise<void>;
}

type ArchiveRequest = (
  options: RequestOptions,
  callback: (response: IncomingMessage) => void,
) => ClientRequest;

export interface ArchiveUploaderOptions {
  requestTimeoutMs?: number;
  endpoint?: string;
  request?: ArchiveRequest;
  agent?: https.Agent;
  multipartThresholdBytes?: number;
  partSizeBytes?: number;
  partConcurrency?: number;
}

interface RequestResult {
  statusCode: number;
  headers: IncomingMessage["headers"];
  body: string;
  redirect?: URL;
}

interface UploadContext {
  endpoint: URL;
  request: ArchiveRequest;
  requestTimeoutMs: number;
  agent?: https.Agent;
}

function createObjectUrl(endpoint: URL, identifier: string, filename: string): URL {
  const url = new URL(endpoint);
  const prefix = url.pathname.replace(/\/+$/, "");
  url.pathname = `${prefix}/${encodeURIComponent(identifier)}/${encodeURIComponent(filename)}`;
  url.search = "";
  url.hash = "";
  return url;
}

function createRequestOptions(
  url: URL,
  method: string,
  headers: Record<string, string>,
  agent?: https.Agent,
): RequestOptions {
  return {
    protocol: url.protocol,
    hostname: url.hostname,
    ...(url.port ? { port: Number(url.port) } : {}),
    path: `${url.pathname}${url.search}`,
    method,
    headers,
    ...(agent ? { agent } : {}),
  };
}

function isAllowedRedirect(target: URL, initialEndpoint: URL): boolean {
  if (target.origin === initialEndpoint.origin) return true;
  return target.protocol === "https:"
    && (target.hostname === "archive.org" || target.hostname.endsWith(".archive.org"));
}

function makeRedirect(from: URL, statusCode: number, location: string | undefined): URL | undefined {
  if ((statusCode !== 307 && statusCode !== 308) || !location) return undefined;
  return new URL(location, from);
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&apos;/g, "'");
}

function responseError(response: RequestResult, operation: string): Error {
  const code = response.body.match(/<Code>([\s\S]*?)<\/Code>/i)?.[1];
  const message = response.body.match(/<Message>([\s\S]*?)<\/Message>/i)?.[1];
  const details = [code && decodeXml(code), message && decodeXml(message)]
    .filter(Boolean)
    .join(": ");
  return new Error(
    `${operation} failed with HTTP ${response.statusCode}${details ? ` (${details})` : ""}` +
      (!details && response.body ? `: ${response.body.slice(0, 200)}` : ""),
  );
}

function requestStreamOnce(
  context: UploadContext,
  url: URL,
  method: string,
  headers: Record<string, string>,
  streamFactory: () => ReturnType<typeof createReadStream>,
  onBytesSent: ((bytes: number) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<RequestResult> {
  return new Promise((resolve, reject) => {
    let request: ClientRequest;
    let stream: ReturnType<typeof createReadStream> | undefined;
    let fallbackTimer: NodeJS.Timeout | undefined;
    let deadline: NodeJS.Timeout | undefined;
    let settled = false;
    let bodyStarted = false;
    let bytesSent = 0;

    const finish = (error?: Error, result?: RequestResult) => {
      if (settled) return;
      settled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      if (deadline) clearTimeout(deadline);
      stream?.destroy();
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result!);
    };

    const abort = () => {
      const error = new Error("Upload cancelled by user");
      stream?.destroy();
      request.destroy(error);
      finish(error);
    };

    const startBody = () => {
      if (settled || bodyStarted) return;
      bodyStarted = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      stream = streamFactory();
      stream.on("data", (chunk: Buffer) => {
        bytesSent += chunk.length;
        onBytesSent?.(bytesSent);
      });
      stream.on("error", (error) => {
        request.destroy();
        finish(error);
      });
      stream.pipe(request);
    };

    request = context.request(
      createRequestOptions(url, method, headers, context.agent),
      (response) => {
        if (fallbackTimer) clearTimeout(fallbackTimer);
        const statusCode = response.statusCode ?? 0;
        const redirect = makeRedirect(url, statusCode, response.headers.location);
        if (redirect) {
          stream?.destroy();
          onBytesSent?.(0);
          response.resume();
          response.once("end", () => {
            finish(undefined, { statusCode, headers: response.headers, body: "", redirect });
          });
          response.once("error", (error) => finish(error));
          return;
        }

        let body = "";
        response.on("data", (chunk: Buffer) => {
          if (body.length < 1024 * 1024) body += chunk.toString();
        });
        response.once("end", () => {
          finish(undefined, { statusCode, headers: response.headers, body });
        });
        response.once("error", (error) => finish(error));
      },
    );

    request.on("continue", startBody);
    request.on("error", (error) => finish(error));
    const timeout = () => {
      const error = new Error("Archive.org connection or confirmation timed out. Check connectivity and account upload limits. No retry was started.");
      request.destroy(error);
      finish(error);
    };
    request.setTimeout(context.requestTimeoutMs, timeout);
    deadline = setTimeout(timeout, context.requestTimeoutMs);
    request.once("socket", (socket) => {
      const connected = () => { if (deadline) clearTimeout(deadline); };
      if (!socket.connecting) connected();
      else socket.once("encrypted" in socket ? "secureConnect" : "connect", connected);
    });
    request.once("finish", () => {
      if (!settled) {
        if (deadline) clearTimeout(deadline);
        deadline = setTimeout(timeout, context.requestTimeoutMs);
      }
    });

    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }

    fallbackTimer = setTimeout(startBody, 1000);
    request.flushHeaders();
  });
}

async function requestStream(
  context: UploadContext,
  initialUrl: URL,
  method: string,
  headers: Record<string, string>,
  streamFactory: () => ReturnType<typeof createReadStream>,
  onBytesSent: ((bytes: number) => void) | undefined,
  signal: AbortSignal | undefined,
): Promise<RequestResult> {
  let url = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (signal?.aborted) throw new Error("Upload cancelled by user");
    const response = await requestStreamOnce(
      context,
      url,
      method,
      headers,
      streamFactory,
      onBytesSent,
      signal,
    );
    if (!response.redirect) return response;
    if (redirects === MAX_REDIRECTS || !isAllowedRedirect(response.redirect, context.endpoint)) {
      throw new Error("Archive.org returned an unsupported upload redirect");
    }
    url = response.redirect;
  }
  throw new Error("Archive.org returned too many upload redirects");
}

function requestBufferOnce(
  context: UploadContext,
  url: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer,
  signal?: AbortSignal,
): Promise<RequestResult> {
  return new Promise((resolve, reject) => {
    let request: ClientRequest;
    let settled = false;
    let deadline: NodeJS.Timeout | undefined;

    const finish = (error?: Error, result?: RequestResult) => {
      if (settled) return;
      settled = true;
      if (deadline) clearTimeout(deadline);
      signal?.removeEventListener("abort", abort);
      if (error) reject(error);
      else resolve(result!);
    };
    const abort = () => {
      const error = new Error("Upload cancelled by user");
      request.destroy(error);
      finish(error);
    };

    request = context.request(
      createRequestOptions(url, method, headers, context.agent),
      (response) => {
        const statusCode = response.statusCode ?? 0;
        const redirect = makeRedirect(url, statusCode, response.headers.location);
        if (redirect) {
          response.resume();
          response.once("end", () => {
            finish(undefined, { statusCode, headers: response.headers, body: "", redirect });
          });
          response.once("error", (error) => finish(error));
          return;
        }

        let responseBody = "";
        response.on("data", (chunk: Buffer) => {
          if (responseBody.length < 1024 * 1024) responseBody += chunk.toString();
        });
        response.once("end", () => {
          finish(undefined, { statusCode, headers: response.headers, body: responseBody });
        });
        response.once("error", (error) => finish(error));
      },
    );
    request.on("error", (error) => finish(error));
    const timeout = () => {
      const error = new Error("Archive.org request timed out. Check connectivity and account upload limits. No retry was started.");
      request.destroy(error);
      finish(error);
    };
    request.setTimeout(context.requestTimeoutMs, timeout);
    deadline = setTimeout(timeout, context.requestTimeoutMs);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) {
      abort();
      return;
    }
    request.end(body);
  });
}

async function requestBuffer(
  context: UploadContext,
  initialUrl: URL,
  method: string,
  headers: Record<string, string>,
  body: Buffer,
  signal?: AbortSignal,
): Promise<RequestResult> {
  let url = initialUrl;
  for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
    if (signal?.aborted) throw new Error("Upload cancelled by user");
    const response = await requestBufferOnce(context, url, method, headers, body, signal);
    if (!response.redirect) return response;
    if (redirects === MAX_REDIRECTS || !isAllowedRedirect(response.redirect, context.endpoint)) {
      throw new Error("Archive.org returned an unsupported upload redirect");
    }
    url = response.redirect;
  }
  throw new Error("Archive.org returned too many upload redirects");
}

function authHeaders(credentials: ArchiveUploadCredentials): Record<string, string> {
  return { Authorization: `LOW ${credentials.access}:${credentials.secret}` };
}

function metadataHeaders(
  credentials: ArchiveUploadCredentials,
  title: string,
  mimeType: string,
  totalBytes: number,
  itemMetadata?: ArchivePlaylistMetadata,
): Record<string, string> {
  // IA's documented ASCII envelope avoids HTTP client-dependent re-encoding
  // of UTF-8 header bytes: https://archive.org/developers/ias3.html
  const encode = (value: string, maxLength = 2000) =>
    `uri(${encodeURIComponent(Buffer.from(value.replace(/[\r\n\x00-\x1f\x7f]/g, " ").trim().slice(0, maxLength), "utf8").toString("utf8"))})`;
  return {
    ...authHeaders(credentials),
    "x-amz-auto-make-bucket": "1",
    "x-archive-meta-mediatype": "audio",
    ...(itemMetadata ? { "x-archive-meta01-collection": "opensource_audio" } : {}),
    // IA decodes the URI envelope into UTF-8 metadata.
    "x-archive-meta-title": encode(itemMetadata?.title ?? title, 180),
    "x-archive-meta-description": encode(
      itemMetadata?.description || "Uploaded by yt-mp3-converter",
      2000,
    ),
    ...(itemMetadata?.creator ? { "x-archive-meta-creator": encode(itemMetadata.creator, 300) } : {}),
    "x-archive-queue-derive": "0",
    "x-archive-size-hint": String(totalBytes),
    "Content-Type": mimeType,
  };
}

function xmlEscape(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function expectedPartSize(fileSize: number, partNumber: number, partSize: number): number {
  const start = (partNumber - 1) * partSize;
  return Math.min(partSize, fileSize - start);
}

async function md5FileRange(filePath: string, start: number, sizeBytes: number): Promise<string> {
  const hash = createHash("md5");
  const stream = createReadStream(filePath, {
    start,
    end: start + sizeBytes - 1,
    highWaterMark: PROGRESS_STREAM_HIGH_WATER_MARK,
  });
  for await (const chunk of stream) {
    hash.update(chunk as Buffer);
  }
  return hash.digest("hex");
}

function cloneSession(session: ArchiveMultipartSession): ArchiveMultipartSession {
  return { ...session, parts: session.parts.map((part) => ({ ...part })) };
}

export function createArchiveUploader(options: ArchiveUploaderOptions = {}) {
  const endpoint = new URL(options.endpoint ?? DEFAULT_ENDPOINT);
  const request: ArchiveRequest = options.request
    ?? ((requestOptions, callback) => https.request(requestOptions, callback));
  const context: UploadContext = {
    endpoint,
    request,
    requestTimeoutMs: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    agent: options.agent ?? (options.request ? undefined : new https.Agent({ keepAlive: true, maxSockets: 2 })),
  };
  const multipartThresholdBytes = options.multipartThresholdBytes ?? DEFAULT_MULTIPART_THRESHOLD_BYTES;
  const partSizeBytes = options.partSizeBytes ?? DEFAULT_PART_SIZE_BYTES;
  const partConcurrency = Math.max(1, Math.min(4, options.partConcurrency ?? DEFAULT_PART_CONCURRENCY));

  async function abortMultipart(
    credentials: ArchiveUploadCredentials,
    identifier: string,
    remoteFilename: string,
    uploadId: string,
  ): Promise<void> {
    const url = createObjectUrl(endpoint, identifier, remoteFilename);
    url.searchParams.set("uploadId", uploadId);
    const response = await requestBuffer(
      context,
      url,
      "DELETE",
      authHeaders(credentials),
      Buffer.alloc(0),
    );
    if (response.statusCode >= 300 && response.statusCode !== 404) {
      throw responseError(response, "Archive.org multipart cleanup");
    }
  }

  async function initiateMultipart(
    url: URL,
    credentials: ArchiveUploadCredentials,
    title: string,
    mimeType: string,
    totalBytes: number,
    signal?: AbortSignal,
    itemMetadata?: ArchivePlaylistMetadata,
  ): Promise<string> {
    const initiateUrl = new URL(url);
    initiateUrl.search = "uploads";
    const response = await requestBuffer(
      context,
      initiateUrl,
      "POST",
      {
        ...metadataHeaders(credentials, title, mimeType, totalBytes, itemMetadata),
        "Content-Length": "0",
      },
      Buffer.alloc(0),
      signal,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw responseError(response, "Archive.org multipart initiation");
    }
    const rawUploadId = response.body.match(/<UploadId>([\s\S]*?)<\/UploadId>/i)?.[1];
    const uploadId = rawUploadId ? decodeXml(rawUploadId).trim() : "";
    if (!uploadId) throw new Error("Archive.org did not return a multipart upload ID");
    return uploadId;
  }

  async function completeMultipart(
    url: URL,
    credentials: ArchiveUploadCredentials,
    uploadId: string,
    parts: ArchiveMultipartPart[],
    signal?: AbortSignal,
    queueDerive = false,
  ): Promise<void> {
    const completeUrl = new URL(url);
    completeUrl.searchParams.set("uploadId", uploadId);
    const body = Buffer.from(
      `<?xml version="1.0" encoding="UTF-8"?>` +
        `<CompleteMultipartUpload>${parts
          .slice()
          .sort((a, b) => a.partNumber - b.partNumber)
          .map((part) => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${xmlEscape(part.etag)}</ETag></Part>`)
          .join("")}</CompleteMultipartUpload>`,
      "utf8",
    );
    const response = await requestBuffer(
      context,
      completeUrl,
      "POST",
      {
        ...authHeaders(credentials),
        "x-archive-queue-derive": queueDerive ? "1" : "0",
        "Content-Type": "application/xml",
        "Content-Length": String(body.length),
      },
      body,
      signal,
    );
    if (response.statusCode < 200 || response.statusCode >= 300 || /<Error(?:\s|>)/i.test(response.body)) {
      throw responseError(response, "Archive.org multipart completion");
    }
  }

  async function uploadMultipart(
    input: ArchiveUploadInput,
    fileSize: number,
    fileMtimeMs: number,
  ): Promise<string> {
    const objectUrl = createObjectUrl(endpoint, input.identifier, input.remoteFilename);
    const totalParts = Math.ceil(fileSize / partSizeBytes);
    if (totalParts < 2 || totalParts > MAX_MULTIPART_PARTS) {
      throw new Error(`File requires an unsupported number of Archive.org multipart segments (${totalParts})`);
    }

    let checkpoint = input.checkpoint ?? null;
    const isReusable = Boolean(
      checkpoint
      && checkpoint.conversionId === input.conversionId
      && checkpoint.remoteFilename === input.remoteFilename
      && checkpoint.fileSize === fileSize
      && checkpoint.fileMtimeMs === fileMtimeMs
      && checkpoint.uploadId,
    );

    if (checkpoint && !isReusable) {
      await abortMultipart(input.credentials, input.identifier, checkpoint.remoteFilename, checkpoint.uploadId)
        .catch(() => {});
      checkpoint = null;
      await input.onCheckpoint?.(null);
    }

    const createSession = async (): Promise<ArchiveMultipartSession> => {
      const uploadId = await initiateMultipart(
        objectUrl,
        input.credentials,
        input.title,
        input.mimeType,
        fileSize,
        input.signal,
        input.itemMetadata,
      );
      const session: ArchiveMultipartSession = {
        conversionId: input.conversionId,
        remoteFilename: input.remoteFilename,
        fileSize,
        fileMtimeMs,
        uploadId,
        parts: [],
      };
      try {
        await input.onCheckpoint?.(cloneSession(session));
      } catch (error) {
        await abortMultipart(input.credentials, input.identifier, input.remoteFilename, uploadId).catch(() => {});
        throw error;
      }
      return session;
    };

    const runSession = async (session: ArchiveMultipartSession): Promise<string> => {
      const completedParts = new Map<number, ArchiveMultipartPart>();
      for (const part of session.parts ?? []) {
        if (
          Number.isInteger(part.partNumber)
          && part.partNumber >= 1
          && part.partNumber <= totalParts
          && part.etag
          && part.sizeBytes === expectedPartSize(fileSize, part.partNumber, partSizeBytes)
        ) {
          completedParts.set(part.partNumber, { ...part });
        }
      }
      const inFlightBytes = new Map<number, number>();
      const reportProgress = () => {
        const savedBytes = [...completedParts.values()].reduce((sum, part) => sum + part.sizeBytes, 0);
        const sendingBytes = [...inFlightBytes.values()].reduce((sum, bytes) => sum + bytes, 0);
        input.onProgress?.(fileSize > 0 ? Math.min(1, (savedBytes + sendingBytes) / fileSize) : 1);
      };

      const pendingParts = Array.from({ length: totalParts }, (_, index) => index + 1)
        .filter((partNumber) => !completedParts.has(partNumber));
      let nextIndex = 0;
      let firstError: Error | null = null;

      const uploadWorker = async () => {
        while (nextIndex < pendingParts.length && !firstError && !input.signal?.aborted) {
          const partNumber = pendingParts[nextIndex++];
          const start = (partNumber - 1) * partSizeBytes;
          const sizeBytes = expectedPartSize(fileSize, partNumber, partSizeBytes);
          const partUrl = new URL(objectUrl);
          partUrl.searchParams.set("partNumber", String(partNumber));
          partUrl.searchParams.set("uploadId", session.uploadId);
          inFlightBytes.set(partNumber, 0);

          try {
            const response = await requestStream(
              context,
              partUrl,
              "PUT",
              {
                ...authHeaders(input.credentials),
                "Content-Length": String(sizeBytes),
                "Content-Type": input.mimeType,
                Expect: "100-continue",
              },
              () => createReadStream(input.filePath, {
                start,
                end: start + sizeBytes - 1,
                highWaterMark: PROGRESS_STREAM_HIGH_WATER_MARK,
              }),
              (bytes) => {
                inFlightBytes.set(partNumber, Math.min(sizeBytes, bytes));
                reportProgress();
              },
              input.signal,
            );
            if (response.statusCode < 200 || response.statusCode >= 300) {
              throw responseError(response, `Archive.org multipart segment ${partNumber}`);
            }
            // IA's S3 endpoint may omit the part ETag header. It expects the
            // quoted MD5 digest of each uploaded part in the completion XML.
            const digest = await md5FileRange(input.filePath, start, sizeBytes);
            const part = { partNumber, etag: `"${digest}"`, sizeBytes };
            completedParts.set(partNumber, part);
            inFlightBytes.delete(partNumber);
            session.parts = [...completedParts.values()].sort((a, b) => a.partNumber - b.partNumber);
            await input.onCheckpoint?.(cloneSession(session));
            reportProgress();
          } catch (error) {
            inFlightBytes.delete(partNumber);
            reportProgress();
            firstError ??= error instanceof Error ? error : new Error("Archive.org multipart segment failed");
          }
        }
      };

      await Promise.all(
        Array.from({ length: Math.min(partConcurrency, pendingParts.length) }, () => uploadWorker()),
      );
      if (input.signal?.aborted) throw new Error("Upload cancelled by user");
      if (firstError) throw firstError;
      if (completedParts.size !== totalParts) {
        throw new Error("Archive.org multipart upload ended before all segments were saved");
      }

      await completeMultipart(
        objectUrl,
        input.credentials,
        session.uploadId,
        [...completedParts.values()],
        input.signal,
        input.queueDerive,
      );
      await input.onCheckpoint?.(null);
      input.onProgress?.(1);
      return `https://archive.org/download/${input.identifier}/${encodeURIComponent(input.remoteFilename)}`;
    };

    if (isReusable && checkpoint) {
      try {
        return await runSession(checkpoint);
      } catch (error) {
        if (!(error instanceof Error) || !/NoSuchUpload|InvalidUploadId/i.test(error.message)) {
          throw error;
        }
        await input.onCheckpoint?.(null);
      }
    }

    return runSession(await createSession());
  }

  async function upload(input: ArchiveUploadInput): Promise<string> {
    const fileStat = statSync(input.filePath);
    const fileSize = fileStat.size;
    if (fileSize <= 0) throw new Error("Cannot upload an empty file to Archive.org");

    if (fileSize > multipartThresholdBytes) {
      return uploadMultipart(input, fileSize, fileStat.mtimeMs);
    }

    if (input.checkpoint) {
      await abortMultipart(input.credentials, input.identifier, input.checkpoint.remoteFilename, input.checkpoint.uploadId)
        .catch(() => {});
      await input.onCheckpoint?.(null);
    }

    const objectUrl = createObjectUrl(endpoint, input.identifier, input.remoteFilename);
    const response = await requestStream(
      context,
      objectUrl,
      "PUT",
      {
        ...metadataHeaders(input.credentials, input.title, input.mimeType, fileSize, input.itemMetadata),
        "x-archive-queue-derive": input.queueDerive ? "1" : "0",
        "Content-Length": String(fileSize),
        Expect: "100-continue",
      },
      () => createReadStream(input.filePath, { highWaterMark: PROGRESS_STREAM_HIGH_WATER_MARK }),
      (bytes) => input.onProgress?.(Math.min(1, bytes / fileSize)),
      input.signal,
    );
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw responseError(response, "Archive.org upload");
    }
    input.onProgress?.(1);
    return `https://archive.org/download/${input.identifier}/${encodeURIComponent(input.remoteFilename)}`;
  }

  async function checkUploadLimit(credentials: ArchiveUploadCredentials, identifier: string, signal?: AbortSignal): Promise<void> {
    const url = new URL(endpoint);
    url.searchParams.set("check_limit", "1");
    url.searchParams.set("accesskey", credentials.access);
    url.searchParams.set("bucket", identifier);
    const response = await requestBuffer(context, url, "GET", authHeaders(credentials), Buffer.alloc(0), signal);
    // This endpoint echoes the access key. Never include its body or URL in errors/logs.
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(`Archive.org upload-limit check failed with HTTP ${response.statusCode}. No upload was started.`);
    }
    let overLimit: unknown;
    try { overLimit = JSON.parse(response.body).over_limit; } catch {}
    if (overLimit === 1 || overLimit === true || overLimit === "1") {
      throw new Error("Archive.org reports SlowDown (HTTP 503): the account or item upload queue is over its limit. Wait for Archive.org to clear the queue. No files were sent and no retry was started.");
    }
    if (overLimit !== 0 && overLimit !== false && overLimit !== "0") {
      throw new Error("Archive.org returned an invalid upload-limit response. No upload was started.");
    }
  }

  return { upload, abortMultipart, checkUploadLimit };
}

const defaultUploader = createArchiveUploader();
export const checkArchiveUploadLimit = defaultUploader.checkUploadLimit;

export const uploadArchiveFile = defaultUploader.upload;
export const abortArchiveMultipartUpload = defaultUploader.abortMultipart;
