import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { parseMultipartStream, readStreamToBuffer } from "../src/parse/multipart.js";

describe("multipart parser", () => {
  it("parses multipart/parallel RETS object responses", async () => {
    const body = `--RETS_BOUNDARY\r\nContent-Type: image/jpeg\r\nContent-ID: 1\r\n\r\nFAKEJPEG\r\n--RETS_BOUNDARY--`;
    const stream = Readable.from([body]);
    const parts = [];
    for await (const part of parseMultipartStream(
      stream,
      'multipart/parallel; boundary="RETS_BOUNDARY"',
      { retsMethod: "getObject" },
    )) {
      parts.push({
        contentType: part.headerInfo.contentType,
        data: await readStreamToBuffer(part.stream),
      });
    }
    expect(parts).toHaveLength(1);
    expect(parts[0]?.data.toString()).toBe("FAKEJPEG");
  });

  it("parses multipart/form-data via busboy", async () => {
    const body =
      '--FORM\r\nContent-Disposition: form-data; name="file"; filename="photo.jpg"\r\nContent-Type: image/jpeg\r\n\r\nFORMDATA\r\n--FORM--';
    const stream = Readable.from([body]);
    const parts = [];
    for await (const part of parseMultipartStream(stream, "multipart/form-data; boundary=FORM", {
      retsMethod: "getObject",
    })) {
      parts.push(await readStreamToBuffer(part.stream));
    }
    expect(parts[0]?.toString()).toBe("FORMDATA");
  });
});
