import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { extractWWWAuthenticateParams } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { ClientCapabilities } from '@modelcontextprotocol/sdk/types.js';
import { createConnectedAccountRequestAuthClient } from '@happier-dev/plugin-sdk/connected-accounts/request-auth';
import { canonicalMcpOAuthResourceUrlV1 } from '@happier-dev/protocol/mcp/oauth/mcpOAuthResourceV1';
import { z } from 'zod/mini';

import { withMcpTimeout } from '@/mcp/runtime/withMcpTimeout';
import { MCP_REQUEST_AUTH_PURPOSE } from '@/mcp/runtime/mcpRequestAuth';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import { readCredentialRedactionValues } from '@/plugins/runtime/invocation/services/credentialRedactionValues';
import { isRemoteMcpRequestAuthFailure, RemoteMcpAuthenticationRequiredError } from './remoteMcpAuthenticationFailure';

const MCP_BRIDGE_STARTUP_STEP_TIMEOUT_MS = 60_000;

const MCP_PROTOCOL_WIRE_KEYS: ReadonlySet<string> = new Set([
  'jsonrpc', 'id', 'method', 'params', 'result', 'error', 'code', 'message', 'data',
  'protocolVersion', 'capabilities', 'serverInfo', 'instructions',
  'tools', 'nextCursor', 'name', 'title', 'description', 'inputSchema', 'outputSchema',
  'annotations', 'readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint',
  'content', 'type', 'text', 'mimeType', 'uri', 'resource', 'structuredContent', 'isError',
  'progressToken', 'progress', 'total', '_meta',
  'resources', 'subscriptions', 'events', 'cursor', 'truncated', 'hasMore', 'eventId', 'timestamp',
  'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
]);

const MCP_UNTRUSTED_DICTIONARY_KEYS: ReadonlySet<string> = new Set([
  '_meta', 'structuredContent', 'data', 'properties',
]);

const MCP_PRESERVED_STRING_VALUE_KEYS: ReadonlySet<string> = new Set([
  'jsonrpc', 'id', 'method', 'protocolVersion', 'progressToken',
]);

const MCP_CONTENT_ITEM_TYPE_LITERALS: ReadonlySet<string> = new Set([
  'text', 'image', 'audio', 'resource', 'resource_link', 'object', 'string', 'number', 'integer', 'boolean', 'array', 'null',
]);

// Preserve only MCP wire-owned structural keys, literals and correlation facts.
// Arbitrary dictionary keys (especially inside _meta / structuredContent / data)
// and untrusted string payloads use the same credential lease as stderr; redacting
// the serialized JSON string would corrupt syntax when a secret is "content".
function projectRedactedBridgeOutput(
  outputRedaction: ReturnType<typeof createProviderRedactionLease>,
  value: unknown,
  inUntrustedDictionary = false,
): unknown {
  if (typeof value === 'string') return outputRedaction.redact(value);
  if (Array.isArray(value)) {
    return value.map(item => projectRedactedBridgeOutput(outputRedaction, item, inUntrustedDictionary));
  }
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    const safeKey = !inUntrustedDictionary && MCP_PROTOCOL_WIRE_KEYS.has(key)
      ? key
      : outputRedaction.redact(key);
    if (!inUntrustedDictionary && typeof entry === 'string') {
      if (MCP_PRESERVED_STRING_VALUE_KEYS.has(key)) {
        return [safeKey, entry];
      }
      if (key === 'type' && MCP_CONTENT_ITEM_TYPE_LITERALS.has(entry)) {
        return [safeKey, entry];
      }
    }
    const childUntrusted = inUntrustedDictionary || MCP_UNTRUSTED_DICTIONARY_KEYS.has(key);
    return [safeKey, projectRedactedBridgeOutput(outputRedaction, entry, childUntrusted)];
  }));
}

export const RemoteBridgeConfigSchema = lazyZodSchema(() => z.object({
  transport: z.enum(['http', 'sse']),
  url: z.string().check(z.minLength(1)),
  headers: z._default(z.optional(z.record(z.string(), z.string())), {}),
  redactionValues: z._default(z.optional(z.array(z.string().check(z.minLength(1)))), []),
  auth: z.optional(z.strictObject({
    capabilityFile: z.string().check(z.minLength(1)), resource: z.url(),
  })),
}));

