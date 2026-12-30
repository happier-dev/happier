import { readNonBlankOpaqueIdentifier } from './opaqueIdentifier.js';

export type OpenCodeBackendMode = 'server' | 'acp';
export type OpenCodeNativeCliGeneration = 'auto' | 'stable' | 'v2';
export type OpenCodeCliGenerationChoice = Readonly<{
  value: OpenCodeNativeCliGeneration;
  updatedAtMs: number;
}>;

export function readOpenCodeCliGeneration(value: unknown): OpenCodeNativeCliGeneration | undefined {
  return value === 'auto' || value === 'stable' || value === 'v2' ? value : undefined;
}

export function readOpenCodeCliGenerationChoice(input: unknown): OpenCodeCliGenerationChoice | undefined {
  const choice = asRecord(input);
  const value = readOpenCodeCliGeneration(choice?.value);
  const updatedAtMs = choice?.updatedAtMs;
  if (!value || typeof updatedAtMs !== 'number' || !Number.isSafeInteger(updatedAtMs) || updatedAtMs < 0) return undefined;
  return { value, updatedAtMs };
}

type RuntimeDescriptorAgentExtra = Readonly<{
  owner: 'opencode';
  schemaId: 'opencode.agentRuntimeDescriptorExtra';
  v: 1;
  runtimeHandle?: Readonly<{
    backendMode?: OpenCodeBackendMode;
    cliGeneration?: OpenCodeNativeCliGeneration;
    cliGenerationChoice?: OpenCodeCliGenerationChoice;
    providerSessionId?: string;
    serverBaseUrl?: string;
    serverBaseUrlExplicit?: true;
  }>;
}>;

export type OpenCodeAgentRuntimeDescriptorV1 = Readonly<{
  v: 1;
  agentId: 'opencode';
  agent: Readonly<{
    backendMode: OpenCodeBackendMode;
    providerSessionId?: string;
    serverBaseUrl?: string;
    serverBaseUrlExplicit?: true;
    agentExtra: RuntimeDescriptorAgentExtra;
  }>;
} & Record<string, unknown>>;

export type CanonicalOpenCodeAgentRuntimeDescriptorV1 = Readonly<{
  agentId: 'opencode';
  backendMode: OpenCodeBackendMode;
  cliGeneration?: OpenCodeNativeCliGeneration;
  cliGenerationChoice?: OpenCodeCliGenerationChoice;
  providerSessionId: string | null;
  serverBaseUrl: string | null;
  serverBaseUrlExplicit: boolean;
}>;

