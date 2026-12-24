import { MCP_PROTOCOL_VERSION_2026_07_28 } from '@happier-dev/protocol/mcp/protocol2026V1';

import type { Transport } from '@/mcp/sdk/client';
import type { OutboundMcpListen } from './outboundMcpTransport';

/** Read the listen port owned by this negotiated outbound transport. */
export function getOutboundMcpListen(transport: Transport | undefined): OutboundMcpListen | undefined {
  return transport && 'protocolVersion' in transport && transport.protocolVersion === MCP_PROTOCOL_VERSION_2026_07_28
    && 'listen' in transport && typeof transport.listen === 'function'
    ? transport.listen as OutboundMcpListen : undefined;
}
