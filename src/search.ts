import type { RetsClient } from "./client.js";
import type { RetsContext, SearchFormat, SearchOptions, SearchResult } from "./types.js";
import { isTruncatedXmlError, RetsParamError } from "./errors.js";
import { iterateSaxEvents } from "./parse/sax.js";

const SEARCH_DEFAULTS = {
  QueryType: "DMQL2",
  Format: "COMPACT-DECODED" as SearchFormat,
  Count: 1,
  StandardNames: 0,
  RestrictedIndicator: "***",
  Limit: "NONE",
};

export function normalizeSearchOptions(
  resourceType: string,
  classType: string,
  queryString: string,
  options: SearchOptions = {},
): Record<string, string | number> {
  if (!resourceType) throw new RetsParamError("searchType is required (ex: Property)");
  if (!classType) throw new RetsParamError("class is required (ex: RESI)");
  if (!queryString) throw new RetsParamError("query is required");

  const merged: Record<string, string | number> = {
    SearchType: resourceType,
    Class: classType,
    Query: queryString,
    ...SEARCH_DEFAULTS,
  };

  if (options.queryType) merged.QueryType = options.queryType;
  if (options.format) merged.Format = options.format;
  if (options.count !== undefined) merged.Count = options.count;
  if (options.standardNames !== undefined) merged.StandardNames = options.standardNames;
  if (options.restrictedIndicator) merged.RestrictedIndicator = options.restrictedIndicator;
  if (options.limit !== undefined) merged.Limit = options.limit;
  if (options.offset !== undefined) merged.Offset = options.offset;
  if (options.select) merged.Select = options.select;

  return merged;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function collectSearchEvents(
  client: RetsClient,
  resourceType: string,
  classType: string,
  queryString: string,
  options: SearchOptions = {},
) {
  const queryOptions = normalizeSearchOptions(resourceType, classType, queryString, options);
  const context: RetsContext = { retsMethod: "search", queryOptions };
  const url = client.getUrl("Search");
  const stream = await client.request(url, context, queryOptions, { stream: true });

  let xml = "";
  for await (const chunk of stream) {
    xml += chunk.toString();
  }

  return iterateSaxEvents(xml, context, context.headerInfo, { rawData: options.raw });
}

export function createSearchApi(client: RetsClient) {
  async function searchStream(
    resourceType: string,
    classType: string,
    queryString: string,
    options: SearchOptions = {},
  ): Promise<AsyncGenerator<Record<string, string>>> {
    async function* generator(): AsyncGenerator<Record<string, string>> {
      const retryConfig = client.config.truncatedXmlRetry;
      let attempt = 0;

      while (true) {
        try {
          const events = await client.withSession(async () => {
            const collected = [];
            for await (const event of await collectSearchEvents(
              client,
              resourceType,
              classType,
              queryString,
              options,
            )) {
              collected.push(event);
            }
            return collected;
          });

          for (const event of events) {
            if (event.type === "data" && typeof event.payload === "object") {
              yield event.payload;
            }
            if (event.type === "error") {
              throw event.payload;
            }
          }
          return;
        } catch (error) {
          attempt++;
          if (!isTruncatedXmlError(error) || attempt > retryConfig.attempts) {
            throw error;
          }
          if (client.config.logger !== false) {
            client.config.logger.warn(
              { attempt, maxAttempts: retryConfig.attempts },
              "retrying truncated XML search response",
            );
          }
          if (client.config.sessionMode === "per-request") {
            await client.logout().catch(() => undefined);
          }
          await sleep(retryConfig.backoffMs * attempt);
        }
      }
    }

    return generator();
  }

  async function search(
    resourceType: string,
    classType: string,
    queryString: string,
    options: SearchOptions = {},
  ): Promise<SearchResult> {
    const retryConfig = client.config.truncatedXmlRetry;
    let attempt = 0;

    while (true) {
      try {
        return await client.withSession(async () => {
          const result: SearchResult = {
            rows: [],
            maxRowsExceeded: false,
            rowsReceived: 0,
          };

          const events = await collectSearchEvents(
            client,
            resourceType,
            classType,
            queryString,
            options,
          );

          for await (const event of events) {
            switch (event.type) {
              case "headerInfo":
                result.headerInfo = event.payload;
                break;
              case "status":
                result.replyCode = event.payload.replyCode;
                result.replyTag = event.payload.replyTag;
                result.replyText = event.payload.replyText;
                break;
              case "count":
                result.count = event.payload;
                break;
              case "data":
                if (typeof event.payload === "object") {
                  result.rows.push(event.payload);
                  result.rowsReceived++;
                }
                break;
              case "done":
                result.maxRowsExceeded = event.payload.maxRowsExceeded;
                result.rowsReceived = event.payload.rowsReceived;
                break;
              case "error":
                throw event.payload;
            }
          }

          return result;
        });
      } catch (error) {
        attempt++;
        if (!isTruncatedXmlError(error) || attempt > retryConfig.attempts) {
          throw error;
        }
        if (client.config.logger !== false) {
          client.config.logger.warn(
            { attempt, maxAttempts: retryConfig.attempts },
            "retrying truncated XML search response",
          );
        }
        if (client.config.sessionMode === "per-request") {
          await client.logout().catch(() => undefined);
        }
        await sleep(retryConfig.backoffMs * attempt);
      }
    }
  }

  async function* searchAll(
    resourceType: string,
    classType: string,
    queryString: string,
    options: SearchOptions = {},
  ): AsyncGenerator<Record<string, string>> {
    let offset = options.offset ?? 1;
    const limit = options.limit ?? 200;

    while (true) {
      const pageOptions = { ...options, offset, limit };
      const page = await search(resourceType, classType, queryString, pageOptions);
      for (const row of page.rows) {
        yield row;
      }
      if (!page.maxRowsExceeded) {
        break;
      }
      offset += page.rowsReceived;
    }
  }

  return {
    searchStream,
    search,
    searchAll,
    normalizeSearchOptions,
  };
}
