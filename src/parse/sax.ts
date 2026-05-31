import { SaxesParser } from "saxes";
import type { HeaderInfo, RetsContext, RetsStatus, SaxEvent } from "../types.js";
import { RetsParseError, RetsReplyError } from "../errors.js";
import { isSuccessReplyCode, getReplyTag } from "./replyCodes.js";

function hexToChar(hex: string): string {
  return String.fromCharCode(parseInt(hex, 16));
}

export interface ParseStreamOptions {
  metadataTag?: string;
  rawData?: boolean;
}

export function parseXmlToEvents(
  xml: string,
  context: RetsContext,
  options: ParseStreamOptions = {},
): SaxEvent[] {
  const events: SaxEvent[] = [];
  let delimiter = "\t";
  let columns: string[] | null = null;
  let columnText = "";
  let dataText = "";
  let currElementName: string | null = null;
  let rowsReceived = 0;
  let entriesReceived = 0;
  let maxRowsExceeded = false;
  let finished = false;
  let currentMetadata: Record<string, string> | null = null;

  const finish = (payload: SaxEvent["payload"]) => {
    if (finished) return;
    finished = true;
    events.push({ type: "done", payload: payload as never });
  };

  const fail = (error: Error) => {
    if (finished) return;
    finished = true;
    events.push({ type: "error", payload: error });
  };

  const processStatus = (attrs: Record<string, string>) => {
    const status: RetsStatus = {
      replyCode: attrs.ReplyCode ?? "",
      replyTag: getReplyTag(attrs.ReplyCode ?? ""),
      replyText: attrs.ReplyText ?? "",
    };
    events.push({ type: "status", payload: status });
    if (!isSuccessReplyCode(status.replyCode)) {
      fail(new RetsReplyError(context, status.replyCode, status.replyText));
      return false;
    }
    return true;
  };

  const parser = new SaxesParser({ xmlns: false });

  parser.on("opentag", (node) => {
    currElementName = node.name;
    const attrs = node.attributes as Record<string, string>;

    if (node.name === "RETS" && events.length === 0) {
      processStatus(attrs);
      return;
    }

    switch (node.name) {
      case "DATA":
        dataText = "";
        break;
      case "COLUMNS":
        columnText = "";
        break;
      case "DELIMITER":
        delimiter = hexToChar(attrs.value ?? "09");
        events.push({ type: "delimiter", payload: delimiter });
        break;
      case "COUNT":
        events.push({ type: "count", payload: parseInt(attrs.Records ?? "0", 10) });
        break;
      case "MAXROWS":
        maxRowsExceeded = true;
        break;
      case "RETS-STATUS":
        processStatus(attrs);
        break;
      default:
        if (options.metadataTag && node.name === options.metadataTag) {
          currentMetadata = attrs;
          rowsReceived = 0;
          events.push({ type: "metadataStart", payload: attrs });
        }
        break;
    }
  });

  parser.on("text", (text) => {
    if (currElementName === "DATA") dataText += text;
    if (currElementName === "COLUMNS") columnText += text;
  });

  parser.on("closetag", (tag) => {
    const name = tag.name;
    currElementName = null;

    switch (name) {
      case "DATA":
        if (options.rawData) {
          events.push({ type: "data", payload: dataText });
        } else {
          if (!columns) {
            fail(new RetsParseError(context, "Failed to parse columns"));
            return;
          }
          const data = dataText.split(delimiter);
          const model: Record<string, string> = {};
          for (let i = 1; i < columns.length - 1; i++) {
            model[columns[i]!] = data[i] ?? "";
          }
          events.push({ type: "data", payload: model });
        }
        rowsReceived++;
        break;
      case "COLUMNS":
        columns = columnText.split(delimiter);
        events.push({ type: "columns", payload: columns });
        break;
      case "RETS":
        finish({
          rowsReceived,
          maxRowsExceeded,
          ...(options.metadataTag ? { entriesReceived } : {}),
        });
        break;
      default:
        if (options.metadataTag && name === options.metadataTag && currentMetadata) {
          entriesReceived++;
          events.push({ type: "metadataEnd", payload: rowsReceived });
          currentMetadata = null;
        }
        break;
    }
  });

  parser.on("error", (error) => {
    fail(new RetsParseError(context, `XML parsing error: ${error.message}`, error));
  });

  parser.write(xml);
  parser.close();

  if (!finished) {
    fail(new RetsParseError(context, "Unexpected end of xml stream"));
  }

  return events;
}

export async function* iterateSaxEvents(
  body: AsyncIterable<Uint8Array | string> | string,
  context: RetsContext,
  headerInfo?: HeaderInfo,
  options: ParseStreamOptions = {},
): AsyncGenerator<SaxEvent> {
  if (headerInfo) {
    yield { type: "headerInfo", payload: headerInfo };
  }

  let xml = "";
  if (typeof body === "string") {
    xml = body;
  } else {
    for await (const chunk of body) {
      xml += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    }
  }

  for (const event of parseXmlToEvents(xml, context, options)) {
    yield event;
    if (event.type === "error") {
      throw event.payload;
    }
  }
}

export function parseLoginSystemData(xml: string, context: RetsContext): Record<string, string> {
  const events = parseXmlToEvents(xml, context);
  const errorEvent = events.find((event) => event.type === "error");
  if (errorEvent) {
    throw errorEvent.payload;
  }

  const match = xml.match(/<RETS-RESPONSE>([\s\S]*?)<\/RETS-RESPONSE>/i);
  if (!match) {
    throw new RetsParseError(context, "Failed to parse login response");
  }

  const systemData: Record<string, string> = {};
  for (const line of match[1]!.split(/\r?\n/)) {
    const split = line.split("=");
    if (split.length > 1) {
      systemData[split[0]!.trim()] = split.slice(1).join("=").trim();
    }
  }

  if (Object.keys(systemData).length === 0) {
    throw new RetsParseError(context, "Failed to parse login system data");
  }

  return systemData;
}

export function parseSimpleMetadataXml(
  xml: string,
  context: RetsContext,
  handlers: {
    onStartElement?: (name: string, attrs: Record<string, string>) => void;
    onText?: (text: string, elementName: string | null) => void;
    onEndElement?: (name: string) => void;
  },
): void {
  let currElementName: string | null = null;
  let finished = false;

  const parser = new SaxesParser({ xmlns: false });

  parser.on("opentag", (node) => {
    currElementName = node.name;
    const attrs = node.attributes as Record<string, string>;
    if (node.name === "RETS") {
      const replyCode = attrs.ReplyCode ?? "";
      if (!isSuccessReplyCode(replyCode)) {
        finished = true;
        throw new RetsReplyError(context, replyCode, attrs.ReplyText ?? "");
      }
    }
    handlers.onStartElement?.(node.name, attrs);
  });

  parser.on("text", (text) => {
    handlers.onText?.(text, currElementName);
  });

  parser.on("closetag", (tag) => {
    handlers.onEndElement?.(tag.name);
    currElementName = null;
  });

  parser.on("error", (error) => {
    throw new RetsParseError(context, `XML parsing error: ${error.message}`, error);
  });

  parser.write(xml);
  parser.close();

  if (!finished && !xml.includes("</RETS>")) {
    throw new RetsParseError(context, "Unexpected end of xml stream");
  }
}