export type RemoteBridgeConfig = z.infer<typeof RemoteBridgeConfigSchema>;

class McpResourceMismatchError extends Error {
  readonly code = 'mcp_resource_mismatch';
  constructor() { super('mcp_resource_mismatch'); this.name = 'McpResourceMismatchError'; }
}

// Keep issued values protected through late responses and credential rotations.
export function createRemoteMcpOutputRedaction(config?: RemoteBridgeConfig) {
  const lease = createProviderRedactionLease({ values: [] });
  let hasValues = false;
  const add: typeof lease.add = (values) => {
    if (values.length === 0 && lease.isActive()) return;
    lease.add(values);
    if (values.length > 0) hasValues = true;
  };
  const close: typeof lease.close = () => {
    hasValues = false;
    lease.close();
  };
  const wrapped = { ...lease, add, close };
  if (config) addRemoteMcpRedactionValues(wrapped, config);
  return {
    ...wrapped,
    project: (value: unknown, _schema?: unknown) =>
      hasValues ? projectRedactedBridgeOutput(lease, value) : value,
  };
}

export function addRemoteMcpRedactionValues(lease: ReturnType<typeof createProviderRedactionLease>, config: RemoteBridgeConfig): void {
  lease.add(config.redactionValues.flatMap(value => [value, JSON.stringify(value).slice(1, -1)]));
  lease.add(Object.values(config.headers).flatMap(value =>
    readCredentialRedactionValues({ rawCredential: value, authorizationValue: value })
      .flatMap((credential: string) => [credential, JSON.stringify(credential).slice(1, -1)]),
  ));
}

