/** Error codes of the v1 API, plus `network_error` / `invalid_response` raised by the client itself. */
export type SpecpackErrorCode =
  | "invalid_request"
  | "unauthorized"
  | "quota_exceeded"
  | "not_found"
  | "rate_limited"
  | "server_error"
  | "ai_unavailable"
  | "network_error"
  | "invalid_response";

export class SpecpackError extends Error {
  override readonly name = "SpecpackError";
  readonly code: SpecpackErrorCode | string;
  /** HTTP status, 0 when the request never got an answer. */
  readonly status: number;
  /** Set on `quota_exceeded`: where to buy more. */
  readonly upgradeUrl: string | undefined;

  constructor(message: string, options: { code: SpecpackErrorCode | string; status: number; upgradeUrl?: string | undefined; cause?: unknown }) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.code = options.code;
    this.status = options.status;
    this.upgradeUrl = options.upgradeUrl;
  }
}
