import type { Logger } from "pino";
import type { Options as GotOptions } from "got";

export type HttpMethod = "GET" | "POST";

export type SearchFormat = "COMPACT" | "COMPACT-DECODED";

export type SessionMode = "persistent" | "per-request";

export type RetsMethod = "login" | "logout" | "search" | "getMetadata" | "getObject";

export interface TruncatedXmlRetryConfig {
  attempts: number;
  backoffMs: number;
}

export interface ClientConfig {
  loginUrl: string;
  username: string;
  password: string;
  userAgent?: string;
  userAgentPassword?: string;
  version?: string;
  method?: HttpMethod;
  timeout?: number;
  proxyUrl?: string;
  sessionMode?: SessionMode;
  logger?: Logger | false;
  retry?: GotOptions["retry"];
  truncatedXmlRetry?: TruncatedXmlRetryConfig;
}

export type ResolvedClientConfig = Required<
  Pick<
    ClientConfig,
    "loginUrl" | "username" | "password" | "userAgent" | "version" | "method" | "sessionMode"
  >
> &
  Pick<ClientConfig, "userAgentPassword" | "timeout" | "proxyUrl"> & {
    logger: Logger | false;
    retry: GotOptions["retry"];
    truncatedXmlRetry: TruncatedXmlRetryConfig;
    credentialKey: string;
  };

export interface HeaderInfo {
  [key: string]: string | string[] | Record<string, string | string[]> | undefined;
  contentType?: string;
  contentLength?: string;
  transferEncoding?: string;
  location?: string;
  objectData?: Record<string, string | string[]>;
  retsVersion?: string;
  retsRequestId?: string;
}

export interface RetsStatus {
  replyCode: string;
  replyTag: string;
  replyText: string;
}

export interface RetsContext {
  retsMethod: RetsMethod;
  requestId?: string;
  queryOptions?: Record<string, string | number>;
  headerInfo?: HeaderInfo;
}

export interface SearchOptions {
  limit?: number | string;
  offset?: number;
  format?: SearchFormat;
  select?: string;
  count?: number;
  queryType?: string;
  standardNames?: number;
  restrictedIndicator?: string;
  raw?: boolean;
}

export interface SearchResult {
  rows: Record<string, string>[];
  count?: number;
  maxRowsExceeded: boolean;
  rowsReceived: number;
  replyCode?: string;
  replyTag?: string;
  replyText?: string;
  headerInfo?: HeaderInfo;
}

export interface MetadataEntry {
  info: Record<string, string>;
  metadata: Record<string, string>[];
  rowsReceived?: number;
}

export interface MetadataResult extends RetsStatus {
  type?: string;
  results: MetadataEntry[];
  entriesReceived?: number;
  headerInfo?: HeaderInfo;
}

export interface SystemMetadata {
  systemId: string;
  systemDescription: string;
  timeZoneOffset?: string;
  metadataVersion?: string;
  metadataDate?: string;
  comments?: string[];
  headerInfo?: HeaderInfo;
}

export interface ObjectOptions {
  Location?: 0 | 1;
  ObjectData?: string | string[];
}

export type ObjectIds = string | string[] | Record<string, string | string[]>;

export interface ObjectPart {
  headerInfo: HeaderInfo;
  data?: Buffer;
  location?: string;
  error?: Error;
}

export interface CapabilityUrls {
  Login?: string;
  Logout?: string;
  Search?: string;
  GetMetadata?: string;
  GetObject?: string;
  Update?: string;
  Action?: string;
}

export type SaxEvent =
  | { type: "status"; payload: RetsStatus }
  | { type: "columns"; payload: string[] }
  | { type: "delimiter"; payload: string }
  | { type: "count"; payload: number }
  | { type: "data"; payload: string | Record<string, string> }
  | { type: "metadataStart"; payload: Record<string, string> }
  | { type: "metadataEnd"; payload: number }
  | { type: "headerInfo"; payload: HeaderInfo }
  | {
      type: "done";
      payload: { rowsReceived: number; maxRowsExceeded: boolean; entriesReceived?: number };
    }
  | { type: "error"; payload: Error };

export interface ProviderProfile extends Partial<ClientConfig> {}
