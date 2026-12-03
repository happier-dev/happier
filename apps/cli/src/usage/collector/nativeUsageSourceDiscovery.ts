import type { AgentExternalSessionSource, AgentExternalSessionsResolveSourceResult, AgentExternalSessionsResult } from '@happier-dev/plugin-sdk/sessions/external';
import type { NativeUsageCaptureSource } from './nativeUsageCaptureState';
import {
    materializeConfiguredExternalSessionSourceCandidates,
    resolveConfiguredExternalSessionSourceAtAdmission,
    type ConfiguredExternalSessionSourceAgentContribution,
    type ConfiguredExternalSessionSourceAccountProjection,
} from '@/session/external/configuredSourceMaterializer';
import { resolveExternalSessionSourceFromAgentProjection } from '@/plugins/projection/registry/externalSessionSources';
import type { BoundedAgentExternalSessionsContribution } from '@/session/external/agentExternalSessionsInvocation';
import type { ConfiguredExternalSessionSettings } from '@/session/external/configuredSourceSettings';
import type { AgentCatalogEntry } from '@/agent/catalog/types';

export type NativeUsageSourceDescriptor = Pick<NativeUsageCaptureSource, 'agent' | 'source' | 'sourceKey' | 'root' | 'supported' | 'accountingSources' | 'rootKind'> & Readonly<{
    /** Declared configured identity, independent of a runtime-resolved root. */
    configuredSourceKey?: string;
    error?: string;
    /** Count only the paths the source already enumerated; no native-record read is admitted. */
    discoveredFileCount?: number;
}>;
export type NativeUsageSourceBoundary = Readonly<{
    catalogEntry: AgentCatalogEntry | null;
    externalSessions: BoundedAgentExternalSessionsContribution;
    occurrenceId: string;
    retirementSignal: AbortSignal;
    isCurrent(): boolean;
}>;

export async function resolveNativeUsageSourceMetadata(input: Readonly<{
    agents: readonly ConfiguredExternalSessionSourceAgentContribution[];
    agentId: string;
    source: AgentExternalSessionSource;
    activeServerDir: string;
    boundary: NativeUsageSourceBoundary;
    signal: AbortSignal;
    /** A retained capture may resolve metadata, but may not adopt a different source identity. */
    admittedSourceKey?: string;
    includeAccountingSource?: boolean;
}>, admittedSource?: Extract<Awaited<ReturnType<typeof resolveConfiguredExternalSessionSourceAtAdmission>>, { ok: true }>): Promise<AgentExternalSessionsResult<Readonly<{ descriptor: NativeUsageSourceDescriptor; metadata: AgentExternalSessionsResolveSourceResult }>>> {
    const agent = input.agents.find(candidate => candidate.id === input.agentId);
    if (input.signal.aborted) return { ok: false, code: 'cancelled' };
    if (!agent?.identity || !input.boundary.isCurrent()) return { ok: false, code: 'unavailable' };
    const admitted = admittedSource ?? await resolveConfiguredExternalSessionSourceAtAdmission({ ...input, catalogEntry: input.boundary.catalogEntry });
    if (!admitted.ok) return { ok: false, code: 'unavailable' };
    const resolved = await input.boundary.externalSessions.resolveSource({ source: admitted.source, signal: input.signal,
        ...(input.includeAccountingSource === false ? { includeAccountingSource: false } : {}) });
    if (!resolved.ok) return resolved;
    if (input.signal.aborted) return { ok: false, code: 'cancelled' };
    const canonical = resolveExternalSessionSourceFromAgentProjection({ agents: input.agents }, input.agentId, resolved.value.source);
    if (!canonical.ok) return { ok: false, code: 'source_invalid' };
    if (input.admittedSourceKey !== undefined && canonical.sourceKey !== input.admittedSourceKey) {
        return { ok: false, code: 'unavailable' };
    }
    const rootField = resolved.value.accountingSource?.rootField;
    if (rootField && !canonical.declaration.schema.fields.some(field => field.name === rootField
        && (field.kind === 'string' || field.kind === 'unknown'))) {
        throw new TypeError('Accounting root field is not declared by this source');
    }
    return { ok: true, value: {
        descriptor: {
            agent: agent.identity,
            source: canonical.source,
            sourceKey: canonical.sourceKey,
            root: resolved.value.accountingSource?.rootPath ?? resolved.value.transcriptMediaReadRoots?.[0] ?? null,
            supported: input.boundary.externalSessions.supportsAccounting,
            ...(resolved.value.accountingSource?.accountingSources ? { accountingSources: [...resolved.value.accountingSource.accountingSources] } : {}),
            ...(resolved.value.accountingSource?.discoveredFileCount !== undefined ? {
                discoveredFileCount: resolved.value.accountingSource.discoveredFileCount,
            } : {}),
            rootKind: 'default',
        },
        metadata: resolved.value,
    } };
}

