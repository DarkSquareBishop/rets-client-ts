export const REPLY_TAG_MAP: Record<string, string> = {
  "0": "OPERATION_SUCCESSFUL",
  "20201": "NO_RECORDS_FOUND",
  "20202": "MAX_ROWS_EXCEEDED",
  "20203": "INVALID_QUERY_SYNTAX",
  "20204": "INVALID_QUERY_TYPE",
  "20205": "INVALID_SELECT",
  "20206": "INVALID_SEARCH_TYPE",
  "20207": "INVALID_CLASS",
  "20208": "COMPACT_DECODED_FORMAT",
  "20209": "INVALID_DMQL_VERSION",
  "20210": "INVALID_FORMAT",
  "20037": "INVALID_LOGIN",
};

export function getReplyTag(replyCode: string): string {
  return REPLY_TAG_MAP[replyCode] ?? "unknown reply code";
}

export function isSuccessReplyCode(replyCode: string): boolean {
  return replyCode === "0" || replyCode === "20208";
}
