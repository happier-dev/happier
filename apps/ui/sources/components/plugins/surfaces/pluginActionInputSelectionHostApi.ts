import {
    PluginUiLaunchInputV1Schema,
    PluginUiSelectActionInputRequestV1Schema,
    describePluginUiSelectActionInputRefusalV1,
    PluginUiSelectActionInputResultV1Schema,
    PluginUiJsonValueV1Schema,
    type PluginUiHostApiErrorCodeV1,
    type PluginUiJsonObjectV1,
    type PluginUiJsonValueV1,
    type PluginUiTargetedContributionsV1,
} from '@happier-dev/protocol/plugins/ui';
import { randomUUID } from '@/platform/randomUUID';

import { registerHostSelectedActionSessionAddressV1 } from '@happier-dev/protocol/actions/executor/sessionTargets';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionTargetV1';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import type { PluginUiProjectionModel } from '@/sync/domains/plugins/ui/projection';
import {
    createPluginContributedActionController,
    refuseUnreadableMachineDeclarations,
    type PluginContributedActionCurrentSnapshot,
    type PluginContributedActionHostFacts,
    type PluginContributedActionConnectedAccountOptionsTransport,
    type PluginContributedActionSelectionOutcome,
} from '@/components/plugins/actions/pluginContributedActionController';
import type { SessionSelectionPageReader } from '@/components/sessions/selection/readSessionSelectionPage';
import { presentSessionAddressSelection } from '@/components/sessions/transcript/messageSelection/presentSessionAddressSelection';
import type { PopoverAnchor } from '@/components/ui/popover';
import type { ConnectSheetAccountResult } from '@/components/settings/connectedServices/setup/ConnectedServiceSetupModal';
import { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '@happier-dev/protocol/actions/notificationConfigurationActionIds';
import { presentNotificationDestinationSelection } from '@/components/plugins/actions/presentNotificationDestinationSelection';
import {
    composeSessionServerStartDraft,
    type SessionServerStartDraftTarget,
    type SessionServerStartDraftComposerOutcome,
} from '@/components/sessions/new/serverStartDraftComposer';
import { mergeAbortSignals } from '@/utils/runtime/abortSignals';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';

import {
    createPluginSurfaceHostApiError,
    type PluginSurfaceHostApiMethodHandler,
    type PluginSurfaceHostApiRequestOptions,
} from './createPluginSurfaceHostApi';
import type { PluginSurfaceContributedActionDescriptorResolver } from './pluginSurfaceActionDispatch';
import { createPluginSurfaceActionFailurePayload } from './actionFailure';
import { projectPluginActionInputSelectionFacts } from './pluginActionInputSelectionFacts';
export { projectPluginActionInputSelectionFacts } from './pluginActionInputSelectionFacts';

function errorPayload(
    code: PluginUiHostApiErrorCodeV1,
    diagnostic: string,
): PluginUiJsonValueV1 {
    return createPluginSurfaceHostApiError(code, [diagnostic]);
}

function selectionFailure(
    outcome: Exclude<PluginContributedActionSelectionOutcome, Readonly<{ kind: 'direct' | 'form' }>>,
): PluginUiJsonValueV1 {
    if (outcome.kind === 'stale') return errorPayload('stale_surface', outcome.reason);
    if (outcome.failure) return createPluginSurfaceActionFailurePayload(outcome.failure);
    switch (outcome.reason) {
        case 'invalid_input':
        case 'invalid_draft':
            return errorPayload('invalid_payload', outcome.reason);
        case 'action_not_found':
        case 'action_ambiguous':
        case 'secret_input_unsupported':
        case 'connected_account_ambiguous':
        case 'host_unavailable':
        case 'submission_in_flight':
        case 'action_not_loaded':
            return errorPayload('unavailable', outcome.reason);
    }
}

function readBoundedSelectionResult(value: unknown): PluginUiJsonValueV1 {
    const parsed = PluginUiSelectActionInputResultV1Schema.safeParse(value);
    if (!parsed.success) {
        return errorPayload('invalid_payload', 'select_action_input_result_invalid');
    }
    if (
        parsed.data.kind === 'submitted'
        && !PluginUiLaunchInputV1Schema.safeParse(parsed.data.input).success
    ) {
        return errorPayload('invalid_payload', 'select_action_input_result_invalid');
    }
    // The selector result is schema-valid but its TypeScript projection keeps
    // optional draft fields as `undefined`. Reparse through the actual Host API
    // JSON boundary so the generic handler never leaks a non-JSON shape.
    const json = PluginUiJsonValueV1Schema.safeParse(parsed.data);
    return json.success
        ? json.data
        : errorPayload('invalid_payload', 'select_action_input_result_invalid');
}

export type PluginSessionServerStartDraftComposer = (params: Readonly<{
    serverId: string;
    draft?: PluginUiJsonObjectV1;
    signal?: AbortSignal;
    isCurrent: () => boolean;
    target?: SessionServerStartDraftTarget;
    anchor?: PopoverAnchor;
}>) => Promise<SessionServerStartDraftComposerOutcome>;

function sessionComposerFailure(
    outcome: Exclude<SessionServerStartDraftComposerOutcome, Readonly<{ kind: 'submitted' | 'cancelled' }>>,
): PluginUiJsonValueV1 {
    if (outcome.kind === 'stale') return errorPayload('stale_surface', outcome.reason);
    return errorPayload(outcome.kind === 'invalid' ? 'invalid_payload' : 'unavailable', outcome.reason);
}

async function composeDefaultSessionServerStartDraft(params: Parameters<PluginSessionServerStartDraftComposer>[0]): Promise<SessionServerStartDraftComposerOutcome> {
    // The modal is Session-owned and loaded only after the literal host request
    // has passed its closed Protocol boundary. It cannot receive a contributed
    // Action, selector, or dispatcher.
    try {
        const { presentSessionServerStartDraftComposer } = await import(
            '@/components/sessions/new/serverStartDraftComposerPresentation'
        );
        return await composeSessionServerStartDraft({
            draft: params.draft,
            signal: params.signal,
            isCurrent: params.isCurrent,
            target: params.target,
            selectTarget: async () => {
                const { presentSessionServerStartDraftMachineSelection } = await import(
                    '@/components/sessions/new/serverStartDraftMachineSelection'
                );
                return presentSessionServerStartDraftMachineSelection(params.serverId, params.anchor);
            },
            selectPlacement: async candidates => {
                const { presentNewSessionPlacementSelection } = await import(
                    '@/components/sessions/new/presentNewSessionPlacementSelection'
                );
                return presentNewSessionPlacementSelection(candidates, params.anchor);
            },
            // The machine the composition is FOR, which the seed may have
            // named — not the one this surface is mounted on.
            present: ({ seed, target }) => presentSessionServerStartDraftComposer({ seed, target, anchor: params.anchor }),
        });
    } catch {
        return { kind: 'unavailable', reason: 'presentation_unavailable' };
    }
}

/**
 * Producer for target-scoped Host API `selectActionInput`.
 *
 * The handler borrows the one target-filtered cold-admission snapshot together
 * with already-bound machine/Account facts and normalized Action metadata. It
 * opens the incumbent host form and returns only the selected input; it never
 * reaches the Action dispatcher or falls back to a global Action lookup.
 */
type PluginActionInputSelectionBinding = Readonly<{
    pluginProjectionById?: Readonly<Record<string, PluginProjectionEntry>>;
    /** Exact mounted projection used only to resolve Action presentation text. */
    pluginUiProjection?: PluginUiProjectionModel | null;
    targetedContributions?: PluginUiTargetedContributionsV1 | null;
    /** The target read's unreadable Machine answer; carried unchanged to the controller snapshot. */
    machineDeclarationReadFailure?: PluginContributedActionCurrentSnapshot['machineDeclarationReadFailure'];
    /**
     * The mount's current raw V2 Action resolver. The generic controller needs
     * it to read an admitted operation's declared execution realm: without it
     * an unknown target reads as daemon-owned and a client Action's form is
     * presented before its executable registration has committed.
     */
    resolveContributedAction?: PluginSurfaceContributedActionDescriptorResolver;
    host: PluginContributedActionHostFacts;
    isCurrent: () => boolean;
    present?: typeof presentActionInputForm;
    anchor?: PopoverAnchor;
    resolveConnectedAccountOptions?: PluginContributedActionConnectedAccountOptionsTransport;
    composeSessionServerStartDraft?: PluginSessionServerStartDraftComposer;
}>;

/** Semantic input-selection owner, also borrowed by unmounted client Actions. */
export function createPluginActionInputSelector(input: PluginActionInputSelectionBinding) {
    const present = input.present ?? presentActionInputForm;
    const selectionFacts = projectPluginActionInputSelectionFacts({
        pluginProjectionById: input.pluginProjectionById,
        pluginUiProjection: input.pluginUiProjection,
        targetedContributions: input.targetedContributions,
        targetPluginId: input.host.targetPluginId,
    });
    return async (payload: unknown, options?: PluginSurfaceHostApiRequestOptions, requestId?: string) => {
        const parsed = PluginUiSelectActionInputRequestV1Schema.safeParse(payload);
        if (!parsed.success) {
            const refusal = describePluginUiSelectActionInputRefusalV1(parsed.error.issues, requestId ?? randomUUID());
            return createPluginSurfaceHostApiError(refusal.code, ['select_action_input_request_invalid'], undefined, refusal);
        }
        const mergedSignal = mergeAbortSignals([input.host.signal, options?.signal]);
        const signal = mergedSignal.signal;
        let selectedSessionAddress: ActionSessionAddressV1 | undefined;
        try {
            const result = await (async (): Promise<PluginUiJsonValueV1> => {
                if (signal?.aborted) return errorPayload('unavailable', 'select_action_input_aborted');
                if ('hostAction' in parsed.data) {
                    if (parsed.data.hostAction.projection === 'taskParticipant' && 'people' in parsed.data) {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                        if (!lifetime || !serverId
                            || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        const { presentTaskParticipantSelection } = await import(
                            '@/components/sessions/authoring/presentTaskParticipantSelection'
                        );
                        if (signal?.aborted) return { kind: 'cancelled' };
                        if (!lifetime.isCurrent() || !input.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                        const presentation = presentTaskParticipantSelection(lifetime, parsed.data, input.anchor);
                        const retirement = lifetime.onRetire(presentation.close);
                        signal?.addEventListener('abort', presentation.close, { once: true });
                        if (signal?.aborted) presentation.close();
                        try {
                            const choice = await presentation.result;
                            if (!lifetime.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                            return readBoundedSelectionResult(choice);
                        } finally {
                            retirement.dispose();
                            signal?.removeEventListener('abort', presentation.close);
                        }
                    }
                    if (parsed.data.hostAction.projection === 'machineTarget') {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                        if (!lifetime || !serverId
                            || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        const { presentSessionServerStartDraftMachineSelection } = await import(
                            '@/components/sessions/new/serverStartDraftMachineSelection'
                        );
                        if (signal?.aborted) return { kind: 'cancelled' };
                        if (!lifetime.isCurrent() || !input.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                        const presentation = presentSessionServerStartDraftMachineSelection(serverId, input.anchor);
                        const cancel = () => presentation.close();
                        signal?.addEventListener('abort', cancel, { once: true });
                        if (signal?.aborted) cancel();
                        try {
                            const choice = await presentation.result;
                            return choice === null ? { kind: 'cancelled' }
                                : readBoundedSelectionResult({ kind: 'machineTarget',
                                    target: { serverId: choice.serverId, machineId: choice.machineId },
                                    machineDisplayName: choice.machineDisplayName });
                        } finally {
                            signal?.removeEventListener('abort', cancel);
                        }
                    }
                    if (parsed.data.hostAction.projection === 'workflowPlacement') {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                        if (!lifetime || !serverId
                            || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        const { presentWorkflowRunPlacementSelection } = await import(
                            '@/components/workflows/run/presentWorkflowRunPlacementSelection'
                        );
                        if (signal?.aborted) return { kind: 'cancelled' };
                        if (!lifetime.isCurrent() || !input.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                        const presentation = presentWorkflowRunPlacementSelection(lifetime, input.anchor);
                        signal?.addEventListener('abort', presentation.close, { once: true });
                        try {
                            const project = await presentation.result;
                            return project === null ? { kind: 'cancelled' }
                                : readBoundedSelectionResult({ kind: 'workflowPlacement', project });
                        } finally {
                            signal?.removeEventListener('abort', presentation.close);
                        }
                    }
                    if (parsed.data.hostAction.projection === 'artifactOwner' && 'purpose' in parsed.data) {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                        if (!lifetime || !serverId || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        const { selectArtifactDestination } = await import('@/components/artifacts/owner/ArtifactCopyDestinationSheet');
                        const selected = await selectArtifactDestination({ lifetime, purpose: parsed.data.purpose,
                            initialOwner: parsed.data.owner, isCurrent: input.isCurrent, signal, anchor: input.anchor });
                        return readBoundedSelectionResult(selected);
                    }
                    if (parsed.data.hostAction.projection === 'artifactFolder') {
                        const { presentArtifactFolderSelection } = await import('@/components/artifacts/presentArtifactFolderSelection');
                        const selected = await presentArtifactFolderSelection({ host: input.host, signal,
                            folderId: 'folderId' in parsed.data ? parsed.data.folderId : undefined,
                            isCurrent: input.isCurrent, present, anchor: input.anchor });
                        return selected.kind === 'unavailable'
                            ? errorPayload('unavailable', selected.reason) : readBoundedSelectionResult(selected);
                    }
                    if (parsed.data.hostAction.action === NOTIFICATION_NOTIFY_ME_ACTION_ID) {
                        const selected = await presentNotificationDestinationSelection({ host: input.host,
                            channelId: 'channelId' in parsed.data ? parsed.data.channelId : undefined,
                            target: 'target' in parsed.data ? parsed.data.target : undefined,
                            signal, isCurrent: input.isCurrent,
                            present, anchor: input.anchor });
                        return selected.kind === 'unavailable'
                            ? errorPayload('unavailable', selected.reason) : readBoundedSelectionResult(selected);
                    }
                    if ('approvalProfileId' in parsed.data) {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                        if (!lifetime || !serverId
                            || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        if (!lifetime.isCurrent() || !input.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                        const { presentApprovalProfileSelection } = await import('@/components/approvals/presentApprovalProfileSelection');
                        if (signal?.aborted) return { kind: 'cancelled' };
                        if (!lifetime.isCurrent() || !input.isCurrent()) return errorPayload('stale_surface', 'host_retired');
                        const presentation = presentApprovalProfileSelection(lifetime.scope, parsed.data.approvalProfileId, input.anchor);
                        const cancel = () => presentation.close();
                        signal?.addEventListener('abort', cancel, { once: true });
                        if (signal?.aborted) cancel();
                        try {
                            const choice = await presentation.result;
                            return choice === null ? { kind: 'cancelled' } : readBoundedSelectionResult(choice);
                        } finally {
                            signal?.removeEventListener('abort', cancel);
                        }
                    }
                    if ('projectQuery' in parsed.data) {
                        const lifetime = input.host.accountLifetime;
                        if (!lifetime) return errorPayload('unavailable', 'host_unavailable');
                        const { presentNewSessionPlacementSelection } = await import(
                            '@/components/sessions/new/presentNewSessionPlacementSelection'
                        );
                        let empty = false;
                        const query = parsed.data.projectQuery;
                        const presentation = presentNewSessionPlacementSelection({ query, lifetime,
                            ...(query.kind === 'saved' ? { onEmpty: () => { empty = true; } } : {}),
                        }, input.anchor);
                        const cancel = () => presentation.close();
                        signal?.addEventListener('abort', cancel, { once: true });
                        if (signal?.aborted) cancel();
                        try {
                            const candidate = await presentation.result;
                            if (empty) return errorPayload('unavailable', 'saved_projects_empty');
                            if (candidate === null) return { kind: 'cancelled' };
                            return parsed.data.hostAction.projection === 'projectCheckout'
                                ? readBoundedSelectionResult({ kind: 'projectCheckout', checkout: {
                                    serverId: candidate.serverId,
                                    workspaceId: 'id' in candidate.projectKey ? candidate.projectKey.id : undefined,
                                    machineId: candidate.machineId, rootPath: candidate.rootPath,
                                } })
                                : readBoundedSelectionResult({ kind: 'sessionPlacement', candidate });
                        } finally {
                            signal?.removeEventListener('abort', cancel);
                        }
                    }
                    const isSessionAddressRequest = (
                        data: typeof parsed.data,
                    ): data is Extract<typeof parsed.data, { hostAction: { action: 'session.transcript.get' } }> =>
                        'hostAction' in data && data.hostAction.action === 'session.transcript.get';
                    if (isSessionAddressRequest(parsed.data)) {
                        const lifetime = input.host.accountLifetime;
                        const serverId = resolveServerProfileScopeIdForIdentifier(lifetime?.scope.serverId);
                        if (!lifetime || !serverId
                            || resolveServerProfileScopeIdForIdentifier(input.host.serverId) !== serverId) {
                            return errorPayload('unavailable', 'host_unavailable');
                        }
                        const query = parsed.data.sessionCandidateQuery;
                        const readPage: SessionSelectionPageReader | undefined = query === undefined ? undefined : {
                            serverId,
                            async read(cursor, pageSignal) {
                                const { createSessionSelectionPageReader } = await import(
                                    '@/components/sessions/selection/readSessionSelectionPage'
                                );
                                return createSessionSelectionPageReader({ ...lifetime.scope, serverId }, query).read(cursor, pageSignal);
                            },
                        };
                        const presentation = presentSessionAddressSelection(serverId, input.anchor, undefined, parsed.data.sessionCandidates, readPage);
                        const cancel = () => presentation.close();
                        signal?.addEventListener('abort', cancel, { once: true });
                        if (signal?.aborted) cancel();
                        try {
                            const selected = await presentation.result;
                            if (!selected || selected.kind !== 'existingSession') return { kind: 'cancelled' };
                            selectedSessionAddress = { serverId: selected.serverId, sessionId: selected.sessionId };
                            return readBoundedSelectionResult({ kind: 'sessionAddress', session: selectedSessionAddress });
                        } finally {
                            signal?.removeEventListener('abort', cancel);
                        }
                    }
                    if (parsed.data.hostAction.action === 'review.start' && 'sessionId' in parsed.data) {
                        if (!input.host.accountLifetime) return errorPayload('unavailable', 'host_unavailable');
                        const serverId = parsed.data.serverId ?? input.host.accountLifetime?.scope.serverId;
                        if (!serverId) return errorPayload('unavailable', 'host_unavailable');
                        const { presentReviewExecutionRunLaunchSelection } = await import(
                            '@/components/sessions/runs/launcher/reviewExecutionRunLaunchSelection'
                        );
                        const presentation = presentReviewExecutionRunLaunchSelection({ sessionId: parsed.data.sessionId,
                            serverId, draft: parsed.data.draft, projection: parsed.data.hostAction.projection,
                            capturedSubjectLabel: 'capturedSubjectLabel' in parsed.data ? parsed.data.capturedSubjectLabel : undefined,
                            isCurrent: input.isCurrent, anchor: input.anchor });
                        const cancel = () => presentation.close();
                        signal?.addEventListener('abort', cancel, { once: true });
                        if (signal?.aborted) cancel();
                        try {
                            const selected = await presentation.result;
                            if (!selected) return { kind: 'cancelled' };
                            return readBoundedSelectionResult(selected);
                        } finally {
                            signal?.removeEventListener('abort', cancel);
                        }
                    }
                    const lifetime = input.host.accountLifetime;
                    const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
                    if (!lifetime || !serverId
                        || serverId !== resolveServerProfileScopeIdForIdentifier(lifetime.scope.serverId)) {
                        return errorPayload('unavailable', 'host_unavailable');
                    }
                    const machineId = typeof input.host.machineId === 'string' ? input.host.machineId.trim() : '';
                    const composer = input.composeSessionServerStartDraft ?? composeDefaultSessionServerStartDraft;
                    const draft = 'draft' in parsed.data ? parsed.data.draft : undefined;
                    const outcome = await composer({
                        serverId,
                        ...(draft === undefined ? {} : { draft }),
                        ...(signal ? { signal } : {}),
                        isCurrent: input.isCurrent,
                        ...(machineId ? { target: { serverId, machineId } } : {}),
                        anchor: input.anchor,
                    });
                    if (outcome.kind === 'submitted') {
                        return readBoundedSelectionResult({ kind: 'serverStartDraft', draft: outcome.draft });
                    }
                    if (outcome.kind === 'cancelled') return outcome;
                    return sessionComposerFailure(outcome);
                }

                const pluginProjectionById = selectionFacts.pluginProjectionById;
                const targetedContributions = selectionFacts.targetedContributions;
                if (!selectionFacts.hasPluginProjection || !targetedContributions) {
                    // A Machine that refuses every read also leaves no Action catalogue: its cause says why.
                    const readFailure = input.machineDeclarationReadFailure;
                    if (readFailure && readFailure.machineId === input.host.machineId) {
                        return selectionFailure(refuseUnreadableMachineDeclarations(readFailure));
                    }
                    return errorPayload('unavailable', 'host_unavailable');
                }
                const controller = createPluginContributedActionController({
                    resolveCurrent: () => ({
                        pluginProjectionById,
                        targetedContributions,
                        pluginUiProjection: selectionFacts.pluginUiProjection,
                        machineDeclarationReadFailure: input.machineDeclarationReadFailure ?? null,
                        ...(input.resolveContributedAction
                            ? { resolveContributedAction: input.resolveContributedAction }
                            : {}),
                        host: {
                            ...input.host,
                            ...(signal ? { signal } : {}),
                            isCurrent: input.isCurrent,
                        },
                    }),
                    ...(input.resolveConnectedAccountOptions
                        ? { resolveConnectedAccountOptions: input.resolveConnectedAccountOptions }
                        : {}),
                });
                const targeted = parsed.data;
                const selectTargeted = async (): Promise<PluginUiJsonValueV1> => {
                    const selected = await controller.selectActionInput(targeted);
                    if (selected.kind !== 'form' && selected.kind !== 'direct') {
                        return selectionFailure(selected);
                    }
                    if (selected.kind === 'direct') {
                        return readBoundedSelectionResult(selected.result);
                    }

                    let connecting: Promise<ConnectSheetAccountResult> | undefined;
                    present({ form: selected.form, anchor: input.anchor, onConnectAccount: value => { connecting = value; },
                        ...(signal ? { signal } : {}), pickerContext: {
                        serverId: input.host.serverId,
                        machineId: input.host.machineId,
                        ...(input.host.accountLifetime ? { accountLifetime: input.host.accountLifetime } : {}),
                    } });
                    const readSelectionResult = async (): Promise<PluginUiJsonValueV1> => {
                        const result = await selected.result;
                        if (result.kind === 'unavailable' || result.kind === 'stale') {
                            return selectionFailure(result);
                        }
                        // The form stepped aside to connect an account: the same setup goes on with it.
                        if (result.kind === 'cancelled' && connecting && (await connecting).kind !== 'dismissed' && !signal?.aborted) {
                            return await selectTargeted();
                        }
                        return readBoundedSelectionResult(result);
                    };
                    if (!signal) return await readSelectionResult();
                    let detachAbort: () => void = () => undefined;
                    const aborted = new Promise<PluginUiJsonValueV1>((resolve) => {
                        const onAbort = () => {
                            selected.form.retire();
                            resolve(errorPayload(
                                'unavailable',
                                'select_action_input_aborted',
                            ));
                        };
                        if (signal.aborted) {
                            onAbort();
                        } else {
                            signal.addEventListener('abort', onAbort, { once: true });
                            detachAbort = () => signal.removeEventListener('abort', onAbort);
                        }
                    });
                    try {
                        return await Promise.race([readSelectionResult(), aborted]);
                    } finally {
                        detachAbort();
                        selected.form.retire();
                    }
                };
                return await selectTargeted();
            })();
            const hostIsCurrent = input.isCurrent()
                && input.host.isCurrent?.() !== false
                && input.host.accountLifetime?.isCurrent() !== false;
            if (!hostIsCurrent) return errorPayload('stale_surface', signal?.aborted ? 'select_action_input_aborted' : 'host_retired');
            if (signal?.aborted) return errorPayload('unavailable', 'select_action_input_aborted');
            if (selectedSessionAddress && input.host.accountLifetime && input.host.targetPluginId) {
                registerHostSelectedActionSessionAddressV1(input.host.accountLifetime, input.host.targetPluginId, selectedSessionAddress);
            }
            return result;
        } finally {
            mergedSignal.dispose();
        }
    };
}

/** The mounted transport borrows the same selector without creating an executor. */
export function createPluginActionInputSelectionHostApiHandler(input: PluginActionInputSelectionBinding): PluginSurfaceHostApiMethodHandler {
    const select = createPluginActionInputSelector(input);
    return (request, options) => request.method === 'selectActionInput'
        ? select(request.payload, options, request.requestId)
        : errorPayload('unsupported_method', 'select_action_input_method_mismatch');
}
