import { KiroDriver, type KiroDriverOptions } from './kiro.js';

export interface AmazonQDriverOptions extends KiroDriverOptions {
  appName?: string;
}

/**
 * Driver for Amazon Q (amazon-q / aq) AWS SSO/OIDC Device Flow
 * per Template B of Oauth-Complete-Guide.md:
 * - Uses AWS SSO OIDC device code flow
 * - Isolated per-connection client registration to prevent cross-revocation
 * - Separate provider storage partition from Kiro
 */
export class AmazonQDriver extends KiroDriver {
  constructor(options?: AmazonQDriverOptions) {
    super({
      baseUrl: options?.baseUrl ?? process.env['AMAZON_Q_BASE_URL'] ?? 'https://api.q.us-east-1.amazonaws.com',
      region: options?.region ?? process.env['AMAZON_Q_REGION'] ?? 'us-east-1',
      clientId: options?.clientId ?? process.env['AMAZON_Q_CLIENT_ID'] ?? 'amazon-q-client',
      clientSecret: options?.clientSecret ?? process.env['AMAZON_Q_CLIENT_SECRET'],
      deviceUrl: options?.deviceUrl ?? process.env['AMAZON_Q_DEVICE_URL'],
      tokenUrl: options?.tokenUrl ?? process.env['AMAZON_Q_TOKEN_URL'],
    });
  }
}
