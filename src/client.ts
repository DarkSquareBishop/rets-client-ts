import type {
  CapabilityUrls,
  ClientConfig,
  HeaderInfo,
  ResolvedClientConfig,
  RetsContext,
} from "./types.js";
import { applyDefaults, normalizeUrl } from "./config.js";
import { createTransport, getRequestIdFromOptions, type TransportContext } from "./transport.js";
import type { Got, Response } from "got";
import { runWithSessionMode } from "./session.js";
import { parseLoginSystemData } from "./parse/sax.js";
import { processHeaders } from "./parse/headers.js";
import { RetsPermissionError, RetsServerError } from "./errors.js";
import { createSearchApi } from "./search.js";
import { createMetadataApi } from "./metadata.js";
import { createObjectsApi } from "./objects.js";

const URL_KEYS: Record<keyof CapabilityUrls, string> = {
  Login: "Login",
  Logout: "Logout",
  Search: "Search",
  GetMetadata: "GetMetadata",
  GetObject: "GetObject",
  Update: "Update",
  Action: "Action",
};

export class RetsClient {
  readonly config: ResolvedClientConfig;
  private readonly transport: TransportContext;
  private loggedIn = false;
  private systemData: Record<string, string> = {};
  private urls: CapabilityUrls = {};
  private loginHeaderInfo?: HeaderInfo;
  private logoutHeaderInfo?: HeaderInfo;

  readonly searchApi: ReturnType<typeof createSearchApi>;
  readonly metadata: ReturnType<typeof createMetadataApi>;
  readonly objectsApi: ReturnType<typeof createObjectsApi>;

  constructor(config: ClientConfig) {
    this.config = applyDefaults(config);
    this.transport = createTransport(this.config);
    this.searchApi = createSearchApi(this);
    this.metadata = createMetadataApi(this);
    this.objectsApi = createObjectsApi(this);
  }

  get isLoggedIn(): boolean {
    return this.loggedIn;
  }

  get capabilities(): CapabilityUrls {
    return this.urls;
  }

  async login(): Promise<this> {
    const context: RetsContext = { retsMethod: "login" };
    const response = await this.transport.got(this.config.loginUrl, {
      searchParams: this.config.method === "GET" ? {} : undefined,
    });

    context.requestId = getRequestIdFromOptions(response.request.options);
    context.headerInfo = processHeaders(
      Object.entries(response.headers).flatMap(([key, value]) => {
        if (value === undefined) return [];
        return Array.isArray(value) ? value.flatMap((v) => [key, v]) : [key, value];
      }),
    );

    if (response.statusCode !== 200) {
      throw new RetsServerError(context, response.statusCode, response.statusMessage ?? "Unknown");
    }

    this.systemData = parseLoginSystemData(response.body, context);
    this.loginHeaderInfo = context.headerInfo;
    this.urls = {};

    for (const [key, val] of Object.entries(URL_KEYS)) {
      const systemValue = this.systemData[val];
      if (systemValue) {
        this.urls[key as keyof CapabilityUrls] = normalizeUrl(systemValue, this.config.loginUrl);
      }
    }

    const missingPermissions: string[] = [];
    if (!this.urls.GetMetadata) missingPermissions.push("GetMetadata");
    if (!this.urls.Search) missingPermissions.push("Search");

    if (missingPermissions.length > 0) {
      throw new RetsPermissionError(missingPermissions);
    }

    this.loggedIn = true;
    return this;
  }

  async logout(): Promise<void> {
    if (!this.loggedIn || !this.urls.Logout) {
      this.loggedIn = false;
      return;
    }

    const context: RetsContext = { retsMethod: "logout" };
    const response = await this.transport.got(this.urls.Logout);
    context.requestId = getRequestIdFromOptions(response.request.options);
    context.headerInfo = processHeaders(
      Object.entries(response.headers).flatMap(([key, value]) => {
        if (value === undefined) return [];
        return Array.isArray(value) ? value.flatMap((v) => [key, v]) : [key, value];
      }),
    );

    if (response.statusCode !== 200) {
      throw new RetsServerError(context, response.statusCode, response.statusMessage ?? "Unknown");
    }

    this.logoutHeaderInfo = context.headerInfo;
    this.loggedIn = false;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.logout();
  }

  async withSession<T>(operation: () => Promise<T>): Promise<T> {
    return runWithSessionMode(
      this.config,
      this.loggedIn,
      async () => {
        await this.login();
      },
      () => this.logout(),
      operation,
    );
  }

