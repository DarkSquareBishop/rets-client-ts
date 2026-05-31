import type { HeaderInfo } from "../types.js";

function camelize(str: string): string {
  return str
    .replace(/([A-Z]{2,})/g, (match) => match[0].toUpperCase() + match.slice(1).toLowerCase())
    .replace(/(?:^\w|[A-Z]|\b\w|\s+)/g, (match, index) => {
      if (+match === 0) return "";
      return index === 0 ? match.toLowerCase() : match.toUpperCase();
    })
    .replace(/\W/g, "");
}

function setValue(obj: HeaderInfo, key: string, value: string): void {
  const existing = obj[key];
  if (existing === undefined) {
    obj[key] = value;
  } else if (typeof existing === "string") {
    obj[key] = [existing, value];
  } else if (Array.isArray(existing)) {
    existing.push(value);
  }
}

export function processHeaders(headers: string[] | HeaderInfo): HeaderInfo {
  if (!headers) {
    return {};
  }
  if (!Array.isArray(headers)) {
    return headers;
  }

  const headerInfo: HeaderInfo = {};

  for (let i = 0; i < headers.length; i += 2) {
    const field = headers[i];
    const value = headers[i + 1];
    if (!field || value === undefined) continue;

    const fieldLower = field.toLowerCase();

    if (fieldLower === "content-disposition") {
      const dispositions = value.split(/\s*;\s*/);
      for (let j = 0; j < dispositions.length; j++) {
        const disposition = dispositions[j]!;
        if (j === 0) {
          setValue(headerInfo, "dispositionType", disposition);
        } else {
          const split = disposition.indexOf("=");
          if (split > -1) {
            const paramName = disposition.slice(0, split);
            let start = split + 1;
            let end = disposition.length;
            if (disposition.charAt(start) === '"') start++;
            if (disposition.charAt(end - 1) === '"') end--;
            const paramValue = disposition.slice(start, end);
            setValue(headerInfo, camelize(paramName), paramValue);
          }
        }
      }
    } else if (fieldLower === "content-transfer-encoding") {
      setValue(headerInfo, "transferEncoding", value.toLowerCase());
    } else {
      setValue(headerInfo, camelize(field), value);
    }
  }

  if (headerInfo.objectData !== undefined) {
    const objectDataArray = Array.isArray(headerInfo.objectData)
      ? headerInfo.objectData
      : [headerInfo.objectData as unknown as string];
    const objectData: Record<string, string | string[]> = {};
    for (const od of objectDataArray) {
      const split = od.indexOf("=");
      if (split > -1) {
        setValue(objectData, camelize(od.slice(0, split)), od.slice(split + 1));
      }
    }
    headerInfo.objectData = objectData;
  }

  return headerInfo;
}

export function headersToArray(headers: Record<string, string | string[] | undefined>): string[] {
  const result: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      for (const v of value) result.push(key, v);
    } else {
      result.push(key, value);
    }
  }
  return result;
}
