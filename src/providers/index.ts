import type { ProviderProfile } from "../types.js";

export const gsmls: ProviderProfile = {
  version: "RETS/1.8",
  method: "GET",
  sessionMode: "per-request",
  truncatedXmlRetry: {
    attempts: 6,
    backoffMs: 500,
  },
};

export const bmls: ProviderProfile = {
  version: "RETS/1.7.2",
  method: "GET",
  sessionMode: "persistent",
  truncatedXmlRetry: {
    attempts: 6,
    backoffMs: 500,
  },
};

export const providers = {
  gsmls,
  bmls,
};
