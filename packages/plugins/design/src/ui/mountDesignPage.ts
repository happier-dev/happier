import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { readHostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import type { DesignRepoRef } from '../actions/designRepoContracts.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { buildQualifiedPluginContributionKey, isPluginError, isRecord, PluginError, readPluginErrorRequestIdV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { ACTION_OPERATION_CANCEL_ACTION_ID_V1, DiscussionListResultV1Schema, isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { PluginUiActionOperationHostReadResultV1ProtocolSchema } from '@happier-dev/plugin-sdk/protocol';
import { ProjectPagesListOutputV1Schema, PROJECT_SOURCE_READ_ACTION_ID_V1, ProjectSourceV1Schema, readProjectDesignSystemAttachmentV1 } from '@happier-dev/plugin-sdk/actions';
import { DesignPreferencesSchema } from '../actions/designWorkBreakpoints.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { watchDesignAppearance } from './designAppearance.js';
import { listDesignArtifacts, readDesignWorkDocument } from './designArtifactReads.js';
import { duplicateDesignArtifact } from './designArtifactWrites.js';
import { createDesignExpressionHost } from './designExpressionHost.js';
import { designEditorChrome, mountDesignEditor, type DesignArtifactEditorOpened, type DesignEditorMountInput } from './mountDesignEditor.js';
import { DESIGN_PAGE_ID, DESIGN_DETAILS_ID, DESIGN_HOME_ID, DESIGN_PROJECT_REPO_FILE_VIEWER_ID, DESIGN_SESSION_REPO_FILE_VIEWER_ID } from './designPage.js';
import { designStudioRepoWorkPath, designStudioSystemPath, designStudioWorkPath, openDesignStudio, readDesignRepoEvidence, readDesignSocialDraft, readDesignStudioProject, readDesignStudioRoute, readDesignStudioStarter, readDesignStudioSystemTab, readDesignStudioWorkspaceFile, type PublishedDesignSystemScope } from './designStudioRoutes.js';
import { readRepoDesignEditor } from './repoDesignEditor.js';
import { designMixApplyInput, designMixPart, type DesignMixPart, type DesignMixPinned } from './editor/designNavigation.js';
import type { DesignPanelCandidateSelection } from './mountDesignPanelWidget.js';
import { designActionFailureWords, presentDesignActionFailure, readableDesignMessage } from './designMessages.js';
import { mountDesignStudioView, type DesignStudioView } from './systems/mountDesignStudioViews.js';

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
    if (!accountScope) throw new Error('Sign in to a Home to use Design.');
    const { serverId, accountId } = accountScope;
    const options = { signal };
    // The host's resolved colour scheme (kept current through `watchContext`) and the guest width are the appearance
    // facts Design composes from; `html.dark` is a side effect of the theme stylesheet and is absent when the host
    // themes the frame another way.
    const appearance = watchDesignAppearance(context);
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
        retry.textContent = actionLabel ?? 'Retry';
        retry.hidden = !recovery;
    }

    const failureWords = (error: PluginError, failureSignal: AbortSignal) =>
        designActionFailureWords(hostApi, error, failureSignal);

    function unavailable(error: unknown, recovery = retryOpen, fallback = 'Design work could not be opened.') {
        if (signal.aborted) return;
        const cause = isPluginError(error) ? error : undefined;
        const message = readableDesignMessage(cause?.data.message ?? (typeof error === 'string' ? error : undefined));
        showStatus(message ?? fallback, recovery);
        if (!cause) return;
        const current = new AbortController();
        presentation = current;
        void presentDesignActionFailure(hostApi, cause, AbortSignal.any([signal, current.signal]))?.then(result => {
            if (!signal.aborted && !current.signal.aborted) status.textContent = readableDesignMessage(result.reason) ?? message ?? fallback;
        }, () => {});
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
    const executeAction: DesignEditorMountInput['executeAction'] = (actionId, input, actionOptions) =>
        hostApi.executeAction(actionId, input, actionOptions);
    const sessionId = target.kind === 'session' ? target.sessionId : null;
    const editorChrome = designEditorChrome(target.kind === 'session' ? 'session' : studioProject ? 'project' : 'app');
    const watchDiscussion: DesignEditorMountInput['watchDiscussion'] = (discussionId, onInvalidated, watchOptions) =>
        hostApi.watchResource({ hostRead: 'discussion.get', input: { discussionId } }, event => {
            if (event.kind === 'invalidated') onInvalidated(event.messageSeqs);
        }, watchOptions);
    const watchLibrary: DesignEditorMountInput['watchLibrary'] = (artifactId, onRevision, watchOptions) =>
        hostApi.watchResource({ hostRead: 'artifact.get', input: { artifactId } }, event => {
            if (event.kind === 'invalidated') onRevision('invalidated');
            if (event.kind === 'error' && event.code === 'denied') onRevision('unavailable');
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
        const discussions = parsed.data.discussions
            .filter((discussion) => {
                if (discussion.anchor !== null) return false;
                if (discussion.latestMessage.producerV1?.kind === 'public_share_guest') return true;
                const content = discussion.latestMessage.content;
                return content !== null && content !== undefined && 'publicReview' in content && content.publicReview !== undefined;
            })
            .map((discussion) => ({ id: discussion.id }));
        return { discussions, next: parsed.data.nextCursor ?? null };
    };
    const baseEditor = {
        executeAction, watchDiscussion, watchLibrary, watchBackgroundRemoval, appearanceSource: appearance, signal, serverId, chrome: editorChrome, sessionId, hostApi,
        libraryPresentation: { hostApi, surface: context.surface },
        presentFailure: failureWords,
        expressionHost, fetchPublicReviewDiscussions,
        socialDraftText: readDesignSocialDraft(launchInput)?.text,
        ...(binary ? { binary } : {}),
        selfAccountId: accountId, onStatus: ((message, action) => {
            if (signal.aborted) return;
            if (message && !readableDesignMessage(message)) {
                unavailable(new PluginError({ code: message }), retryOpen, 'Could not load a Design feature.');
                return;
            }
            const run = action ? () => {
                void action.run().catch(error => unavailable(error, run, 'The copy could not be opened.'));
            } : undefined;
            showStatus(message, run, false, action?.label);
        }) satisfies DesignEditorMountInput['onStatus'],
    };
    function mountWorkEditor(input: Omit<DesignEditorMountInput, keyof typeof baseEditor>) {
        const isArtifact = 'artifactId' in input.opened;
        const mountedRender = isArtifact
            ? connectMountedDesignRender({ context, document, requesterAccountId: accountId, signal }) : undefined;
        try {
            const unmount = mountDesignEditor({ ...baseEditor, ...input,
                ...(signedInLink ? {} : { readTemplate: (id: string, readSignal: AbortSignal) => readDesignWorkDocument(executeAction, binary, id, {}, { signal: readSignal }) }),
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
            try {
                const response = await executeAction(DESIGN_ACTION_IDS.settings, {}, readOptions);
                return DesignPreferencesSchema.parse(isRecord(response) ? response.preferences : undefined);
            } catch (error) {
                return useFallback(error, {});
            }
        }
        async function readProjectSource(sourceId: string) {
            const response = await executeAction(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, readOptions);
            // Work granted directly can be visible even when its Project is private to the owner.
            if (isRecord(response) && response.ok === false) return undefined;
            const current = ProjectSourceV1Schema.parse(isRecord(response) ? response.source : undefined);
            if (current.id !== sourceId) throw new Error('The Design Project Source could not be opened.');
            return current;
        }
        let account: ReturnType<typeof preferences> | undefined;
        const projects = new Map<string, ReturnType<typeof readProjectSource>>();
        function projectSource(sourceId: string) {
            let read = projects.get(sourceId);
            if (!read) {
                read = readProjectSource(sourceId).catch(error => useFallback(error, undefined));
                projects.set(sourceId, read);
            }
            return read;
        }
        return {
            readPreferences: () => account ??= preferences(),
            async readProjectBreakpoints(sourceId: string) {
                return (await projectSource(sourceId))?.designBreakpoints;
            },
            async readProjectLibrary(sourceId: string) {
                return readProjectDesignSystemAttachmentV1(await projectSource(sourceId))?.ref.artifactId;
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
            includeInitialDiscussions: readOptions.includeInitialDiscussions,
        }, readOptions), readOptions.signal);
    }

    function openedWork(basis: Awaited<ReturnType<typeof readWork>>,
        breakpointProjection?: Awaited<typeof basis.breakpointProjection>): DesignArtifactEditorOpened {
        return {
            artifactId: basis.artifact.artifactId, revision: basis.artifact.revision,
            title: typeof basis.artifact.header.title === 'string' ? basis.artifact.header.title : '',
            ...(typeof basis.artifact.header.projectKey === 'string' ? { projectKey: basis.artifact.header.projectKey } : {}),
            work: basis.work, media: basis.media, breakpointProjection,
            storeCopy: basis.storeCopy,
            canEdit: basis.artifact.access !== 'view',
        };
    }

    async function sendToAgent(opened: Pick<DesignArtifactEditorOpened, 'artifactId' | 'revision' | 'work'>, frameId: string) {
        const frame = opened.work.frames[frameId];
        if (!sessionId || !frame) throw new Error('This Design frame could not be sent to the Session.');
        await executeAction(DESIGN_ACTION_IDS.mixHandoff, {
            sessionId, idempotencyKey: globalThis.crypto.randomUUID(), variants: [],
            destination: { ref: { serverId, artifactId: opened.artifactId }, revision: opened.revision, frameId, frameRevision: frame.frameRevision },
        }, options);
    }

    function focusFrame(opened: DesignArtifactEditorOpened, frameId: string): NonNullable<DesignEditorMountInput['editorOptions']> {
        const frame = opened.work.frames[frameId];
        if (!frame) throw new Error('The saved Design frame is unavailable.');
        const layerId = frame.layerTree.roots[0];
        return {
            focusNodeId: frameId, showLevels: true,
            ...(layerId ? { initialSelection: { frameId, layerId } } : {}),
        };
    }

    /** Design Home is the native rail page; the Studio returns to it through the host, still carrying Social's post text. */
    function goHome() {
        const socialDraft = readDesignSocialDraft(launchInput);
        void hostApi.openSurface(DESIGN_HOME_ID, socialDraft ? { socialDraft } : undefined, options).catch(unavailable);
    }

    /** One Studio view at a time beside the canvas host: the saved Soul preview, the import, or a Project flow. */
    function showStudioView(view: DesignStudioView) {
        detachView?.();
        const page = document.createElement('div');
        page.style.cssText = 'position:fixed;inset:0';
        selected.before(page);
        const unmount = mountDesignStudioView({ element: page, executeAction, signal, appearance, folderHost: hostApi, presentFailure: failureWords, view });
        detachView = () => { unmount(); page.remove(); detachView = undefined; };
        showStatus('');
    }

    async function duplicateSavedDesign(source: { artifactId: string; revision: ArtifactRevisionV1; title: string }, copySignal: AbortSignal) {
        const { artifactId, revision, title } = source;
        const copyOptions = { signal: copySignal };
        const result = await duplicateDesignArtifact(executeAction, {
            ref: { serverId, artifactId }, revision, title: title ? `${title} copy` : 'Design copy', destination: 'personal',
        }, copyOptions);
        if (copySignal.aborted) return;
        if (result.kind === 'approval') {
            showStatus('Approve the request to finish duplicating this design.');
            return;
        }
        await hostApi.openResource({ kind: 'artifact', artifactId: result.artifactId }, copyOptions);
    }

    function showSavedSystem(artifactId: string, systemTab?: 'components', scope?: PublishedDesignSystemScope) {
        showStudioView({ kind: 'system', artifactId, ...(scope ? { scope } : {}), ...(systemTab ? { systemTab } : {}), ...(binary ? { binary } : {}), onBack: goHome,
            serverId, onStoreReplace: () => showSavedSystem(artifactId, systemTab, scope),
            onStoreCopy: id => { void openSavedSystem(id).catch(unavailable); },
            signedInLink, onDuplicate: (source, copySignal) => duplicateSavedDesign({ ...source, artifactId }, copySignal),
            onShare: () => hostApi.openResource({ kind: 'artifact', artifactId, presentation: 'share' }, options) });
    }

    function finishSystemSave(artifactId: string, folderWarning?: string) {
        void openSavedSystem(artifactId).then(() => {
            if (folderWarning && !signal.aborted) showStatus(folderWarning);
        }).catch(unavailable);
    }

    async function openSavedSystem(artifactId: string) {
        const path = designStudioSystemPath(artifactId);
        const location = await hostApi.replacePageLocation(path, { signal });
        if (signal.aborted || location.subPath !== path) return;
        showSavedSystem(artifactId);
    }

    const checkoutUnavailable = 'Open this Project on the Machine with this checkout.';
    function projectForRepo(ref: DesignRepoRef) {
        const checkout = studioProject?.checkout;
        return checkout?.serverId === serverId && checkout.workspaceId === ref.workspaceId && checkout.machineId === ref.machineId
            ? studioProject : undefined;
    }

    function showRepoRecovery(ref: DesignRepoRef, recover: () => void) {
        const project = projectForRepo(ref);
        const panel = document.createElement('section');
        panel.setAttribute('aria-label', 'Repository checkout');
        const lifetime = new AbortController();
        const recoveryOptions = { signal: lifetime.signal };
        const showRecoveryFailure = (error: unknown) => {
            if (!lifetime.signal.aborted) unavailable(error, recover);
        };
        const description = document.createElement('p');
        description.textContent = [project?.name, project?.checkout?.rootPath, ref.path, `Machine ${ref.machineId}`]
            .filter(Boolean).join(' · ');
        const back = document.createElement('button');
        back.type = 'button';
        back.textContent = project ? `Back to ${project.name}` : 'Back to Project';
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
                    message: destination?.disabledReason ?? 'The Project Design page could not be opened.' });
                await executeAction('workspace.tabs.open', { href: destination.href }, recoveryOptions);
            })().catch(showRecoveryFailure).finally(() => { back.disabled = false; });
        }, recoveryOptions);
        const choose = document.createElement('button');
        choose.type = 'button';
        choose.textContent = 'Choose checkout';
        choose.addEventListener('click', () => {
            choose.disabled = true;
            void hostApi.selectActionInput({ hostAction: { action: 'externalActionTarget', projection: 'projectCheckout' },
                projectQuery: { kind: 'saved' } }, recoveryOptions).then(async (selected) => {
                if (lifetime.signal.aborted || selected.kind !== 'projectCheckout') return;
                await openRepoLocation({ ...ref, workspaceId: selected.checkout.workspaceId, machineId: selected.checkout.machineId },
                    designStudioRepoWorkPath(ref), lifetime.signal);
            }).catch(showRecoveryFailure).finally(() => { choose.disabled = false; });
        }, recoveryOptions);
        panel.append(description, back, choose);
        retry.after(panel);
        repoRecovery = { panel, lifetime };
    }

    async function openRepo(ref: DesignRepoRef) {
        openRequest?.abort();
        const request = new AbortController();
        openRequest = request;
        const readSignal = AbortSignal.any([signal, request.signal]);
        const recover = () => { void openRepo(ref); };
        showStatus('Opening repository design…', undefined, true);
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
            detachEditor = mountWorkEditor({
                element: selected,
                opened,
                repoProjectName: projectForRepo(ref)?.name,
                openRepoFile: () => hostApi.openResource({
                    kind: 'workspace_file', workspaceId: ref.workspaceId, machineId: ref.machineId, path: ref.path, viewer: 'text',
                }, options),
                openWork: artifactId => hostApi.openResource({ kind: 'artifact', artifactId }, options),
                openRepoShare: (source, anchor) => hostApi.openResource({ kind: 'design_repo_work', presentation: 'share', ...source },
                    anchor ? { ...options, anchor } : options),
                openSourceControl: () => hostApi.openResource({
                    kind: 'workspace_source_control', workspaceId: ref.workspaceId, machineId: ref.machineId,
                }, options),
            });
            selected.setAttribute('data-design-open', '');
            selected.style.cssText = 'position:fixed;inset:0;height:100%';
            showStatus('');
        } catch (error) {
            if (readSignal.aborted) return;
            unavailable(error, recover, isPluginError(error) && error.code === 'source_unavailable'
                ? checkoutUnavailable : 'The repository design could not be opened.');
            if (isPluginError(error) && error.code === 'source_unavailable') showRepoRecovery(ref, recover);
        } finally {
            if (openRequest === request) openRequest = undefined;
        }
    }

    async function openRepoLocation(ref: DesignRepoRef, backLocation: string, locationSignal = signal) {
        const subPath = designStudioRepoWorkPath(ref);
        if (surfaceMount.kind === 'destination') {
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
    }> = {}) {
        const { followLocation = false, revision, frameId, panelRunId, diagnostics = [] } = input;
        openRequest?.abort();
        const request = new AbortController();
        openRequest = request;
        const readSignal = AbortSignal.any([signal, request.signal]);
        const readOptions = { signal: readSignal, includeInitialDiscussions: true } as const;
        const recover = () => { void open(artifactId, input); };
        showStatus('Loading design work…', undefined, true);
        let preferenceFailure: { error: unknown } | undefined;
        const breakpointReadsForOpen = breakpointReads(readOptions, error => { preferenceFailure ??= { error }; });
        let basis: Awaited<ReturnType<typeof readWork>>;
        try {
            basis = await readWork(artifactId, revision, readOptions, breakpointReadsForOpen);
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
                showStatus('The connection to Design closed.', () => window.location.reload());
                return;
            }
            if (readSignal.aborted) return;
            request.abort();
            unavailable(error, recover);
            return;
        } finally {
            if (openRequest === request) openRequest = undefined;
        }
        // One decision from the opened Artifact's kind: a `design_preview.v1` is a frozen, read-only, roomless view.
        const frozen = basis.artifact.header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1;
        const opened = () => openedWork(basis);
        async function reopen() {
            basis = await readWork(artifactId);
            return openedWork(basis, basis.breakpointProjection
                ? await untilReadRetires(basis.breakpointProjection, signal) : undefined);
        }
        let regenerating = false;
        async function regenerate(runId: string, sessionId: string) {
            if (regenerating) return;
            regenerating = true;
            status.textContent = 'Starting Design panel…';
            try {
                const { regenerateDesignPanel } = await import('./mountDesignPanelWidget.js');
                const result = await regenerateDesignPanel(executeAction, runId, sessionId, options);
                if (signal.aborted) return;
                if (isPluginActionApprovalRequestCreated(result)) {
                    status.textContent = 'Approve the new Design panel to start it.';
                } else if (isRecord(result) && isRecord(result.run) && typeof result.run.id === 'string') {
                    status.textContent = 'Design panel started.';
                } else {
                    throw new Error('The Design panel could not be started.');
                }
            } catch (error) {
                unavailable(error);
            } finally {
                regenerating = false;
            }
        }
        // The canvas editor owns the opened Work from here: Studio on a Project page, Details in a Session, touch on a phone.
        detachView?.();
        detachEditor?.();
        detachEditor = null;
        importDiagnostics?.remove();
        importDiagnostics = undefined;
        selected.replaceChildren();
        retryOpen = recover;
        const sourceId = typeof basis.artifact.header.projectSourceId === 'string'
            ? basis.artifact.header.projectSourceId : projectSource.projectSourceId;
        try {
            const disposeEditor = mountWorkEditor({
                element: selected,
                opened: opened(),
                initialDiscussions: basis.initialDiscussions,
                ...(frameId ? { onImplement: sendToAgent } : {}),
                ...(sourceId ? { readProjectLibrary: () => breakpointReadsForOpen.readProjectLibrary(sourceId) } : {}),
                ...(basis.breakpointProjection ? {
                    initialBreakpointProjection: basis.breakpointProjection,
                } : {}),
                ...(studioProject && !revision && !frozen ? { figmaImport: {
                    projectKey: studioProject.projectKey, ...projectSource,
                    onImported: (id, issues) => open(id, { followLocation: true, diagnostics: issues }),
                } } : {}),
                ...(frozen ? { readOnly: true, frozenPreview: true } : revision || signedInLink ? { readOnly: true } : {
                    reopen,
                    async readHistoricalWork(selected: ArtifactRevisionV1) {
                        const historical = await readWork(artifactId, selected);
                        return openedWork(historical, historical.breakpointProjection
                            ? await untilReadRetires(historical.breakpointProjection, signal) : undefined);
                    },
                    openWork: (id: string) => open(id, { followLocation: true }),
                    onCreatedWork: (id: string) => open(id, { followLocation: true }),
                    onStoreReplace: recover,
                    ...(['owner', 'admin'].includes(basis.artifact.access) ? {
                        openWorkShare: anchor => hostApi.openResource({ kind: 'artifact', artifactId, presentation: 'share', ...projectSource },
                            anchor ? { ...options, anchor } : options),
                    } : {}),
                    ...(studioProject?.checkout?.serverId === serverId ? {
                        copyToRepo: { checkout: studioProject.checkout, onCopied: (ref: DesignRepoRef) => openRepoLocation(ref, designStudioWorkPath(artifactId)) },
                    } : {}),
                }),
                editorOptions: {
                    ...(frameId ? focusFrame(opened(), frameId) : {}),
                    ...(!frozen && (signedInLink || basis.artifact.access === 'view') ? {
                        onDuplicate: () => duplicateSavedDesign(opened(), signal),
                    } : {}),
                    ...(panelRunId && sessionId ? { onRegenerate: () => { void regenerate(panelRunId, sessionId); } } : {}),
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
        const reportBreakpointFailure = (error: unknown) => {
            if (mounted === detachEditor) unavailable(error, recover, 'Could not load Design breakpoint preferences.');
        };
        void basis.breakpointProjection?.then(() => {
            if (preferenceFailure) reportBreakpointFailure(preferenceFailure.error);
        }, reportBreakpointFailure);
        if (diagnostics.length > 0) {
            const heading = document.createElement('p');
            heading.textContent = 'Imported with fidelity differences';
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
    }

    async function openPanel(id: string) {
        const { mountDesignPanelWidget } = await import('./mountDesignPanelWidget.js');
        if (signal.aborted) return;
        const card = document.createElement('div');
        const mix = document.createElement('section');
        const close = document.createElement('button');
        const canvas = document.createElement('div');
        close.type = 'button';
        close.textContent = 'Close Mix';
        mix.hidden = true;
        mix.append(close, canvas);
        selected.replaceChildren(card, mix);
        const proposalThreads = new Map<string, NonNullable<Parameters<NonNullable<DesignEditorMountInput['onProposalThread']>>[0]>>();
        let draft: { parts: readonly DesignMixPart[]; prompt: string } = { parts: [], prompt: '' };
        let detachMix: (() => void) | undefined;
        let active: DesignPanelCandidateSelection | undefined;
        let resetMixCard: (() => void) | undefined;
        function closeMix() {
            detachMix?.();
            detachMix = undefined;
            active = undefined;
            draft = { parts: [], prompt: '' };
            proposalThreads.clear();
            mix.hidden = true;
            if (!signal.aborted) resetMixCard?.();
            resetMixCard = undefined;
        }
        close.addEventListener('click', closeMix, options);
        const matches = (source: DesignMixPinned, candidate: DesignPanelCandidateSelection) =>
            source.ref.serverId === candidate.ref.serverId && source.ref.artifactId === candidate.ref.artifactId
            && source.revision.headerVersion === candidate.ref.revision.headerVersion
            && source.revision.bodyVersion === candidate.ref.revision.bodyVersion;
        function openMix(candidate: DesignPanelCandidateSelection, candidates: readonly DesignPanelCandidateSelection[]) {
            if (active === candidate || signal.aborted) return;
            detachMix?.();
            active = candidate;
            mix.hidden = false;
            const annotate = (work: DesignWorkV1, pinned: DesignMixPinned, parts: readonly DesignMixPart[]) =>
                parts.map(part => part.source ? part : designMixPart(work, part.frameId, part.layerId, candidate.index + 1, pinned));
            const initialParts = draft.parts.map(part => {
                if (!part.source || !matches(part.source, candidate)) return part;
                const { source: _, ...local } = part;
                return local;
            });
            const { opened } = candidate;
            detachMix = mountWorkEditor({
                element: canvas, opened, readOnly: true, onImplement: sendToAgent,
                editorOptions: { ...focusFrame(opened, candidate.frameId), initialTool: 'mix',
                    initialMix: { parts: initialParts, prompt: draft.prompt }, onBack: closeMix },
                onMixDraft: (parts, prompt) => {
                    const { revision, ...ref } = candidate.ref;
                    draft = { parts: annotate(opened.work, { ref, revision }, parts), prompt };
                },
                onProposalThread: thread => {
                    if (thread) proposalThreads.set(opened.artifactId, thread);
                    else proposalThreads.delete(opened.artifactId);
                },
                async applyMix(work, pinned, parts, prompt) {
                    const input = designMixApplyInput(work, pinned, annotate(work, pinned, parts), prompt, {
                        workForSource: source => candidates.find(candidate => matches(source, candidate))?.opened.work,
                        proposalForDestination: destination => {
                            const parentMessageRef = proposalThreads.get(destination.ref.artifactId);
                            return parentMessageRef ? { parentMessageRef, localId: globalThis.crypto.randomUUID() } : undefined;
                        },
                    });
                    if (!input) throw new Error('Pick parts from at least two variants to mix them.');
                    const result = await executeAction(DESIGN_ACTION_IDS.mixApply, input as unknown as JsonValue, options);
                    if (signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
                    if (!isRecord(result) || (result.kind !== 'proposed' && result.kind !== 'applied')) {
                        throw new Error('The Design mix outcome is unavailable.');
                    }
                    status.textContent = result.kind === 'proposed'
                        ? 'The mix was proposed in the Design discussion.' : 'The mix was saved to the destination variant.';
                    closeMix();
                },
            });
        }
        let panelBreakpointReads: ReturnType<typeof breakpointReads> | undefined;
        const dispose = mountDesignPanelWidget({
            element: card, signal, session: { serverId, sessionId: id }, launchInput, executeAction,
            readCandidate: async (ref, readOptions) => {
                const basis = await readWork(ref.artifactId, ref.revision, readOptions,
                    panelBreakpointReads ??= breakpointReads(readOptions));
                return openedWork(basis, basis.breakpointProjection
                    ? await untilReadRetires(basis.breakpointProjection, readOptions.signal) : undefined);
            },
            onOpenInDetails: candidate => hostApi.openSurface(DESIGN_DETAILS_ID, {
                artifactId: candidate.ref.artifactId, revision: candidate.ref.revision, frameId: candidate.frameId,
                ...(isRecord(launchInput) && typeof launchInput.panelRunId === 'string' ? { panelRunId: launchInput.panelRunId } : {}),
            }, options),
            onImplement: candidate => sendToAgent(candidate.opened, candidate.frameId),
            onSelectToMix: (candidate, candidates, onClose) => {
                openMix(candidate, candidates);
                resetMixCard = onClose;
            },
            onFocusVariant: (candidate, candidates) => { if (active) openMix(candidate, candidates); },
        });
        detachEditor = () => { closeMix(); dispose(); };
        showStatus('');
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
            if (!isRecord(result) || !Array.isArray(result.items)) throw new Error('Design work could not be listed.');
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
            showStatus(list.childElementCount ? '' : cursor ? 'More work is available.' : 'No design work yet.');
        } catch (error) {
            unavailable(error, () => { void load(); }, 'Design work could not be listed.');
        } finally {
            pending = false;
            more.disabled = false;
        }
    }

    more.addEventListener('click', () => { void load(true); }, options);
    const route = readDesignStudioRoute(subPath);
    const widget = surfaceMount.kind === 'embedded' && surfaceMount.role === 'widget';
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
        await open(route.artifactId);
    } else if (route?.kind === 'repo-work') {
        await openRepo(route.ref);
    } else if (artifactId) {
        const revision = launch?.revision === undefined ? undefined : ArtifactRevisionV1Schema.parse(launch.revision);
        const frameId = typeof launch?.frameId === 'string' ? launch.frameId : undefined;
        const panelRunId = typeof launch?.panelRunId === 'string' ? launch.panelRunId : undefined;
        await open(artifactId, { followLocation: true, revision, frameId, panelRunId });
    } else if (route?.kind === 'system') {
        showSavedSystem(route.artifactId, readDesignStudioSystemTab(launchInput), route.scope);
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
                onImported: id => { void open(id, { followLocation: true }).catch(unavailable); },
            });
        } else {
            showStudioView({ kind: 'import', serverId, onBack: goHome, onSaved: finishSystemSave });
        }
    } else if (route?.kind === 'systems') {
        showStudioView({
            kind: 'project', serverId, flow: route.flow,
            onSaved: finishSystemSave,
            onLeave: goHome,
        });
    } else if (route?.kind === 'project') {
        // A restored page has lost the Project facts the tab passed; the tab reopens the flow with them.
        if (!studioProject) showStatus('Open this from the Project’s Design tab.');
        else {
            const { name } = studioProject;
            const initialRepoEvidence = route.flow === 'create-repo' ? readDesignRepoEvidence(launchInput) : undefined;
            showStudioView({ kind: 'project', serverId, project: studioProject, flow: route.flow,
                ...(initialRepoEvidence ? { initialRepoEvidence } : {}),
                onSaved: finishSystemSave,
                onLeave: () => { detachView?.(); showStatus(`Nothing was saved. Go back to ${name} to continue.`); } });
        }
    } else if (target.kind === 'app') {
        goHome();
    } else if (project) {
        await load();
    } else {
        showStatus('Open a Design work from this session or its project.');
    }
}
