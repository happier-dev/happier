import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { presentActionFailure, readHostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import { decodeDesignWorkContent } from '../actions/designActions.js';
import { isPluginError, isRecord, PluginError, readPluginErrorRequestIdV1, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactDocumentV1Schema } from '@happier-dev/plugin-sdk/resources';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { ProjectSourceV1Schema } from '@happier-dev/plugin-sdk/actions';
import { DesignPreferencesSchema, readOpenedDesignBreakpoints } from '../actions/designWorkBreakpoints.js';
import { DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { designEditorChrome, mountDesignEditor, type DesignEditorMountInput } from './mountDesignEditor.js';
import { designStylesheetDataUri } from './DesignStylesheet.js';
import { DESIGN_DETAILS_ID } from './designPage.js';
import { designMixApplyInput, designMixPart, type DesignMixPart, type DesignMixPinned } from './editor/designNavigation.js';
import type { DesignPanelCandidateSelection } from './mountDesignPanelWidget.js';
import { mountDesignHome } from './systems/mountDesignHome.js';
import { mountProjectDesignPage } from './systems/mountProjectDesignPage.js';

const workPageCss = `
    #work[data-design-open] { overflow: hidden; }
    main:has(#work[data-design-open]) > #status:not(:empty),
    main:has(#work[data-design-open]) > #retry:not([hidden]),
    .design-import-diagnostics { position: fixed; z-index: 31; }
    main:has(#work[data-design-open]) > #status:not(:empty) {
        inset: auto 12px 88px;
        margin: 0;
        padding: 8px 84px 8px 12px;
        border-radius: 8px;
        color: var(--happier-plugin-color-text, #1c1c1e);
        background: var(--happier-plugin-color-elevated-surface, white);
    }
    main:has(#work[data-design-open]) > #retry:not([hidden]) { right: 24px; bottom: 92px; }
    .design-import-diagnostics {
        inset: auto 12px 88px;
        max-height: 40%;
        overflow: auto;
        padding: 0 12px;
        border-radius: 8px;
        background: var(--happier-plugin-color-elevated-surface, white);
    }
`;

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

function readableMessage(message: string | undefined) {
    return message && !/\binternal_error\b|^[a-z][a-z0-9_]*(?:[_.-][a-z0-9_]+)+$/u.test(message) ? message : undefined;
}

export async function mountDesignPage(context: RenderContext) {
    const status = document.querySelector<HTMLElement>('#status')!;
    const retry = document.querySelector<HTMLButtonElement>('#retry')!;
    const more = document.querySelector<HTMLButtonElement>('#more')!;
    const list = document.querySelector<HTMLUListElement>('#works')!;
    const selected = document.querySelector<HTMLElement>('#work')!;
    const { hostApi, surface: { target, accountScope, mount: surfaceMount }, launchInput, signal, subPath } = context;
    const binary = readHostedWebArtifactBinaryClient(context);
    const project = target.kind === 'project' ? target : target.kind === 'session' ? target.project : undefined;
    if (!accountScope) throw new Error('Sign in to a Home to use Design.');
    const { serverId, accountId } = accountScope;
    const options = { signal };
    const placement: Record<string, JsonValue> = project ? { projectKey: project.projectKey } : {};
    const source = project?.source;
    const projectSource: Record<string, string> = source?.serverId === serverId ? { projectSourceId: source.source.id } : {};

    let retryAction: (() => void) | undefined;
    let retryOpen: (() => void) | undefined;
    let presentation: AbortController | undefined;
    retry.textContent = 'Retry';
    retry.addEventListener('click', () => retryAction?.());

    function showStatus(message: string, recovery?: () => void) {
        presentation?.abort();
        presentation = undefined;
        status.setAttribute('role', recovery ? 'alert' : 'status');
        status.textContent = message;
        retryAction = recovery;
        retry.hidden = !recovery;
    }

    function unavailable(error: unknown, recovery = retryOpen, fallback = 'Design work could not be opened.') {
        if (signal.aborted) return;
        const cause = isPluginError(error) ? error : undefined;
        const message = readableMessage(cause?.data.message ?? (typeof error === 'string' ? error : undefined));
        showStatus(message ?? fallback, recovery);
        if (!cause || typeof hostApi.presentActionFailure !== 'function') return;
        const current = new AbortController();
        presentation = current;
        const requestId = readPluginErrorRequestIdV1(cause);
        void presentActionFailure(hostApi, {
            ok: false, errorCode: cause.code,
            ...(message === undefined ? {} : { message }),
            ...(requestId === undefined ? {} : { requestId }),
            ...(cause.details === undefined ? {} : { details: cause.details }),
            ...(cause.data.remediation === undefined ? {} : { remediation: cause.data.remediation }),
            ...(cause.data.failureCause === undefined ? {} : { failureCause: cause.data.failureCause }),
        }, { signal: AbortSignal.any([signal, current.signal]) }).then(result => {
            if (!signal.aborted && !current.signal.aborted) status.textContent = readableMessage(result.reason) ?? message ?? fallback;
        }, () => {});
    }

    let pending = false;
    let detachEditor: (() => void) | null = null;
    let detachHome: (() => void) | undefined;
    let importDiagnostics: HTMLElement | undefined;
    let workStylesheet: HTMLLinkElement | undefined;
    signal.addEventListener('abort', () => {
        detachEditor?.();
        detachHome?.();
        importDiagnostics?.remove();
        workStylesheet?.remove();
    }, { once: true });
    const executeAction: DesignEditorMountInput['executeAction'] = (actionId, input, actionOptions) =>
        hostApi.executeAction(actionId, input, actionOptions);
    const sessionId = target.kind === 'session' ? target.sessionId : null;
    const editorChrome = designEditorChrome(window.innerWidth, target.kind === 'session' ? 'session' : target.kind === 'project' ? 'project' : 'app');
    const watchDiscussion: DesignEditorMountInput['watchDiscussion'] = (discussionId, onInvalidated, watchOptions) =>
        hostApi.watchResource({ hostRead: 'discussion.get', input: { discussionId } }, event => {
            if (event.kind === 'invalidated') onInvalidated();
        }, watchOptions);
    const baseEditor = {
        executeAction, watchDiscussion, signal, serverId, chrome: editorChrome, sessionId,
        selfAccountId: accountId, onStatus: (message: string) => {
            if (signal.aborted) return;
            if (message && !readableMessage(message)) {
                unavailable(new PluginError({ code: message }), retryOpen, 'Could not load a Design feature.');
            } else {
                showStatus(message);
            }
        },
    };
    function mountWorkEditor(input: Omit<DesignEditorMountInput, keyof typeof baseEditor>) {
        const mountedRender = connectMountedDesignRender({ context, document, requesterAccountId: accountId, signal });
        try {
            const unmount = mountDesignEditor({ ...baseEditor, ...input, ...(mountedRender ? { mountedRender } : {}) });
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
        async function projectBreakpoints(sourceId: string) {
            const response = await executeAction(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, readOptions);
            // Work granted directly can be visible even when its Project is private to the owner.
            if (isRecord(response) && response.ok === false) return undefined;
            const current = ProjectSourceV1Schema.parse(isRecord(response) ? response.source : undefined);
            if (current.id !== sourceId) throw new Error('The Design Project Source could not be opened.');
            return current.designBreakpoints;
        }
        let account: ReturnType<typeof preferences> | undefined;
        const projects = new Map<string, ReturnType<typeof projectBreakpoints>>();
        return {
            readPreferences: () => account ??= preferences(),
            readProjectBreakpoints(sourceId: string) {
                let read = projects.get(sourceId);
                if (!read) {
                    read = projectBreakpoints(sourceId).catch(error => useFallback(error, undefined));
                    projects.set(sourceId, read);
                }
                return read;
            },
        };
    }

    function readWork(artifactId: string, requested?: ArtifactRevisionV1, readOptions = options,
        breakpoints = breakpointReads(readOptions)) {
        return untilReadRetires(readWorkContent(artifactId, requested, readOptions, breakpoints), readOptions.signal);
    }

    async function readWorkContent(artifactId: string, requested: ArtifactRevisionV1 | undefined, readOptions: typeof options,
        breakpoints: ReturnType<typeof breakpointReads>) {
        const result = await executeAction('artifact.get', {
            artifactId, ...projectSource, ...(requested ? { revision: requested } : {}),
        }, readOptions);
        readOptions.signal.throwIfAborted();
        const artifact = ArtifactDocumentV1Schema.parse(isRecord(result) ? result.artifact : undefined);
        if (artifact.artifactId !== artifactId) throw new Error('This Design work could not be opened.');
        if (isRecord(artifact.body) && artifact.body.mime !== DESIGN_PACKAGE_MIME_V1) {
            void binary?.releaseRead({ artifactId, revision: artifact.revision }).catch(() => undefined);
        }
        const bytes = isRecord(artifact.body) && artifact.body.mime === DESIGN_PACKAGE_MIME_V1
            ? await binary?.read({ artifactId, revision: artifact.revision }, readOptions) : undefined;
        readOptions.signal.throwIfAborted();
        // A frozen public preview opens here too (read-only below); writers keep the Work-only default.
        const decoded = decodeDesignWorkContent(artifact, bytes, { admit: 'work-or-preview' });
        if (artifact.header.kind === DESIGN_PREVIEW_ARTIFACT_KIND_V1) return { ...decoded, breakpointProjection: undefined };
        const breakpointProjection = await readOpenedDesignBreakpoints(decoded, breakpoints);
        return { ...decoded, breakpointProjection };
    }

    function openedWork(basis: Awaited<ReturnType<typeof readWork>>): DesignEditorMountInput['opened'] {
        return {
            artifactId: basis.artifact.artifactId, revision: basis.artifact.revision,
            title: typeof basis.artifact.header.title === 'string' ? basis.artifact.header.title : '',
            work: basis.work, media: basis.media, breakpointProjection: basis.breakpointProjection,
            canEdit: basis.artifact.access !== 'view',
        };
    }

    async function sendToAgent(opened: DesignEditorMountInput['opened'], frameId: string) {
        const frame = opened.work.frames[frameId];
        if (!sessionId || !frame) throw new Error('This Design frame could not be sent to the Session.');
        await executeAction(DESIGN_ACTION_IDS.mixHandoff, {
            sessionId, idempotencyKey: globalThis.crypto.randomUUID(), variants: [],
            destination: { ref: { serverId, artifactId: opened.artifactId }, revision: opened.revision, frameId, frameRevision: frame.frameRevision },
        }, options);
    }

    function focusFrame(opened: DesignEditorMountInput['opened'], frameId: string): NonNullable<DesignEditorMountInput['editorOptions']> {
        const frame = opened.work.frames[frameId];
        if (!frame) throw new Error('The saved Design frame is unavailable.');
        const layerId = frame.layerTree.roots[0];
        return {
            focusNodeId: frameId, showLevels: true,
            ...(layerId ? { initialSelection: { frameId, layerId } } : {}),
            onImplement: id => { void sendToAgent(opened, id).catch(unavailable); },
        };
    }

    async function replaceHomeLocation(path: string, backLocation?: string) {
        const location = await hostApi.replacePageLocation(path, { signal, backLocation });
        return !signal.aborted && location.subPath === path;
    }

    function showHome(systemId?: string) {
        const page = document.createElement('div');
        page.style.cssText = 'position:fixed;inset:0';
        selected.before(page);
        const unmount = mountDesignHome({
            element: page, executeAction, signal, serverId, systemId,
            phone: window.innerWidth < 600,
            mode: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
            onOpenWork: id => open(id, { followLocation: true }),
            replaceLocation: replaceHomeLocation,
        });
        detachHome = () => { unmount(); page.remove(); detachHome = undefined; };
        showStatus('');
    }

    async function backToHome() {
        if (!await replaceHomeLocation('')) return;
        detachEditor?.();
        detachEditor = null;
        selected.removeAttribute('data-design-open');
        selected.removeAttribute('style');
        selected.replaceChildren();
        showHome();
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
        const readOptions = { signal: readSignal };
        const recover = () => { void open(artifactId, input); };
        showStatus('Loading design work…');
        let preferenceFailure: { error: unknown } | undefined;
        const breakpointReadsForOpen = breakpointReads(readOptions, error => { preferenceFailure ??= { error }; });
        let basis: Awaited<ReturnType<typeof readWork>>;
        try {
            basis = await readWork(artifactId, revision, readOptions, breakpointReadsForOpen);
            if (readSignal.aborted) return;
            if (followLocation && (target.kind === 'project' || target.kind === 'app')) {
                const path = `work/${encodeURIComponent(artifactId)}`;
                const location = await hostApi.replacePageLocation(path, { signal: readSignal, backLocation: '' });
                if (readSignal.aborted) return;
                if (target.kind === 'app' && location.subPath !== path) {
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
            return opened();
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
        detachHome?.();
        detachEditor?.();
        detachEditor = null;
        importDiagnostics?.remove();
        importDiagnostics = undefined;
        selected.replaceChildren();
        retryOpen = recover;
        try {
            detachEditor = mountWorkEditor({
                element: selected,
                opened: opened(),
                ...(target.kind === 'project' && !revision && !frozen ? { figmaImport: {
                    projectKey: target.projectKey, ...projectSource,
                    onImported: (id, issues) => open(id, { followLocation: true, diagnostics: issues }),
                } } : {}),
                ...(frozen ? { readOnly: true, frozenPreview: true } : revision ? { readOnly: true } : {
                    reopen,
                    ...(basis.artifact.access === 'owner' ? {
                        openShare: (id: string) => hostApi.openResource({ kind: 'artifact', artifactId: id, presentation: 'share' }, options),
                    } : {}),
                    ...(['owner', 'admin'].includes(basis.artifact.access) ? {
                        openWorkShare: () => hostApi.openResource({ kind: 'artifact', artifactId, presentation: 'share', ...projectSource }, options),
                    } : {}),
                }),
                editorOptions: {
                    ...(frameId ? focusFrame(opened(), frameId) : {}),
                    ...(panelRunId && sessionId ? { onRegenerate: () => { void regenerate(panelRunId, sessionId); } } : {}),
                    ...(target.kind === 'app' ? { onBack: () => { void backToHome().catch(unavailable); } } : {}),
                },
                // The pushed room for this work; a host without presence simply shows nobody.
                ...(!frozen && hostApi.version?.().methods.includes('watchPresence') && typeof hostApi.watchPresence === 'function' ? {
                    watchPresence: (location: { kind: 'artifact'; artifactId: string }, listener: Parameters<typeof hostApi.watchPresence>[1], watchOptions: { signal: AbortSignal }) =>
                        hostApi.watchPresence(location, listener, watchOptions),
                } : {}),
            });
        } catch (error) {
            unavailable(error, recover);
            return;
        }
        if (!workStylesheet) {
            workStylesheet = document.createElement('link');
            workStylesheet.rel = 'stylesheet';
            workStylesheet.href = designStylesheetDataUri(workPageCss);
            selected.before(workStylesheet);
        }
        selected.setAttribute('data-design-open', '');
        selected.style.cssText = 'position:fixed;inset:0;height:100%';
        showStatus('');
        if (preferenceFailure) unavailable(preferenceFailure.error, recover, 'Could not load Design breakpoint preferences.');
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
                element: canvas, opened, readOnly: true,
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
            readCandidate: async (ref, readOptions) => openedWork(await readWork(ref.artifactId, ref.revision, readOptions,
                panelBreakpointReads ??= breakpointReads(readOptions))),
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
        status.textContent = '';
    }

    let cursor: string | undefined;
    async function load(append = false) {
        if (pending) return;
        pending = true;
        more.disabled = true;
        retry.hidden = true;
        try {
            const result = await hostApi.executeAction(DESIGN_ACTION_IDS.list, {
                ...placement, ...(append && cursor ? { cursor } : {}),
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
            status.textContent = list.childElementCount ? '' : cursor ? 'More work is available.' : 'No design work yet.';
        } catch (error) {
            unavailable(error, () => { void load(); }, 'Design work could not be listed.');
        } finally {
            pending = false;
            more.disabled = false;
        }
    }

    more.addEventListener('click', () => { void load(true); }, options);
    const routedWork = /^work\/([^/]+)$/u.exec(subPath ?? '')?.[1];
    const widget = surfaceMount.kind === 'embedded' && surfaceMount.role === 'widget';
    const launch = isRecord(launchInput) ? launchInput : undefined;
    const artifactId = typeof launch?.artifactId === 'string' ? launch.artifactId : undefined;
    if (widget && sessionId && (launch?.panelRunId !== undefined || !artifactId)) {
        await openPanel(sessionId);
    } else if (routedWork) {
        await open(decodeURIComponent(routedWork));
    } else if (artifactId) {
        const revision = launch?.revision === undefined ? undefined : ArtifactRevisionV1Schema.parse(launch.revision);
        const frameId = typeof launch?.frameId === 'string' ? launch.frameId : undefined;
        const panelRunId = typeof launch?.panelRunId === 'string' ? launch.panelRunId : undefined;
        await open(artifactId, { followLocation: true, revision, frameId, panelRunId });
    } else if (target.kind === 'app') {
        const routedSystem = /^system\/([^/]+)$/u.exec(subPath ?? '')?.[1];
        showHome(routedSystem ? decodeURIComponent(routedSystem) : undefined);
    } else if (target.kind === 'project') {
        // The Project's Design tab: design system, breakpoints, works; it opens a work through `open` above.
        const page = document.createElement('div');
        page.style.cssText = 'position:fixed;inset:0';
        selected.before(page);
        status.textContent = '';
        mountProjectDesignPage({
            element: page,
            executeAction: (actionId, input, actionOptions) => hostApi.executeAction(actionId, input, actionOptions),
            readArtifactBinary: binary?.read,
            signal, serverId, projectKey: target.projectKey,
            projectName: target.source?.source.name ?? target.repository?.repository.split('/').at(-1) ?? 'This Project',
            ...(source?.serverId === serverId ? { source: source.source } : {}),
            ...(target.checkout ? { machineId: target.checkout.machineId, checkout: {
                serverId: target.checkout.serverId, workspaceId: target.checkout.id,
                machineId: target.checkout.machineId, rootPath: target.checkout.rootPath,
            } } : {}),
            phone: window.innerWidth < 600,
            mode: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
            onOpenWork: artifactId => { page.hidden = true; void open(artifactId, { followLocation: true }).catch(unavailable); },
        });
    } else if (project) {
        await load();
    } else {
        status.textContent = 'Open a Design work from this session or its project.';
    }
}
