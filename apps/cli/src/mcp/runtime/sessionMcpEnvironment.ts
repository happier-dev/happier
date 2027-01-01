import type { AGENT_SESSION_MCP_CONTEXT_FILE_ENV } from '@happier-dev/plugin-sdk/agents/runtime';

/** Use the same name as the SDK without loading it on CLI startup or during test setup. */
export const SESSION_MCP_CONTEXT_FILE_ENV: typeof AGENT_SESSION_MCP_CONTEXT_FILE_ENV = 'HAPPIER_SESSION_MCP_CONTEXT_FILE';
/** The relay's registration bearer, carried in its MCP client config env, never the Agent env. */
export const SESSION_MCP_BEARER_ENV = 'HAPPIER_SESSION_MCP_BEARER';
/** Routing identity only: the target holder still admits the relay by its Agent-tree proof. */
export const SESSION_MCP_REGISTRATION_ENV = 'HAPPIER_SESSION_MCP_REGISTRATION_ID';
