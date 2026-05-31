import type { RetsClient } from "./client.js";
import type { MetadataResult, RetsContext, SystemMetadata } from "./types.js";
import { RetsParamError } from "./errors.js";
import { parseSimpleMetadataXml, parseXmlToEvents } from "./parse/sax.js";

export function createMetadataApi(client: RetsClient) {
  async function getMetadata(type: string, id: string, format = "COMPACT") {
    if (!type) throw new RetsParamError("Metadata type is required");
    if (!id) throw new RetsParamError("Metadata id is required");

    const queryOptions = { Type: type, ID: id, Format: format };
    const context: RetsContext = { retsMethod: "getMetadata", queryOptions };
    const response = await client.withSession(async () =>
      client.request(client.getUrl("GetMetadata"), context, queryOptions),
    );
    return {
      text: String(response.body),
      headerInfo: context.headerInfo,
    };
  }

  async function getParsedMetadata(
    type: string,
    id: string,
    classType?: string,
    format = "COMPACT",
  ): Promise<MetadataResult> {
    const metadataId = classType ? `${id}:${classType}` : id;
    const queryOptions = { Type: type, ID: metadataId, Format: format };
    const context: RetsContext = { retsMethod: "getMetadata", queryOptions };
    const stream = await client.withSession(() =>
      client.request(client.getUrl("GetMetadata"), context, queryOptions, { stream: true }),
    );

    let xml = "";
    for await (const chunk of stream) {
      xml += chunk.toString();
    }

    const result: MetadataResult = {
      type,
      results: [],
      replyCode: "0",
      replyTag: "OPERATION_SUCCESSFUL",
      replyText: "",
      entriesReceived: 0,
    };

    let currentMetadataRows: Record<string, string>[] = [];
    let currentMetadataAttrs: Record<string, string> = {};

    for (const event of parseXmlToEvents(xml, context, { metadataTag: type })) {
      switch (event.type) {
        case "status":
          result.replyCode = event.payload.replyCode;
          result.replyTag = event.payload.replyTag;
          result.replyText = event.payload.replyText;
          break;
        case "metadataStart":
          currentMetadataAttrs = event.payload;
          currentMetadataRows = [];
          break;
        case "data":
          if (typeof event.payload === "object") {
            currentMetadataRows.push(event.payload);
          }
          break;
        case "metadataEnd":
          result.results.push({
            info: { ...currentMetadataAttrs, rowsReceived: String(event.payload) },
            metadata: currentMetadataRows,
          });
          result.entriesReceived = (result.entriesReceived ?? 0) + 1;
          break;
        case "headerInfo":
          result.headerInfo = event.payload;
          break;
        case "error":
          throw event.payload;
      }
    }

    return result;
  }

  async function getSystem(): Promise<SystemMetadata> {
    const raw = await getMetadata("METADATA-SYSTEM", "0");
    const context: RetsContext = { retsMethod: "getMetadata" };
    const result: SystemMetadata = {
      systemId: "",
      systemDescription: "",
    };
    let comment = "";
    const comments: string[] = [];

    parseSimpleMetadataXml(raw.text, context, {
      onStartElement: (name, attrs) => {
        if (name === "METADATA-SYSTEM") {
          result.metadataVersion = attrs.Version;
          result.metadataDate = attrs.Date;
        }
        if (name === "SYSTEM") {
          result.systemId = attrs.SystemID ?? "";
          result.systemDescription = attrs.SystemDescription ?? "";
          result.timeZoneOffset = attrs.TimeZoneOffset;
        }
        if (name === "COMMENTS") {
          comment = "";
        }
      },
      onText: (text, elementName) => {
        if (elementName === "COMMENTS") comment += text;
      },
      onEndElement: (name) => {
        if (name === "COMMENTS") {
          const trimmed = comment.trim();
          if (trimmed.length > 0) comments.push(trimmed);
        }
      },
    });

    if (comments.length > 0) result.comments = comments;
    result.headerInfo = raw.headerInfo;
    return result;
  }

  return {
    getMetadata,
    getSystem,
    getResources: () => getParsedMetadata("METADATA-RESOURCE", "0"),
    getForeignKeys: (id: string) => getParsedMetadata("METADATA-FOREIGNKEYS", id),
    getClass: (id: string, classType?: string) =>
      getParsedMetadata("METADATA-CLASS", id, classType),
    getTable: (id: string, classType?: string) =>
      getParsedMetadata("METADATA-TABLE", id, classType),
    getLookups: (id: string, classType?: string) =>
      getParsedMetadata("METADATA-LOOKUP", id, classType),
    getLookupTypes: (id: string, classType?: string) =>
      getParsedMetadata("METADATA-LOOKUP_TYPE", id, classType),
    getObjectMetadata: (id: string, classType?: string) =>
      getParsedMetadata("METADATA-OBJECT", id, classType),
    getAllForeignKeys: () => getParsedMetadata("METADATA-FOREIGNKEYS", "0"),
    getAllClass: () => getParsedMetadata("METADATA-CLASS", "0"),
    getAllTable: () => getParsedMetadata("METADATA-TABLE", "0"),
    getAllLookups: () => getParsedMetadata("METADATA-LOOKUP", "0"),
    getAllLookupTypes: () => getParsedMetadata("METADATA-LOOKUP_TYPE", "0"),
  };
}
