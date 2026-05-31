import { Readable } from "node:stream";
import type { RetsClient } from "./client.js";
import type { ObjectIds, ObjectOptions, ObjectPart, RetsContext } from "./types.js";
import { RetsParamError, RetsReplyError } from "./errors.js";
import { parseMultipartStream, readStreamToBuffer } from "./parse/multipart.js";
import { parseXmlToEvents } from "./parse/sax.js";

function insensitiveStartsWith(value: string | undefined, prefix: string): boolean {
  return value?.toLowerCase().startsWith(prefix.toLowerCase()) ?? false;
}

function annotateIds(ids: ObjectIds, suffix: string): string {
  if (typeof ids === "string") return `${ids}:${suffix}`;
  if (Array.isArray(ids)) return ids.map((id) => `${id}:${suffix}`).join(",");
  return Object.entries(ids)
    .map(([resourceId, objectIds]) => {
      const normalized = Array.isArray(objectIds) ? objectIds.join(":") : objectIds;
      return normalized ? `${resourceId}:${normalized}` : resourceId;
    })
    .join(",");
}

function normalizeObjectIds(ids: ObjectIds): string {
  if (typeof ids === "string") return ids;
  if (Array.isArray(ids)) return ids.join(",");
  return Object.entries(ids)
    .map(([resourceId, objectIds]) => {
      const normalized = Array.isArray(objectIds) ? objectIds.join(":") : objectIds;
      return normalized ? `${resourceId}:${normalized}` : resourceId;
    })
    .join(",");
}

function mergeObjectOptions(
  base: Record<string, string | number>,
  options: ObjectOptions = {},
): Record<string, string | number> {
  const merged: Record<string, string | number> = { ...base, Location: options.Location ?? 0 };
  if (options.ObjectData !== undefined) {
    merged.ObjectData = Array.isArray(options.ObjectData)
      ? options.ObjectData.join(",")
      : options.ObjectData;
  }
  return merged;
}

export function createObjectsApi(client: RetsClient) {
  async function processSingleObjectBody(
    context: RetsContext,
    headerInfo: ObjectPart["headerInfo"],
    body: Readable,
  ): Promise<ObjectPart> {
    if (headerInfo.location && context.queryOptions?.Location === 1) {
      return { headerInfo, location: headerInfo.location };
    }

    if (insensitiveStartsWith(headerInfo.contentType, "text/xml")) {
      let xml = "";
      for await (const chunk of body) {
        xml += chunk.toString();
      }
      const events = parseXmlToEvents(xml, context);
      const errorEvent = events.find((event) => event.type === "error");
      if (errorEvent) {
        return { headerInfo, error: errorEvent.payload };
      }
      const status = events.find((event) => event.type === "status");
      if (status && status.type === "status") {
        return {
          headerInfo,
          error: new RetsReplyError(context, status.payload.replyCode, status.payload.replyText),
        };
      }
      return { headerInfo, error: new Error("Unexpected XML object response") };
    }

    if (insensitiveStartsWith(headerInfo.contentType, "multipart")) {
      const parts: ObjectPart[] = [];
      for await (const part of parseMultipartStream(body, headerInfo.contentType!, context)) {
        const nested = await processSingleObjectBody(context, part.headerInfo, part.stream);
        parts.push(nested);
      }
      return parts[0] ?? { headerInfo, error: new Error("Empty multipart response") };
    }

    const data = await readStreamToBuffer(body);
    return { headerInfo, data };
  }

  async function fetchObjectParts(
    resourceType: string,
    objectType: string,
    ids: ObjectIds,
    options: ObjectOptions = {},
  ): Promise<ObjectPart[]> {
    const queryOptions = mergeObjectOptions(
      {
        Type: objectType,
        Resource: resourceType,
        ID: normalizeObjectIds(ids),
      },
      options,
    );
    const context: RetsContext = { retsMethod: "getObject", queryOptions };
    const parts: ObjectPart[] = [];

    const stream = await client.request(client.getUrl("GetObject"), context, queryOptions, {
      stream: true,
      accept: "*/*",
    });

    const headerInfo = context.headerInfo ?? {};

    if (insensitiveStartsWith(headerInfo.contentType, "multipart")) {
      for await (const part of parseMultipartStream(
        stream as unknown as Readable,
        headerInfo.contentType!,
        context,
      )) {
        parts.push(await processSingleObjectBody(context, part.headerInfo, part.stream));
      }
      return parts;
    }

    parts.push(await processSingleObjectBody(context, headerInfo, stream as unknown as Readable));
    return parts;
  }

  async function* getObjects(
    resourceType: string,
    objectType: string,
    ids: ObjectIds,
    options: ObjectOptions = {},
  ): AsyncGenerator<ObjectPart> {
    if (!resourceType) throw new RetsParamError("Resource type id is required");
    if (!objectType) throw new RetsParamError("Object type id is required");
    if (!ids) throw new RetsParamError("Ids are required");

    const parts = await client.withSession(() =>
      fetchObjectParts(resourceType, objectType, ids, options),
    );

    for (const part of parts) {
      yield part;
    }
  }

  async function* getAllObjects(
    resourceType: string,
    objectType: string,
    ids: string | string[],
    options: ObjectOptions = {},
  ): AsyncGenerator<ObjectPart> {
    yield* getObjects(resourceType, objectType, annotateIds(ids, "*"), options);
  }

  async function* getPreferredObjects(
    resourceType: string,
    objectType: string,
    ids: string | string[],
    options: ObjectOptions = {},
  ): AsyncGenerator<ObjectPart> {
    yield* getObjects(resourceType, objectType, annotateIds(ids, "0"), options);
  }

  return {
    getObjects,
    getAllObjects,
    getPreferredObjects,
  };
}
