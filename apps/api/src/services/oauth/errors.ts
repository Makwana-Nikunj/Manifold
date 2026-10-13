export type OAuthErrorCode =
  | 'oauth_disabled'
  | 'oauth_flow_limit'
  | 'oauth_state_invalid'
  | 'oauth_flow_expired'
  | 'oauth_denied'
  | 'oauth_provider_error'
  | 'oauth_account_mismatch'
  | 'oauth_duplicate_account';

export class OAuthError extends Error {
  public readonly code: OAuthErrorCode;
  public readonly statusCode: number;

  constructor(code: OAuthErrorCode, message: string, statusCode?: number) {
    super(message);
    this.name = 'OAuthError';
    this.code = code;

    if (statusCode) {
      this.statusCode = statusCode;
    } else {
      switch (code) {
        case 'oauth_disabled':
          this.statusCode = 404;
          break;
        case 'oauth_flow_limit':
          this.statusCode = 429;
          break;
        case 'oauth_state_invalid':
        case 'oauth_denied':
          this.statusCode = 400;
          break;
        case 'oauth_flow_expired':
          this.statusCode = 410;
          break;
        case 'oauth_provider_error':
          this.statusCode = 502;
          break;
        case 'oauth_account_mismatch':
        case 'oauth_duplicate_account':
          this.statusCode = 409;
          break;
        default:
          this.statusCode = 400;
      }
    }
  }
}
