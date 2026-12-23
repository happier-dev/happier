import { safeBashSingleQuote } from '@happier-dev/cli-common/ssh/shellQuote';

import { classifyAccessEndpointReachability } from '@/sync/domains/accessEndpoints/classify';
import { isLocalishServerUrl } from '@/sync/domains/server/url/serverUrlClassification';

/**
 * Who can reach a Home's address, as far as the address itself says. `tailscale` is not a refusal: Funnel can make it
 * public, and only the host knows.
 */
export type AssistantReach = 'public' | 'tailscale' | 'insecure' | 'network';

export function resolveAssistantReach(address: string): AssistantReach {
    if (isLocalishServerUrl(address)) return 'network';
    if (!address.startsWith('https:')) return 'insecure';
    return classifyAccessEndpointReachability(address) === 'public' ? 'public' : 'tailscale';
}

/** Whether an assistant that calls from its maker's servers certainly can't use this address. */
export function isOutOfReachForHostedAssistants(reach: AssistantReach): boolean {
    return reach === 'network' || reach === 'insecure';
}

/**
 * The assistants the Connect page explains, in its order. `hosted` ones call from their maker's servers. Names are
 * product names, never translated. A recipe says how to connect, never that something is connected.
 *
 * The recipes use the assistant’s native OAuth when available, with token setup for compatible clients.
 */
export const ASSISTANT_RECIPES = [
    { id: 'claude', name: 'Claude', hosted: true },
    { id: 'chatgpt', name: 'ChatGPT', hosted: true },
    { id: 'grokBot', name: 'Grok Bot', hosted: true },
    { id: 'cursor', name: 'Cursor', hosted: false },
    { id: 'codex', name: 'Codex CLI', hosted: false },
    { id: 'claudeCode', name: 'Claude Code', hosted: false },
    { id: 'other', name: null, hosted: false },
] as const;

export type AssistantRecipe = (typeof ASSISTANT_RECIPES)[number];

export const CHATGPT_CONNECT_URL = 'https://chatgpt.com/plugins';

/** The environment variable the published recipes keep the token in, so a command never carries the secret. */
export const ASSISTANT_TOKEN_ENV = 'HAPPIER_MCP_TOKEN';

/** Claude's documented link to its "Add custom connector" form, filled in. The person still confirms there. */
export function claudeConnectUrl(address: string): string {
    const query = new URLSearchParams({ modal: 'add-custom-connector', connectorName: 'Happier', connectorUrl: address });
    return `https://claude.ai/customize/connectors?${query.toString()}`;
}

/**
 * The address as one command argument. Windows' Command Prompt keeps single quotes as part of the address, so an address
 * no shell reads specially goes in bare.
 */
function commandAddress(address: string): string {
    return /^[A-Za-z0-9:/._-]+$/.test(address) ? address : safeBashSingleQuote(address);
}

/** Commands for a terminal assistant that can register and sign in through Home. */
export function assistantNativeSetup(id: 'codex' | 'claudeCode', address: string): Readonly<{ add: string; login: string }> {
    const endpoint = commandAddress(address);
    return id === 'codex'
        ? { add: `codex mcp add happier --url ${endpoint}`, login: 'codex mcp login happier' }
        : { add: `claude mcp add --transport http happier ${endpoint}`, login: 'claude mcp login happier' };
}

/** Cursor discovers OAuth from the remote server URL. */
export function cursorOAuthSetup(address: string): string {
    return JSON.stringify({ mcpServers: { happier: { url: address } } }, null, 2);
}

/** What the person pastes where the assistant runs. Each assistant reads the token from the environment itself. */
export function assistantTokenSetup(id: 'cursor' | 'codex' | 'claudeCode', address: string): Readonly<{ code: string; language: string }> {
    switch (id) {
        case 'codex':
            return { language: 'bash', code: `codex mcp add happier --url ${commandAddress(address)} --bearer-token-env-var ${ASSISTANT_TOKEN_ENV}` };
        case 'claudeCode':
            // Single quotes: Claude Code stores the reference and reads the variable when it connects.
            return { language: 'bash', code: `claude mcp add --transport http happier ${commandAddress(address)} --header 'Authorization: Bearer \${${ASSISTANT_TOKEN_ENV}}'` };
        case 'cursor':
            return { language: 'json', code: JSON.stringify({ mcpServers: { happier: {
                url: address, headers: { Authorization: `Bearer \${env:${ASSISTANT_TOKEN_ENV}}` },
            } } }, null, 2) };
    }
}
