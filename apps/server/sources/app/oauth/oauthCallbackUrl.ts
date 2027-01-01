import {
  HOME_OAUTH_CALLBACK_ROUTE_V1, resolveHomeOAuthCallbackUrlV1,
} from '@happier-dev/protocol/connect/oauthAuthorizationResponse';

export const OAUTH_CALLBACK_ROUTE = HOME_OAUTH_CALLBACK_ROUTE_V1;

/**
 * The address `OAUTH_CALLBACK_ROUTE` answers at for one provider: what an administrator registers at
 * the provider, and what the flow presents as `redirect_uri`. Derived from the Home's public server
 * URL, never stored.
 */
export function oauthCallbackUrl(
  publicServerUrl: string,
  providerId: string,
): string {
  return resolveHomeOAuthCallbackUrlV1(publicServerUrl, providerId);
}
