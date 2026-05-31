import { readFileSync } from "node:fs";
import { join } from "node:path";
import nock from "nock";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createClient } from "../src/client.js";
import { providers } from "../src/providers/index.js";
import { resetCredentialLocksForTests } from "../src/session.js";

const baseUrl = "https://rets.example.com";
const loginPath = "/login";
const searchPath = "/search";
const metadataPath = "/metadata";
const objectPath = "/object";
const logoutPath = "/logout";

const fixturesDir = join(import.meta.dirname, "fixtures");

function loginXml() {
  return readFileSync(join(fixturesDir, "login.xml"), "utf8");
}

function searchXml() {
  return readFileSync(join(fixturesDir, "search-compact-decoded.xml"), "utf8");
}

function mediaSearchXml() {
  return readFileSync(join(fixturesDir, "search-media-img.xml"), "utf8");
}

function metadataXml() {
  return readFileSync(join(fixturesDir, "metadata-resource.xml"), "utf8");
}

function multipartBody() {
  return readFileSync(join(fixturesDir, "multipart-object.txt"), "utf8");
}

function mockLogin(scope = nock(baseUrl), times = 1) {
  return scope.get(loginPath).times(times).reply(200, loginXml(), {
    "Content-Type": "text/xml",
    "Set-Cookie": "RETS-Session-ID=test-session; Path=/",
  });
}

beforeEach(() => {
  nock.disableNetConnect();
});

afterEach(() => {
  nock.cleanAll();
  resetCredentialLocksForTests();
});

describe("integration", () => {
  it("logs in, fetches resources, and searches", async () => {
    mockLogin()
      .get(metadataPath)
      .query(true)
      .reply(200, metadataXml(), { "Content-Type": "text/xml" })
      .get(searchPath)
      .query(true)
      .reply(200, searchXml(), { "Content-Type": "text/xml" })
      .get(logoutPath)
      .reply(200, '<RETS ReplyCode="0" ReplyText="Success"></RETS>', {
        "Content-Type": "text/xml",
      });

    const client = await createClient({
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
    });

    await client.login();
    const resources = await client.metadata.getResources();
    expect(resources.results[0]?.metadata).toHaveLength(2);

    const search = await client.search("Property", "Listing", "(ListingKey=12345+)");
    expect(search.rows).toHaveLength(2);
    expect(search.rows[0]?.ListingKey).toBe("12345");

    await client.logout();
    expect(client.isLoggedIn).toBe(false);
  });

  it("handles digest auth challenges", async () => {
    nock(baseUrl)
      .get(loginPath)
      .reply(401, "", {
        "WWW-Authenticate": 'Digest realm="RETS", nonce="abc123", qop="auth", algorithm=MD5',
      })
      .get(loginPath)
      .matchHeader("authorization", /Digest username="user"/)
      .reply(200, loginXml(), { "Content-Type": "text/xml" });

    const client = await createClient({
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
    });

    await client.login();
    expect(client.isLoggedIn).toBe(true);
  });

  it("serializes per-request sessions per credential key", async () => {
    const order: string[] = [];

    mockLogin(undefined, 2)
      .get(searchPath)
      .query(true)
      .times(2)
      .reply(function () {
        order.push(`search-${order.length}`);
        return [200, searchXml(), { "Content-Type": "text/xml" }];
      })
      .get(logoutPath)
      .times(2)
      .reply(200, '<RETS ReplyCode="0" ReplyText="Success"></RETS>', {
        "Content-Type": "text/xml",
      });

    const client = await createClient({
      ...providers.gsmls,
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
      userAgent: "agent",
      userAgentPassword: "secret",
    });

    await Promise.all([
      client.search("Property", "RES", "(LSTNGSYSID=1+)"),
      client.search("Property", "RES", "(LSTNGSYSID=2+)"),
    ]);

    expect(order).toEqual(["search-0", "search-1"]);
  });

  it("retries truncated xml responses when configured", async () => {
    const truncated = readFileSync(join(fixturesDir, "search-truncated.xml"), "utf8");

    mockLogin()
      .get(searchPath)
      .query(true)
      .reply(200, truncated, { "Content-Type": "text/xml" })
      .get(searchPath)
      .query(true)
      .reply(200, searchXml(), { "Content-Type": "text/xml" });

    const client = await createClient({
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
      truncatedXmlRetry: { attempts: 2, backoffMs: 1 },
    });

    await client.login();
    const result = await client.search("Property", "Listing", "(ListingKey=12345+)");
    expect(result.rows).toHaveLength(2);
  });

  it("downloads multipart object data", async () => {
    mockLogin().get(objectPath).query(true).reply(200, multipartBody(), {
      "Content-Type": 'multipart/parallel; boundary="RETS_BOUNDARY"',
    });

    const client = await createClient({
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
    });

    await client.login();
    const parts = [];
    for await (const part of client.getAllObjects("Property", "LargePhoto", "12345")) {
      parts.push(part);
    }

    expect(parts.length).toBeGreaterThan(0);
    expect(parts.some((part) => part.data?.toString().includes("FAKEJPEG"))).toBe(true);
  });

  it("supports CDN photo search rows", async () => {
    mockLogin()
      .get(searchPath)
      .query(true)
      .reply(200, mediaSearchXml(), { "Content-Type": "text/xml" });

    const client = await createClient({
      loginUrl: `${baseUrl}${loginPath}`,
      username: "user",
      password: "pass",
    });

    await client.login();
    const result = await client.search("Media", "IMG", "(LSTNGSYSID=5416647)", {
      limit: 30,
    });

    expect(result.rows[0]?.IMAGEURL).toBe("/listings/5416647/1.jpg");
    expect(result.rows[1]?.IMAGESEQ).toBe("2");
  });
});
