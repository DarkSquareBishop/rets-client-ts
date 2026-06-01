import { createHash, randomUUID } from "node:crypto";
import pino from "pino";
import type { ClientConfig, ResolvedClientConfig } from "./types.js";
import { RetsParamError } from "./errors.js";

const DEFAULT_TRUNCATED_XML_RETRY = { attempts: 0, backoffMs: 500 };

export function deriveCredentialKey(config: Pick<ClientConfig, "username" | "loginUrl">): string {
  return `${config.username}:${config.loginUrl}`;
}

export function applyDefaults(config: ClientConfig): ResolvedClientConfig {
  if (!config.loginUrl) throw new RetsParamError("loginUrl is required");
  if (!config.username) throw new RetsParamError("username is required");
  if (!config.password) throw new RetsParamError("password is required");

  const logger =
    config.logger === false
      ? false
      : (config.logger ??
        pino({
          level: process.env.RETS_LOG_LEVEL ?? "info",
          redact: {
            paths: [
              "req.headers.authorization",
              "req.headers.Authorization",
              "req.headers.cookie",
              "req.headers.Cookie",
              "req.headers['RETS-UA-Authorization']",
              "password",
            ],
            remove: true,
          },
        }));

  return {
    loginUrl: config.loginUrl,
    username: config.username,
    password: config.password,
    userAgent: config.userAgent ?? "@darksquarebishop/rets-client-ts/0.1.0",
    userAgentPassword: config.userAgentPassword,
    version: config.version ?? "RETS/1.7.2",
    method: config.method ?? "GET",
    timeout: config.timeout,
    proxyUrl: config.proxyUrl,
    sessionMode: config.sessionMode ?? "persistent",
    logger,
    retry: config.retry ?? { limit: 0 },
    truncatedXmlRetry: config.truncatedXmlRetry ?? DEFAULT_TRUNCATED_XML_RETRY,
    credentialKey: deriveCredentialKey(config),
  };
}

export function computeUaAuth(options: {
  userAgent: string;
  userAgentPassword: string;
  sessionId?: string;
  version: string;
}): string {
  const a1 = createHash("md5")
    .update(`${options.userAgent}:${options.userAgentPassword}`)
    .digest("hex");
  const sessionId = options.sessionId ?? "";
  // Matches zacronos/rets-client: md5([a1, "", sessionId, version].join(":"))
  const digest = createHash("md5")
    .update([a1, "", sessionId, options.version].join(":"))
    .digest("hex");
  return `Digest ${digest}`;
}

export function createRequestId(): string {
  return randomUUID();
}

export function normalizeUrl(url: string, baseUrl: string): string {
  if (/^https?:\/\//i.test(url)) {
    return url;
  }
  const base = new URL(baseUrl);
  if (url.startsWith("/")) {
    return `${base.origin}${url}`;
  }
  return new URL(url, baseUrl).href;
}