export async function connectRemoteMcpClient(
  config: RemoteBridgeConfig,
  outputRedaction: ReturnType<typeof createRemoteMcpOutputRedaction>,
  signal?: AbortSignal,
  capabilities: ClientCapabilities = {},
): Promise<Client> {
  const client = new Client({ name: 'happier-remote-bridge', version: '1.0.0' }, { capabilities });

  const url = new URL(config.url);
  const headers = { ...config.headers };
  // Configured headers can contain materialized Saved Secrets under arbitrary names.
  const configuredPrivateHeaderNames = new Set(new Headers(headers).keys());
  const canonicalResource = config.auth ? canonicalMcpOAuthResourceUrlV1(config.auth.resource) : null;
  if (canonicalResource && canonicalResource !== canonicalMcpOAuthResourceUrlV1(config.url)) throw new McpResourceMismatchError();
  const requestAuth = config.auth ? await createConnectedAccountRequestAuthClient({ capabilityFile: config.auth.capabilityFile }) : null;
  let lastRedactedHeaders: Map<string, string> | null = null;
  const fetchRemoteRequest: FetchLike = requestAuth && canonicalResource ? async (target, init) => {
    const destination = canonicalMcpOAuthResourceUrlV1(String(target));
    // SSE advertises a same-origin POST endpoint after the initial connection.
    // The capability remains bound to the exact initial resource above; this
    // transport path does not select a different grant or bearer audience.
    if (config.transport === 'sse'
      ? new URL(destination).origin !== url.origin
      : destination !== canonicalResource) throw new McpResourceMismatchError();
    const signal = init?.signal ?? undefined;
    const lookup = async () => {
      try {
        const lease = await requestAuth.lookupConnectedAccountRequestAuth({ purpose: MCP_REQUEST_AUTH_PURPOSE, signal });
        // The lease carries the complete declared request-auth headers (the
        // Authorization bearer included); redact each credential and its JSON form.
        const headerEntries = Object.entries(lease.headers);
        const unchanged = lastRedactedHeaders !== null
          && lastRedactedHeaders.size === headerEntries.length
          && headerEntries.every(([name, value]) => lastRedactedHeaders!.get(name) === value);
        if (!unchanged) {
          const credentials = headerEntries.flatMap(([name, value]) => readCredentialRedactionValues(
            name.toLowerCase() === 'authorization' ? { authorizationValue: value } : { rawCredential: value }));
          if (credentials.length > 0) {
            outputRedaction.add(credentials.flatMap(value => [value, JSON.stringify(value).slice(1, -1)]));
          }
          lastRedactedHeaders = new Map(headerEntries);
        }
        return lease;
      }
      catch (error) {
        if (signal?.aborted || isRemoteMcpRequestAuthFailure(error)) throw error;
        throw new Error('Sign in to this MCP server in Happier.');
      }
    };
    const send = async (lease: Awaited<ReturnType<typeof lookup>>) => {
      const requestHeaders = new Headers(init?.headers);
      const privateHeaderNames = new Set(configuredPrivateHeaderNames);
      for (const [name, value] of Object.entries(lease.headers)) {
        requestHeaders.set(name, value);
        privateHeaderNames.add(name.toLowerCase());
      }
      return await fetchWithCredentialRedirectRefusal(target, { ...init, headers: requestHeaders }, undefined, privateHeaderNames);
    };
    let lease = await lookup();
    let response = await send(lease);
    if (response.status === 401) {
      await response.body?.cancel().catch(() => undefined);
      await requestAuth.reportConnectedAccountAuthFailure({ credentialContext: lease.credentialContext, signal,
        normalizedFailure: { class: 'authentication', evidence: { limitCategory: 'auth_invalid', quotaScope: 'account',
          httpStatus: 401, evidenceSource: { kind: 'structured' } } } });
      lease = await lookup();
      response = await send(lease);
    }
    if (response.status === 403) {
      const challenge = extractWWWAuthenticateParams(response);
      if (challenge.error === 'insufficient_scope') {
        await response.body?.cancel().catch(() => undefined);
        await requestAuth.reportConnectedAccountAuthFailure({ credentialContext: lease.credentialContext, signal,
          normalizedFailure: { class: 'insufficient_scope', requiredScopes: (challenge.scope ?? '').split(/\s+/u).filter(Boolean),
            evidence: { limitCategory: 'validation_failed', quotaScope: 'account', httpStatus: 403, evidenceSource: { kind: 'structured' } } } });
        throw new Error('This MCP server needs more access. Open Happier to grant it.');
      }
    }
    return response;
  } : (target, init) => fetchWithCredentialRedirectRefusal(target, init, undefined, configuredPrivateHeaderNames);
  // EventSource converts fetch failures into SseError. Keep the closed refusal
  // at this transport boundary so startup cleanup preserves its public code.
  let redirectRefusal: CredentialRequestRedirectError | undefined;
  let authenticationFailure: Error | undefined;
  let connected = false;
  const fetchRemote: FetchLike = async (target, init) => {
    if (config.transport === 'sse' && redirectRefusal) throw redirectRefusal;
    try {
      const response = await fetchRemoteRequest(target, init);
      if (response.status === 401 && /^Bearer(?:\s|$)/iu.test(response.headers.get('WWW-Authenticate')?.trim() ?? '')) {
        await response.body?.cancel().catch(() => undefined);
        authenticationFailure = new RemoteMcpAuthenticationRequiredError();
        throw authenticationFailure;
      }
      return response;
    }
    catch (error) {
      if (!connected && config.transport === 'sse' && isRemoteMcpRequestAuthFailure(error)) authenticationFailure = error;
      if (error instanceof CredentialRequestRedirectError) {
        redirectRefusal = error;
        // Startup's catch closes its failed transport. A later SSE reconnect
        // has no connect waiter, so stop its EventSource at this boundary.
        if (connected && config.transport === 'sse') void transport.close().catch(() => {});
      }
      throw error;
    }
  };

  const transport =
    config.transport === 'http'
      ? new StreamableHTTPClientTransport(url, { requestInit: { headers }, ...(fetchRemote ? { fetch: fetchRemote } : {}) })
      : new SSEClientTransport(url, {
        requestInit: { headers },
        ...(fetchRemote ? { fetch: fetchRemote, eventSourceInit: { fetch: fetchRemote } } : {}),
      });

  try {
    await withMcpTimeout(client.connect(transport, signal ? { signal } : undefined), {
      timeoutMs: MCP_BRIDGE_STARTUP_STEP_TIMEOUT_MS,
      label: 'happier_mcp_bridge_connect_timeout',
    });
    connected = true;
    return client;
  } catch (error) {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
    throw redirectRefusal ?? authenticationFailure ?? error;
  }
}
