import { resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import { readReusableDaemonMergedProjectionCacheEntry } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import {
    buildResumeCapabilityOptions,
    RESUME_AGENT_PROJECTION_SECTIONS,
} from '@/agents/runtime/buildResumeCapabilityOptions';
import { resolveConfiguredAcpBackendId, type ResumeCapabilityOptions } from '@/agents/runtime/resumeCapabilities';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { areServerProfileIdentifiersEquivalent, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readAccountSettingsForScope } from '@/sync/domains/state/accountSettingsPersistence';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { getAcpCatalogSnapshot } from '@/sync/store/settings/acpCatalogSnapshot';

export type SessionResumeCapabilityScope = Readonly<{
    serverId?: string | null;
    accountLifetime?: ServerAccountScopeLifetime;
    machineId?: string;
}>;

/** Read the Session's Home and Machine facts without starting catalog or daemon requests. */
export function readSessionResumeCapabilityOptions(
    session: Pick<Session, 'id' | 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'serverId'>,
    input?: SessionResumeCapabilityScope,
): ResumeCapabilityOptions {
    const state = storage.getState();
    const active = captureActiveServerAccountScopeLifetime();
    const serverId = input?.serverId ?? session.serverId ?? active?.scope.serverId;
    const onActiveHome = !serverId || areServerProfileIdentifiersEquivalent(active?.scope.serverId, serverId);
    const lifetime = input?.accountLifetime
        ?? (serverId && !onActiveHome ? readCurrentServerCredentialAccountScopeLifetime(serverId) : active);
    const scope = lifetime?.isCurrent() ? lifetime.scope : null;
    const settings = scope ? readAccountSettingsForScope({
        scope: { ...scope, serverId: resolveServerProfileScopeIdForIdentifier(scope.serverId) },
        focusedScope: state.settingsScope,
        focusedSettings: state.settings,
    }) : onActiveHome ? state.settings : null;

    const metadata = readSessionOwnerMetadataView(session);
    const configuredBackendId = resolveConfiguredAcpBackendId({ metadata });
    const agentId = resolveAgentIdFromSessionMetadata(metadata);
    const machineId = scope && agentId && configuredBackendId === null
        ? input?.machineId ?? readMachineControlTargetForSession({ ...scope, sessionId: session.id })?.machineId
        : null;
    const cached = machineId ? readReusableDaemonMergedProjectionCacheEntry({
        machineId,
        serverId,
        accountLifetime: lifetime,
        sections: RESUME_AGENT_PROJECTION_SECTIONS,
    }) : null;

    return buildResumeCapabilityOptions({
        agentId,
        settings,
        acpCatalog: configuredBackendId === null ? null : getAcpCatalogSnapshot(scope),
        projection: cached?.kind === 'ready' ? cached.inputs.pluginProjectionV2 : undefined,
    });
}
