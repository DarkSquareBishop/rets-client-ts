import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { computeUaAuth, deriveCredentialKey } from "../src/config.js";
import { getReplyTag, isSuccessReplyCode } from "../src/parse/replyCodes.js";
import { processHeaders } from "../src/parse/headers.js";
import { parseLoginSystemData, parseXmlToEvents } from "../src/parse/sax.js";
import { isTruncatedXmlError, RetsParseError } from "../src/errors.js";

const fixturesDir = join(import.meta.dirname, "fixtures");

describe("config", () => {
  it("derives credential key from username and loginUrl", () => {
    expect(
      deriveCredentialKey({
        username: "user",
        loginUrl: "https://example.com/login",
      }),
    ).toBe("user:https://example.com/login");
  });

  it("computes RETS-UA-Authorization digest (rets-client compatible)", () => {
    const header = computeUaAuth({
      userAgent: "test-agent",
      userAgentPassword: "secret",
      sessionId: "session-123",
      version: "RETS/1.8",
    });
    expect(header).toMatch(/^Digest [a-f0-9]{32}$/);
    // empty session on first login: a1::RETS/1.8
    const firstLogin = computeUaAuth({
      userAgent: "test-agent",
      userAgentPassword: "secret",
      version: "RETS/1.8",
    });
    expect(firstLogin).toBe(
      `Digest ${createHash("md5")
        .update(
          [
            createHash("md5").update("test-agent:secret").digest("hex"),
            "",
            "",
            "RETS/1.8",
          ].join(":"),
        )
        .digest("hex")}`,
    );
  });
});

describe("replyCodes", () => {
  it("maps known reply codes", () => {
    expect(getReplyTag("0")).toBe("OPERATION_SUCCESSFUL");
    expect(isSuccessReplyCode("20208")).toBe(true);
    expect(isSuccessReplyCode("20203")).toBe(false);
  });
});

describe("headers", () => {
  it("normalizes raw header arrays", () => {
    const info = processHeaders(["Content-Type", "text/xml", "RETS-Request-ID", "abc-123"]);
    expect(info.contentType).toBe("text/xml");
    expect(info.retsRequestId).toBe("abc-123");
  });
});

describe("sax parser", () => {
  it("parses compact-decoded search rows", () => {
    const xml = readFileSync(join(fixturesDir, "search-compact-decoded.xml"), "utf8");
    const events = parseXmlToEvents(xml, { retsMethod: "search" });
    const rows = events.filter((event) => event.type === "data");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      type: "data",
      payload: {
        ListingKey: "12345",
        ListPrice: "500000",
        Status: "Active",
      },
    });
  });

  it("parses login system data", () => {
    const xml = readFileSync(join(fixturesDir, "login.xml"), "utf8");
    const systemData = parseLoginSystemData(xml, { retsMethod: "login" });
    expect(systemData.Search).toBe("/search");
    expect(systemData.GetObject).toBe("/object");
  });

  it("detects truncated xml as parse error", () => {
    const xml = readFileSync(join(fixturesDir, "search-truncated.xml"), "utf8");
    const events = parseXmlToEvents(xml, { retsMethod: "search" });
    const errorEvent = events.find((event) => event.type === "error");
    expect(errorEvent?.payload).toBeInstanceOf(RetsParseError);
    expect(isTruncatedXmlError(errorEvent?.payload)).toBe(true);
  });

  it("parses metadata resource rows", () => {
    const xml = readFileSync(join(fixturesDir, "metadata-resource.xml"), "utf8");
    const events = parseXmlToEvents(
      xml,
      { retsMethod: "getMetadata" },
      {
        metadataTag: "METADATA-RESOURCE",
      },
    );
    expect(events.some((event) => event.type === "metadataStart")).toBe(true);
    expect(events.filter((event) => event.type === "data")).toHaveLength(2);
  });
});
