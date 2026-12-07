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

// Private bridge → native MCP client initialize failure. Carries no remote content.
export const RemoteMcpAuthenticationFailureSchema = z.strictObject({
  t: z.literal('happier-mcp-remote-authentication-required-v1'),
  code: z.literal('mcp_sign_in_required'),
});
export class RemoteMcpAuthenticationRequiredError extends Error {
  readonly data = RemoteMcpAuthenticationFailureSchema.parse({
    t: 'happier-mcp-remote-authentication-required-v1', code: 'mcp_sign_in_required',
  });
  constructor() { super('mcp_sign_in_required'); }
}
