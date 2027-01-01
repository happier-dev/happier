import { readCodexAppServerTransport, readLegacyCodexRuntimeHandle } from '@happier-dev/plugin-sdk/agents/runtime';

export const CODEX_BACKEND_MODES = ['acp', 'appServer'] as const;

export type CodexBackendMode = (typeof CODEX_BACKEND_MODES)[number];
export type CodexAppServerTransport = 'daemonProxy' | 'cloud';

export function isLegacyMcpBackendMode(value: unknown): boolean {
  return typeof value === 'string' && value.trim() === 'mcp';
}

export function normalizeCodexBackendMode(value: unknown): CodexBackendMode | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  // Released persisted Codex descriptors used `mcp` for the predecessor
  // runtime. Keep that read interpretation at this descriptor codec only;
  // lifecycle/backendMode rejects the raw spelling before any current launch
  // can silently select App Server.
  if (trimmed === 'mcp') return 'appServer';
  if (trimmed === 'appServer') return 'appServer';
  if (trimmed === 'acp' || trimmed === 'mcp_resume') return 'acp';
  return null;
}

type CodexRuntimeDescriptorAgentExtra = Readonly<{
  owner: 'codex';
  schemaId: 'codex.agentRuntimeDescriptorExtra';
  v: 1;
  runtimeHandle?: Readonly<{
    backendMode?: CodexBackendMode;
    providerSessionId?: string;
    appServerEndpoint?: string;
    appServerTransport?: CodexAppServerTransport;
    homePath?: string;
    home?: 'user' | 'connectedService';
    connectedServiceId?: string;
    connectedServiceProfileId?: string;
    connectedServiceGroupId?: string;
  }>;
  runtimeAffinity?: Readonly<Record<string, unknown>>;
}>;

type CodexAgentRuntimeDescriptorAgentPayload = Readonly<{
  backendMode: CodexBackendMode;
  providerSessionId?: string;
  appServerEndpoint?: string;
  appServerTransport?: CodexAppServerTransport;
  /** Shared hosted Session selection, derived from the exact Codex transport. */
  source?: 'cloud';
  savedEnvironmentId?: string;
  homePath?: string;
  home?: 'user' | 'connectedService';
  connectedServiceId?: string;
  connectedServiceProfileId?: string;
  connectedServiceGroupId?: string;
  agentExtra?: CodexRuntimeDescriptorAgentExtra;
}>;

export type CodexAgentRuntimeDescriptorV1 = Readonly<{
  v: 1;
  agentId: 'codex';
  agent: CodexAgentRuntimeDescriptorAgentPayload;
} & Record<string, unknown>>;

export type CanonicalCodexAgentRuntimeDescriptorV1 = Readonly<{
  agentId: 'codex';
  backendMode: CodexBackendMode | null;
  providerSessionId: string | null;
  appServerEndpoint: string | null;
  appServerTransport: CodexAppServerTransport | null;
  savedEnvironmentId?: string;
  home: 'user' | 'connectedService' | null;
  connectedServiceId: string | null;
  connectedServiceProfileId: string | null;
  connectedServiceGroupId: string | null;
  homePath: string | null;
}>;

