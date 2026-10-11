/**
 * GatewayError — typed error class for all gateway errors.
 *
 * Rule R-18: Errors are thrown as typed GatewayError and handled by one global handler.
 */

import { type ErrorCode, ErrorCodeToStatus } from '@manifold/shared';

export class GatewayError extends Error {
  public readonly code: ErrorCode;
  public readonly status: number;
  public readonly retryable: boolean;
  public readonly param: string | null;
  public readonly retryAfter: number | null;

  constructor(opts: {
    code: ErrorCode;
    message: string;
    status?: number;
    retryable?: boolean;
    param?: string | null;
    retryAfter?: number | null;
  }) {
    super(opts.message);
    this.name = 'GatewayError';
    this.code = opts.code;
    this.status = opts.status ?? ErrorCodeToStatus[opts.code];
    this.retryable = opts.retryable ?? false;
    this.param = opts.param ?? null;
    this.retryAfter = opts.retryAfter ?? null;
  }

  toResponseBody(requestId: string) {
    return {
      error: {
        message: this.message,
        type: this.status >= 500 ? 'server_error' : 'invalid_request_error',
        code: this.code,
        param: this.param,
      },
      request_id: requestId,
    };
  }
}
