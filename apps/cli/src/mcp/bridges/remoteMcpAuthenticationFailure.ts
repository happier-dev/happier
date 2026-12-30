import {
  ConnectedAccountRequestAuthErrorCodeV1Schema,
  getConnectedAccountRequestAuthErrorHttpStatusV1,
  type ConnectedAccountRequestAuthErrorCodeV1,
} from '@happier-dev/protocol/connect/connected-account-request-auth';
import { z } from 'zod/mini';

// Request Auth creates its transport error in a generated module. Recognize
// its closed code and status without carrying arbitrary transport text.
export function isRemoteMcpRequestAuthFailure(error: unknown): error is Error & Readonly<{ code: ConnectedAccountRequestAuthErrorCodeV1 }> {
  if (!(error instanceof Error) || error.name !== 'ConnectedAccountRequestAuthTransportError' || !('code' in error)) return false;
  const parsed = ConnectedAccountRequestAuthErrorCodeV1Schema.safeParse(error.code);
  return parsed.success && error.message === parsed.data
    && 'status' in error && error.status === getConnectedAccountRequestAuthErrorHttpStatusV1(parsed.data);
}

// Private MCP bridge failure. Carries no remote content.
const remoteMcpSignInCodes = z.enum(['mcp_sign_in_required', 'request_auth_not_active']);
export const RemoteMcpAuthenticationFailureSchema = z.strictObject({
  t: z.literal('happier-mcp-remote-authentication-required-v1'),
  code: remoteMcpSignInCodes,
});
export class RemoteMcpAuthenticationRequiredError extends Error {
  readonly data: z.infer<typeof RemoteMcpAuthenticationFailureSchema>;

  constructor(code: z.infer<typeof remoteMcpSignInCodes> = 'mcp_sign_in_required') {
    super(code);
    this.data = { t: 'happier-mcp-remote-authentication-required-v1', code };
  }
}
