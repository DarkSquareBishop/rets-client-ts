import { createHash, randomBytes } from "node:crypto";
import got, { type Got } from "got";
import { CookieJar } from "tough-cookie";
import type { ResolvedClientConfig } from "./types.js";
import { computeUaAuth, createRequestId } from "./config.js";
import { RetsParamError } from "./errors.js";

export interface TransportContext {
  got: Got;
  cookieJar: CookieJar;
  config: ResolvedClientConfig;
  getSessionId: () => Promise<string | undefined>;
}

interface DigestChallenge {
  realm: string;
  nonce: string;
  qop?: string;
  opaque?: string;
  algorithm?: string;
}

function parseDigestChallenge(header: string): DigestChallenge {
  const params: Record<string, string> = {};
  const digestPart = header.replace(/^Digest\s+/i, "");
  for (const part of digestPart.split(",")) {
    const match = part.trim().match(/^(\w+)="([^"]*)"/);
    if (match) {
      params[match[1]!.toLowerCase()] = match[2]!;
    }
  }

  if (!params.realm || !params.nonce) {
    throw new RetsParamError("Invalid Digest WWW-Authenticate challenge");
  }

  const qop = params.qop?.split(/\s+/).find((value) => value === "auth");
  if (params.qop && !qop) {
    throw new RetsParamError(`Unsupported Digest qop: ${params.qop}. Only qop=auth is supported.`);
  }
  if (params.algorithm && params.algorithm.toUpperCase() !== "MD5") {
    throw new RetsParamError(
      `Unsupported Digest algorithm: ${params.algorithm}. Only MD5 is supported.`,
    );
  }

  return {
    realm: params.realm,
    nonce: params.nonce,
    qop,
    opaque: params.opaque,
    algorithm: params.algorithm,
  };
}

function md5(value: string): string {
  return createHash("md5").update(value).digest("hex");
}

function buildDigestAuthorization(
  challenge: DigestChallenge,
  username: string,
  password: string,
  method: string,
  uri: string,
): string {
  const ha1 = md5(`${username}:${challenge.realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);
  const nc = "00000001";
  const cnonce = randomBytes(8).toString("hex");
  let response: string;

  if (challenge.qop === "auth") {
    response = md5(`${ha1}:${challenge.nonce}:${nc}:${cnonce}:auth:${ha2}`);
    return [
      `Digest username="${username}"`,
      `realm="${challenge.realm}"`,
      `nonce="${challenge.nonce}"`,
      `uri="${uri}"`,
      `qop=auth`,
      `nc=${nc}`,
      `cnonce="${cnonce}"`,
      `response="${response}"`,
      challenge.opaque ? `opaque="${challenge.opaque}"` : "",
    ]
      .filter(Boolean)
      .join(", ");
  }

  response = md5(`${ha1}:${challenge.nonce}:${ha2}`);
  return [
    `Digest username="${username}"`,
    `realm="${challenge.realm}"`,
    `nonce="${challenge.nonce}"`,
    `uri="${uri}"`,
    `response="${response}"`,
    challenge.opaque ? `opaque="${challenge.opaque}"` : "",
  ]
    .filter(Boolean)
    .join(", ");
}

async function getSessionIdFromJar(cookieJar: CookieJar, url: string): Promise<string | undefined> {
  const cookies = await cookieJar.getCookies(url);
  const sessionCookie = cookies.find((cookie) => cookie.key === "RETS-Session-ID");
  return sessionCookie?.value;
}

export function createTransport(config: ResolvedClientConfig): TransportContext {
  const cookieJar = new CookieJar();
  const requestTimings = new Map<string, { requestId: string; start: number }>();

  const gotInstance = got.extend({
    cookieJar,
    method: config.method,
    ...(config.timeout ? { timeout: { request: config.timeout } } : {}),
    ...(config.proxyUrl ? { proxyUrl: config.proxyUrl } : {}),
    retry: config.retry,
    headers: {
      "User-Agent": config.userAgent,
      "RETS-Version": config.version,
    },
    hooks: {
      beforeRequest: [
        async (options) => {
          const requestId = createRequestId();
          const timingKey = options.url?.toString() ?? requestId;
          requestTimings.set(timingKey, { requestId, start: Date.now() });
          options.context = { ...options.context, requestId };

          if (config.userAgentPassword && options.url) {
            const sessionId = await getSessionIdFromJar(cookieJar, options.url.toString());
            options.headers["RETS-UA-Authorization"] = computeUaAuth({
              userAgent: config.userAgent,
              userAgentPassword: config.userAgentPassword,
              sessionId,
              requestId,
              version: config.version,
            });
          }

          if (config.logger !== false) {
            config.logger.debug(
              {
                requestId,
                method: options.method,
                url: options.url?.toString(),
              },
              "rets request",
            );
          }
        },
      ],
      afterResponse: [
        async (response, retryWithMergedOptions) => {
          const timingKey = response.request.options.url?.toString() ?? "";
          const timing = timingKey ? requestTimings.get(timingKey) : undefined;
          const requestId = timing?.requestId ?? createRequestId();
          const durationMs = timing ? Date.now() - timing.start : undefined;

          const authHeader = response.headers["www-authenticate"];
          const authValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;

          if (
            response.statusCode === 401 &&
            authValue?.startsWith("Digest ") &&
            !response.request.options.headers.authorization
          ) {
            const challenge = parseDigestChallenge(authValue);
            const requestUrl = response.request.options.url;
            if (!requestUrl) {
              throw new RetsParamError("Missing request URL for Digest authorization");
            }
            const uri = new URL(requestUrl).pathname;
            const authorization = buildDigestAuthorization(
              challenge,
              config.username,
              config.password,
              response.request.options.method ?? "GET",
              uri,
            );
            return retryWithMergedOptions({
              headers: { authorization },
            });
          }

          if (
            response.statusCode === 401 &&
            authValue?.startsWith("Basic ") &&
            !response.request.options.headers.authorization
          ) {
            const token = Buffer.from(`${config.username}:${config.password}`).toString("base64");
            return retryWithMergedOptions({
              headers: { authorization: `Basic ${token}` },
            });
          }

          if (config.logger !== false) {
            config.logger.debug(
              {
                requestId,
                statusCode: response.statusCode,
                durationMs,
                contentType: response.headers["content-type"],
                contentLength: response.headers["content-length"],
              },
              "rets response",
            );
          }

          return response;
        },
      ],
      beforeError: [
        (error) => {
          if (config.logger !== false) {
            config.logger.error(
              {
                requestId: error.options.context?.requestId,
                code: error.code,
                message: error.message,
              },
              "rets request error",
            );
          }
          return error;
        },
      ],
    },
  });

  return {
    got: gotInstance,
    cookieJar,
    config,
    getSessionId: () => getSessionIdFromJar(cookieJar, config.loginUrl),
  };
}

export function getRequestIdFromOptions(options: { context?: unknown }): string | undefined {
  const context = options.context as { requestId?: string } | undefined;
  return context?.requestId;
}
