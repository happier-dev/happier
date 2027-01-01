import * as React from 'react';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createSessionFolderWorkspaceIdentityV1, type SessionSectionV1 } from '@happier-dev/protocol/sessions/organization/folders';
import type { SessionCreationKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { executeWithInPlaceApprovalReview } from '@/components/approvals/executeWithInPlaceApprovalReview';
import { useAddressedWorkspaceRefResolutionById } from '@/components/projects/detail/useWorkspaceRefById';
import { adoptSessionFolderUnderLead, describeFolderLeadRefusal, type ReadyFolderLead } from '@/components/sessions/coordinator/adoptSessionFolderUnderLead';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { confirmNewSessionFirstTurn, getFirstTurnRefusalLabelKey } from '@/components/sessions/new/navigation/presentCreatedNewSession';
import { preserveCreatedSessionDraftAfterUnacceptedFirstTurn } from '@/components/sessions/new/modules/newSessionDraftLifecycle';
import { seedNewSessionDraftV1 } from '@/components/sessions/new/newSessionDraftSeed';
import { registerNewSessionFolderLeadFollowUp } from '@/components/sessions/new/newSessionFolderLeadFollowUp';
import { demandSessionListContent } from '@/sync/domains/session/useSessionContentDemand';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildManualSessionCreationKey, executeSessionSpawnNewAction, type SessionSpawnNewActionResult } from '@/sync/ops/actions/sessionSpawnNewAction';
import { isCrewMemberFolderMissing, resolveSessionSpawnNewActionFailureMessage, resolveSessionSpawnNewResultFailureMessage } from '@/sync/ops/actions/sessionSpawnFailurePresentation';
import { useWorkspaceRefs } from '@/sync/store/hooks';
import { t } from '@/text';
import { randomUUID } from '@/platform/randomUUID';
import { VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE } from '@/voice/agent/projectVoiceConfiguredAgentTarget';

import type { WorkItem } from './workProjection';

/** Refused before anything was created because the start lacks something: a computer, an agent or a folder. */
function readMissingStart(result: Extract<SessionSpawnNewActionResult, Readonly<{ ok: false }>>): 'computer' | 'other' | null {
    // The Home refuses a removed computer before it sends anything there.
    if (result.errorCode === 'machine_unavailable' && result.effectAttempted !== true) return 'other';
    if (result.effectAttempted !== false) return null;
    if (result.errorCode === 'target_unavailable') {
        const { details } = result;
        return details && typeof details === 'object' && 'reason' in details && details.reason === 'machine_target_unavailable' ? 'computer' : 'other';
    }
    return result.errorCode === VOICE_AGENT_SELECTION_UNAVAILABLE_ERROR_CODE || isCrewMemberFolderMissing(result) ? 'other' : null;
}

type Lead = ReadyFolderLead & Readonly<{ agentId: string | null }>;
type LeadProgress = Readonly<{
    lead: Lead;
    complete: boolean;
    refusals: ReadonlyMap<string, string>;
}>;