export type BuildCodexAgentRuntimeDescriptorParams = Readonly<{
  backendMode: CodexBackendMode;
  providerSessionId?: string | null;
  appServerEndpoint?: string | null;
  appServerTransport?: CodexAppServerTransport | null;
  savedEnvironmentId?: string;
  home?: 'user' | 'connectedService' | null;
  connectedServiceId?: string | null;
  connectedServiceProfileId?: string | null;
  connectedServiceGroupId?: string | null;
  homePath?: string | null;
}>;

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function codexRuntimeDescriptorDeclaresLegacyMcp(value: unknown): boolean {
  const descriptor = asRecord(value);
  const agent = asRecord(descriptor?.agent) ?? asRecord(descriptor?.provider);
  if (!agent) return false;
  if (isLegacyMcpBackendMode(agent.backendMode)) return true;

  // Released descriptors can carry the retired mode in their extra affinity.
  const extra = asRecord(agent.agentExtra) ?? asRecord(agent.providerExtra);
  const runtimeHandle = asRecord(extra?.runtimeHandle) ?? asRecord(extra?.runtimeAffinity);
  return isLegacyMcpBackendMode(runtimeHandle?.backendMode);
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

/**
 * Codex mints provider session ids — app-server thread ids, ACP session ids and
 * native rollout ids — and their bytes are the provider's own identity. Resume,
 * fork, handoff, follow, takeover and observation all have to address the
 * session the provider named, so this reader decides presence only and never
 * rewrites the value. Happier-owned identifiers, paths, labels and modes keep
 * their own trimming normalizers; this is the single owner for provider session
 * identity across the Codex package.
 */
export function readExactCodexProviderSessionId(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  return value;
}

/** An ordinary checkpoint names one native turn. A continued turn spans its first and last attempts. */
export function readCodexNativeTurnCheckpoint(value: unknown): readonly string[] {
  const turnId = readExactCodexProviderSessionId(value);
  if (turnId) return [turnId];
  const span = asRecord(value);
  const first = readExactCodexProviderSessionId(span?.firstNativeTurnId);
  const last = readExactCodexProviderSessionId(span?.lastNativeTurnId);
  return first && last ? [first, last] : [];
}

export const CODEX_CLOUD_THREAD_ID_PATTERN = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;

export function readCodexCloudThreadId(value: unknown): string | null {
  const id = readExactCodexProviderSessionId(value);
  // Codex would otherwise interpret an invalid resume UUID as prompt text.
  return id && CODEX_CLOUD_THREAD_ID_PATTERN.test(id) ? id : null;
}

export const CODEX_CLOUD_URL = 'https://chatgpt.com/codex/cloud';

export function readCodexCloudNavigation(value: unknown, publishedProviderSessionId?: string | null): Readonly<{
  url: string;
  threadId: string | null;
  resumeCommand: string | null;
}> | null {
  const descriptor = readCanonicalCodexAgentRuntimeDescriptorV1(value);
  if (descriptor?.appServerTransport !== 'cloud') return null;
  const threadId = readCodexCloudThreadId(publishedProviderSessionId ?? descriptor.providerSessionId);
  return {
    url: CODEX_CLOUD_URL,
    threadId,
    resumeCommand: threadId ? `codex resume --cloud ${threadId}` : null,
  };
}

function readSavedEnvironmentId(transport: CodexAppServerTransport | null, value: unknown): string | undefined {
  return transport === 'cloud' && typeof value === 'string' && value.trim() ? value : undefined;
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

function readProviderSessionIdCompat(record: Readonly<Record<string, unknown>>): string | null {
  return readExactCodexProviderSessionId(record.providerSessionId)
    ?? readExactCodexProviderSessionId(record.vendorSessionId); // legacy vendorSessionId read-compat
}

function normalizeCodexHome(value: unknown): CanonicalCodexAgentRuntimeDescriptorV1['home'] {
  return value === 'user' || value === 'connectedService' ? value : null;
}

function normalizeCodexConnectedServiceFields(params: Readonly<{
  home: 'user' | 'connectedService' | null;
  connectedServiceId: string | null;
  connectedServiceProfileId: string | null;
  connectedServiceGroupId: string | null;
  homePath: string | null;
}>): Readonly<{
  connectedServiceId: string | null;
  connectedServiceProfileId: string | null;
  connectedServiceGroupId: string | null;
  homePath: string | null;
}> {
  if (params.home === 'connectedService') {
    return {
      connectedServiceId: params.connectedServiceId,
      connectedServiceProfileId: params.connectedServiceProfileId,
      connectedServiceGroupId: params.connectedServiceGroupId,
      homePath: params.homePath,
    };
  }
  return {
    connectedServiceId: null,
    connectedServiceProfileId: null,
    connectedServiceGroupId: null,
    homePath: params.homePath,
  };
}

function buildCodexRuntimeHandleAgentExtra(
  params: BuildCodexAgentRuntimeDescriptorParams,
): CodexRuntimeDescriptorAgentExtra {
  const providerSessionId = readExactCodexProviderSessionId(params.providerSessionId);
  const appServerEndpoint = normalizeTrimmedString(params.appServerEndpoint);
  const appServerTransport = readCodexAppServerTransport(params.appServerTransport);
  const home = normalizeCodexHome(params.home);
  const connectedServiceFields = normalizeCodexConnectedServiceFields({
    home,
    connectedServiceId: normalizeTrimmedString(params.connectedServiceId),
    connectedServiceProfileId: normalizeTrimmedString(params.connectedServiceProfileId),
    connectedServiceGroupId: normalizeTrimmedString(params.connectedServiceGroupId),
    homePath: normalizeTrimmedString(params.homePath),
  });
  return {
    owner: 'codex',
    schemaId: 'codex.agentRuntimeDescriptorExtra',
    v: 1,
    runtimeHandle: {
      backendMode: params.backendMode,
      ...(providerSessionId ? { providerSessionId } : {}),
      ...(appServerEndpoint ? { appServerEndpoint } : {}),
      ...(appServerTransport ? { appServerTransport } : {}),
      ...(home ? { home } : {}),
      ...(connectedServiceFields.connectedServiceId ? { connectedServiceId: connectedServiceFields.connectedServiceId } : {}),
      ...(connectedServiceFields.connectedServiceProfileId
        ? { connectedServiceProfileId: connectedServiceFields.connectedServiceProfileId }
        : {}),
      ...(connectedServiceFields.connectedServiceGroupId
        ? { connectedServiceGroupId: connectedServiceFields.connectedServiceGroupId }
        : {}),
      ...(connectedServiceFields.homePath ? { homePath: connectedServiceFields.homePath } : {}),
    },
  };
}

function readCanonicalCodexAgentExtra(value: unknown) {
  const runtimeHandle = readLegacyCodexRuntimeHandle(value);
  if (!runtimeHandle) return null;

  const home = normalizeCodexHome(runtimeHandle.home);
  const connectedServiceFields = normalizeCodexConnectedServiceFields({
    home,
    connectedServiceId: normalizeTrimmedString(runtimeHandle.connectedServiceId),
    connectedServiceProfileId: normalizeTrimmedString(runtimeHandle.connectedServiceProfileId),
    connectedServiceGroupId: normalizeTrimmedString(runtimeHandle.connectedServiceGroupId),
    homePath: normalizeTrimmedString(runtimeHandle.homePath),
  });
  return {
    backendMode: normalizeCodexBackendMode(runtimeHandle.backendMode),
    providerSessionId: readProviderSessionIdCompat(runtimeHandle),
    appServerEndpoint: normalizeTrimmedString(runtimeHandle.appServerEndpoint),
    appServerTransport: readCodexAppServerTransport(runtimeHandle.appServerTransport),
    home,
    ...connectedServiceFields,
  };
}

export function readCodexAgentRuntimeDescriptorV1(value: unknown): CodexAgentRuntimeDescriptorV1 | null {
  const descriptor = asRecord(value);
  if (!descriptor || descriptor.v !== 1 || readAgentIdCompat(descriptor) !== 'codex') return null;
  const rawAgentPayload = asRecord(descriptor.agent) ?? asRecord(descriptor.provider); // legacy `provider` payload-key read-compat
  if (!rawAgentPayload) return null;
  const backendMode = normalizeCodexBackendMode(rawAgentPayload.backendMode);
  if (!backendMode) return null;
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
    agentId: 'codex',
    agent: {
      ...agentPayload,
      backendMode,
    },
  } as CodexAgentRuntimeDescriptorV1;
}

export function buildCodexAgentRuntimeDescriptorV1(
  params: BuildCodexAgentRuntimeDescriptorParams,
): CodexAgentRuntimeDescriptorV1 {
  const providerSessionId = readExactCodexProviderSessionId(params.providerSessionId);
  const appServerEndpoint = normalizeTrimmedString(params.appServerEndpoint);
  const appServerTransport = readCodexAppServerTransport(params.appServerTransport);
  const savedEnvironmentId = readSavedEnvironmentId(appServerTransport, params.savedEnvironmentId);
  const home = normalizeCodexHome(params.home);
  const connectedServiceFields = normalizeCodexConnectedServiceFields({
    home,
    connectedServiceId: normalizeTrimmedString(params.connectedServiceId),
    connectedServiceProfileId: normalizeTrimmedString(params.connectedServiceProfileId),
    connectedServiceGroupId: normalizeTrimmedString(params.connectedServiceGroupId),
    homePath: normalizeTrimmedString(params.homePath),
  });

  return {
    v: 1,
    agentId: 'codex',
    agent: {
      backendMode: params.backendMode,
      ...(providerSessionId ? { providerSessionId } : {}),
      ...(appServerEndpoint ? { appServerEndpoint } : {}),
      ...(appServerTransport ? { appServerTransport } : {}),
      ...(appServerTransport === 'cloud' ? { source: 'cloud' as const } : {}),
      ...(savedEnvironmentId === undefined ? {} : { savedEnvironmentId }),
      ...(home ? { home } : {}),
      ...(connectedServiceFields.connectedServiceId ? { connectedServiceId: connectedServiceFields.connectedServiceId } : {}),
      ...(connectedServiceFields.connectedServiceProfileId
        ? { connectedServiceProfileId: connectedServiceFields.connectedServiceProfileId }
        : {}),
      ...(connectedServiceFields.connectedServiceGroupId
        ? { connectedServiceGroupId: connectedServiceFields.connectedServiceGroupId }
        : {}),
      ...(connectedServiceFields.homePath ? { homePath: connectedServiceFields.homePath } : {}),
      agentExtra: buildCodexRuntimeHandleAgentExtra({
        ...params,
        providerSessionId,
        appServerEndpoint,
        home,
        ...connectedServiceFields,
      }),
    },
  };
}

export const buildCodexAgentRuntimeDescriptor = buildCodexAgentRuntimeDescriptorV1;

export function readCanonicalCodexAgentRuntimeDescriptorV1(
  value: unknown,
): CanonicalCodexAgentRuntimeDescriptorV1 | null {
  const descriptor = readCodexAgentRuntimeDescriptorV1(value);
  if (!descriptor) return null;
  const agentExtra = readCanonicalCodexAgentExtra(descriptor.agent.agentExtra);
  const home = agentExtra?.home ?? normalizeCodexHome(descriptor.agent.home);
  const appServerTransport = agentExtra?.appServerTransport ?? readCodexAppServerTransport(descriptor.agent.appServerTransport);
  const savedEnvironmentId = readSavedEnvironmentId(appServerTransport, descriptor.agent.savedEnvironmentId);
  const connectedServiceFields = normalizeCodexConnectedServiceFields({
    home,
    connectedServiceId: agentExtra?.connectedServiceId ?? normalizeTrimmedString(descriptor.agent.connectedServiceId),
    connectedServiceProfileId:
      agentExtra?.connectedServiceProfileId ?? normalizeTrimmedString(descriptor.agent.connectedServiceProfileId),
    connectedServiceGroupId:
      agentExtra?.connectedServiceGroupId ?? normalizeTrimmedString(descriptor.agent.connectedServiceGroupId),
    homePath: agentExtra?.homePath ?? normalizeTrimmedString(descriptor.agent.homePath),
  });

  return {
    agentId: 'codex',
    backendMode: agentExtra?.backendMode ?? normalizeCodexBackendMode(descriptor.agent.backendMode),
    providerSessionId: agentExtra?.providerSessionId ?? readProviderSessionIdCompat(descriptor.agent),
    appServerEndpoint: agentExtra?.appServerEndpoint ?? normalizeTrimmedString(descriptor.agent.appServerEndpoint),
    appServerTransport,
    ...(savedEnvironmentId === undefined ? {} : { savedEnvironmentId }),
    home,
    ...connectedServiceFields,
  };
}

/** Runtime eligibility is separate from the live login and credit checks made at redemption. */
export function supportsCodexNativeResetCreditRuntime(value: unknown): boolean {
  const descriptor = readCanonicalCodexAgentRuntimeDescriptorV1(value);
  return descriptor?.backendMode === 'appServer'
    && descriptor.appServerTransport !== 'cloud'
    && descriptor.home !== 'connectedService'
    && !codexRuntimeDescriptorDeclaresLegacyMcp(value);
}

export function readStrictCanonicalCodexAgentRuntimeDescriptorV1(
  value: unknown,
): CanonicalCodexAgentRuntimeDescriptorV1 | null {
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
        'appServerEndpoint',
        'appServerTransport',
        'source',
        'savedEnvironmentId',
        'vendorSessionId',
        'homePath',
        'home',
        'connectedServiceId',
        'connectedServiceProfileId',
        'connectedServiceGroupId',
        'agentExtra',
        'providerExtra',
      ]),
    )
  ) {
    return null;
  }
  if (payload.source !== undefined && (payload.source !== 'cloud'
    || readCanonicalCodexAgentRuntimeDescriptorV1(value)?.appServerTransport !== 'cloud')) {
    return null;
  }
  const extraInput = payload.agentExtra ?? payload.providerExtra;
  if (extraInput !== undefined) {
    const extra = asRecord(extraInput);
    if (
      !extra
      || !hasOnlyKeys(
        extra,
        new Set(['owner', 'schemaId', 'v', 'runtimeHandle', 'runtimeAffinity']),
      )
      || extra.owner !== 'codex'
      || extra.schemaId !== 'codex.agentRuntimeDescriptorExtra'
      || extra.v !== 1
    ) {
      return null;
    }
    const carrierInput = extra.runtimeHandle ?? extra.runtimeAffinity;
    if (carrierInput !== undefined) {
      const carrier = asRecord(carrierInput);
      if (
        !carrier
        || !hasOnlyKeys(
          carrier,
          new Set([
            'backendMode',
            'providerSessionId',
            'appServerEndpoint',
            'appServerTransport',
            'vendorSessionId',
            'homePath',
            'home',
            'connectedServiceId',
            'connectedServiceProfileId',
            'connectedServiceGroupId',
          ]),
        )
      ) {
        return null;
      }
    }
  }
  const canonical = readCanonicalCodexAgentRuntimeDescriptorV1(value);
  return Object.hasOwn(payload, 'savedEnvironmentId') && canonical?.savedEnvironmentId === undefined ? null : canonical;
}
