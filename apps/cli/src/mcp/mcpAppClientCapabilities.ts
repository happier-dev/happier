import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { MCP_APP_RESOURCE_EXTENSION_ID, MCP_APP_RESOURCE_MIME_TYPE } from '@happier-dev/protocol/mcp/apps/mcpAppSessionV1';

const extensions = { [MCP_APP_RESOURCE_EXTENSION_ID]: { mimeTypes: [MCP_APP_RESOURCE_MIME_TYPE] } };

// The installed SDK sends the provided capabilities in initialize. Its type predates MCP Apps extensions.
export const MCP_APP_CLIENT_CAPABILITIES: ClientCapabilities & Readonly<{ extensions: typeof extensions }> = { extensions };