export function useFolderWorkLeadStart(input: Readonly<{
    binding?: ServerAccountScopeLifetime;
    folderId: string;
    name: string;
    workspace?: SessionSectionV1['project'];
    partialLead?: WorkItem;
    /** The Session everybody here reports to now. */
    currentLeadId?: string;
}>) {
    const { binding, folderId, name, workspace, partialLead, currentLeadId } = input;
    const router = useRouter();
    const [progress, setProgress] = React.useState<LeadProgress | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const starting = React.useRef(false);
    const birthKey = React.useRef<SessionCreationKeyV1 | null>(null);
    const fallbackDraftId = React.useRef<string | null>(null);
    // The press answers until the members' own relations show its lead; from then on they say who leads.
    const leadSeen = React.useRef(false);
    React.useEffect(() => {
        if (!progress?.complete) return;
        if (currentLeadId === progress.lead.sessionId) leadSeen.current = true;
        else if (leadSeen.current) {
            leadSeen.current = false;
            birthKey.current = null;
            setProgress(null);
        }
    }, [currentLeadId, progress]);
    const serverId = binding?.scope.serverId;
    const resolution = useAddressedWorkspaceRefResolutionById(workspace?.t === 'workspaceRef' ? workspace.workspaceRefId : null, serverId);
    const storedRefs = useWorkspaceRefs(workspace?.t === 'workspaceScope');
    const projectRef = workspace && serverId ? createSessionFolderWorkspaceIdentityV1(
        resolution.kind === 'resolved' ? resolution.checkoutSelection.workspaceRefs : storedRefs,
        { normalizeServerId: id => areServerProfileIdentifiersEquivalent(id, serverId) ? serverId : id },
    )(serverId, workspace).projectKey : undefined;
    const checkout = workspace?.t === 'workspaceScope' ? workspace : resolution.kind === 'resolved' ? resolution.ref : undefined;
    const machineId = checkout?.machineId ?? (workspace?.t === 'managedSessions' ? workspace.machineId : undefined);
    const directory = checkout?.machineId ? checkout.rootPath : undefined;

    const press = async () => {
        if (!binding?.isCurrent() || starting.current || progress?.complete) return;
        const { scope } = binding;
        const words = t('sessionWork.folder.leadInstruction');
        starting.current = true;
        setBusy(true);
        setError(null);
        const adopt = async (lead: Lead, signal?: AbortSignal) => {
            if (!binding.isCurrent()) return;
            setProgress(current => current ?? { lead, complete: false, refusals: new Map() });
            try {
                await demandSessionListContent([{ serverId: scope.serverId, sessionId: lead.sessionId }]);
                if (!binding.isCurrent()) return;
                const outcome = await adoptSessionFolderUnderLead({ ...scope, folderId }, async () => lead, signal, { unmanagedOnly: true });
                if (!binding.isCurrent()) return;
                if (outcome.kind !== 'finished') {
                    if (outcome.kind === 'unavailable') setError(t('common.requestFailed'));
                    return;
                }
                const refusals = new Map(outcome.rows.flatMap(row => row.kind === 'refused' ? [[row.sessionId, describeFolderLeadRefusal(row.refusal)] as const] : []));
                setProgress({ lead, complete: outcome.rows.every(row => row.kind === 'applied'), refusals });
            } catch {
                if (binding.isCurrent()) setError(t('common.requestFailed'));
            }
        };
        const openDraft = () => {
            if (!binding.isCurrent()) return;
            const draftId = fallbackDraftId.current ?? seedNewSessionDraftV1({ scope, seed: { sessionName: name, prompt: { text: words, mode: 'replace' } } });
            if (!draftId) {
                setError(t('newSession.failedToStart'));
                return;
            }
            if (!fallbackDraftId.current) {
                fallbackDraftId.current = draftId;
                const unregister = registerNewSessionFolderLeadFollowUp(draftId, binding, async created => {
                    unregister();
                    fallbackDraftId.current = null;
                    await adopt({ sessionId: created.sessionId, serverId: created.sessionTarget.serverId, agentId: null }, created.signal);
                });
            }
            router.push({ pathname: '/new', params: {
                ...buildNewSessionLaunchRouteParams({ draftId, targetServerId: scope.serverId, sectionId: folderId, machineId, directory, directoryKind: workspace?.t === 'managedSessions' ? 'managed' : null }),
                draftServerId: scope.serverId, draftAccountId: scope.accountId,
            } });
        };
        try {
            if (progress) {
                await adopt(progress.lead);
                return;
            }
            if (partialLead?.open.kind === 'session') {
                await adopt({ sessionId: partialLead.open.sessionId, serverId: scope.serverId, agentId: partialLead.agentId ?? null });
                return;
            }
            if (fallbackDraftId.current || (!directory && !projectRef && workspace?.t !== 'managedSessions')) {
                openDraft();
                return;
            }
            const creationKey = birthKey.current ??= buildManualSessionCreationKey(randomUUID());
            let dismissed = false;
            let agentId: string | null = null;
            const start = (onCheckout: boolean) => executeWithInPlaceApprovalReview({
                actionId: SESSION_SPAWN_NEW_ACTION_ID_V1,
                onDismissed: () => { dismissed = true; },
                execute: (executor, signal) => executeSessionSpawnNewAction({
                    creationKey, title: name, initialInput: { text: words }, organizationPlacement: { folderId, tagIds: [] },
                    ...((!projectRef || onCheckout) && machineId ? { executionTarget: { serverId: scope.serverId, machineId } } : {}),
                    ...(directory ? { directory: { kind: 'path', path: directory } }
                        : workspace?.t === 'managedSessions' ? { directory: { kind: 'managed' } } : {}),
                    ...(projectRef ? { projectContext: { projectRef } } : {}),
                }, { surface: 'ui', serverId: scope.serverId, expectedAccountId: scope.accountId, actionRequestId: creationKey, signal,
                    onSessionCreationPrepared: ({ agentTarget }) => { agentId = agentTarget?.identity.localId ?? null; },
                }, executor),
            });
            // The Project's own choice of computer goes first; without one, it's the computer that has the folder.
            let result = await start(false);
            if (!dismissed && binding.isCurrent() && !result.ok && projectRef && machineId && readMissingStart(result) === 'computer') result = await start(true);
            if (dismissed || !binding.isCurrent()) return;
            if (!result.ok) {
                if (result.effectAttempted === false) birthKey.current = null;
                if (readMissingStart(result)) openDraft();
                else setError(resolveSessionSpawnNewActionFailureMessage(result));
                return;
            }
            const spawn = result.result;
            if (spawn.type !== 'success') {
                if (spawn.type !== 'pending') birthKey.current = null;
                setError(resolveSessionSpawnNewResultFailureMessage(spawn));
                return;
            }
            const disposition = await confirmNewSessionFirstTurn({ sessionId: spawn.sessionId, authorScope: scope, text: words }, spawn.initialInput);
            if (!binding.isCurrent()) return;
            if (disposition.status !== 'accepted' && disposition.status !== 'alreadyAccepted') {
                preserveCreatedSessionDraftAfterUnacceptedFirstTurn({ scope, sessionId: spawn.sessionId, draftText: words });
                setError(t(getFirstTurnRefusalLabelKey(disposition) ?? 'newSession.initialInputNotConfirmed'));
                return;
            }
            await adopt({ sessionId: spawn.sessionId, serverId: spawn.executionTarget.serverId, agentId });
        } catch {
            if (binding.isCurrent()) setError(t('newSession.failedToStart'));
        } finally {
            starting.current = false;
            setBusy(false);
        }
    };
    return { progress, error, busy, press };
}