export type BuildOpenCodeAgentRuntimeDescriptorParams = Readonly<{
  backendMode?: OpenCodeBackendMode | null;
  cliGeneration?: OpenCodeNativeCliGeneration;
  cliGenerationChoice?: OpenCodeCliGenerationChoice;
  providerSessionId?: string | null;
  serverBaseUrl?: string | null;
  serverBaseUrlExplicit?: boolean | string | null;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function hasOnlyKeys(
  value: Readonly<Record<string, unknown>>,
  allowedKeys: ReadonlySet<string>,
): boolean {
  return Object.keys(value).every((key) => allowedKeys.has(key));
}

function normalizeTrimmedString(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function readAgentIdCompat(record: Readonly<Record<string, unknown>>): string | null {
  const hasAgentId = Object.hasOwn(record, 'agentId');
  const hasProviderId = Object.hasOwn(record, 'providerId');
  const agentId = normalizeTrimmedString(record.agentId);
  const providerId = normalizeTrimmedString(record.providerId);
  if ((hasAgentId && !agentId) || (hasProviderId && !providerId)) return null;
  if (agentId && providerId && agentId !== providerId) return null;
  return agentId ?? providerId;
}

/** OpenCode minted this id: presence only, bytes preserved. */
function readProviderSessionIdCompat(record: Readonly<Record<string, unknown>>): string | null {
  return readNonBlankOpaqueIdentifier(record.providerSessionId)
    ?? readNonBlankOpaqueIdentifier(record.vendorSessionId); // legacy vendorSessionId read-compat
}

export function normalizeOpenCodeBackendMode(raw: unknown): OpenCodeBackendMode {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === 'acp' ? 'acp' : 'server';
}

function normalizeOptionalOpenCodeBackendMode(raw: unknown): OpenCodeBackendMode | null {
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (value === 'acp' || value === 'server') return value;
  return null;
}

/**
 * A user-declared OpenCode server address: a credential-free `https:` URL on
 * any valid host, or an `http:` URL only on an exact loopback hostname.
 * The base path is retained, and query and fragment are discarded.
 *
 * Credentials stay out of the URL — the password travels in the `authorization`
 * header the host applies. This module is copied verbatim into
 * `@happier-dev/protocol` by the bundled-plugin generator and must stay
 * import-free, so it is a hermetic compatibility projection of the canonical
 * `readManagedServiceEndpointUrl` policy. Both must be changed together.
 */
export function normalizeOpenCodeServerBaseUrl(raw: unknown): string | null {
  const value = normalizeTrimmedString(raw);
  if (!value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    const hostname = parsed.hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
    if (
      parsed.protocol === 'http:'
      && hostname !== 'localhost'
      && hostname !== '127.0.0.1'
      && hostname !== '::1'
    ) return null;
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return null;
  }
}

export function normalizeOpenCodeServerBaseUrlExplicit(raw: unknown): boolean {
  if (raw === true) return true;
  const value = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return value === '1' || value === 'true' || value === 'yes';
}

function buildOpenCodeRuntimeDescriptorAgentExtra(params: BuildOpenCodeAgentRuntimeDescriptorParams): RuntimeDescriptorAgentExtra {
  const backendMode = normalizeOpenCodeBackendMode(params.backendMode);
  const providerSessionId = readNonBlankOpaqueIdentifier(params.providerSessionId);
  const requestedServerBaseUrlExplicit = normalizeOpenCodeServerBaseUrlExplicit(params.serverBaseUrlExplicit);
  const serverBaseUrl = requestedServerBaseUrlExplicit ? normalizeOpenCodeServerBaseUrl(params.serverBaseUrl) : null;
  const serverBaseUrlExplicit = Boolean(serverBaseUrl && requestedServerBaseUrlExplicit);

  return {
    owner: 'opencode',
    schemaId: 'opencode.agentRuntimeDescriptorExtra',
    v: 1,
    runtimeHandle: {
      backendMode,
      ...(params.cliGeneration ? { cliGeneration: params.cliGeneration } : {}),
      ...(params.cliGenerationChoice ? { cliGenerationChoice: params.cliGenerationChoice } : {}),
      ...(providerSessionId ? { providerSessionId } : {}),
      ...(serverBaseUrl ? { serverBaseUrl } : {}),
      ...(serverBaseUrlExplicit ? { serverBaseUrlExplicit: true } : {}),
    },
  };
}

function readOpenCodeRuntimeDescriptorAgentExtra(value: unknown): CanonicalOpenCodeAgentRuntimeDescriptorV1 | null {
  const extra = asRecord(value);
  if (!extra || extra.owner !== 'opencode' || extra.schemaId !== 'opencode.agentRuntimeDescriptorExtra' || extra.v !== 1) {
    return null;
  }

  const runtimeHandle = asRecord(extra.runtimeHandle);
  if (!runtimeHandle) return null;

  const backendMode = normalizeOptionalOpenCodeBackendMode(runtimeHandle.backendMode);
  const providerSessionId = readProviderSessionIdCompat(runtimeHandle);
  const serverBaseUrl = normalizeOpenCodeServerBaseUrl(runtimeHandle.serverBaseUrl);
  const serverBaseUrlExplicit = serverBaseUrl
    ? normalizeOpenCodeServerBaseUrlExplicit(runtimeHandle.serverBaseUrlExplicit)
    : false;

  const cliGeneration = readOpenCodeCliGeneration(runtimeHandle.cliGeneration);
  const cliGenerationChoice = readOpenCodeCliGenerationChoice(runtimeHandle.cliGenerationChoice);
  if (!backendMode && !providerSessionId && !serverBaseUrl) return null;
  return {
    agentId: 'opencode',
    backendMode: backendMode ?? 'server',
    ...(cliGeneration ? { cliGeneration } : {}),
    ...(cliGenerationChoice ? { cliGenerationChoice } : {}),
    providerSessionId,
    serverBaseUrl,
    serverBaseUrlExplicit,
  };
}

function readOpenCodeRuntimeDescriptorV1(value: unknown): OpenCodeAgentRuntimeDescriptorV1 | null {
  const descriptor = asRecord(value);
  if (!descriptor || descriptor.v !== 1 || readAgentIdCompat(descriptor) !== 'opencode') return null;
  const rawAgentPayload = asRecord(descriptor.agent) ?? asRecord(descriptor.provider); // legacy `provider` payload-key read-compat
  if (!rawAgentPayload) return null;
  const agentPayload = Object.hasOwn(rawAgentPayload, 'agentExtra')
    ? rawAgentPayload
    : (() => {
      const { providerExtra: legacyExtra, ...rest } = rawAgentPayload; // legacy `providerExtra` read-compat
      return legacyExtra === undefined ? rawAgentPayload : { ...rest, agentExtra: legacyExtra };
    })();
  const {
    providerId: _legacyProviderId,
    provider: _legacyProviderPayload,
    ...canonicalDescriptor
  } = descriptor;
  return {
    ...canonicalDescriptor,
    v: 1,
    agentId: 'opencode',
    agent: agentPayload,
  } as OpenCodeAgentRuntimeDescriptorV1;
}

export function buildOpenCodeAgentRuntimeDescriptorV1(
  params: BuildOpenCodeAgentRuntimeDescriptorParams,
): OpenCodeAgentRuntimeDescriptorV1 {
  const backendMode = normalizeOpenCodeBackendMode(params.backendMode);
  const providerSessionId = readNonBlankOpaqueIdentifier(params.providerSessionId);
  const requestedServerBaseUrlExplicit = normalizeOpenCodeServerBaseUrlExplicit(params.serverBaseUrlExplicit);
  const serverBaseUrl = requestedServerBaseUrlExplicit ? normalizeOpenCodeServerBaseUrl(params.serverBaseUrl) : null;
  const serverBaseUrlExplicit = Boolean(serverBaseUrl && requestedServerBaseUrlExplicit);

  return {
    v: 1,
    agentId: 'opencode',
    agent: {
      backendMode,
      ...(providerSessionId ? { providerSessionId } : {}),
      ...(serverBaseUrl ? { serverBaseUrl } : {}),
      ...(serverBaseUrlExplicit ? { serverBaseUrlExplicit: true } : {}),
      agentExtra: buildOpenCodeRuntimeDescriptorAgentExtra({
        backendMode,
        cliGeneration: params.cliGeneration,
        cliGenerationChoice: params.cliGenerationChoice,
        providerSessionId,
        serverBaseUrl,
        serverBaseUrlExplicit,
      }),
    },
  };
}

export const buildOpenCodeAgentRuntimeDescriptor = buildOpenCodeAgentRuntimeDescriptorV1;
export const buildOpenCodeRuntimeIdentityDescriptorV1 = buildOpenCodeAgentRuntimeDescriptorV1;

export function readCanonicalOpenCodeAgentRuntimeDescriptorV1(
  value: unknown,
): CanonicalOpenCodeAgentRuntimeDescriptorV1 | null {
  const descriptor = readOpenCodeRuntimeDescriptorV1(value);
  if (!descriptor) return null;
  const agentPayload = descriptor.agent;

  const agentExtra = readOpenCodeRuntimeDescriptorAgentExtra(agentPayload.agentExtra);
  const backendMode = agentExtra?.backendMode ?? normalizeOptionalOpenCodeBackendMode(agentPayload.backendMode) ?? 'server';
  const providerSessionId = agentExtra?.providerSessionId ?? readProviderSessionIdCompat(agentPayload);
  const payloadServerBaseUrl = normalizeOpenCodeServerBaseUrl(agentPayload.serverBaseUrl);
  const payloadServerBaseUrlExplicit = payloadServerBaseUrl
    ? normalizeOpenCodeServerBaseUrlExplicit(agentPayload.serverBaseUrlExplicit)
    : false;
  const serverBaseUrl = agentExtra?.serverBaseUrl ?? payloadServerBaseUrl;
  const serverBaseUrlExplicit = serverBaseUrl
    ? (agentExtra?.serverBaseUrl ? agentExtra.serverBaseUrlExplicit : payloadServerBaseUrlExplicit)
    : false;

  return {
    agentId: 'opencode',
    backendMode,
    ...(agentExtra?.cliGeneration ? { cliGeneration: agentExtra.cliGeneration } : {}),
    ...(agentExtra?.cliGenerationChoice ? { cliGenerationChoice: agentExtra.cliGenerationChoice } : {}),
    providerSessionId,
    serverBaseUrl,
    serverBaseUrlExplicit,
  };
}

export function readStrictCanonicalOpenCodeAgentRuntimeDescriptorV1(
  value: unknown,
): CanonicalOpenCodeAgentRuntimeDescriptorV1 | null {
  const descriptor = asRecord(value);
  if (
    !descriptor
    || !hasOnlyKeys(
      descriptor,
      new Set(['v', 'agentId', 'providerId', 'agent', 'provider']),
    )
  ) {
    return null;
  }
  const payload = asRecord(descriptor.agent) ?? asRecord(descriptor.provider);
  if (
    !payload
    || !hasOnlyKeys(
      payload,
      new Set([
        'backendMode',
        'providerSessionId',
        'vendorSessionId',
        'serverBaseUrl',
        'serverBaseUrlExplicit',
        'agentExtra',
        'providerExtra',
      ]),
    )
  ) {
    return null;
  }
  const extraInput = payload.agentExtra ?? payload.providerExtra;
  if (extraInput !== undefined) {
    const extra = asRecord(extraInput);
    if (
      !extra
      || !hasOnlyKeys(
        extra,
        new Set(['owner', 'schemaId', 'v', 'runtimeHandle']),
      )
      || extra.owner !== 'opencode'
      || extra.schemaId !== 'opencode.agentRuntimeDescriptorExtra'
      || extra.v !== 1
    ) {
      return null;
    }
    if (extra.runtimeHandle !== undefined) {
      const carrier = asRecord(extra.runtimeHandle);
      if (
        !carrier
        || !hasOnlyKeys(
          carrier,
          new Set([
            'backendMode',
            'cliGeneration',
            'cliGenerationChoice',
            'providerSessionId',
            'vendorSessionId',
            'serverBaseUrl',
            'serverBaseUrlExplicit',
          ]),
        )
      ) {
        return null;
      }
    }
  }
  return readCanonicalOpenCodeAgentRuntimeDescriptorV1(value);
}
