import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { readMachineControlTargetForSession } from '@/sync/ops/sessionMachineTarget';
import { getStorage } from '@/sync/domains/state/storage';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import type { AutomationSubjectContextV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { readBoundApprovalProfile } from '@/sync/engine/settings/approvalProfileCatalog';
import type { LazyActionAccountContext } from './actionAccountContext';

export function readUiActionSessionOrigin(serverId: string, sessionId: string) {
    const state = getStorage().getState();
    const full = state.sessions[sessionId];
    const exactFull = full && areServerProfileIdentifiersEquivalent(full.serverId, serverId) ? full : null;
    const row = exactFull ? null : readSessionListRowForServerId(state.sessionListRowsByServerId, serverId, sessionId);
    return {
        projectKey: exactFull?.projectKey ?? row?.projectKey,
        metadata: exactFull ? readSessionOwnerMetadataView(exactFull) : row ? readSessionListRenderableOwnerMetadataView(row) : null,
    };
}

/** The existing origin-fact port reads the captured Account's exact cached Session. */
export function createUiActionExecutionOriginContextPreparer(
    account: (Pick<LazyActionAccountContext, 'serverId' | 'serverIdentityId'>
        & Partial<Pick<LazyActionAccountContext, 'readArtifactContents' | 'assertCurrent'>>) | null | undefined,
): NonNullable<ActionExecutorDeps['prepareApprovalExecutionOriginContext']> {
    return async ({ targetSessionId, signal }) => {
        const subjects: AutomationSubjectContextV1[] = [];
        if (targetSessionId && account?.serverId && account.serverIdentityId) {
            const { projectKey, metadata } = readUiActionSessionOrigin(account.serverId, targetSessionId);
            const machineId = resolveSessionMachineId(metadata);
            if (projectKey) subjects.push({ role: 'context', subject: { kind: 'project', serverId: account.serverIdentityId, projectKey } });
            if (machineId) subjects.push({ role: 'context', subject: { kind: 'machine', serverId: account.serverIdentityId, machineId } });
            const approvalProfileId = metadata ? resolveSessionApprovalProfileReferenceV1(metadata) : null;
            if (approvalProfileId && 'readArtifactContents' in account && typeof account.readArtifactContents === 'function'
                && 'assertCurrent' in account && typeof account.assertCurrent === 'function') {
                try {
                    const bound = await readBoundApprovalProfile(
                        account as Parameters<typeof readBoundApprovalProfile>[0],
                        approvalProfileId,
                        signal,
                    );
                    if (bound.resolution.status === 'available') {
                        subjects.push({ role: 'context', subject: {
                            kind: 'approvalProfile',
                            serverId: account.serverIdentityId,
                            profileId: bound.resolution.requestedId,
                        } });
                    }
                } catch {
                    account.assertCurrent();
                    signal?.throwIfAborted();
                }
            }
        }
        return {
            ...(account?.serverIdentityId ? { serverIdentityId: account.serverIdentityId } : {}),
            ...(targetSessionId ? { defaultSessionMachineId: readMachineControlTargetForSession(account?.serverId
                ? { sessionId: targetSessionId, serverId: account.serverId } : targetSessionId)?.machineId ?? '' } : {}),
            ...(subjects.length ? { automationSubjects: subjects } : {}),
        };
    };
}
