import type { HeaderInfo, RetsContext } from "./types.js";
import { getReplyTag } from "./parse/replyCodes.js";

export class RetsError extends Error {
  readonly retsMethod?: string;
  readonly requestId?: string;
  readonly queryOptions?: Record<string, string | number>;
  readonly headerInfo?: HeaderInfo;

  constructor(message: string, options?: { cause?: unknown; context?: RetsContext }) {
    super(message, { cause: options?.cause });
    this.name = "RetsError";
    if (options?.context) {
      this.retsMethod = options.context.retsMethod;
      this.requestId = options.context.requestId;
      this.queryOptions = options.context.queryOptions;
      this.headerInfo = options.context.headerInfo;
    }
  }
}

export class RetsServerError extends RetsError {
  readonly httpStatus: number;
  readonly httpStatusMessage: string;

  constructor(
    context: RetsContext,
    httpStatus: number,
    httpStatusMessage: string,
    cause?: unknown,
  ) {
    super(
      `RETS Server error while attempting ${context.retsMethod} - HTTP Status ${httpStatus} returned (${httpStatusMessage})`,
      { cause, context },
    );
    this.name = "RetsServerError";
    this.httpStatus = httpStatus;
    this.httpStatusMessage = httpStatusMessage;
  }
}

export class RetsReplyError extends RetsError {
  readonly replyCode: string;
  readonly replyTag: string;
  readonly replyText: string;

  constructor(context: RetsContext, replyCode: string, replyText: string, cause?: unknown) {
    const replyTag = getReplyTag(replyCode);
    super(
      `RETS Server reply while attempting ${context.retsMethod} - ReplyCode ${replyCode} (${replyTag}); ReplyText: ${replyText}`,
      { cause, context },
    );
    this.name = "RetsReplyError";
    this.replyCode = replyCode;
    this.replyTag = replyTag;
    this.replyText = replyText;
  }
}

export class RetsParseError extends RetsError {
  constructor(context: RetsContext, message: string, cause?: unknown) {
    super(`Error while processing RETS response for ${context.retsMethod} - ${message}`, {
      cause,
      context,
    });
    this.name = "RetsParseError";
  }
}

export class RetsParamError extends RetsError {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "RetsParamError";
  }
}

export class RetsPermissionError extends RetsError {
  readonly missingPermissions: string[];

  constructor(missingPermissions: string[] = []) {
    let message = "Login was successful, but this account does not have the proper permissions.";
    if (missingPermissions.length > 0) {
      message += ` Missing the following permissions: ${missingPermissions.join(", ")}`;
    }
    super(message);
    this.name = "RetsPermissionError";
    this.missingPermissions = missingPermissions;
  }
}

export function ensureRetsError(context: RetsContext, error: unknown): RetsError {
  if (error instanceof RetsError) {
    return error;
  }
  const message = error instanceof Error ? error.message : String(error);
  return new RetsParseError(context, message, error);
}

export function isTruncatedXmlError(error: unknown): boolean {
  if (!(error instanceof RetsParseError)) {
    return false;
  }
  const message = error.message.toLowerCase();
  return (
    message.includes("unexpected end of xml stream") ||
    message.includes("unclosed root tag") ||
    message.includes("unexpected end") ||
    message.includes("xml parsing error")
  );
}