/** Enumerates declared metadata only; candidate/transcript/accounting readers are never invoked. */
export async function discoverNativeUsageSourceMetadata(input: Readonly<{
    agents: readonly ConfiguredExternalSessionSourceAgentContribution[];
    account: ConfiguredExternalSessionSourceAccountProjection;
    configuredSettings?: ConfiguredExternalSessionSettings;
    activeServerId: string;
    activeServerDir: string;
    resolveBoundary(agentId: string): Promise<NativeUsageSourceBoundary | null>;
    signal: AbortSignal;
    includeAccountingSource?: boolean;
}>): Promise<readonly NativeUsageSourceDescriptor[]> {
    const candidates = materializeConfiguredExternalSessionSourceCandidates(input);
    // All candidates share the caller's registry lease. Resolve its Agent hook once
    // while continuing to admit and read each root through that hook separately.
    const agentBoundaries = new Map<string, Promise<NativeUsageSourceBoundary | null>>();
    const candidatesSettled = await Promise.allSettled(candidates.map(async (candidate): Promise<NativeUsageSourceDescriptor | undefined> => {
        if (input.signal.aborted || candidate.refusal) return undefined;
        let boundaryRead = agentBoundaries.get(candidate.agentId);
        if (!boundaryRead) {
            boundaryRead = Promise.resolve().then(() => input.resolveBoundary(candidate.agentId)).catch(() => null);
            agentBoundaries.set(candidate.agentId, boundaryRead);
        }
        const boundary = await boundaryRead;
        const admitted = await resolveConfiguredExternalSessionSourceAtAdmission({ ...input, agentId: candidate.agentId,
            source: candidate.source, catalogEntry: boundary?.catalogEntry ?? null });
        if (!admitted.ok) return undefined;
        const hasConnectedProfile = admitted.declaration.instances?.some(instance => instance.kind === 'connectedServiceProfiles'
            && Object.entries(instance.constants).every(([field, value]) => admitted.source[field] === value));
        const configured = admitted.declaration.instances?.some(instance => (instance.kind === 'agentSetting' || instance.kind === 'agentSettingOverride')
            && typeof admitted.source[instance.field] === 'string');
        const rootKind = hasConnectedProfile ? 'materialized' : configured ? 'configured' : 'default';
        // A transcript-only contribution may need a running Agent to resolve its history home.
        // Its admitted declaration is enough to report unsupported native accounting.
        const unsupported = boundary?.externalSessions.supportsAccounting === false;
        const resolved = boundary && !unsupported
            ? await resolveNativeUsageSourceMetadata({ ...input, agentId: candidate.agentId, source: admitted.source, boundary }, admitted)
            : null;
        if (!resolved?.ok) {
            if (input.signal.aborted || boundary?.retirementSignal.aborted) return undefined;
            const agent = input.agents.find(agent => agent.id === candidate.agentId)?.identity;
            return agent ? { agent, source: admitted.source, sourceKey: admitted.sourceKey, root: null,
                rootKind, configuredSourceKey: admitted.sourceKey, supported: false,
                ...(unsupported ? {} : { error: resolved?.code ?? 'agent_unavailable' }) } : undefined;
        }
        return { ...resolved.value.descriptor, rootKind, configuredSourceKey: admitted.sourceKey };
    }));
    return candidatesSettled.flatMap(result => {
        // The caller holds a registry lease until all started candidates settle.
        if (result.status === 'rejected') throw result.reason;
        return result.value ? [result.value] : [];
    });
}
