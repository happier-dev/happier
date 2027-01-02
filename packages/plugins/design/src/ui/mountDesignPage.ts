import { flushSync } from 'react-dom';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { readHostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { designImplementMessage, prepareMix, prepareMixMedia } from '../actions/designMixDraft.js';
import type { DesignRepoRef } from '../actions/designRepoContracts.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { buildQualifiedPluginContributionKey, computeCanonicalDomainSeparatedDigest, isPluginError, isRecord, PluginError, readPluginErrorRequestIdV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, DiscussionListResultV1Schema, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema, hasResourceAccessLevelV1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { PluginUiActionOperationHostReadResultV1ProtocolSchema, projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ProjectsListOutputV1Schema, ProjectPagesListOutputV1Schema, PROJECT_SOURCE_READ_ACTION_ID_V1, ProjectSourceV1Schema, readProjectDesignSystemAttachmentV1 } from '@happier-dev/plugin-sdk/actions';
import { DesignPreferencesSchema } from '../actions/designWorkBreakpoints.js';
import type { DesignRepoBuildSelectionV1 } from '../artifacts/designBuildManifestV1.js';
import type { DesignRepoBuildEditorSource } from './mountDesignEditor.js';
import { designRepoBuildArtifactId, PreparedDesignRepoBuildSchema, readDesignRepoBuildSource } from '../artifacts/designRepoBuildSource.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { designBrowserMedia } from '../render/designBrowserMedia.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { DesignImprovementRoundIdentitySchema, designDisplayedRevision, sameDesignRevision, writeDisplayedDesignChoice,
    type DesignImprovementRoundIdentity, type ReportDisplayedDesignChoiceFailure } from './designDisplayedRevision.js';
import { watchDesignAppearance } from './designAppearance.js';
import { listDesignArtifacts, readDesignWorkDocument } from './designArtifactReads.js';
import { duplicateDesignArtifact } from './designArtifactWrites.js';
import { createDesignExpressionHost } from './designExpressionHost.js';
import { designEditorChrome, mountDesignEditor, type DesignArtifactEditorOpened, type DesignEditorMountInput, type DesignRefinementNote } from './mountDesignEditor.js';
import { DESIGN_PAGE_ID, DESIGN_DETAILS_ID, DESIGN_HOME_ID, DESIGN_PANEL_CARD_ID, DESIGN_PROJECT_REPO_FILE_VIEWER_ID, DESIGN_SESSION_REPO_FILE_VIEWER_ID } from './designPage.js';
import { designStudioRepoWorkPath, designStudioSystemPath, designStudioWorkPath, openDesignStudio, readDesignRepoEvidence, readDesignSocialDraft, readDesignStudioOwner, readDesignStudioProject, readDesignStudioProposal, readDesignStudioRoute, readDesignStudioStarter, readDesignStudioSystemTab, readDesignStudioWorkspaceFile, readDesignStudioVisitorImprovement, type DesignStudioProposal, type PublishedDesignSystemScope, readDesignStudioBuilt, type DesignStudioBuilt } from './designStudioRoutes.js';
import { readRepoDesignEditor } from './repoDesignEditor.js';
import { followDesignHandoffApproval } from './editor/designMarkupHandoff.js';
import { designMixApplyInput, designMixPartKey, type DesignMixPart } from './editor/designNavigation.js';
import { designWorkWithEffectiveViewports } from './editor/designWorkProjection.js';
import type { DesignPanelMix } from './designPanelCard.js';
import type { DesignPanelCandidateSelection } from './mountDesignPanelWidget.js';
import { designFrameBuildKey, designMixDraftSaveFailure, designPanelMixDraft, type DesignPanelMixDraft } from './designPanelMixDraft.js';
import { createDesignPanelStartControl } from './designPanelStartControl.js';
import { createDesignExploreComposer } from './designExploreComposer.js';
import { designActionFailureWords, designBuildRecord, designCheckoutOfflineMessage, designMarkupApprovalInbox, type DesignHandoff, errorMessage, isDesignCheckoutOffline, presentDesignActionFailure, presentDesignHandoff, readDesignHandoff, readableDesignMessage, refusalText, sayRefusedDesignActions } from './designMessages.js';
import { mountDesignStudioView, type DesignStudioView } from './systems/mountDesignStudioViews.js';
import { fileDesignArtifact } from './designArtifactFolder.js';
import { say } from './designText.js';
import { prepareDesignVisitorTestHandoff, type DesignVisitorTestSelection } from '../actions/designVisitorTest.js';

/** A mount may retire while an issued host read still has no receipt. */
async function untilReadRetires<T>(read: Promise<T>, signal: AbortSignal): Promise<T> {
    let retire!: () => void;
    const retired = new Promise<never>((_, reject) => {
        retire = () => reject(signal.reason);
        if (signal.aborted) retire();
        else signal.addEventListener('abort', retire, { once: true });
    });
    try { return await Promise.race([read, retired]); }
    finally { signal.removeEventListener('abort', retire); }
}

/** The mounted editor shares the page's operation observation owner. */
export function createDesignBackgroundRemovalWatcher(hostApi: RenderContext['hostApi'], serverId: string):
    NonNullable<DesignEditorMountInput['watchBackgroundRemoval']> {
    return (requestId, onProgress, watchOptions) => {
        const actionId = buildQualifiedPluginContributionKey({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.assetsRemoveBackground });
        const ref = { hostRead: 'action.operations.get' as const, input: { requestIdentity: { actionId, requestId } } };
        const readProgress = () => {
            void hostApi.readResource(ref, watchOptions).then(({ bytes }) => {
                const snapshot = PluginUiActionOperationHostReadResultV1ProtocolSchema.safeParse(
                    JSON.parse(new TextDecoder().decode(bytes)));
                if (!snapshot.success || !snapshot.data.operation) return;
                const operation = snapshot.data.operation;
                onProgress(operation.progress, operation.cancellation === 'supported'
                    ? () => hostApi.executeAction(ACTION_OPERATION_CANCEL_ACTION_ID_V1, {
                        serverId, machineId: operation.scope.machineId, operationId: operation.operationId,
                    }, watchOptions)
                    : undefined);
            }).catch(() => {
                // The same operation remains visible in Activity if the inline read retires.
            });
        };
        return hostApi.watchResource(ref, event => {
            if (event.kind === 'invalidated') readProgress();
        }, watchOptions).then(subscription => {
            // Its first snapshot may already have arrived before watch establishment.
            readProgress();
            return subscription;
        });
    };
}

export async function mountDesignPage(context: RenderContext) {
    const status = document.querySelector<HTMLElement>('#status')!;
    const retry = document.querySelector<HTMLButtonElement>('#retry')!;
    const more = document.querySelector<HTMLButtonElement>('#more')!;
    const list = document.querySelector<HTMLUListElement>('#works')!;
    const selected = document.querySelector<HTMLElement>('#work')!;
    const { hostApi, surface: { target, accountScope, mount: surfaceMount }, launchInput, signal, subPath } = context;
    const signedInLink = isRecord(launchInput) && launchInput.signedInLink === true;
    const binary = readHostedWebArtifactBinaryClient(context);
    const project = target.kind === 'session' ? target.project : undefined;
    if (!accountScope) throw new Error(say('plugins.design.ui.signInToAHome', 'Sign in to a Home to use Design.'));
    const { serverId, accountId } = accountScope;
    const options = { signal };
    // The host's resolved colour scheme (kept current through `watchContext`) and the guest width are the appearance
    // facts Design composes from; `html.dark` is a side effect of the theme stylesheet and is absent when the host
    // themes the frame another way.
    const displayed = designDisplayedRevision(hostApi);
    let active = context.activity?.active;
    let onPanelActive: (() => void) | undefined;
    const appearance = watchDesignAppearance(context, window, () => {
        const previous = active;
        active = context.activity?.active;
        if (active && !previous) onPanelActive?.();
    });
    // The Project a Studio location was opened for (the native Project tab's facts), else the Session's Project.
    const studioProject = readDesignStudioProject(launchInput);
    const source = project?.source;
    const projectSource: Record<string, string> = studioProject?.sourceId ? { projectSourceId: studioProject.sourceId }
        : source?.serverId === serverId ? { projectSourceId: source.source.id } : {};

    let retryAction: (() => void) | undefined;
    let retryOpen: (() => void) | undefined;
    let presentation: AbortController | undefined;
    let repoRecovery: { panel: HTMLElement; lifetime: AbortController } | undefined;
    retry.addEventListener('click', () => retryAction?.());

    function clearRepoRecovery() {
        repoRecovery?.lifetime.abort();
        repoRecovery?.panel.remove();
        repoRecovery = undefined;
    }

    /** The one page status line; the hosted shell's stylesheet places it (centred first paint, or a toast over a page). */
    function showStatus(message: string, recovery?: () => void, busy = false, actionLabel?: string) {
        presentation?.abort();
        presentation = undefined;
        clearRepoRecovery();
        status.setAttribute('role', recovery && !actionLabel ? 'alert' : 'status');
        status.setAttribute('aria-busy', String(busy));
        status.textContent = message;
        retryAction = recovery;
        retry.textContent = actionLabel ?? say('plugins.design.ui.retry', 'Retry');
        retry.hidden = !recovery;
    }

    /** Says what happened over the open page. It covers content, so it gives way to the person's next press or key. */
    function showOutcome(message: string) {
        showStatus(message);
        const shown = new AbortController();
        presentation = shown;
        const listening = { capture: true, signal: AbortSignal.any([signal, shown.signal]) };
        document.addEventListener('pointerdown', () => showStatus(''), listening);
        document.addEventListener('keydown', () => showStatus(''), listening);
    }

    const failureWords = (error: PluginError, failureSignal: AbortSignal) =>
        designActionFailureWords(hostApi, error, failureSignal);

    function unavailable(error: unknown, recovery = retryOpen, fallback = say('plugins.design.ui.designWorkCouldNotBe', 'Design work could not be opened.')) {
        if (signal.aborted) return;
        const cause = isPluginError(error) ? error : undefined;
        const message = (typeof error === 'string' ? readableDesignMessage(error) : errorMessage(error, fallback)) ?? fallback;
        showStatus(message, recovery);
        if (!cause) return;
        const current = new AbortController();
        presentation = current;
        const failureSignal = AbortSignal.any([signal, current.signal]);
        void presentDesignActionFailure(hostApi, cause, failureSignal)?.then(result => {
            if (!failureSignal.aborted) status.textContent = readableDesignMessage(result.reason) ?? message;
        }, () => {});
        return failureSignal;
    }

    let pending = false;
    let detachEditor: (() => void) | null = null;
    let detachView: (() => void) | undefined;
    let importDiagnostics: HTMLElement | undefined;
    signal.addEventListener('abort', () => {
        detachEditor?.();
        detachView?.();
        importDiagnostics?.remove();
        clearRepoRecovery();
    }, { once: true });
    const executeAction: DesignEditorMountInput['executeAction'] = sayRefusedDesignActions(
        (actionId, input, actionOptions) => hostApi.executeAction(actionId, input, actionOptions), failureWords, signal);
    const sessionId = target.kind === 'session' ? target.sessionId : null;
    const editorChrome = designEditorChrome(target.kind === 'session' ? 'session' : studioProject ? 'project' : 'app');
    const watchDiscussion: DesignEditorMountInput['watchDiscussion'] = (discussionId, onInvalidated, watchOptions) =>
        hostApi.watchResource({ hostRead: 'discussion.get', input: { discussionId } }, event => {
            if (event.kind === 'invalidated') onInvalidated(event.messageSeqs);
        }, watchOptions);
    const watchDiscussions: DesignEditorMountInput['watchDiscussions'] = (artifactId, onInvalidated, watchOptions) =>
        hostApi.watchResource({ hostRead: 'discussion.list', input: artifactId ? { anchorCanvasArtifactId: artifactId } : {} }, event => {
            if (event.kind === 'invalidated') onInvalidated();
        }, watchOptions);
    const watchRevision: DesignEditorMountInput['watchRevision'] = (artifactId, onRevision, watchOptions) => {
        const resource = { hostRead: 'artifact.get' as const, input: { artifactId } };
        return hostApi.watchResource(resource, event => {
            if (event.kind === 'invalidated') void hostApi.readResource(resource, watchOptions)
                .then(({ bytes }) => ArtifactRevisionV1Schema.parse(JSON.parse(new TextDecoder().decode(bytes))))
                .catch(() => undefined)
                .then(onRevision);
        }, watchOptions);
    };
    const watchLibrary: DesignEditorMountInput['watchLibrary'] = (artifactId, onRevision, watchOptions) =>
        hostApi.watchResource({ hostRead: 'artifact.get', input: { artifactId } }, event => {
            if (event.kind === 'invalidated') onRevision('invalidated');
            if (event.kind === 'error' && (event.code === 'denied' || event.code === 'unavailable')) onRevision(event.code);
        }, watchOptions);
    const watchBackgroundRemoval = createDesignBackgroundRemovalWatcher(hostApi, serverId);
    const expressionHost = createDesignExpressionHost({ hostApi, signal, postedGifAvailability: appearance.postedGifAvailability });
    const fetchPublicReviewDiscussions: DesignEditorMountInput['fetchPublicReviewDiscussions'] = async (query, fetchOptions) => {
        const listed = await executeAction(
            'discussion.list',
            {
                state: 'active',
                publicReviewArtifactId: query.artifactId,
                ...(query.after ? { cursor: query.after } : {}),
                ...(query.limit !== undefined ? { limit: query.limit } : {}),
            } as JsonValue,
            fetchOptions,
        );
        if (fetchOptions.signal.aborted) return { discussions: [], next: null };
        const parsed = DiscussionListResultV1Schema.safeParse(listed);
        if (!parsed.success) return { discussions: [], next: null };
        const discussions = parsed.data.discussions.map(({ id }) => ({ id }));
        return { discussions, next: parsed.data.nextCursor ?? null };
    };
    const readSessionEngine = sessionId && typeof hostApi.readSession === 'function'
        ? async (readSignal: AbortSignal) => {
            const session = await hostApi.readSession(sessionId, {
                includeActivity: false, includeModelSelection: true, signal: AbortSignal.any([signal, readSignal]),
            });
            return session?.agentTarget && { agentTarget: session.agentTarget,
                ...(session.modelSelection ? { modelSelection: session.modelSelection } : {}) };
        } : undefined;
    const waitForHandoffApproval: NonNullable<DesignEditorMountInput['waitForMarkupApproval']> = async (receipt, signal) => {
        // A build reaches the Session through the host's handoff or as a sent message.
        if (receipt.actionId !== SESSION_INPUT_HANDOFF_ACTION_ID_V1 && receipt.actionId !== 'session.message.send') {
            throw new PluginError({ code: 'approval_binding_mismatch' });
        }
        const { bytes } = await hostApi.readResource({
            hostRead: 'approval.result', input: { artifactId: receipt.artifactId, actionId: receipt.actionId },
        }, { signal });
        return JSON.parse(new TextDecoder().decode(bytes));
    };
    const waitForMarkupApproval: NonNullable<DesignEditorMountInput['waitForMarkupApproval']> = async (receipt, signal) => {
        if (receipt.actionId !== SESSION_INPUT_HANDOFF_ACTION_ID_V1) {
            throw new PluginError({ code: 'approval_binding_mismatch' });
        }
        return waitForHandoffApproval(receipt, signal);
    };
    const watchReturn: NonNullable<DesignEditorMountInput['watchReturn']> = listener => {
        onPanelActive = listener;
        return () => { if (onPanelActive === listener) onPanelActive = undefined; };
    };
    const widget = surfaceMount.kind === 'embedded' && surfaceMount.role === 'widget';
    const baseEditor = {
        readSessionEngine,
        executeAction, watchDiscussion, watchDiscussions, watchRevision, watchLibrary, watchBackgroundRemoval, waitForMarkupApproval, waitForHandoffApproval, appearanceSource: appearance, signal, serverId, chrome: editorChrome, sessionId, hostApi,
        libraryPresentation: { hostApi, surface: context.surface },
        ...(surfaceMount.kind === 'destination' ? { sessionInputCaller: {
            pluginId: surfaceMount.destination.pluginId, contributionLocalId: surfaceMount.destination.localId,
        } } : widget ? { sessionInputCaller: { pluginId: DESIGN_PLUGIN_ID, contributionLocalId: DESIGN_PANEL_CARD_ID } } : {}),
        accountEncryptionMode: context.surface.accountEncryptionMode,
        presentFailure: failureWords,
        expressionHost, fetchPublicReviewDiscussions,
        socialDraft: readDesignSocialDraft(launchInput),
        ...(binary ? { binary } : {}),
        selfAccountId: accountId, onStatus: ((message, action, busy = false) => {
            if (signal.aborted) return;
            if (message && !readableDesignMessage(message)) {
                unavailable(new PluginError({ code: message }), retryOpen, say('plugins.design.ui.couldNotLoadADesign', 'Could not load a Design feature.'));
                return;
            }
            const run = action ? () => {
                void action.run().catch(error => unavailable(error, run, say('plugins.design.ui.theCopyCouldNotBe', 'The copy could not be opened.')));
            } : undefined;
            if (message && !run && !busy) showOutcome(message);
            else showStatus(message, run, busy, action?.label);
        }) satisfies DesignEditorMountInput['onStatus'],
    };
    function mountWorkEditor(input: Omit<DesignEditorMountInput, keyof typeof baseEditor>) {
        const isArtifact = 'artifactId' in input.opened;
        const mountedRender = isArtifact
            ? connectMountedDesignRender({ context, document, requesterAccountId: accountId, signal }) : undefined;
        try {
            const unmount = mountDesignEditor({ ...baseEditor, ...input,
                ...(signedInLink ? {} : { readTemplate: async (id: string, readSignal: AbortSignal) => {
                    const { artifact, work, media } = await readDesignWorkDocument(executeAction, binary, id, {}, { signal: readSignal });
                    return { work, revision: artifact.revision, ...(media ? { media } : {}) };
                } }),
                ...(!isArtifact ? { chrome: designEditorChrome('app') } : {}),
                ...(mountedRender ? { mountedRender } : {}),
            });
            return () => {
                try { unmount(); }
                finally { mountedRender?.dispose(); }
            };
        } catch (error) {
            mountedRender?.dispose();
            throw error;
        }
    }
    let openRequest: AbortController | undefined;
    function breakpointReads(readOptions: typeof options, onFailure?: (error: unknown) => void) {
        function useFallback<T>(error: unknown, fallback: T): T {
            readOptions.signal.throwIfAborted();
            if (!onFailure) throw error;
            onFailure(error);
            return fallback;
        }
        async function preferences() {
            const response = await executeAction(DESIGN_ACTION_IDS.settings, {}, readOptions);
            return DesignPreferencesSchema.parse(isRecord(response) ? response.preferences : undefined);
        }
        async function readProjectSource(sourceId: string) {
            const response = await executeAction(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, readOptions);
            // Work granted directly can be visible even when its Project is private to the owner.
            if (isRecord(response) && response.ok === false) return undefined;
            const current = ProjectSourceV1Schema.parse(isRecord(response) ? response.source : undefined);
            if (current.id !== sourceId) throw new Error(say('plugins.design.ui.theDesignProjectSourceCould', 'The Design Project Source could not be opened.'));
            return { source: current, canManage: isRecord(response) && response.canManage === true };
        }
        let account: ReturnType<typeof preferences> | undefined;
        const projects = new Map<string, ReturnType<typeof readProjectSource>>();
        function projectSource(sourceId: string) {
            let read = projects.get(sourceId);
            if (!read) {
                read = readProjectSource(sourceId).catch(error => {
                    if (!onFailure) projects.delete(sourceId);
                    return useFallback(error, undefined);
                });
                projects.set(sourceId, read);
            }
            return read;
        }
        return {
            readPreferences: () => account ??= preferences().catch(error => {
                if (!onFailure) account = undefined;
                return useFallback(error, {});
            }),
            projectSource,
            updateProjectSource(source: ReturnType<typeof ProjectSourceV1Schema.parse>, canManage: boolean) {
                projects.set(source.id, Promise.resolve({ source, canManage }));
            },
            async readProjectBreakpoints(sourceId: string) {
                return (await projectSource(sourceId))?.source.designBreakpoints;
            },
            async readProjectLibrary(sourceId: string) {
                return readProjectDesignSystemAttachmentV1((await projectSource(sourceId))?.source)?.ref.artifactId;
            },
        };
    }

    function readWork(artifactId: string, requested?: ArtifactRevisionV1,
        readOptions: Readonly<{ signal: AbortSignal; includeInitialDiscussions?: true }> = options,
        breakpoints = breakpointReads(readOptions)) {
        // A frozen public preview opens here too (read-only below); writers keep the Work-only default.
        return untilReadRetires(readDesignWorkDocument(executeAction, binary, artifactId, {
            ...projectSource, ...(requested ? { revision: requested } : {}), admitPreview: true,
            ...(signedInLink ? {} : { breakpoints }),
            ...(readOptions.includeInitialDiscussions ? { discussionServerId: serverId } : {}),
        }, readOptions), readOptions.signal);
    }

    function openedWork(basis: Awaited<ReturnType<typeof readWork>>,
        breakpointProjection?: Awaited<typeof basis.breakpointProjection>): DesignArtifactEditorOpened {
        const { artifact } = basis;
        const { header, access, ownerDisplayName } = artifact;
        return {
            artifactId: artifact.artifactId, revision: artifact.revision,
            title: typeof header.title === 'string' ? header.title : '',
            ...(typeof header.reviewQuestion === 'string' ? { reviewQuestion: header.reviewQuestion } : {}),
            ...(typeof ownerDisplayName === 'string' ? { ownerDisplayName } : {}),
            ...(artifact.provenance?.projectKey ? { projectKey: artifact.provenance.projectKey } : {}),
            ...(artifact.filing ? {} : { projectUnknown: true as const }),
            work: basis.work, media: basis.media, breakpointProjection, storageMode: artifact.storageMode,
            storeCopy: basis.storeCopy,
            savedBy: basis.savedBy,
            canEdit: hasResourceAccessLevelV1(access, 'edit'),
            ...(access !== 'owner' ? { shared: true as const } : {}),
        };
    }

    async function deliverToAgent(input: Readonly<Record<string, unknown>>, projection?: DesignBreakpointProjection) {
        const request = projectNativeJsonValueForTransport({
            ...input,
            ...(projection ? { breakpointProjection: {
                breakpoints: projection.breakpoints, personalBreakpoints: projection.personalBreakpoints,
            } satisfies DesignBreakpointProjection } : {}),
        });
        const handoff = await presentDesignHandoff(hostApi,
            readDesignHandoff(await executeAction(DESIGN_ACTION_IDS.mixHandoff, request, options)), options.signal);
        if (!handoff.delivered && !handoff.approvalPending) throw new Error(handoff.outcome);
        return handoff;
    }

    function reportBuild(outcome: DesignHandoff) {
        if (outcome.approvalPending) showStatus(outcome.outcome);
        else showOutcome(outcome.outcome);
    }

    async function followPanelBuild(draft: DesignPanelMixDraft | undefined, key: string, signal: AbortSignal, {
        start, report = reportBuild, visitorReach,
    }: {
        start?: () => Promise<DesignHandoff | void>;
        report?: (outcome: DesignHandoff) => void;
        visitorReach?: DesignVisitorTestSelection['reach'];
    } = {}) {
        const previous = await draft?.readBuild(key);
        signal.throwIfAborted();
        const handoff = previous ? readDesignHandoff(previous.receipt) : await start?.();
        if (!handoff) return;
        if (!handoff.approvalPending) {
            if (!signal.aborted) report(handoff);
            return handoff;
        }
        let receipt = previous?.receipt;
        const reach = previous ? previous.visitorReach : visitorReach;
        const settled = await followDesignHandoffApproval(handoff, {
            wait: waitForHandoffApproval, host: hostApi, destination: sessionId ? { serverId, sessionId } : undefined, signal,
            async keepReceipt(next) {
                if (next.artifactId !== receipt?.artifactId) {
                    await draft?.writeBuild(key, { receipt: next, ...(reach ? { visitorReach: reach } : {}) }, receipt);
                    receipt = next;
                }
                if (!signal.aborted) report(readDesignHandoff(next));
            },
            report: (_next, unresolved) => {
                if (unresolved) report({ delivered: false, outcome: designMarkupApprovalInbox(unresolved.outcome) });
            },
        });
        if (settled && receipt) await draft?.settleBuild(key, { receipt, visitorReach: reach }, settled.delivered);
        if (settled && receipt && !signal.aborted) report(settled);
        return settled;
    }

    function watchPanelBuild(draft: DesignPanelMixDraft, key: string, signal: AbortSignal, onDelivered?: () => void) {
        let observing = false;
        function read() {
            if (observing || signal.aborted) return;
            observing = true;
            void followPanelBuild(draft, key, signal).then(result => {
                if (result?.delivered && !signal.aborted) onDelivered?.();
            }).catch(error => {
                if (!signal.aborted) unavailable(error);
            }).finally(() => { observing = false; });
        }
        read();
        draft.onReturn(read, signal);
    }

    async function sendToAgent(opened: Pick<DesignArtifactEditorOpened, 'artifactId' | 'revision' | 'work' | 'breakpointProjection'>, frameId: string,
        original?: ArtifactRevisionV1, retained?: DesignPanelCandidateSelection['retainedDraft'], repoSelection?: DesignRepoBuildSelectionV1) {
        const frame = opened.work.frames[frameId];
        if (!frame) throw new Error(say('plugins.design.ui.thisDesignFrameCouldNot', 'This Design frame could not be sent to the Session.'));
        const destination = { ref: { serverId, artifactId: opened.artifactId }, revision: opened.revision, frameId,
            frameRevision: retained?.baseFrameRevision ?? frame.frameRevision };
        const displayedSelection = original && !retained ? sameDesignRevision(original, opened.revision) ? 'drawn' : 'refined' : undefined;
        const repo = repoSelection ? { repoSelection } : {};
        if (!sessionId) {
            // Studio has no Session of its own: the person picks the project in New Session and sends it there.
            const { text, attachments } = designImplementMessage({ destination, variants: [], ...repo }, { ...opened, frame },
                { selection: displayedSelection, draftRound: retained?.round }, retained ? frame : undefined);
            await hostApi.openNewSession({ prompt: text, attachments, record: designBuildRecord(opened.artifactId) }, options);
            return;
        }
        const handoff = await deliverToAgent({
            sessionId, idempotencyKey: globalThis.crypto.randomUUID(), variants: [], ...repo,
            ...(retained ? { draftFrame: frame, draftRound: retained.round } : {}),
            ...(displayedSelection ? { displayedSelection } : {}),
            destination,
        }, opened.breakpointProjection);
        return handoff;
    }

    const reportDisplayedChoiceFailure: ReportDisplayedDesignChoiceFailure = retryChoice => {
        unavailable(new PluginError({ code: 'storage_unavailable' }), () => {
            showStatus('');
            void retryChoice().catch(error => unavailable(error, undefined));
        }, say('plugins.design.ui.theDesignPanelActionCould', 'The Design panel action could not be completed.'));
    };

    async function saveRefinedChoice(ref: Pick<DesignPanelCandidateSelection['ref'], 'serverId' | 'artifactId'>, revision: ArtifactRevisionV1,
        { original, round }: Pick<DesignPanelCandidateSelection, 'original' | 'round'>, onRetry?: () => Promise<void>) {
        return writeDisplayedDesignChoice(
            () => displayed.write(ref, revision, { ...options, round }, 'refined', original),
            reportDisplayedChoiceFailure,
            onRetry,
        );
    }

    async function changedPanelChoice(ref: Pick<DesignPanelCandidateSelection['ref'], 'serverId' | 'artifactId'>, shown: ArtifactRevisionV1,
        { original, round }: Pick<DesignPanelCandidateSelection, 'original' | 'round'>, choice: 'stored' | 'displayed' = 'stored') {
        if (!original) return;
        const { revision, refinement } = await displayed.read(ref, original, {
            ...options, round, requireReadable: choice === 'displayed' && !sameDesignRevision(original, shown),
        });
        if ((refinement || choice === 'displayed') && !sameDesignRevision(revision, shown)) return revision;
    }

    function implementPanelFrame(ref: Pick<DesignPanelCandidateSelection['ref'], 'serverId' | 'artifactId'>,
        scope: Pick<DesignPanelCandidateSelection, 'original' | 'round'>, draft: DesignPanelMixDraft | undefined,
        redraw?: (revision: ArtifactRevisionV1) => Promise<unknown>): NonNullable<DesignEditorMountInput['onImplement']> {
        return async (saved, frameId, onSent) => {
            const original = saved.fromHistory ? undefined : scope.original;
            const chosen = await changedPanelChoice(ref, saved.revision, { original, round: scope.round }, redraw ? 'displayed' : 'stored');
            if (!chosen) {
                const key = designFrameBuildKey(saved.artifactId, saved.revision, frameId);
                const handoff = await followPanelBuild(draft, key, signal, { start: () => sendToAgent(saved, frameId, original) });
                if (!signal.aborted && handoff?.delivered && handoff.session && handoff.session.sessionId === sessionId) onSent?.(handoff.session.sessionId);
                return;
            }
            if (!redraw) return chosen;
            await redraw(chosen);
        };
    }

    async function checkRefine(artifactId: string, shown: ArtifactRevisionV1,
        install: (basis: Awaited<ReturnType<typeof readWork>>, show?: (opened: DesignArtifactEditorOpened) => void) => Promise<void>,
        scope?: Pick<DesignPanelCandidateSelection, 'round' | 'original'>) {
        const head = await readWork(artifactId);
        if (sameDesignRevision(head.artifact.revision, shown)) {
            await install(head);
            return;
        }
        return async (show?: (opened: DesignArtifactEditorOpened) => void) => {
            await install(head, show);
            await saveRefinedChoice({ serverId, artifactId }, head.artifact.revision, scope ?? {});
        };
    }

    function focusFrame(opened: DesignArtifactEditorOpened, frameId: string): NonNullable<DesignEditorMountInput['editorOptions']> {
        const frame = opened.work.frames[frameId];
        if (!frame) throw new Error(say('plugins.design.ui.theSavedDesignFrameIs', 'The saved Design frame is unavailable.'));
        const layerId = frame.layerTree.roots[0];
        return {
            focusNodeId: frameId, showLevels: true,
            ...(layerId ? { initialSelection: { frameId, layerId } } : {}),
        };
    }

    /** Design Home is the native rail page; the Studio returns to it through the host, still carrying Social's post. */
    function goHome() {
        const socialDraft = readDesignSocialDraft(launchInput);
        void hostApi.openSurface(DESIGN_HOME_ID, socialDraft ? { socialDraft } : undefined, options).catch(unavailable);
    }

    function standaloneSystemDraft() {
        const initial = readDesignStudioOwner(launchInput);
        return {
            ownership: { hostApi, surface: context.surface, ...(initial ? { initial } : {}) },
            leave: () => {
                if (initial && hostApi.pageBack) void hostApi.pageBack(options).catch(unavailable);
                else goHome();
            },
        };
    }

    /** One Studio view at a time beside the canvas host: the saved Soul preview, the import, or a Project flow. */
    function showStudioView(view: DesignStudioView, modalLabel?: string) {
        detachView?.();
        const modal = modalLabel ? document.createElement('dialog') : undefined;
        const page = modal ?? document.createElement('div');
        page.style.cssText = 'position:fixed;inset:0';
        if (modal && modalLabel) {
            // Save to library is itself a native dialog. Stack setup above it and keep its draft mounted.
            modal.style.cssText += ';margin:0;padding:0;border:0;width:100%;height:100%;max-width:none;max-height:none;background:transparent';
            modal.setAttribute('aria-label', modalLabel);
        }
        selected.before(page);
        modal?.showModal();
        const unmount = mountDesignStudioView({ element: page, executeAction, signal, appearance, presentFailure: failureWords, registryHost: hostApi, folderHost: hostApi, view });
        function close() {
            if (detachView !== close) return;
            detachView = undefined;
            unmount();
            modal?.close();
            page.remove();
        }
        modal?.addEventListener('cancel', event => { event.preventDefault(); close(); });
        detachView = close;
        showStatus('');
        return close;
    }

    async function duplicateSavedDesign(source: { artifactId: string; revision: ArtifactRevisionV1; title: string }, copySignal: AbortSignal) {
        const { artifactId, revision, title } = source;
        const copyOptions = { signal: copySignal };
        const result = await duplicateDesignArtifact(executeAction, {
            ref: { serverId, artifactId }, revision, title: title ? say('plugins.design.ui.copy2', '{title} copy', { title }) : say('plugins.design.ui.designCopy', 'Design copy'),
        }, { ...copyOptions, host: hostApi });
        if (copySignal.aborted || result.kind === 'cancelled') return;
        if (result.kind === 'approval') {
            showStatus(say('plugins.design.ui.approveTheRequestToFinishDuplicating', 'Approve the request to finish duplicating this design.'));
            return;
        }
        await hostApi.openResource({ kind: 'artifact', artifactId: result.artifactId }, copyOptions);
    }

    function showSavedSystem(artifactId: string, systemTab?: 'components', scope?: PublishedDesignSystemScope, commentFocus?: DesignStudioProposal) {
        if (commentFocus && commentFocus.discussion.serverId !== serverId) {
            showStatus(say('plugins.design.ui.theDesignSystemCouldNot', 'The design system could not be opened.'));
            return;
        }
        showStudioView({ kind: 'system', artifactId, ...(scope ? { scope } : {}), ...(systemTab ? { systemTab } : {}), ...(binary ? { binary } : {}), onBack: goHome,
            serverId, currentUiContextHost: hostApi, onStoreReplace: () => showSavedSystem(artifactId, systemTab, scope),
            onStoreCopy: id => { void openSavedSystem(id).catch(unavailable); },
            signedInLink, commentFocus, watchDiscussion, watchDiscussions, commentPresentation: { hostApi, surface: context.surface, expressionHost },
            onDuplicate: (source, copySignal) => duplicateSavedDesign({ ...source, artifactId }, copySignal),
            onShare: () => hostApi.openResource({ kind: 'artifact', artifactId, presentation: 'share' }, options) });
    }

    async function finishSystemSave(artifactId: string, folderId?: string) {
        const warning = await fileDesignArtifact(hostApi, folderId ?? null, artifactId, signal);
        const openSaved = () => openSavedSystem(artifactId, warning).catch(error => {
            detachView?.();
            unavailable(error, () => { void openSaved(); });
        });
        await openSaved();
    }

    async function openSavedSystem(artifactId: string, warning?: string) {
        const path = designStudioSystemPath(artifactId);
        const location = await hostApi.replacePageLocation(path, { signal });
        if (signal.aborted || location.subPath !== path) return;
        showSavedSystem(artifactId);
        if (warning) showOutcome(warning);
    }

    const checkoutUnavailable = say('plugins.design.ui.thisRepositoryCannotBeReached', 'This design’s repository can’t be reached. Its computer may be off, or the folder has moved.');
    function projectForRepo(ref: DesignRepoRef) {
        const checkout = studioProject?.checkout;
        return checkout?.serverId === serverId && checkout.workspaceId === ref.workspaceId && checkout.machineId === ref.machineId
            ? studioProject : undefined;
    }

    function showRepoRecovery(ref: DesignRepoRef, recover: () => void) {
        const project = projectForRepo(ref);
        const panel = document.createElement('section');
        panel.className = 'design-repo-recovery';
        panel.setAttribute('aria-label', say('plugins.design.ui.repositoryCheckout', 'Repository checkout'));
        const lifetime = new AbortController();
        const recoveryOptions = { signal: lifetime.signal };
        const showRecoveryFailure = (error: unknown) => {
            if (!lifetime.signal.aborted) unavailable(error, recover);
        };
        const back = document.createElement('button');
        back.type = 'button';
        back.textContent = project ? say('plugins.design.ui.backTo', 'Back to {name}', { name: project.name }) : say('plugins.design.ui.backToProject', 'Back to Project');
        back.addEventListener('click', () => {
            back.disabled = true;
            void (async () => {
                const result = await executeAction('projects.pages.list', {
                    workspaceRefId: ref.workspaceId, serverId,
                }, recoveryOptions);
                if (lifetime.signal.aborted) return;
                const { pages } = ProjectPagesListOutputV1Schema.parse(result);
                const destination = pages.find(page => page.kind === 'plugin'
                    && page.destination.pluginId === DESIGN_PLUGIN_ID && page.destination.localId === DESIGN_PAGE_ID);
                if (!destination || destination.disabledReason) throw new PluginError({ code: 'source_unavailable',
                    message: destination?.disabledReason ?? say('plugins.design.ui.theProjectDesignPageCould', 'The Project Design page could not be opened.') });
                await executeAction('workspace.tabs.open', { href: destination.href }, recoveryOptions);
            })().catch(showRecoveryFailure).finally(() => { back.disabled = false; });
        }, recoveryOptions);
        const choose = document.createElement('button');
        choose.type = 'button';
        choose.textContent = say('plugins.design.ui.chooseCheckout', 'Choose checkout');
        choose.addEventListener('click', () => {
            choose.disabled = true;
            void hostApi.selectActionInput({ hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' },
                projectQuery: { kind: 'saved', sourceWorkspaceId: ref.workspaceId } }, recoveryOptions).then(async (selected) => {
                if (lifetime.signal.aborted || selected.kind !== 'projectCheckout') return;
                await openRepoLocation({ ...ref, workspaceId: selected.checkout.workspaceId, machineId: selected.checkout.machineId },
                    designStudioRepoWorkPath(ref), lifetime.signal);
            }).catch(showRecoveryFailure).finally(() => { choose.disabled = false; });
        }, recoveryOptions);
        panel.append(back, choose);
        retry.after(panel);
        repoRecovery = { panel, lifetime };
    }

    async function openRepo(ref: DesignRepoRef) {
        openRequest?.abort();
        const request = new AbortController();
        openRequest = request;
        const readSignal = AbortSignal.any([signal, request.signal]);
        const recover = () => { void openRepo(ref); };
        showStatus(say('plugins.design.ui.openingRepositoryDesign', 'Opening repository design…'), undefined, true);
        try {
            const opened = await untilReadRetires(readRepoDesignEditor(executeAction, ref, readSignal), readSignal);
            if (readSignal.aborted) return;
            detachView?.();
            detachEditor?.();
            detachEditor = null;
            importDiagnostics?.remove();
            importDiagnostics = undefined;
            selected.replaceChildren();
            retryOpen = recover;
            const project = projectForRepo(ref);
            const historyId = designRepoBuildArtifactId(accountId, ref);
            const prepare = async (source: DesignRepoBuildEditorSource) => {
                const result = await executeAction(DESIGN_ACTION_IDS.builtPrepareRepo,
                    projectNativeJsonValueForTransport(source), { signal: readSignal });
                readSignal.throwIfAborted();
                return PreparedDesignRepoBuildSchema.parse(result);
            };
            const disposeEditor = mountWorkEditor({
                element: selected,
                opened,
                async onImplementRepo(source, frameId) {
                    const prepared = await prepare(source);
                    const handoff = await sendToAgent({ artifactId: prepared.ref.artifactId, revision: prepared.revision, work: prepared.work },
                        frameId, undefined, undefined, { kind: 'repo', ref: source.ref, revision: source.repoSaveBasis });
                    if (handoff) showOutcome(handoff.outcome);
                },
                repoBuildHistory: {
                    ref: { serverId, artifactId: historyId },
                    open: number => openDesignStudio(hostApi, designStudioWorkPath(historyId), number === undefined ? undefined : { built: { number } }, readSignal),
                },
                repoProjectName: project?.name,
                repoMachineName: project?.checkout?.machineName,
                // Opened from its address there is no earlier page: Back leads to Design Home, as in a Home Design.
                ...(studioProject ? {} : { editorOptions: { onBack: goHome } }),
                watchReturn,
                openRepoFile: () => hostApi.openResource({
                    kind: 'workspace_file', workspaceId: ref.workspaceId, machineId: ref.machineId, path: ref.path, viewer: 'text',
                }, options),
                async onCreatedRepoWork(created) {
                    const recover = () => { showStatus(''); void openCreated(); };
                    async function openCreated() {
                        try {
                            await openRepoLocation(created, designStudioRepoWorkPath(ref), readSignal);
                        } catch (error) {
                            if (!readSignal.aborted) unavailable(error, recover,
                                say('plugins.design.ui.theCopyCouldNotBe', 'The copy could not be opened.'));
                        }
                    }
                    await openCreated();
                },
                openWork: artifactId => hostApi.openResource({ kind: 'artifact', artifactId }, options),
                openRepoShare: (source, anchor) => hostApi.openResource({ kind: 'design_repo_work', presentation: 'share', ...source },
                    anchor ? { ...options, anchor } : options),
                openSourceControl: () => hostApi.openResource({
                    kind: 'workspace_source_control', workspaceId: ref.workspaceId, machineId: ref.machineId,
                    folderPath: ref.path.slice(0, ref.path.lastIndexOf('/')),
                }, options),
            });
            detachEditor = () => { request.abort(); disposeEditor(); };
            selected.setAttribute('data-design-open', '');
            selected.style.cssText = 'position:fixed;inset:0;height:100%';
            showStatus('');
        } catch (error) {
            if (readSignal.aborted) return;
            const sourceUnavailable = isPluginError(error) && error.code === 'source_unavailable';
            const offline = isDesignCheckoutOffline(error);
            if (offline) showStatus(designCheckoutOfflineMessage(projectForRepo(ref)?.checkout?.machineName), recover);
            else unavailable(error, recover, sourceUnavailable
                ? checkoutUnavailable : say('plugins.design.ui.theRepositoryDesignCouldNot', 'The repository design could not be opened.'));
            if (sourceUnavailable || offline) showRepoRecovery(ref, recover);
        } finally {
            if (openRequest === request) openRequest = undefined;
        }
    }

    async function openRepoLocation(ref: DesignRepoRef, backLocation: string, locationSignal = signal) {
        const subPath = designStudioRepoWorkPath(ref);
        if (surfaceMount.kind === 'destination' && surfaceMount.container !== 'appPage') {
            const project = projectForRepo(ref);
            return openDesignStudio(hostApi, subPath, project ? { project } : undefined, locationSignal);
        }
        const location = await hostApi.replacePageLocation(subPath, { signal: locationSignal, backLocation });
        if (!locationSignal.aborted && location.subPath === subPath) await openRepo(ref);
    }

    async function open(artifactId: string, input: Readonly<{
        followLocation?: boolean;
        revision?: ArtifactRevisionV1;
        frameId?: string;
        panelRunId?: string;
        diagnostics?: readonly unknown[];
        originalRevision?: ArtifactRevisionV1;
        round?: DesignImprovementRoundIdentity;
        refinement?: Awaited<ReturnType<typeof readWork>>;
        refinementNote?: DesignRefinementNote;
        proposal?: DesignEditorMountInput['initialProposalRef'];
        built?: DesignStudioBuilt;
        visitorImprovement?: DesignEditorMountInput['visitorImprovement'];
    }> = {}, panelChoice?: ArtifactRevisionV1): Promise<DesignArtifactEditorOpened | undefined> {
        const { followLocation = false, revision, frameId, panelRunId, diagnostics = [], originalRevision } = input;
        const ref = { serverId, artifactId };
        openRequest?.abort();
        const request = new AbortController();
        openRequest = request;
        const readSignal = AbortSignal.any([signal, request.signal]);
        const readOptions = { signal: readSignal, includeInitialDiscussions: true } as const;
        const recover = () => { void open(artifactId, input); };
        showStatus(say('plugins.design.ui.loadingDesignWork', 'Loading design work…'), undefined, true);
        let preferenceFailure: { error: unknown } | undefined;
        const breakpointReadsForOpen = breakpointReads(readOptions, error => { preferenceFailure ??= { error }; });
        let basis: Awaited<ReturnType<typeof readWork>>;
        let selectedRevision = revision;
        try {
            if (originalRevision && revision) {
                selectedRevision = input.refinement?.artifact.revision ?? panelChoice
                    ?? (await displayed.read(ref, originalRevision, { ...readOptions, round: input.round })).revision;
            }
            basis = input.refinement ?? await readWork(artifactId, selectedRevision, readOptions, breakpointReadsForOpen);
            if (readSignal.aborted) return;
            if (followLocation && target.kind === 'app') {
                const path = `work/${encodeURIComponent(artifactId)}`;
                const location = await hostApi.replacePageLocation(path, { signal: readSignal, backLocation: '' });
                if (readSignal.aborted) return;
                if (target.kind === 'app' && location.subPath !== path) {
                    request.abort();
                    showStatus('');
                    return;
                }
            }
        } catch (error) {
            if (!request.signal.aborted && signal.aborted && typeof signal.reason === 'string') {
                showStatus(say('plugins.design.ui.theConnectionToDesignClosed', 'The connection to Design closed.'), () => window.location.reload());
                return;
            }
            if (readSignal.aborted) return;
            request.abort();
            const failureSignal = unavailable(error, recover);
            if (failureSignal && isPluginError(error) && error.code === 'content_unavailable'
                && isRecord(error.details) && error.details.reason === 'key_not_held') {
                void hostApi.watchResource({ hostRead: 'artifact.get', input: { artifactId, includeContentAvailability: true } }, event => {
                    if (event.kind === 'invalidated' && !failureSignal.aborted) recover();
                }, { signal: failureSignal }).catch(() => undefined);
            }
            return;
        } finally {
            if (openRequest === request) openRequest = undefined;
        }
        // One decision from the opened Artifact's kind: a `design_preview.v1` is a frozen, read-only, roomless view.
        const frozen = basis.artifact.header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1;
        const repoHistory = readDesignRepoBuildSource(basis.artifact.header);
        const opened = () => ({ ...openedWork(basis), ...(originalRevision && selectedRevision ? { revision: selectedRevision } : {}) });
        async function reopen(requested?: ArtifactRevisionV1) {
            basis = await readWork(artifactId, requested);
            const current = openedWork(basis, basis.breakpointProjection
                ? await untilReadRetires(basis.breakpointProjection, signal) : undefined);
            return requested ? { ...current, revision: requested } : current;
        }
        const startControl = createDesignPanelStartControl();
        const regenerate = (runId: string, sessionId: string) => startControl('regenerate', async () => {
            status.textContent = say('plugins.design.ui.startingDesignPanel', 'Starting Design panel…');
            try {
                const { regenerateDesignPanel } = await import('./mountDesignPanelWidget.js');
                const result = await regenerateDesignPanel(executeAction, runId, sessionId, options);
                if (signal.aborted) return;
                if (isPluginActionApprovalRequestCreated(result)) {
                    showOutcome(say('plugins.design.ui.approveTheNewDesignPanel', 'Approve the new Design panel to start it.'));
                } else if (isRecord(result) && isRecord(result.run) && typeof result.run.id === 'string') {
                    showOutcome(say('plugins.design.ui.designPanelStarted', 'Design panel started.'));
                } else {
                    throw new Error(say('plugins.design.ui.theDesignPanelCouldNot', 'The Design panel could not be started.'));
                }
            } catch (error) {
                unavailable(error);
            }
        });
        // The canvas editor owns the opened Work from here: Studio on a Project page, Details in a Session, touch on a phone.
        detachView?.();
        detachEditor?.();
        detachEditor = null;
        importDiagnostics?.remove();
        importDiagnostics = undefined;
        selected.replaceChildren();
        retryOpen = recover;
        // Selecting parts for a Mix is the card's own: Details shows it over this design while the Panel's draft is selecting.
        const mixDraft = panelRunId && sessionId && !frozen && !signedInLink ? panelMixDraft(sessionId, panelRunId) : undefined;
        let selecting = false;
        let runUnreadable = false;
        const followMix = () => {
            if (selecting || runUnreadable) return;
            void mixDraft?.read().then(draft => { if (draft?.selecting && !readSignal.aborted) selectParts(); });
        };
        function startMix() {
            void mixDraft?.update({ selecting: true }).then(result => {
                if (readSignal.aborted) return;
                if (result.status === 'unavailable') {
                    showStatus(designMixDraftSaveFailure(), startMix);
                    return;
                }
                showStatus('');
                selectParts();
            });
        }
        function selectParts() {
            if (selecting || !panelRunId || !sessionId) return;
            selecting = true;
            runUnreadable = false;
            const page = document.createElement('div');
            page.style.cssText = 'position:fixed;inset:0;background:var(--shell-bg)';
            // Drawn over the editor, which stays mounted with its selection and unsaved work.
            selected.after(page);
            selected.setAttribute('inert', '');
            const shown = new AbortController();
            function close() {
                if (shown.signal.aborted) return;
                shown.abort();
                page.remove();
                selected.removeAttribute('inert');
                detachView = undefined;
                selecting = false;
                onPanelActive = followMix;
            }
            detachView = close;
            void openPanel(sessionId, { host: page, signal: AbortSignal.any([signal, shown.signal]), panelRunId, artifactId, round: input.round,
                onDone(failure) {
                    // The card reports this from its own render; leave it before unmounting it.
                    queueMicrotask(() => {
                        if (shown.signal.aborted) return;
                        close();
                        if (failure !== undefined) {
                            runUnreadable = true;
                            unavailable(failure, selectParts, say('plugins.design.ui.theDesignPanelCouldNotBe', 'The Design panel could not be opened.'));
                        } else if (revision) void refreshPanelChoice(selectedRevision ?? revision).catch(unavailable);
                    });
                } }).catch(error => { close(); unavailable(error, selectParts); });
        }
        const sourceId = basis.artifact.provenance?.projectSourceId ?? projectSource.projectSourceId;
        const panelScope = { original: originalRevision, round: input.round };
        const redrawDetails = (chosen: ArtifactRevisionV1) => open(artifactId, input, chosen);
        async function refreshPanelChoice(shown: ArtifactRevisionV1) {
            if (!revision || input.refinement) return false;
            const chosen = await changedPanelChoice(ref, shown, panelScope, 'displayed');
            if (!chosen) return false;
            await redrawDetails(chosen);
            return true;
        }
        async function refine(shown: ArtifactRevisionV1, note?: DesignRefinementNote) {
            try {
                if (!note && await refreshPanelChoice(shown)) return;
                const latest = await checkRefine(artifactId, shown, async head => {
                    if (note && !Object.hasOwn(head.work.frames[note.frameId]?.layerTree.nodes ?? {}, note.nodeId)) {
                        throw new Error(say('plugins.design.ui.thisDesignPartIsUnavailable', 'This part of the design is unavailable in the latest version.'));
                    }
                    if (!hasResourceAccessLevelV1(head.artifact.access, 'edit')) throw new Error(say('plugins.design.ui.youNeedEditAccessTo', 'You need edit access to refine this Design.'));
                    await open(artifactId, { ...input, refinement: head, refinementNote: note });
                }, { round: input.round, original: originalRevision });
                if (latest) showStatus(say('plugins.design.ui.thisDesignChangedSinceYou', 'This design changed since you reviewed it'),
                    () => { void latest().catch(unavailable); }, false, say('plugins.design.ui.refineLatest', 'Refine latest'));
            } catch (error) {
                unavailable(error);
            }
        }
        try {
            const opening = opened();
            const disposeEditor = mountWorkEditor({
                element: selected,
                opened: opening,
                ...(editorChrome === 'details' && !frozen && !signedInLink ? {
                    openBuiltFromDetails: (number: number, viewId?: string) =>
                        openDesignStudio(hostApi, designStudioWorkPath(artifactId), { built: { number, viewId } }, signal),
                } : {}),
                initialDiscussions: basis.initialDiscussions,
                ...(!sessionId && !frozen && !signedInLink ? { watchReturn } : {}),
                retainSavedRevision: Boolean(originalRevision || input.refinement || input.visitorImprovement),
                visitorImprovement: input.visitorImprovement,
                opensPhotos: !frozen && !repoHistory && !revision && !frameId && !panelRunId && !input.refinement && !input.proposal && !input.visitorImprovement,
                ...(panelRunId && sessionId ? {
                    improveFrom: { previous: { runId: panelRunId, round: Math.max(1, input.round?.round ?? 1) } },
                } : {}),
                ...(!repoHistory && !frozen && !signedInLink ? {
                    onSavedRevision: async (saved: ArtifactRevisionV1) => {
                        await saveRefinedChoice(ref, saved, panelScope);
                    },
                } : {}),
                ...(!repoHistory && (frameId || !sessionId && !frozen && !signedInLink) ? {
                    onImplement: implementPanelFrame(ref, panelScope, mixDraft, input.refinement ? undefined : redrawDetails),
                    ...(mixDraft && frameId ? { onResumeBuild: (revision: ArtifactRevisionV1, buildSignal: AbortSignal) =>
                        watchPanelBuild(mixDraft, designFrameBuildKey(artifactId, revision, frameId), buildSignal) } : {}),
                } : {}),
                ...(sourceId ? {
                    readProjectLibrary: () => breakpointReadsForOpen.readProjectLibrary(sourceId),
                    ...(!repoHistory && !signedInLink && !frozen ? { async readProjectLibrarySetup() {
                        const current = await breakpointReadsForOpen.projectSource(sourceId);
                        const projectKey = opening.projectKey ?? (studioProject?.sourceId === sourceId ? studioProject.projectKey : undefined);
                        if (!projectKey || !current?.canManage || readProjectDesignSystemAttachmentV1(current.source)) return;
                        const { name, owner } = current.source;
                        const label = say('plugins.design.ui.createOrAttachASystemFor', 'Create or attach a system for {projectName}…', { projectName: name });
                        const checkout = studioProject?.sourceId === sourceId ? studioProject.checkout : undefined;
                        return { label, open(onAttached) {
                            if (readSignal.aborted) return;
                            const close = showStudioView({
                                kind: 'project', serverId, flow: 'create',
                                project: { projectKey, name, sourceId, checkout, ...(owner?.kind === 'team' ? { team: true } : {}) },
                                onLeave: () => close(),
                                onAttached: ({ artifactId, title, source }) => {
                                    breakpointReadsForOpen.updateProjectSource(source, current.canManage);
                                    onAttached({ artifactId, title, context: say('plugins.design.ui.projectLibrary', 'Project library'),
                                        ...(source.owner?.kind === 'team' ? { audience: say('plugins.design.ui.sharedWithTeam', 'Shared with Team') } : {}) });
                                },
                                async onSaved(artifactId, folderId?: string) {
                                    const warning = await fileDesignArtifact(hostApi, folderId ?? null, artifactId, readSignal);
                                    close();
                                    if (warning && !readSignal.aborted) showOutcome(warning);
                                },
                            }, label);
                        } };
                    } } : {}),
                } : {}),
                ...(basis.breakpointProjection ? {
                    initialBreakpointProjection: basis.breakpointProjection,
                } : {}),
                ...(!repoHistory && studioProject && !revision && !frozen ? { figmaImport: {
                    projectKey: studioProject.projectKey, ...projectSource,
                    onImported: async (id, issues) => { await open(id, { followLocation: true, diagnostics: issues }); },
                } } : {}),
                ...(input.refinement ? { refinement: true, startRefinement: input.refinementNote ?? true } : {}),
                ...(input.round ? { refinementRound: input.round } : {}),
                ...(input.proposal ? { initialProposalRef: input.proposal } : {}),
                ...(repoHistory ? {
                    readOnly: true, repoHistoryOnly: true, ...(['owner', 'admin'].includes(basis.artifact.access) ? { mayDeleteBuilt: true } : {}),
                    openEditableRepo: () => openRepoLocation(repoHistory.ref, designStudioWorkPath(artifactId)),
                } : frozen ? { readOnly: true, frozenPreview: true } : (revision && !input.refinement) || signedInLink ? { readOnly: true } : {
                    reopen,
                    async readHistoricalWork(selected: ArtifactRevisionV1) {
                        const historical = await readWork(artifactId, selected);
                        return openedWork(historical, historical.breakpointProjection
                            ? await untilReadRetires(historical.breakpointProjection, signal) : undefined);
                    },
                    openWork: async (id: string) => { await open(id, { followLocation: true }); },
                    onCreatedWork: async (id: string) => { await open(id, { followLocation: true }); },
                    onStoreReplace: recover,
                    ...(['owner', 'admin'].includes(basis.artifact.access) ? {
                        mayDeleteBuilt: true,
                        openWorkShare: (anchor, photoCount) => hostApi.openResource({ kind: 'artifact', artifactId, presentation: 'share', ...projectSource,
                            ...(photoCount === undefined ? {} : { photoCount }) },
                            anchor ? { ...options, anchor } : options),
                    } : {}),
                    copyToRepo: {
                        ...(studioProject?.checkout?.serverId === serverId ? { checkout: studioProject.checkout } : {}),
                        hasCheckout: async (chooserSignal: AbortSignal) =>
                            ProjectsListOutputV1Schema.parse(await executeAction('projects.list', { serverId, includeUnlisted: true },
                                { signal: chooserSignal })).items.some(item => item.machineId !== undefined),
                        chooseCheckout: async (chooserSignal = signal) => {
                            const selected = await hostApi.selectActionInput({ hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' },
                                projectQuery: { kind: 'saved' } }, { signal: chooserSignal });
                            return selected.kind === 'projectCheckout' ? selected.checkout : undefined;
                        },
                        onCopied: (ref: DesignRepoRef) => openRepoLocation(ref, designStudioWorkPath(artifactId)),
                    },
                }),
                ...(!repoHistory && !frozen && !signedInLink && opening.canEdit ? {
                    onRefineNote: refine,
                    ...(frameId && originalRevision && selectedRevision && !input.refinement ? { onRefine: refine } : {}),
                } : {}),
                editorOptions: {
                    ...(input.refinementNote ? {
                        ...focusFrame(opened(), input.refinementNote.frameId),
                        initialSelection: { frameId: input.refinementNote.frameId, layerId: input.refinementNote.nodeId },
                    } : frameId ? focusFrame(opened(), frameId) : {}),
                    ...(input.built ? {
                        initialBuilt: input.built.number,
                        initialBuiltView: input.built.viewId || undefined,
                        initialBuiltFrame: input.built.frameId,
                    } : {}),
                    ...(panelRunId && frameId && revision && !frozen && !input.refinement ? { panelMarkupFrameId: frameId } : {}),
                    ...(!repoHistory && !frozen && (signedInLink || !opening.canEdit) ? {
                        onDuplicate: () => duplicateSavedDesign(opened(), signal),
                    } : {}),
                    ...(panelRunId && sessionId && !input.round && !frozen && !signedInLink ? {
                        onRegenerate: () => { void regenerate(panelRunId, sessionId); },
                    } : {}),
                    ...(mixDraft ? { onSelectParts: startMix } : {}),
                    ...(target.kind === 'app' && !studioProject && !signedInLink ? { onBack: goHome } : {}),
                },
                // The pushed room for this work; a host without presence simply shows nobody.
                ...(!frozen && !signedInLink && hostApi.version?.().methods.includes('watchPresence') && typeof hostApi.watchPresence === 'function' ? {
                    watchPresence: (location: { kind: 'artifact'; artifactId: string }, listener: Parameters<typeof hostApi.watchPresence>[1], watchOptions: { signal: AbortSignal }) =>
                        hostApi.watchPresence(location, listener, watchOptions),
                } : {}),
            });
            detachEditor = () => { request.abort(); disposeEditor(); };
        } catch (error) {
            request.abort();
            unavailable(error, recover);
            return;
        }
        selected.setAttribute('data-design-open', '');
        selected.style.cssText = 'position:fixed;inset:0;height:100%';
        showStatus('');
        const mounted = detachEditor;
        if (mixDraft) {
            onPanelActive = followMix;
            mixDraft.onReturn(followMix, readSignal);
            followMix();
        }
        const reportBreakpointFailure = (error: unknown) => {
            if (mounted === detachEditor) unavailable(error, recover, say('plugins.design.ui.couldNotLoadDesignBreakpoint', 'Could not load Design breakpoint preferences.'));
        };
        void basis.breakpointProjection?.then(() => {
            if (preferenceFailure) reportBreakpointFailure(preferenceFailure.error);
        }, reportBreakpointFailure);
        if (diagnostics.length > 0) {
            const heading = document.createElement('p');
            heading.textContent = say('plugins.design.ui.importedWithFidelityDifferences', 'Imported with fidelity differences');
            const list = document.createElement('ul');
            for (const diagnostic of diagnostics) {
                if (!isRecord(diagnostic) || typeof diagnostic.code !== 'string') continue;
                const row = document.createElement('li');
                row.textContent = [diagnostic.code.replace(/_/gu, ' '), diagnostic.feature, diagnostic.sourceNodeId]
                    .filter(value => typeof value === 'string').join(' · ');
                list.append(row);
            }
            importDiagnostics = document.createElement('div');
            importDiagnostics.className = 'design-import-diagnostics';
            importDiagnostics.append(heading, list);
            status.after(importDiagnostics);
        }
        return opened();
    }

    function panelMixDraft(id: string, runId: string) {
        return typeof hostApi.deviceState === 'function' ? designPanelMixDraft(hostApi, id, runId, options) : undefined;
    }

    /** The Panel's card: the widget itself, or its part selection over a design open in Details. */
    async function openPanel(id: string, details?: Readonly<{
        host: HTMLElement; signal: AbortSignal; panelRunId: string;
    }> & NonNullable<Parameters<typeof import('./mountDesignPanelWidget.js').mountDesignPanelWidget>[0]['inDetails']>) {
        const { mountDesignPanelWidget } = await import('./mountDesignPanelWidget.js');
        const panelSignal = details?.signal ?? signal;
        if (panelSignal.aborted) return;
        const card = document.createElement('div');
        card.setAttribute('data-design-panel', '');
        const editor = document.createElement('section');
        const canvas = document.createElement('div');
        editor.hidden = true;
        editor.append(canvas);
        if (details) card.style.height = '100%';
        (details?.host ?? selected).replaceChildren(card, editor);
        const panelRunId = details?.panelRunId
            ?? (isRecord(launchInput) && typeof launchInput.panelRunId === 'string' ? launchInput.panelRunId : undefined);
        const mixDraft = panelRunId ? panelMixDraft(id, panelRunId) : undefined;
        let closeMountedEditor: (() => void) | undefined;
        let onCloseEditor: (() => void) | undefined;
        function closePanelEditor() {
            closeMountedEditor?.();
            closeMountedEditor = undefined;
            card.hidden = false;
            editor.hidden = true;
            const restoreStatus = onCloseEditor;
            onCloseEditor = undefined;
            if (!signal.aborted) restoreStatus?.();
        }
        function openPanelEditor(label: string, input: Omit<Parameters<typeof mountWorkEditor>[0], 'element'>, onClose: () => void) {
            closePanelEditor();
            closeMountedEditor = mountWorkEditor({
                // Keep improving goes on from this card's run, as it does from the card and from Details.
                ...(panelRunId ? { improveFrom: { previous: { runId: panelRunId, round: 1 } } } : {}),
                ...input, element: canvas,
                editorOptions: { ...input.editorOptions, onBack: closePanelEditor, backLabel: label },
            });
            onCloseEditor = onClose;
            card.hidden = true;
            editor.hidden = false;
        }
        async function refine(candidate: DesignPanelCandidateSelection, protection?: { part: DesignMixPart; locked: boolean }) {
            const part = protection?.part;
            const { ref, frameId, original } = candidate;
            return checkRefine(ref.artifactId, ref.revision, async (basis, show) => {
                const opened = openedWork(basis);
                if (!opened.canEdit) throw new Error(say('plugins.design.ui.youNeedEditAccessTo', 'You need edit access to refine this Design.'));
                if (part && !opened.work.frames[part.frameId]?.layerTree.nodes[part.layerId]) {
                    throw new Error(say('plugins.design.ui.thisDesignPartIsUnavailable', 'This part of the design is unavailable in the latest version.'));
                }
                if (show) show(openedWork(basis, basis.breakpointProjection
                    ? await untilReadRetires(basis.breakpointProjection, signal) : undefined));
                flushSync(() => openPanelEditor(part ? say('plugins.design.ui.closeWork', 'Close design') : say('plugins.design.ui.closeRefinement', 'Close refinement'), {
                    opened, retainSavedRevision: true,
                    ...(protection ? { initialLayerLock: { frameId: protection.part.frameId, layerId: protection.part.layerId,
                        lock: protection.locked ? 'full' : null } } : { refinement: true, startRefinement: true, refinementRound: candidate.round }),
                    editorOptions: { ...focusFrame(opened, part?.frameId ?? frameId),
                        ...(part ? { initialSelection: { frameId: part.frameId, layerId: part.layerId } } : {}) },
                    onSavedRevision: async saved => {
                        await saveRefinedChoice(ref, saved, candidate, async () => onPanelActive?.());
                    },
                    onImplement: implementPanelFrame(ref, candidate, mixDraft),
                    ...(mixDraft ? { onResumeBuild: (revision: ArtifactRevisionV1, buildSignal: AbortSignal) =>
                        watchPanelBuild(mixDraft, designFrameBuildKey(ref.artifactId, revision, part?.frameId ?? frameId), buildSignal) } : {}),
                    async reopen(requested) {
                        const next = await readWork(ref.artifactId, requested);
                        const current = openedWork(next, next.breakpointProjection
                            ? await untilReadRetires(next.breakpointProjection, signal) : undefined);
                        return requested ? { ...current, revision: requested } : current;
                    },
                    ...(basis.breakpointProjection ? { initialBreakpointProjection: basis.breakpointProjection } : {}),
                }, () => onPanelActive?.()));
            }, candidate);
        }
        const composer = typeof hostApi.readComposer === 'function' && typeof hostApi.applyComposer === 'function'
            ? createDesignExploreComposer(hostApi, id, options) : undefined;
        async function restoreTurn(candidate: DesignPanelCandidateSelection) {
            const { original, ref } = candidate;
            if (!original) return;
            if (sameDesignRevision(original, ref.revision)) return;
            const head = await readWork(ref.artifactId);
            const currentRevision = head.artifact.revision;
            if (currentRevision.bodyVersion !== ref.revision.bodyVersion) {
                if (!await saveRefinedChoice(ref, currentRevision, candidate, async () => onPanelActive?.())) return;
                showOutcome(say('plugins.design.ui.thisDesignChangedSinceYou', 'This design changed since you reviewed it'));
                return currentRevision;
            }
            const result = await executeAction(DESIGN_ACTION_IDS.restore, {
                ref: { serverId: ref.serverId, artifactId: ref.artifactId },
                expectedRevision: currentRevision,
                bodyVersion: original.bodyVersion,
            }, options);
            if (isPluginActionApprovalRequestCreated(result)) throw new Error(say('plugins.design.ui.approveTheRequestToRestoreThis', 'Approve the request to restore this Design.'));
            const revision = ArtifactRevisionV1Schema.parse(isRecord(result) ? result.revision : undefined);
            if (await saveRefinedChoice(ref, revision, candidate, async () => onPanelActive?.())) return revision;
        }
        let panelBreakpointReads: ReturnType<typeof breakpointReads> | undefined;
        const invocationResource = (runId: string) => ({ hostRead: 'workflow.run.invocations.list' as const,
            input: { runId, includeContent: true as const } });
        function parseInvocations(bytes: Uint8Array): unknown {
            return JSON.parse(new TextDecoder().decode(bytes));
        }
        async function readInvocations(runId: string, readOptions: typeof options & { fresh?: true }): Promise<unknown> {
            const { bytes } = await hostApi.readResource(invocationResource(runId), readOptions);
            readOptions.signal.throwIfAborted();
            return parseInvocations(bytes);
        }
        const session = { serverId, sessionId: id };
        function candidateBuildKey(candidate: DesignPanelCandidateSelection) {
            return designFrameBuildKey(candidate.ref.artifactId, candidate.ref.revision, candidate.frameId, candidate.retainedDraft?.round);
        }
        function visitorBuild(runId: string, visitorTest: Omit<DesignVisitorTestSelection, 'versions'>,
            candidates: readonly DesignPanelCandidateSelection[]) {
            const { comparisonVersionId } = visitorTest;
            const versions = candidates.map(({ index, round, ref: { serverId, artifactId, revision }, frameId, opened }) => {
                const frame = opened.work.frames[frameId];
                if (!frame) throw new Error(say('plugins.design.ui.thisDesignFrameCouldNot', 'This Design frame could not be sent to the Session.'));
                const candidateNumber = round ? 1 : index + 1;
                return { versionId: comparisonVersionId ? `design-${runId}-${candidateNumber}` : `design-${candidateNumber}`,
                    selection: { ref: { serverId, artifactId }, revision, frameId, frameRevision: frame.frameRevision } };
            });
            const key = computeCanonicalDomainSeparatedDigest('design.visitor-build.approval.v1', versions.map(({ versionId, selection }) =>
                JSON.stringify([versionId, designFrameBuildKey(selection.ref.artifactId, selection.revision, selection.frameId)])));
            return { key, versions };
        }
        const dispose = mountDesignPanelWidget({
            ...(mixDraft ? { mixDraft } : {}),
            ...(details ? { inDetails: { artifactId: details.artifactId, round: details.round, onDone: details.onDone } } : {}),
            element: card, signal: panelSignal, session, selfAccountId: accountId,
            launchInput: details ? { panelRunId: details.panelRunId, session } : launchInput, executeAction,
            presentFailure: failureWords, reportDisplayedChoiceFailure,
            feedbackPresentation: { hostApi, surface: context.surface, expressionHost },
            waitForMarkupApproval, waitForHandoffApproval,
            readSessionEngine,
            readInvocations: (runId, readOptions) => readInvocations(runId, { ...readOptions, fresh: true }),
            observeInvocations: async (runId, receive, watchOptions) => {
                const read = () => readInvocations(runId, watchOptions).then(receive, error => {
                    if (!watchOptions.signal.aborted) watchOptions.onInterrupted(error);
                });
                const observation = await hostApi.watchResource(invocationResource(runId), event => {
                    if (event.kind === 'invalidated') void read();
                    else if (event.kind === 'error') watchOptions.onInterrupted(new PluginError({ code: event.code }));
                    else if (event.kind === 'complete') watchOptions.onInterrupted();
                }, { signal: watchOptions.signal });
                if (observation.initialSnapshot) {
                    receive(parseInvocations(observation.initialSnapshot.bytes));
                } else {
                    void read();
                }
                return observation;
            },
            readCandidate: async (ref, readOptions) => {
                const basis = await readWork(ref.artifactId, readOptions.latest ? undefined : ref.revision, readOptions,
                    panelBreakpointReads ??= breakpointReads(readOptions));
                return openedWork(basis, basis.breakpointProjection
                    ? await untilReadRetires(basis.breakpointProjection, readOptions.signal) : undefined);
            },
            onOpenInDetails: candidate => hostApi.openSurface(DESIGN_DETAILS_ID, {
                artifactId: candidate.ref.artifactId, revision: candidate.ref.revision, frameId: candidate.frameId,
                ...(candidate.original ? { originalRevision: candidate.original } : {}),
                ...(candidate.round ? { round: candidate.round } : {}),
                ...(panelRunId ? { panelRunId } : {}),
            // Details is a multiple-instance placement: one tab per Work, so reopening a Work reuses its tab.
            }, { ...options, instanceKey: candidate.ref.artifactId }),
            async onImplement(candidate) {
                await followPanelBuild(mixDraft, candidateBuildKey(candidate), panelSignal, {
                    start: () => sendToAgent({ ...candidate.opened, revision: candidate.ref.revision }, candidate.frameId,
                        candidate.original, candidate.retainedDraft),
                });
            },
            ...(mixDraft ? {
                onResumeBuild(candidate, buildSignal) {
                    watchPanelBuild(mixDraft, candidateBuildKey(candidate), buildSignal);
                },
                onResumeVisitorBuild(runId, visitorTest, candidates, buildSignal, onDelivered) {
                    const { key } = visitorBuild(runId, visitorTest, candidates);
                    watchPanelBuild(mixDraft, key, buildSignal, onDelivered);
                },
            } : {}),
            async onBuildVersions(runId, visitorTest, candidates) {
                panelSignal.throwIfAborted();
                const { key, versions } = visitorBuild(runId, visitorTest, candidates);
                const input = prepareDesignVisitorTestHandoff({ ...visitorTest, versions }, session.sessionId, runId);
                const handoff = await followPanelBuild(mixDraft, key, panelSignal, {
                    start: () => deliverToAgent({ ...input, idempotencyKey: globalThis.crypto.randomUUID() }),
                    visitorReach: input.visitorTest.reach,
                });
                return Boolean(handoff?.delivered);
            },
            onRefine: refine,
            onPreviewDraft(opened, frameId) {
                // Never saved, so it is drawn as a frozen preview: read-only, outside the live room and its discussions.
                openPanelEditor(say('plugins.design.ui.closePreview', 'Close preview'), { opened, readOnly: true, frozenPreview: true, editorOptions: focusFrame(opened, frameId) },
                    () => onPanelActive?.());
            },
            onFeedbackPart(candidate, part, audience) {
                openPanelEditor(say('plugins.design.ui.closeFeedback', 'Close feedback'), {
                    opened: { ...candidate.opened, revision: candidate.ref.revision },
                    editorOptions: { ...focusFrame(candidate.opened, part.frameId),
                        initialFeedback: { frameId: part.frameId, layerId: part.layerId, audience } },
                }, () => onPanelActive?.());
            },
            async onShowDrawn(candidate, drawn) {
                if (!candidate.original || !candidate.refinement) return;
                const refinement = { ...candidate.refinement, showing: drawn ? 'drawn' as const : 'refined' as const };
                if (await displayed.write(candidate.ref, refinement.revision, { ...options, round: candidate.round }, refinement.showing, candidate.original)) {
                    return { revision: drawn ? candidate.original : refinement.revision, original: candidate.original, refinement };
                }
            },
            onRestoreTurn: restoreTurn,
            onOpenPrevious: itemId => hostApi.openResource({ kind: 'session_board_item', itemId }, options),
            displayedRound: displayed,
            readDisplayedRevision: (ref, readOptions) => displayed.read(ref, ref.revision, readOptions),
            onActivity: onActive => {
                onPanelActive = onActive;
                return () => { if (onPanelActive === onActive) onPanelActive = undefined; };
            },
            ...(typeof hostApi.openSideChat === 'function' ? {
                onOpenSession: () => hostApi.openSideChat({ kind: 'existing', serverId, sessionId: id }, options),
            } : {}),
            ...(composer ? { explore: {
                active: composer.active,
                open: composer.write,
                restore: (value, note) => composer.write(value, { note, restore: true }),
            } } : {}),
            async prepareMix(parts, candidates, controls) {
                const sources = parts.flatMap(part => part.source ? [part.source] : []);
                if (sources.length !== parts.length || !sources[0]) throw new Error(say('plugins.design.ui.aSelectedDesignIsUnavailable', 'A selected Design is unavailable.'));
                const opened = new Map<string, DesignArtifactEditorOpened>();
                const sourceKey = (source: Pick<typeof sources[number], 'ref' | 'revision'>) => JSON.stringify([source.ref, source.revision]);
                const uniqueSources = new Map(sources.map(source => [sourceKey(source), source]));
                await Promise.all([...uniqueSources].map(async ([key, source]) => opened.set(key, await controls.readPinned(source))));
                function readSource(source: Pick<typeof sources[number], 'ref' | 'revision'>) {
                    return opened.get(sourceKey(source));
                }
                const first = sources[0];
                const mix = designMixApplyInput(readSource(first)!.work, first, parts, '', {
                    workForSource: source => readSource(source)?.work,
                });
                if (!mix) throw new Error(say('plugins.design.ui.pickPartsFromAtLeast', 'Pick parts from at least two variants to mix them.'));
                const input = mix;
                function selectedFrame(source: typeof input.destination) {
                    const item = readSource(source);
                    const frame = item?.work.frames[source.frameId];
                    if (!item || !frame) throw new Error(say('plugins.design.ui.aSelectedDesignIsUnavailable', 'A selected Design is unavailable.'));
                    return { opened: item, work: item.work, frame, sha256ByImageId: item.media?.sha256ByImageId,
                        mimeByAssetId: item.media?.mimeByAssetId, fontFaces: item.media?.fontFaces };
                }
                const destination = selectedFrame(input.destination);
                const composed = prepareMix(input, { destination, sources: input.variants.map(selectedFrame) });
                const media = composed.media && await prepareMixMedia(composed.work, composed.media, destination.opened.media,
                    (source, assetId) => readSource(source)?.media?.assets.get(assetId));
                const previewMedia = media ?? destination.opened.media;
                const title = destination.opened.title;
                const destinationPart = parts.find(part => part.source && sourceKey(part.source) === sourceKey(input.destination));
                const candidate = candidates.find(row => row.index + 1 === destinationPart?.variantIndex
                    && row.ref.artifactId === input.destination.ref.artifactId && row.ref.serverId === input.destination.ref.serverId);
                const original = candidate ? candidate.original : input.destination.revision;
                const copied = new Set(composed.mappings.map(mapping => designMixPartKey({
                    variantIndex: 0, name: '', label: '', frameId: mapping.source.frameId,
                    layerId: mapping.nodeId, source: mapping.source,
                })));
                let appliedRevision: ArtifactRevisionV1 | undefined;
                let proposal: { receipt: unknown } | undefined;
                let pendingBuild: ReturnType<typeof followPanelBuild> | undefined;
                let busy = false;
                let dismissed = false;
                const applyLabel = say('plugins.design.ui.applyTo', 'Apply to {destination}', { destination: title });
                function run(operation: () => Promise<void>, attempt?: 'build' | 'propose') {
                    if (busy) return;
                    busy = true;
                    publishPreview();
                    void operation().catch(async error => {
                        if (panelSignal.aborted) return;
                        const needsMedia = attempt && composed.media && isPluginError(error) && error.code === 'design_mix_asset_unavailable';
                        if (needsMedia && destination.opened.canEdit === false) {
                            if (!dismissed) preview.onBack();
                            controls.refuse(error);
                            return;
                        }
                        if ((needsMedia && attempt === 'build') || (isPluginError(error) && error.code === 'design_mix_apply_first')) {
                            controls.notice({ tone: 'failed', text: say('plugins.design.ui.applyThisMixBeforeSending', 'Apply this Mix before sending it to the agent.') });
                            return;
                        }
                        controls.notice({ tone: 'failed', text: await refusalText(error, say('plugins.design.ui.theMixCouldNotBe', 'The Mix could not be completed.')),
                            ...(needsMedia ? { action: { label: applyLabel, onPress: () => saveMix() } } : {}) }, needsMedia ? 'composition' : undefined);
                    }).finally(() => {
                        busy = false;
                        if (!signal.aborted) publishPreview();
                    });
                }
                async function adoptRevision(revision: ArtifactRevisionV1) {
                    appliedRevision = revision;
                    publishPreview();
                    await controls.clearSelection();
                    const refresh = async () => { if (candidate) await controls.refresh(candidate, revision); };
                    await saveRefinedChoice(input.destination.ref, revision, { original, round: candidate?.round }, refresh);
                    await refresh();
                    controls.notice({ tone: 'done', text: say('plugins.design.ui.theMixIsNowRevision', 'The Mix is now version {bodyVersion} of {title}.', { bodyVersion: revision.bodyVersion, title }) });
                }
                function reviewMix() {
                    const pending = proposal;
                    if (!pending) return;
                    try {
                        openPanelEditor(say('plugins.design.ui.closeReview', 'Close review'), {
                            opened: destination.opened,
                            initialProposalResult: pending.receipt,
                            async reopen(revision) {
                                return revision ? controls.readPinned({ ...input.destination, revision })
                                    : openedWork(await readWork(destination.opened.artifactId));
                            },
                            onInitialProposalDisposition(disposition) {
                                if (signal.aborted || proposal !== pending) return;
                                proposal = undefined;
                                closePanelEditor();
                                showStatus('');
                                if (disposition.kind === 'accepted') run(() => adoptRevision(disposition.revision));
                                else {
                                    if (!dismissed) controls.preview(undefined, preview.onBack);
                                    controls.notice({ tone: 'done', text: say('plugins.design.ui.theMixWasDeclinedYour', 'The Mix was declined. Your parts are still selected.') });
                                }
                            },
                        }, () => {});
                        showStatus('');
                    } catch (error) {
                        unavailable(error, reviewMix, say('plugins.design.ui.theMixReviewCouldNot', 'The Mix review could not be opened.'));
                    }
                }
                function noticePendingProposal() {
                    controls.notice({ tone: 'waiting',
                        text: say('plugins.design.ui.1ChangeProposedFor', '1 change proposed for {frame}', { frame: title }),
                        action: { label: say('plugins.design.ui.review', 'Review'), onPress: reviewMix } });
                }
                function publishPreview() {
                    if (dismissed && !appliedRevision) return;
                    controls.preview({ ...preview, busy, ...(pendingBuild ? { onImplement: undefined } : {}),
                        ...(appliedRevision ? { outcome: 'applied', onApply: undefined, onPropose: undefined }
                        : proposal ? { outcome: 'proposed', onApply: undefined, onPropose: undefined, onImplement: reviewMix } : {}) }, preview.onBack);
                }
                function saveMix(request?: Readonly<{ localId: string }>) {
                    if (appliedRevision || proposal) return;
                    run(async () => {
                        const result = await executeAction(DESIGN_ACTION_IDS.mixApply,
                            projectNativeJsonValueForTransport({ ...input, ...(request ? { proposal: request } : {}) }), options);
                        if (signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
                        if (isRecord(result) && result.kind === 'proposed') {
                            proposal = { receipt: result.result };
                            if (dismissed) noticePendingProposal();
                            return;
                        }
                        if (!isRecord(result) || result.kind !== 'applied') throw new Error(say('plugins.design.ui.theDesignMixOutcomeIs', 'The Design Mix outcome is unavailable.'));
                        await adoptRevision(ArtifactRevisionV1Schema.parse(result.revision));
                    }, request ? 'propose' : undefined);
                }
                // One id for this Mix, so pressing Propose again after a lost answer finds the same proposal.
                const proposalId = globalThis.crypto.randomUUID();
                const selectionKey = ({ ref, revision, frameId }: typeof input.destination) =>
                    designFrameBuildKey(ref.artifactId, revision, frameId);
                const mixBuildKey = computeCanonicalDomainSeparatedDigest('design.mix-build.approval.v1', [
                    selectionKey(input.destination),
                    ...input.variants.map(variant => JSON.stringify([selectionKey(variant), variant.selections])),
                ]);
                const notify = (outcome: DesignHandoff) => {
                    if (!dismissed) controls.notice({
                        tone: outcome.approvalPending ? 'waiting' : outcome.delivered ? 'done' : 'failed', text: outcome.outcome,
                    });
                };
                function watchBuild(start?: () => Promise<DesignHandoff | void>, admitted?: () => void) {
                    const key = appliedRevision ? designFrameBuildKey(input.destination.ref.artifactId, appliedRevision, composed.frame.frameId) : mixBuildKey;
                    const report = appliedRevision ? reportBuild : notify;
                    const attempt = followPanelBuild(mixDraft, key, panelSignal, {
                        start,
                        report(outcome) { report(outcome); admitted?.(); },
                    });
                    pendingBuild = attempt;
                    void attempt.finally(() => {
                        if (pendingBuild === attempt) pendingBuild = undefined;
                        if (!panelSignal.aborted) publishPreview();
                    }).catch(() => undefined);
                    return attempt;
                }
                const preview: DesignPanelMix = {
                    destination: title, parts: parts.filter(part => copied.has(designMixPartKey(part))),
                    work: designWorkWithEffectiveViewports(media?.snapshot ?? composed.work, destination.opened.breakpointProjection), frameId: composed.frame.frameId,
                    ...(previewMedia ? designBrowserMedia(previewMedia) : {}),
                    onBack() {
                        dismissed = true;
                        controls.preview(undefined, preview.onBack);
                        if (proposal) noticePendingProposal();
                    },
                    ...(destination.opened.canEdit !== false ? { onApply() { saveMix(); } } : {}),
                    ...(destination.opened.shared ? { onPropose() { saveMix({ localId: proposalId }); } } : {}),
                    onImplement() {
                        if (pendingBuild) return;
                        run(async () => {
                            const revision = appliedRevision;
                            let admitted!: () => void;
                            const admission = new Promise<void>(resolve => { admitted = resolve; });
                            const build = watchBuild(async () => {
                                if (revision) {
                                    const saved = await controls.readPinned({ ...input.destination, revision });
                                    return sendToAgent(saved, composed.frame.frameId, original);
                                }
                                return deliverToAgent({
                                    ...input, sessionId: id, idempotencyKey: globalThis.crypto.randomUUID(),
                                }, destination.opened.breakpointProjection);
                            }, admitted);
                            // The preview stays interactive while approval is pending.
                            await Promise.race([admission, build]);
                        }, appliedRevision ? undefined : 'build');
                    },
                };
                publishPreview();
                if (mixDraft) void watchBuild().catch(error => {
                    if (!panelSignal.aborted) unavailable(error);
                });
            },
        });
        if (details) panelSignal.addEventListener('abort', closePanelEditor, { once: true });
        else {
            detachEditor = () => { closePanelEditor(); dispose(); };
            showStatus('');
        }
    }

    let cursor: string | undefined;
    async function load(append = false) {
        if (pending) return;
        pending = true;
        more.disabled = true;
        retry.hidden = true;
        try {
            const result = await listDesignArtifacts(executeAction, DESIGN_WORK_ARTIFACT_KIND_V1, {
                ...(project ? { projectKey: project.projectKey } : {}), ...(append && cursor ? { cursor } : {}),
            }, options);
            if (!isRecord(result) || !Array.isArray(result.items)) throw new Error(say('plugins.design.ui.designWorkCouldNotBeListed', 'Design work could not be listed.'));
            if (!append) list.replaceChildren();
            for (const item of result.items) {
                if (!isRecord(item) || !isRecord(item.header) || typeof item.artifactId !== 'string' || typeof item.header.title !== 'string') continue;
                const id = item.artifactId;
                const button = document.createElement('button');
                button.type = 'button';
                button.textContent = item.header.title;
                button.addEventListener('click', () => { void open(id, { followLocation: true }).catch(unavailable); }, options);
                const row = document.createElement('li');
                row.append(button);
                list.append(row);
            }
            cursor = typeof result.nextCursor === 'string' ? result.nextCursor : undefined;
            more.hidden = cursor === undefined;
            showStatus(list.childElementCount ? '' : cursor ? say('plugins.design.ui.moreWorkIsAvailable', 'More work is available.') : say('plugins.design.ui.noDesignWorkYet', 'No design work yet.'));
        } catch (error) {
            unavailable(error, () => { void load(); }, say('plugins.design.ui.designWorkCouldNotBeListed', 'Design work could not be listed.'));
        } finally {
            pending = false;
            more.disabled = false;
        }
    }

    more.addEventListener('click', () => { void load(true); }, options);
    const route = readDesignStudioRoute(subPath);
    const launch = isRecord(launchInput) ? launchInput : undefined;
    const artifactId = typeof launch?.artifactId === 'string' ? launch.artifactId : undefined;
    const fromRepoFile = surfaceMount.kind === 'destination' && (
        surfaceMount.destination.localId === DESIGN_PROJECT_REPO_FILE_VIEWER_ID
        || surfaceMount.destination.localId === DESIGN_SESSION_REPO_FILE_VIEWER_ID
    );
    if (fromRepoFile) {
        const file = readDesignStudioWorkspaceFile(launch?.workspaceFile);
        if (file) await openRepo(file.ref);
        else showStatus(checkoutUnavailable);
    } else if (widget && sessionId && (launch?.panelRunId !== undefined || !artifactId)) {
        await openPanel(sessionId);
    } else if (route?.kind === 'work') {
        if (route.built && route.built.serverId !== serverId) {
            unavailable(new PluginError({ code: 'artifact_not_found' }), undefined);
            return;
        }
        const round = DesignImprovementRoundIdentitySchema.safeParse(launch?.round).data;
        const visitorImprovement = readDesignStudioVisitorImprovement(launchInput);
        await open(route.artifactId, {
            proposal: readDesignStudioProposal(launchInput), round, built: route.built ?? readDesignStudioBuilt(launchInput),
            ...(visitorImprovement ? { visitorImprovement, revision: visitorImprovement.revision, frameId: visitorImprovement.frameId } : {}),
        });
    } else if (route?.kind === 'repo-work') {
        await openRepo(route.ref);
    } else if (artifactId) {
        const revision = launch?.revision === undefined ? undefined : ArtifactRevisionV1Schema.parse(launch.revision);
        const frameId = typeof launch?.frameId === 'string' ? launch.frameId : undefined;
        const panelRunId = typeof launch?.panelRunId === 'string' ? launch.panelRunId : undefined;
        const originalRevision = ArtifactRevisionV1Schema.safeParse(launch?.originalRevision).data;
        const round = DesignImprovementRoundIdentitySchema.safeParse(launch?.round).data;
        await open(artifactId, { followLocation: true, revision, frameId, panelRunId, originalRevision, round });
    } else if (route?.kind === 'system') {
        showSavedSystem(route.artifactId, readDesignStudioSystemTab(launchInput), route.scope, route.comment);
    } else if (route?.kind === 'import') {
        const starter = readDesignStudioStarter(launchInput);
        if (starter === 'figma') {
            showStudioView({
                kind: 'import-figma',
                ...(studioProject?.projectKey ? { projectKey: studioProject.projectKey } : {}),
                ...projectSource,
                onBack: goHome,
                onImported: (id, diagnostics) => { void open(id, { followLocation: true, diagnostics }).catch(unavailable); },
            });
        } else if (starter === 'assets') {
            showStudioView({
                kind: 'import-assets',
                ...(binary ? { binary } : {}),
                ...(studioProject?.projectKey ? { projectKey: studioProject.projectKey } : {}),
                ...projectSource,
                onBack: goHome,
                onOpenPack: (artifactId, signal) => hostApi.openResource({ kind: 'artifact', artifactId }, { signal }),
                onImported: id => { void open(id, { followLocation: true }).catch(unavailable); },
            });
        } else {
            const { ownership, leave } = standaloneSystemDraft();
            showStudioView({ kind: 'import', serverId, ownership, onBack: leave, onSaved: finishSystemSave });
        }
    } else if (route?.kind === 'systems') {
        const { ownership, leave } = standaloneSystemDraft();
        showStudioView({
            kind: 'project', serverId, flow: route.flow, ownership, onSaved: finishSystemSave, onLeave: leave,
        });
    } else if (route?.kind === 'project') {
        // A restored page has lost the Project facts the tab passed; the tab reopens the flow with them.
        if (!studioProject) showStatus(say('plugins.design.ui.openThisFromTheProjects', 'Open this from the Project’s Design tab.'));
        else {
            const { name } = studioProject;
            const initialRepoEvidence = route.flow === 'create-repo' ? readDesignRepoEvidence(launchInput) : undefined;
            showStudioView({ kind: 'project', serverId, project: studioProject, flow: route.flow,
                ...(initialRepoEvidence ? { initialRepoEvidence } : {}),
                onSaved: finishSystemSave,
                onLeave: () => { detachView?.(); showStatus(say('plugins.design.ui.nothingWasSavedGoBack', 'Nothing was saved. Go back to {name} to continue.', { name })); } });
        }
    } else if (target.kind === 'app') {
        goHome();
    } else if (project) {
        await load();
    } else {
        showStatus(say('plugins.design.ui.openADesignWorkFrom', 'Open a Design work from this session or its project.'));
    }
}
