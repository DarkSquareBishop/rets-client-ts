import Busboy from "busboy";
import { Readable } from "node:stream";
import type { HeaderInfo, RetsContext } from "../types.js";
import { ensureRetsError, RetsParseError } from "../errors.js";
import { processHeaders } from "./headers.js";

export interface MultipartObjectPart {
  headerInfo: HeaderInfo;
  stream: Readable;
}

function getBoundary(contentType: string): string {
  const quoted = contentType.match(/boundary="([^"]+)"/i)?.[1];
  if (quoted) return quoted;
  const unquoted = contentType.match(/boundary=([^;]+)/i)?.[1]?.trim();
  if (unquoted) return unquoted.replace(/^"|"$/g, "");
  throw new RetsParseError({ retsMethod: "getObject" }, "Could not find multipart boundary");
}

function parsePartHeaders(raw: string): HeaderInfo {
  const lines = raw.split(/\r?\n/);
  const headerArray: string[] = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const split = line.indexOf(":");
    if (split > -1) {
      headerArray.push(line.slice(0, split).trim(), line.slice(split + 1).trim());
    }
  }
  return processHeaders(headerArray);
}

async function* parseBoundaryMultipart(
  body: Readable,
  contentType: string,
): AsyncGenerator<MultipartObjectPart> {
  const boundary = getBoundary(contentType);
  const delimiter = `--${boundary}`;
  const chunks: Buffer[] = [];

  for await (const chunk of body) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  const payload = Buffer.concat(chunks).toString("binary");
  const sections = payload.split(delimiter);

  for (const section of sections) {
    let trimmed = section
      .replace(/^\r?\n/, "")
      .replace(/\r?\n--$/, "")
      .trim();
    if (!trimmed || trimmed === "--") continue;

    const headerEnd = trimmed.search(/\r?\n\r?\n/);
    if (headerEnd === -1) continue;

    const headerText = trimmed.slice(0, headerEnd);
    const bodyStart = trimmed.slice(headerEnd).replace(/^\r?\n\r?\n/, "");
    const headerInfo = parsePartHeaders(headerText);
    const stream = Readable.from([Buffer.from(bodyStart, "binary")]);
    yield { headerInfo, stream };
  }
}

async function* parseFormDataMultipart(
  body: Readable,
  contentType: string,
  context: RetsContext,
): AsyncGenerator<MultipartObjectPart> {
  const busboy = Busboy({ headers: { "content-type": contentType } });
  const queue: MultipartObjectPart[] = [];
  let pendingResolve: (() => void) | null = null;
  let done = false;
  let streamError: Error | null = null;

  const notify = () => {
    pendingResolve?.();
    pendingResolve = null;
  };

  busboy.on("file", (_fieldname, fileStream, info) => {
    const headers: string[] = [];
    for (const [key, value] of Object.entries(info)) {
      if (typeof value === "string") {
        headers.push(key, value);
      }
    }
    queue.push({
      headerInfo: processHeaders(headers),
      stream: fileStream,
    });
    notify();
  });

  busboy.on("error", (error) => {
    streamError = ensureRetsError(context, error);
    done = true;
    notify();
  });

  busboy.on("finish", () => {
    done = true;
    notify();
  });

  body.pipe(busboy);

  while (!done || queue.length > 0) {
    if (streamError) {
      throw streamError;
    }
    if (queue.length === 0) {
      await new Promise<void>((resolve) => {
        pendingResolve = resolve;
      });
      continue;
    }
    yield queue.shift()!;
  }
}

export async function* parseMultipartStream(
  body: Readable,
  contentType: string,
  context: RetsContext,
): AsyncGenerator<MultipartObjectPart> {
  if (contentType.toLowerCase().includes("multipart/form-data")) {
    yield* parseFormDataMultipart(body, contentType, context);
    return;
  }

  yield* parseBoundaryMultipart(body, contentType);
}

export async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}