  getTransport(): TransportContext {
    return this.transport;
  }

  search(
    ...args: Parameters<ReturnType<typeof createSearchApi>["search"]>
  ): ReturnType<ReturnType<typeof createSearchApi>["search"]> {
    return this.searchApi.search(...args);
  }

  searchStream(
    ...args: Parameters<ReturnType<typeof createSearchApi>["searchStream"]>
  ): ReturnType<ReturnType<typeof createSearchApi>["searchStream"]> {
    return this.searchApi.searchStream(...args);
  }

  searchAll(
    ...args: Parameters<ReturnType<typeof createSearchApi>["searchAll"]>
  ): ReturnType<ReturnType<typeof createSearchApi>["searchAll"]> {
    return this.searchApi.searchAll(...args);
  }

  getObjects(
    ...args: Parameters<ReturnType<typeof createObjectsApi>["getObjects"]>
  ): ReturnType<ReturnType<typeof createObjectsApi>["getObjects"]> {
    return this.objectsApi.getObjects(...args);
  }

  getAllObjects(
    ...args: Parameters<ReturnType<typeof createObjectsApi>["getAllObjects"]>
  ): ReturnType<ReturnType<typeof createObjectsApi>["getAllObjects"]> {
    return this.objectsApi.getAllObjects(...args);
  }

  getPreferredObjects(
    ...args: Parameters<ReturnType<typeof createObjectsApi>["getPreferredObjects"]>
  ): ReturnType<ReturnType<typeof createObjectsApi>["getPreferredObjects"]> {
    return this.objectsApi.getPreferredObjects(...args);
  }

  getUrl(key: keyof CapabilityUrls): string {
    const url = this.urls[key];
    if (!url) {
      throw new RetsPermissionError([key]);
    }
    return url;
  }

  buildRequestParams(queryOptions: Record<string, string | number>): Record<string, string> {
    const params: Record<string, string> = {};
    for (const [key, value] of Object.entries(queryOptions)) {
      params[key] = String(value);
    }
    return params;
  }

  async request(
    url: string,
    context: RetsContext,
    queryOptions?: Record<string, string | number>,
    options?: { stream?: false; accept?: string },
  ): Promise<Response<string>>;
  async request(
    url: string,
    context: RetsContext,
    queryOptions: Record<string, string | number>,
    options: { stream: true; accept?: string },
  ): Promise<ReturnType<Got["stream"]>>;
  async request(
    url: string,
    context: RetsContext,
    queryOptions: Record<string, string | number> = {},
    options?: { stream?: boolean; accept?: string },
  ): Promise<Response<string> | ReturnType<Got["stream"]>> {
    const requestOptions =
      this.config.method === "POST"
        ? { form: this.buildRequestParams(queryOptions) }
        : { searchParams: this.buildRequestParams(queryOptions) };

    const headers = options?.accept ? { Accept: options.accept } : undefined;

    if (options?.stream) {
      const stream = this.transport.got.stream(url, {
        ...requestOptions,
        headers,
      });

      await new Promise<void>((resolve, reject) => {
        stream.on("response", (response) => {
          context.requestId = getRequestIdFromOptions(response.request.options);
          context.queryOptions = queryOptions;
          context.headerInfo = processHeaders(
            Object.entries(response.headers).flatMap(([key, value]) => {
              if (value === undefined) return [];
              return Array.isArray(value) ? value.flatMap((v) => [key, v]) : [key, value];
            }),
          );

          if (response.statusCode !== 200) {
            reject(
              new RetsServerError(
                context,
                response.statusCode,
                response.statusMessage ?? "Unknown",
              ),
            );
            return;
          }
          resolve();
        });
        stream.on("error", reject);
      });

      return stream;
    }

    const response = await this.transport.got(url, {
      ...requestOptions,
      headers,
    });

    context.requestId = getRequestIdFromOptions(response.request.options);
    context.queryOptions = queryOptions;
    context.headerInfo = processHeaders(
      Object.entries(response.headers).flatMap(([key, value]) => {
        if (value === undefined) return [];
        return Array.isArray(value) ? value.flatMap((v) => [key, v]) : [key, value];
      }),
    );

    if (response.statusCode !== 200) {
      throw new RetsServerError(context, response.statusCode, response.statusMessage ?? "Unknown");
    }

    return response;
  }
}

export async function createClient(config: ClientConfig): Promise<RetsClient> {
  const client = new RetsClient(config);
  return client;
}
