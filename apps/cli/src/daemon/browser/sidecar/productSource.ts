import { createBrowserRequestRulesOwner } from './requestRulesOwner';
import { randomUUID } from 'node:crypto';
import { readBrowserSurfaceSessionAccountIdV1 } from '@happier-dev/protocol/browser/session/surfaceId';
import { BrowserHttpUrlV1Schema } from '@happier-dev/protocol/browser/url';

import type {
    BrowserCommandV1,
    BrowserCommandErrorCodeV1,
    BrowserCommandDispatchResultV1,
    BrowserEventV1,
    BrowserDaemonViewV1,
    BrowserRequestRulesV1,
    BrowserSidecarErrorCodeV1,
} from '@happier-dev/protocol';

import { logger } from '@/ui/logger';
import { invalidateProcessLaunchDiscovery } from '@/processes/launchNotification';
import type { MachineResourcesPolicyReader } from '@/processes/toolIdleTimeouts';
import { browserCommandDispatchFailure, isBrowserDaemonControlAdapterKind, managesBrowserMachine } from '../control/types';
import type { BrowserExistingProfile } from '../control/types';
import { deriveSessionBrowserProfileId, type BrowserProfileStore } from '../profiles/store';
import { createConfiguredBrowserProfileStore } from '../profiles/configuredStore';
import { resolveProductBrowserSidecarBinary } from './binary';
import type {
    BrowserSidecarControlAdapterFactory,
    BrowserSidecarControlAdapterFactoryResult,
    BrowserSidecarCdpEventNotification,
    BrowserSidecarCdpEventSubscriber,
    BrowserSidecarViewLifecycleSubscriber,
    BrowserSidecarCdpPageHandle,
    BrowserSidecarCdpCommandScope,
    BrowserSidecarContextCaptureSurface,
    BrowserSidecarExtensionViewInput,
} from './controlAdapter';
import {
    createBrowserSidecarLaunchOwnerControlAdapterFactory,
    type BrowserSidecarLaunchOwnerControlAdapterFactoryInput,
} from './launchOwner';
import { resolveManagedBrowserSidecarCandidate } from './source';
import type { BrowserSidecarInteractions } from './interactions';
import { inspectLocalBrowserWindowHost, type LocalBrowserWindowHost } from './localWindow';
import { renderFiniteDocuments, type FiniteRenderFrame, type FiniteRenderResult } from './finiteRender';
import { captureFinitePagePicture, type CapturePagePicture } from './pagePicture';
import { beginBrowserHarRecording } from './diagnostics/har';

type CreateLaunchOwnerFactory = (
    input: BrowserSidecarLaunchOwnerControlAdapterFactoryInput,
) => BrowserSidecarControlAdapterFactory;

// Network diagnostics retain slug-shaped paths. The Run recorder can first learn that
// one is a credential in a later Browser. Expose only the origin of these service URLs
// on the shared event stream; the recorder subscribes to the original CDP transport.
function filterRecordedNetworkUrls(
    notification: BrowserSidecarCdpEventNotification,
    recordsAddress: (address: string) => boolean,
): BrowserSidecarCdpEventNotification {
    const { method, params } = notification;
    if (!params || !method.startsWith('Network.')) return notification;

    function filter(value: unknown): unknown {
        if (Array.isArray(value)) return value.map(filter);
        if (!value || typeof value !== 'object') return value;
        const fields = value as Record<string, unknown>;
        let output = fields;
        for (const [key, field] of Object.entries(fields)) {
            if (key === 'url' && typeof field === 'string' && recordsAddress(field)) {
                if (output === fields) output = { ...fields };
                output[key] = new URL(field).origin;
            } else if (key === 'request' || key === 'response' || key === 'redirectResponse'
                || key === 'initiator' || key === 'stack' || key === 'parent' || key === 'callFrames') {
                const filtered = filter(field);
                if (filtered === field) continue;
                if (output === fields) output = { ...fields };
                output[key] = filtered;
            }
        }
        return output;
    }

    return { ...notification, params: filter(params) as Record<string, unknown> };
}

function unavailable(
    errorCode: BrowserSidecarErrorCodeV1,
    disabledReason: string,
): Extract<BrowserSidecarControlAdapterFactoryResult, { ok: false }> {
    return {
        ok: false,
        errorCode,
        disabledReason,
    };
}

/**
 * The product browser-source gate (BRW-7 / FP-BRW-SOURCE-1). It flips OPEN only for a managed,
 * provenance-verified Chrome-for-Testing candidate resolved by `source.ts`, then delegates to the
 * real launch-owner chain on first open for each Happier session. Each session's isolated
 * profile is registered with the daemon's storage owner before its process starts.
 */
export function createProductBrowserSidecarControlAdapterFactory(params: Readonly<{
    platform?: NodeJS.Platform | string;
    arch?: string;
    resolveManagedCandidate?: typeof resolveManagedBrowserSidecarCandidate;
    createLaunchOwnerFactory?: CreateLaunchOwnerFactory;
    profileStore?: BrowserProfileStore;
    /** Existing admitted Session attribution; absent ownership never grants guest access. */
    readSessionAccountId?: (sessionId: string) => string | null;
    readMachineResourcesPolicy?: MachineResourcesPolicyReader;
    localWindowHost?: LocalBrowserWindowHost;
}>): BrowserSidecarControlAdapterFactory {
    const resolveCandidate = params.resolveManagedCandidate ?? resolveManagedBrowserSidecarCandidate;
    const createLaunchOwner = params.createLaunchOwnerFactory
        ?? createBrowserSidecarLaunchOwnerControlAdapterFactory;
    const platform = params.platform ?? process.platform;
    const arch = params.arch ?? process.arch;

    return async (factoryInput) => {
        const candidate = await resolveCandidate({ platform, arch });

        const binaryResolution = resolveProductBrowserSidecarBinary({
            platform,
            candidates: candidate ? [candidate] : [],
        });
        if (!binaryResolution.ok) {
            return unavailable(binaryResolution.errorCode, binaryResolution.disabledReason);
        }

        const profileStore = params.profileStore ?? createConfiguredBrowserProfileStore();
        type OpenViewCommand = NonNullable<BrowserDaemonViewV1['closedAfterRestart']>;
        type Launched = Extract<BrowserSidecarControlAdapterFactoryResult, { ok: true }>;
        type SessionLaunch = { promise?: Promise<BrowserSidecarControlAdapterFactoryResult>; result?: Launched;
            har?: { owner?: string; recording: ReturnType<typeof beginBrowserHarRecording> };
            stop: () => Promise<void>; closing: boolean; pendingCommands: number;
            terminalViews: readonly BrowserDaemonViewV1[]; retainedPage?: OpenViewCommand; retainedPageWrite?: Promise<void>;
            profileId: string; extensionDirectories: readonly string[]; presentation: 'headless' | 'window' };
        const sessions = new Map<string, SessionLaunch>();
        const requestRules = createBrowserRequestRulesOwner({
            isOpen: browserSessionId => Boolean(sessions.get(browserSessionId)?.promise),
            stop: async browserSessionId => {
                try { await sessions.get(browserSessionId)?.stop(); }
                catch { logger.warn('[browser] Prepared Browser cleanup failed after Run execution.'); }
            },
        });
        const retainedPages = await profileStore.readRetainedSessionPages();
        const profileIds = [...new Set(retainedPages.flatMap(command => command.profileId ? [command.profileId] : []))];
        const loadedProfiles = await Promise.allSettled(profileIds.map(profileId => profileStore.loadPersistentProfile(profileId)));
        const profilesById = new Map(profileIds.map((profileId, index) => [profileId, loadedProfiles[index]]));
        for (const command of retainedPages) {
            const profileId = command.profileId ?? deriveSessionBrowserProfileId(command.browserSessionId);
            if (command.profileId) {
                const loaded = profilesById.get(profileId)!;
                if (loaded.status === 'rejected') throw loaded.reason;
                if (!loaded.value) {
                    await profileStore.forgetSessionPage(command.browserSessionId)
                        .catch(() => logger.warn('[browser] Restart recovery metadata for a removed profile could not be discarded.'));
                    continue;
                }
            }
            else profileStore.register({ profileId, storageMode: 'ephemeral',
                owner: { kind: 'session', id: command.browserSessionId }, cleanupOnSessionClose: true });
            sessions.set(command.browserSessionId, { profileId, closing: true, pendingCommands: 0,
                extensionDirectories: [], presentation: 'headless', stop: async () => {}, terminalViews: [reopenableView(command)] });
        }
        // A profile restart replaces a physical page, not the selected workspace view.
        // Keep that view discoverable until the finite replacement operation settles.
        const profileReplacements = new Map<string, { command: OpenViewCommand; view: BrowserDaemonViewV1; closedEvent?: BrowserEventV1 }>();
        const eventListeners = new Set<BrowserSidecarCdpEventSubscriber>();
        const viewListeners = new Set<BrowserSidecarViewLifecycleSubscriber>();
        const browserEventListeners = new Set<(event: BrowserEventV1) => void>();
        const interactionListeners = new Set<Parameters<BrowserSidecarInteractions['subscribe']>[0]>();
        let disposal: Promise<void> | null = null;

        /** The page an ended engine leaves behind, offered again until something opens in its Session. */
        function reopenableView(command: OpenViewCommand, occurredAt = Date.now()): BrowserDaemonViewV1 {
            return { browserSessionId: command.browserSessionId, viewId: command.viewId,
                sourceId: `restarted:${command.viewId}`, target: command.target, platform: command.platform,
                adapterKind: 'chromiumSidecar', closedAfterRestart: command,
                events: [{ kind: 'viewClosed', browserSessionId: command.browserSessionId, viewId: command.viewId,
                    eventId: `restarted:${command.viewId}`, occurredAt, reasonCode: 'daemon_restarted' }] };
        }
        /** The Session's recoverable page at the address it shows now: the preferred view while it is open, else the last one. */
        function readOpenPage(sessionId: string, commandId: string, preferredViewId?: string, exactView = false): OpenViewCommand | null {
            const session = sessions.get(sessionId);
            const adapter = session?.result?.adapter;
            if (!session || !adapter) return null;
            const pages = adapter.listViews?.(sessionId).filter(view => !adapter.isCaptureView?.(view)) ?? [];
            const page = pages.find(page => page.viewId === preferredViewId) ?? (exactView ? undefined : pages.at(-1));
            if (!page) return null;
            const currentUrl = session.result?.contextCapture?.getNavigationState?.(page)?.currentUrl;
            const profile = profileStore.getProfile(session.profileId);
            const profileId = profile?.storageMode === 'user' || profile?.storageMode === 'plugin' ? profile.profileId : undefined;
            return { kind: 'openView', commandId, browserSessionId: page.browserSessionId, viewId: page.viewId, platform: page.platform,
                target: page.target.kind === 'externalUrl' && currentUrl ? { ...page.target, url: currentUrl } : page.target,
                focus: true, ...(profileId ? { profileId } : {}) };
        }

        function sessionCreatedEvent(browserSessionId: string) {
            const profileId = sessions.get(browserSessionId)?.profileId;
            const profile = profileId ? profileStore.getProfile(profileId) : null;
            if (!profile || profile.lifecycleState !== 'active' || profile.createdAt === undefined) return null;
            return { kind: 'sessionCreated', eventId: `${profile.profileId}:created`, browserSessionId,
                profileId: profile.profileId, occurredAt: profile.createdAt } satisfies BrowserEventV1;
        }
        function emit<T>(listeners: ReadonlySet<(event: T) => void>, event: T): void {
            for (const listener of listeners) {
                try { listener(event); } catch { /* Observers cannot break browser control. */ }
            }
        }
        // CDP ids are connection-local. Namespace handles/events while multiplexing, then unwrap
        // only at the matching connection. The sidecar adapter remains the sole view-binding owner.
        function handleForSession(sessionId: string, handle: BrowserSidecarCdpPageHandle): BrowserSidecarCdpPageHandle {
            return {
                targetId: JSON.stringify([sessionId, handle.targetId]),
                ...(handle.sessionId ? { sessionId: JSON.stringify([sessionId, handle.sessionId]) } : {}),
            };
        }
        function resolvePageHandle(view: Readonly<{ browserSessionId: string; viewId: string }>): BrowserSidecarCdpPageHandle | null {
            const session = sessions.get(view.browserSessionId);
            const handle = !session?.closing ? session?.result?.contextCapture?.resolvePageHandle(view) : null;
            return handle ? handleForSession(view.browserSessionId, handle) : null;
        }
        function resolveInteractions(view: Readonly<{ browserSessionId: string }>) {
            const session = sessions.get(view.browserSessionId);
            return !session?.closing ? session?.result?.contextCapture?.interactions : undefined;
        }
        // Interactions retain their real per-process CDP transport, view bindings and staging.
        // The product surface only selects the Session owner, just like control and capture.
        const interactions: BrowserSidecarInteractions = {
            getState: view => resolveInteractions(view)?.getState(view) ?? null,
            subscribe(listener) { interactionListeners.add(listener); return () => { interactionListeners.delete(listener); }; },
            execute: async request => resolveInteractions(request)?.execute(request) ?? { ok: false, errorCode: 'view_closed' },
            stageUpload: async (view, files) => {
                const owner = resolveInteractions(view);
                if (!owner) throw new Error('Browser view is closed');
                return owner.stageUpload(view, files);
            },
            dispose: async () => {
                await Promise.all([...sessions.values()].map(session => session.result?.contextCapture?.interactions?.dispose()));
                interactionListeners.clear();
            },
        };
        function canAccessSessionProfile(sessionId: string, scope?: BrowserSidecarCdpCommandScope, requestedProfileId?: string, existingProfile?: BrowserExistingProfile): boolean {
            const requester = scope?.requester;
            const shared = scope?.sessionBrowserAccess;
            if (shared && (shared.sessionId !== sessionId || !shared.effectiveAccess.capabilities.readTranscript)) return false;
            if (!requester || managesBrowserMachine(requester)) return true;
            // Mounted UI records belong to their adapter, outside the native profile store.
            if (existingProfile && !isBrowserDaemonControlAdapterKind(existingProfile.adapterKind)) return true;
            const ownerAccountId = params.readSessionAccountId?.(sessionId) ?? readBrowserSurfaceSessionAccountIdV1(sessionId);
            if (!shared && (!requester.actorAccountId || ownerAccountId !== requester.actorAccountId)) return false;
            if (existingProfile && !existingProfile.profileId) return false;
            const existing = sessions.get(sessionId);
            // Admission reuses only a running/starting engine. Terminal discovery
            // supplies its retained profile provenance through existingProfile instead.
            const profileId = existingProfile?.profileId ?? (existing?.promise ? existing.profileId : undefined);
            // Persistent profiles may contain owner logins. Commands and discovery
            // share this decision, including reusing an already-running engine.
            return !requestedProfileId && (!profileId || profileStore.getProfile(profileId)?.storageMode === 'ephemeral');
        }
        function getCommandAccessFailure(command: Readonly<{ commandId: string; browserSessionId: string; profileId?: string; existingProfile?: BrowserExistingProfile }>, scope?: BrowserSidecarCdpCommandScope) {
            if (scope?.sessionBrowserAccess && !scope.sessionBrowserAccess.effectiveAccess.capabilities.submitAgentInput) {
                return browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar',
                    code: 'permission_denied', message: 'This Session share permits viewing the Browser.', completion: 'known', retryable: false });
            }
            return canAccessSessionProfile(command.browserSessionId, scope, command.profileId, command.existingProfile) ? undefined
                : browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar',
                    code: 'profile_policy_denied', message: 'This Browser profile is unavailable to this Session.', completion: 'known', retryable: false });
        }
        function terminalViewsForSession(sessionId: string): readonly BrowserDaemonViewV1[] {
            const session = sessions.get(sessionId);
            if (!session) return [];
            const adapter = session.result?.adapter;
            if (!adapter) return session.terminalViews;
            const terminalViews = (adapter.listTerminalViews?.(sessionId) ?? []).map(view => {
                // An engine that died by itself leaves its page to be opened again, as an engine that was stopped does.
                const lost = view.viewId === session.retainedPage?.viewId
                    ? view.events.find(event => event.kind === 'adapterUnavailable') : undefined;
                return lost && session.retainedPage ? reopenableView(session.retainedPage, lost.occurredAt) : view;
            });
            const currentIds = new Set([...(adapter.listViews?.(sessionId) ?? []), ...terminalViews].map(view => view.viewId));
            return [...session.terminalViews.filter(view => !currentIds.has(view.viewId)), ...terminalViews];
        }
        function persistRetainedPage(sessionId: string, session: SessionLaunch): Promise<void> {
            // Read the latest page at the head of the queue, after any in-flight save or forget.
            const write = (session.retainedPageWrite ?? Promise.resolve()).catch(() => {}).then(() => {
                const page = session.retainedPage;
                return page ? profileStore.retainSessionPage(page) : profileStore.forgetSessionPage(sessionId);
            });
            session.retainedPageWrite = write;
            return write;
        }
        async function retainOpenPage(sessionId: string, commandId: string, preferredViewId: string | undefined, forgetWhenEmpty: boolean) {
            // The page can only reopen with the prepared answers, which belong to this launch.
            const session = sessions.get(sessionId);
            if (!session || requestRules.forBrowser(sessionId)) return;
            try {
                const page = readOpenPage(sessionId, commandId, preferredViewId);
                if (!page && !forgetWhenEmpty) return;
                session.retainedPage = page ?? undefined;
                await persistRetainedPage(sessionId, session);
            } catch {
                logger.warn('[browser] Restart recovery metadata could not be saved.');
            }
        }
        async function stopEmptySession(sessionId: string, session: SessionLaunch, pendingCommands: number) {
            if (!session.closing && session.pendingCommands === pendingCommands
                && session.result?.adapter.listViews?.(sessionId).length === 0) await session.stop();
        }

        function occupiedProfileFailure(sessionId: string, profileId?: string) {
            if (profileId && ([...sessions].some(([id, session]) => id !== sessionId && session.promise && session.profileId === profileId)
                || [...profileReplacements].some(([id, replacement]) => id !== sessionId && replacement.command.profileId === profileId))) {
                return unavailable('profile_policy_denied', 'This browser profile is already open in another Session.');
            }
            return undefined;
        }

        async function launchSession(
            sessionId: string,
            scope?: BrowserSidecarCdpCommandScope,
            requestedProfileId?: string,
            presentation: 'headless' | 'window' = 'headless',
            finite = false,
            profileAdmitted = false,
        ): Promise<BrowserSidecarControlAdapterFactoryResult> {
            const existing = sessions.get(sessionId);
            if (existing?.promise) {
                if (requestedProfileId && existing.profileId !== requestedProfileId) {
                    return unavailable('profile_policy_denied', 'Close this browser before selecting a different profile.');
                }
                return existing.promise;
            }
            const occupied = profileAdmitted ? undefined : occupiedProfileFailure(sessionId, requestedProfileId);
            if (occupied) return occupied;
            const preparedRequests = requestRules.forBrowser(sessionId);
            const profileId = requestedProfileId ?? deriveSessionBrowserProfileId(sessionId);
            const previousProfile = profileStore.getProfile(profileId);
            if (!requestedProfileId && previousProfile && previousProfile.lifecycleState !== 'active') {
                return unavailable('launch_failed', 'Browser session profile is purging or unusable after a failed purge.');
            }
            let session: SessionLaunch;
            const cancellation = new AbortController();
            const cancelLaunch = () => cancellation.abort();
            if (scope?.signal?.aborted || (scope?.deadlineMs !== undefined && scope.deadlineMs <= Date.now())) cancelLaunch();
            else scope?.signal?.addEventListener('abort', cancelLaunch, { once: true });
            let stopping: Promise<void> | undefined;
            let closeRecording: (() => Promise<void>) | undefined;
            const stop = (): Promise<void> => {
                session.closing = true;
                void session.har?.recording.then(recording => recording?.dispose());
                session.har = undefined;
                // Cancel an unfinished launch. Established engines finish orderly
                // disposal before cancellation closes their native transport.
                if (!session.result) cancellation.abort();
                stopping ??= (async () => {
                    const result = await session.promise?.catch(() => undefined);
                    await closeRecording?.();
                    const adapter = result?.ok ? result.adapter : undefined;
                    const lostViews = adapter?.listTerminalViews?.(sessionId)
                        .filter(view => view.events.some(event => event.kind === 'adapterUnavailable')) ?? [];
                    const endingViews = [...(adapter?.listViews?.(sessionId) ?? []), ...lostViews];
                    const retained = preparedRequests ? undefined : session.retainedPage;
                    const headlessEngineExited = session.presentation === 'headless' && result?.ok && result.isProcessAlive?.() === false;
                    const leftPage = retained && (readOpenPage(sessionId, retained.commandId, retained.viewId)
                        ?? (headlessEngineExited || lostViews.some(view => view.viewId === retained.viewId) ? retained : null));
                    const retire = () => {
                        session.terminalViews = [...terminalViewsForSession(sessionId).filter(view => view.viewId !== leftPage?.viewId),
                            ...(leftPage ? [reopenableView(leftPage)] : [])];
                        session.result = undefined;
                        session.promise = undefined;
                        session.extensionDirectories = [];
                        session.stop = async () => {};
                        if (result?.ok && result.isProcessAlive?.() === false) {
                            for (const { browserSessionId, viewId } of endingViews) {
                                emit(viewListeners, { type: 'unbound', browserSessionId, viewId, sourceDestroyed: true });
                            }
                        }
                    };
                    if (leftPage) {
                        session.retainedPage = leftPage;
                        await persistRetainedPage(sessionId, session)
                            .catch(() => logger.warn('[browser] Restart recovery metadata could not be saved.'));
                    } else {
                        await session.retainedPageWrite?.catch(() => {});
                    }
                    try {
                        const disposal = result?.ok ? result.dispose?.() : undefined;
                        await disposal;
                    } catch (error) {
                        // An observed child exit releases its memory slot even if
                        // CDP cleanup failed. A purge still reports that failure.
                        if (result?.ok && result.isProcessAlive?.() === false) retire();
                        throw error;
                    } finally {
                        cancellation.abort();
                    }
                    retire();
                })();
                return stopping;
            };
            const beforePurge = async () => {
                if (sessions.get(sessionId) !== session) return;
                await session.stop();
                if (sessions.get(sessionId) === session) sessions.delete(sessionId);
            };
            const ephemeralProfile = requestedProfileId ? null : profileStore.register({
                profileId, storageMode: 'ephemeral', owner: { kind: 'session', id: sessionId },
                createdAt: previousProfile?.createdAt,
                cleanupOnSessionClose: true,
                beforePurge,
            });
            const promise = Promise.resolve().then(async () => {
                let profile = ephemeralProfile;
                if (requestedProfileId) {
                    const persistent = await profileStore.loadPersistentProfile(requestedProfileId);
                    if (!persistent) return unavailable('profile_policy_denied', 'The selected persistent browser profile does not exist.');
                    const extensions = await profileStore.listExtensions(requestedProfileId);
                    if (!extensions.ok) return unavailable('profile_policy_denied', `Browser profile extensions are unavailable: ${extensions.reason}.`);
                    profile = profileStore.register({ ...persistent, beforePurge });
                    session.extensionDirectories = extensions.extensions.filter(extension => extension.enabled).map(extension => extension.directory);
                    if (preparedRequests && session.extensionDirectories.length) {
                        return unavailable('browser_request_rules_unsupported',
                            'This sign-in has an extension switched on. Turn off its extensions or choose another sign-in, then try again.');
                    }
                }
                if (!profile) return unavailable('profile_policy_denied', 'Browser profile is unavailable.');
                const remainingDeadlineMs = scope?.deadlineMs === undefined ? undefined : scope.deadlineMs - Date.now();
                if (remainingDeadlineMs !== undefined && remainingDeadlineMs <= 0) cancelLaunch();
                const result = await createLaunchOwner({
                    browserSessionId: sessionId,
                    sidecarId: profileId,
                    preparedRequests,
                    profile,
                    profileDirectory: profileStore.resolveProfileDirectory(profileId),
                    extensionDirectories: session.extensionDirectories,
                    presentation,
                    binaryResolution,
                    signal: cancellation.signal,
                    ...(scope?.deadlineMs !== undefined ? { deadlineMs: scope.deadlineMs } : {}),
                    // The profile store owns deletion. A closed Session Browser keeps its sign-ins
                    // for the next open, without the tens of megabytes Chromium downloads again.
                    cleanupProfileDirectory: () => profileStore.releaseRebuildableSessionData(sessionId)
                        .catch(() => logger.warn('[browser] Closed Session Browser data could not be reduced.')),
                })(factoryInput);
                if (result.ok) {
                    session.result = result;
                    invalidateProcessLaunchDiscovery();
                    // Private render pages have no ordinary Browser diagnostics, views or history.
                    if (finite) return result;
                    const recording = preparedRequests?.recording;
                    const recordsAddress = preparedRequests && recording
                        ? (address: string) => preparedRequests.recordsAddress(address, recording.serviceId)
                        : undefined;
                    if (recording && recordsAddress && result.contextCapture) {
                        const close = await recording.har.attach({
                            capture: result.contextCapture,
                            matches: recordsAddress,
                            resolveInputControl: view => factoryInput.resolveInputControl?.(view),
                        });
                        closeRecording = async () => {
                            try {
                                await close();
                                await recording.browserClosed(recording.har.count());
                            } catch {
                                recording.har.dispose();
                                logger.warn('[workflows] Browser recording could not close.');
                            }
                        };
                    } else {
                        recording?.har.dispose();
                    }
                    result.contextCapture?.subscribeCdpEvents?.((notification) => {
                        emit(eventListeners, {
                            ...(recordsAddress ? filterRecordedNetworkUrls(notification, recordsAddress) : notification),
                            ...(notification.sessionId ? { sessionId: JSON.stringify([sessionId, notification.sessionId]) } : {}),
                        });
                    });
                    result.contextCapture?.subscribeViewLifecycle?.((event) => {
                        if (event.type === 'bound') session.terminalViews = session.terminalViews.filter(view => !view.closedAfterRestart);
                        emit(viewListeners, event);
                        if (event.type === 'unbound' && event.captureScoped && event.sourceDestroyed) {
                            void stopEmptySession(sessionId, session, 0)
                                .catch(() => logger.warn('[browser] Capture engine could not be retired.'));
                        }
                    });
                    result.contextCapture?.subscribeBrowserEvents?.((event) => {
                        const replacement = profileReplacements.get(event.browserSessionId);
                        if (event.kind === 'viewClosed' && event.viewId === replacement?.view.viewId) {
                            replacement.closedEvent = event;
                            return;
                        }
                        const retained = session.retainedPage;
                        // Links commit without a Browser command, and shutdown may never reach disposal.
                        if (!preparedRequests && !session.closing && event.kind === 'navigationStateChanged' && event.currentUrl
                            && retained?.viewId === event.viewId && retained.target.kind === 'externalUrl'
                            && retained.target.url !== event.currentUrl) {
                            session.retainedPage = { ...retained, target: { ...retained.target, url: event.currentUrl } };
                            void persistRetainedPage(sessionId, session)
                                .catch(() => logger.warn('[browser] Restart recovery metadata could not be saved.'));
                        }
                        emit(browserEventListeners, event);
                    });
                    result.contextCapture?.interactions?.subscribe((view) => emit(interactionListeners, view));
                    void result.waitForProcessExit?.().then(async () => {
                        if (sessions.get(sessionId) === session && !session.closing) await session.stop();
                    }).catch(() => logger.warn('[browser] Exited Browser engine could not be retired.'));
                }
                return result;
            }).finally(() => scope?.signal?.removeEventListener('abort', cancelLaunch));
            session = { promise, stop, closing: false, pendingCommands: 0,
                terminalViews: existing?.profileId === profileId ? existing.terminalViews : [],
                profileId, extensionDirectories: [], presentation };
            sessions.set(sessionId, session);
            return promise;
        }
        function failed(command: Readonly<{ commandId: string }>, message: string, code: BrowserCommandErrorCodeV1 = 'adapter_unavailable') {
            return browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar', code, message });
        }
        const readResourceTargets = () => [...sessions.entries()].flatMap(([sessionId, session]) => {
                if (session.closing || disposal) return [];
                return (session.result?.readResourceTargets?.() ?? []).map(target => ({ ...target,
                    stopAndPurge: async () => {
                        if (sessions.get(sessionId) !== session || session.closing) throw new Error('Browser session is no longer current.');
                        const outcome = await profileStore.purgeForExplicitRequest({ profileIds: [session.profileId] });
                        if (outcome.failedProfileIds.length) throw new Error('Browser session profile purge failed.');
                    },
                    root: { ...target.root, stop: async () => {
                        if (sessions.get(sessionId) !== session || session.closing) throw new Error('Browser session is no longer current.');
                        await session.stop();
                    } },
                }));
            });
        async function retireExitedEngines() {
            for (const current of sessions.values()) {
                if (current.result?.isProcessAlive?.() === false) await current.stop();
            }
        }
        function engineCapacityFailure() {
            const policy = params.readMachineResourcesPolicy?.();
            if (policy && policy.status !== 'ready') {
                return { code: 'policy_unavailable', message: 'Browser resource settings are unavailable.' } as const;
            }
            const limit = policy?.policy.processes.browserMaxConcurrent ?? null;
            if (limit === null) return undefined;
            const activeEngines = [...sessions.values()].filter(session => session.promise).length;
            if (activeEngines >= limit) return {
                code: 'browser_limit_reached',
                message: `Browser limit reached. ${activeEngines} of ${limit} browser engines are in use. Close a browser or raise the limit in Machine Guard, then retry.`,
            } as const;
            return undefined;
        }
        type FiniteBrowserFailure = Extract<FiniteRenderResult, { ok: false }>;
        async function withFiniteBrowser<T extends { ok: boolean }>(
            scope: BrowserSidecarCdpCommandScope | undefined,
            run: (context: BrowserSidecarContextCaptureSurface,
                openPage: NonNullable<BrowserSidecarContextCaptureSurface['transport']['openPage']>) => Promise<T>,
            answers?: BrowserRequestRulesV1,
        ): Promise<T | FiniteBrowserFailure> {
            await retireExitedEngines();
            if (scope?.signal?.aborted) return { ok: false, errorCode: 'cancelled' };
            if (disposal) return { ok: false, errorCode: 'adapter_unavailable' };
            const denied = engineCapacityFailure();
            if (denied) return { ok: false, errorCode: denied.code, message: denied.message };

            const batchId = randomUUID();
            let result: T | FiniteBrowserFailure;
            try {
                const prepared = answers && await requestRules.set(batchId, answers, {
                    liveAnswers: true,
                    signal: scope?.signal,
                    readRecording: async () => { throw new Error('Finite pictures use live answers'); },
                });
                if (prepared?.ok === false) result = { ok: false, errorCode: prepared.errorCode ?? 'browser_request_rules_unsupported' };
                else {
                    const launch = await launchSession(batchId, scope, undefined, 'headless', true);
                    if (!launch.ok) result = { ok: false, errorCode: launch.errorCode, message: launch.disabledReason };
                    else {
                        const context = launch.contextCapture;
                        const openPage = context?.transport.openPage;
                        result = context && openPage
                            ? await run(context, openPage)
                            : { ok: false, errorCode: 'cdp_unavailable' };
                    }
                }
            } catch {
                // Private URLs and document bytes must never appear in a public failure.
                result = { ok: false, errorCode: scope?.signal?.aborted ? 'cancelled' : 'capture_failed' };
            }
            try {
                const purge = await profileStore.purgeForExplicitRequest({ profileIds: [deriveSessionBrowserProfileId(batchId)] });
                if (purge.failedProfileIds.length) return { ...result, cleanupFailed: true };
            } catch {
                return { ...result, cleanupFailed: true };
            } finally {
                if (answers) requestRules.remove(batchId);
            }
            return result;
        }
        function renderFiniteBatch(frames: readonly FiniteRenderFrame[], scope?: BrowserSidecarCdpCommandScope): Promise<FiniteRenderResult> {
            return frames.length ? withFiniteBrowser(scope, (context, openPage) => renderFiniteDocuments(context, openPage, frames, scope))
                : Promise.resolve({ ok: true, observations: [] });
        }
        const capturePagePicture: CapturePagePicture = async (request, scope) => {
            const result = await withFiniteBrowser(scope, context => captureFinitePagePicture(context, request, scope),
                request.pageEditor?.kind === 'version' ? request.pageEditor.rules : undefined);
            if (result.ok) return result;
            let { errorCode } = result;
            if (errorCode === 'launch_failed' && scope?.signal?.aborted) errorCode = 'cancelled';
            if ((errorCode === 'launch_failed' || errorCode === 'cancelled')
                && scope?.deadlineMs !== undefined && Date.now() >= scope.deadlineMs) {
                errorCode = 'cdp_request_timeout';
            }
            return { ok: false, errorCode, ...(result.cleanupFailed ? { cleanupFailed: true } : {}) };
        };
        async function dispatchSessionCommand(
            command: Pick<BrowserCommandV1, 'commandId' | 'browserSessionId'> & Readonly<{
                kind: BrowserCommandV1['kind']; profileId?: string; viewId?: string; retireOnAbort?: true;
            }>,
            scope: BrowserSidecarCdpCommandScope | undefined,
            dispatch: (result: Launched) => ReturnType<Launched['adapter']['dispatchCommand']>,
            presentation: 'headless' | 'window' = 'headless',
        ): Promise<BrowserCommandDispatchResultV1> {
            if (disposal) return failed(command, 'Browser runtime is closing.');
            const accessFailure = getCommandAccessFailure(command, scope);
            if (accessFailure) return accessFailure;
            if (command.kind === 'openView') {
                await retireExitedEngines();
                if (disposal) return failed(command, 'Browser runtime is closing.');
                if (!sessions.get(command.browserSessionId)?.promise) {
                    const denied = engineCapacityFailure();
                    if (denied) {
                        return browserCommandDispatchFailure({ commandId: command.commandId, adapterKind: 'chromiumSidecar',
                            ...denied, completion: 'known', retryable: true });
                    }
                    // launchSession reserves synchronously before its first awaited
                    // launch, so concurrent opens cannot pass the same vacant slot.
                }
            }
            const session = sessions.get(command.browserSessionId);
            // Reserve command use before awaiting launch too: a failed first page
            // must not retire the engine underneath a sibling still opening a view.
            const pendingResult = command.kind === 'openView'
                ? launchSession(command.browserSessionId, scope, command.profileId, presentation, false,
                    profileReplacements.get(command.browserSessionId)?.command === command)
                : session?.promise;
            const commandSession = sessions.get(command.browserSessionId);
            if (commandSession) commandSession.pendingCommands++;
            try {
                let result: BrowserSidecarControlAdapterFactoryResult | undefined;
                try {
                    result = await pendingResult;
                } catch {
                    await commandSession?.stop();
                    return failed(command, 'Browser session launch failed.');
                }
                if (!result?.ok) {
                    if (result && !session?.promise) await commandSession?.stop();
                    return failed(command, result?.disabledReason ?? 'Browser session is unavailable.',
                        result?.errorCode === 'browser_root_unsupported' || result?.errorCode === 'sandbox_unavailable' || result?.errorCode === 'profile_policy_denied' || result?.errorCode === 'browser_request_rules_unsupported'
                            ? result.errorCode : 'adapter_unavailable');
                }
                if (sessions.get(command.browserSessionId)?.closing || disposal) return failed(command, 'Browser session is closing.');
                const dispatched = await dispatch(result);
                if (dispatched.status === 'dispatched' && !command.retireOnAbort) {
                    // Keep one recoverable page through the profile owner, including when a
                    // closed tab leaves another page alive. Never replace the native result
                    // with a metadata-write failure after the effect has already happened.
                    await retainOpenPage(command.browserSessionId, command.commandId, command.viewId, command.kind === 'closeView');
                }
                if (commandSession) {
                    // Retire the engine after the final in-flight command drains,
                    // retaining its Session workspace for the next open.
                    await stopEmptySession(command.browserSessionId, commandSession, 1);
                }
                const created = command.kind === 'openView' && dispatched.status === 'dispatched'
                    ? sessionCreatedEvent(command.browserSessionId) : null;
                return created && dispatched.status === 'dispatched'
                    ? { ...dispatched, events: [created, ...dispatched.events] } : dispatched;
            } finally {
                if (commandSession) commandSession.pendingCommands--;
            }
        }
        return {
            ok: true,
            renderFiniteBatch,
            capturePagePicture,
            requestRules,
            har: {
                async start(browserSessionId, origins, owner) {
                    const session = sessions.get(browserSessionId);
                    const capture = session?.result?.contextCapture;
                    if (!session || session.closing || !capture) return false;
                    if (owner !== undefined && [...sessions.values()].some(other =>
                        other !== session && other.har?.owner === owner)) return false;
                    if (session.har) {
                        const previous = session.har;
                        if (previous.owner !== owner || !(await previous.recording)?.review()
                            || session.har !== previous || session.closing) return false;
                    }
                    const adapter = session.result?.adapter;
                    const views = adapter?.listViews?.(browserSessionId)
                        .filter(view => !adapter.isCaptureView?.(view)) ?? [];
                    const recording = beginBrowserHarRecording({
                        origins, capture, views, resolveInputControl: view => factoryInput.resolveInputControl?.(view),
                    });
                    session.har = { owner, recording };
                    const started = Boolean(await recording) && !session.closing;
                    if (!started && session.har?.recording === recording) session.har = undefined;
                    return started;
                },
                async stop(browserSessionId, owner) {
                    const session = sessions.get(browserSessionId);
                    if (!session?.har || session.closing || session.har.owner !== owner) return null;
                    return await (await session.har.recording)?.stop() ?? null;
                },
                async review(browserSessionId, owner) {
                    const session = sessions.get(browserSessionId);
                    if (!session?.har || session.closing || session.har.owner !== owner) return null;
                    return await (await session.har.recording)?.review() ?? null;
                },
                browserForOwner(owner) {
                    return [...sessions].find(([, session]) => !session.closing && session.har?.owner === owner)?.[0];
                },
            },
            stopSession: async browserSessionId => {
                try {
                    await sessions.get(browserSessionId)?.stop();
                } finally {
                    requestRules.remove(browserSessionId);
                }
                sessions.delete(browserSessionId);
                await profileStore.forgetSessionPage(browserSessionId);
            },
            readResourceTargets,
            readProcessRoots: () => readResourceTargets().map(target => target.root),
            localWindow: {
                async showAsWindow(command) {
                    const host = await inspectLocalBrowserWindowHost(params.localWindowHost);
                    if (!host.available) return { ok: false, reason: host.reason };
                    const existing = sessions.get(command.browserSessionId);
                    if (existing?.promise) {
                        const control = factoryInput.resolveInputControl?.(command);
                        if (existing.closing || existing.pendingCommands || !existing.result
                            || control?.getAdmissionFailure('human') === 'busy' || control?.isObservationHeld()) {
                            return { ok: false, reason: 'browser_busy' };
                        }
                        const views = existing.result.adapter.listViews?.(command.browserSessionId) ?? [];
                        const view = views.find(view => view.viewId === command.viewId);
                        if (!view) return { ok: false, reason: 'view_not_found' };
                        // A Chromium process belongs to a Session. Never relaunch siblings for a per-view intent.
                        if (views.length !== 1) return { ok: false, reason: 'shared_browser_session' };
                        if (command.profileId && command.profileId !== existing.profileId) return { ok: false, reason: 'profile_mismatch' };
                        if (existing.presentation === 'window') {
                            const result = await dispatchSessionCommand(command, undefined,
                                launched => launched.adapter.dispatchCommand({ ...command, kind: 'focusView' }));
                            return result.status === 'dispatched' ? { ok: true, result } : { ok: false, reason: 'open_failed', result };
                        }
                        const currentUrl = existing.result.contextCapture?.getNavigationState?.(command)?.currentUrl
                            ?? (view.target.kind === 'externalUrl' ? view.target.url : undefined);
                        const url = BrowserHttpUrlV1Schema.safeParse(currentUrl);
                        if (!url.success) return { ok: false, reason: 'unsupported_view' };
                        const profile = profileStore.getProfile(existing.profileId);
                        command = { ...command, target: { kind: 'externalUrl', targetId: view.target.targetId, url: url.data },
                            profileId: profile?.storageMode === 'user' || profile?.storageMode === 'plugin' ? existing.profileId : undefined };
                        try { await existing.stop(); }
                        catch { return { ok: false, reason: 'open_failed' }; }
                    }
                    const result = await dispatchSessionCommand(command, undefined,
                        launched => launched.adapter.dispatchCommand(command), 'window');
                    return result.status === 'dispatched' ? { ok: true, result } : { ok: false, reason: 'open_failed', result };
                },
            },
            extensions: {
                openView: (input: BrowserSidecarExtensionViewInput, scope) => dispatchSessionCommand({
                    commandId: input.commandId, browserSessionId: input.browserSessionId,
                    kind: 'openView', profileId: input.profileId,
                }, scope, result => result.extensions?.openView(input, scope)
                    ?? Promise.resolve(failed(input, 'Browser extension pages are unavailable.'))),
                restartProfile: async (profileId) => {
                    await Promise.all([...sessions.values()].filter(session => session.profileId === profileId).map(session => session.stop()));
                },
                getProfileRuntime: (profileId) => {
                    const session = [...sessions.values()].find(current => current.profileId === profileId && !current.closing);
                    return { active: Boolean(session), extensionDirectories: session?.extensionDirectories ?? [] };
                },
            },
            adapter: {
                adapterKind: 'chromiumSidecar',
                subscribeViewLifecycle: listener => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; },
                getCommandAccessFailure,
                async releaseView(view) {
                    const session = sessions.get(view.browserSessionId);
                    if (!session) return;
                    const forgetRetained = session.retainedPage?.viewId === view.viewId
                        || session.terminalViews.some(ended => ended.viewId === view.viewId && ended.closedAfterRestart);
                    session.terminalViews = session.terminalViews.filter(ended => ended.viewId !== view.viewId);
                    await session.result?.adapter.releaseView?.(view);
                    if (forgetRetained) await retainOpenPage(view.browserSessionId, 'transfer-view', undefined, true);
                    else await session.retainedPageWrite?.catch(() => {});
                    await stopEmptySession(view.browserSessionId, session, 0);
                },
                listTerminalViews: (browserSessionId, scope) => {
                    if (!canAccessSessionProfile(browserSessionId, scope, undefined, {
                        adapterKind: 'chromiumSidecar', profileId: sessions.get(browserSessionId)?.profileId,
                    })) return [];
                    const replacement = profileReplacements.get(browserSessionId);
                    return terminalViewsForSession(browserSessionId).filter(view => !view.events.some(event =>
                        event.kind === 'viewClosed' && event.viewId === replacement?.view.viewId));
                },
                listViews: (browserSessionId, scope) => {
                    if (!canAccessSessionProfile(browserSessionId, scope)) return [];
                    const session = sessions.get(browserSessionId);
                    const created = sessionCreatedEvent(browserSessionId);
                    // Discovery materializes the daemon's real Session/profile binding,
                    // including views opened by an agent before any UI was mounted.
                    const views = (!session?.closing ? session?.result?.adapter.listViews?.(browserSessionId) ?? [] : []).map(view => created
                        ? { ...view, events: [created, ...view.events] } : view);
                    const replacement = profileReplacements.get(browserSessionId);
                    return replacement && !views.some(view => view.viewId === replacement.view.viewId)
                        ? [...views, replacement.view] : views;
                },
                async replaceProfile(command, scope) {
                    const denied = getCommandAccessFailure(command, scope);
                    if (denied) return denied;
                    await retireExitedEngines();
                    const views = sessions.get(command.browserSessionId)?.result?.adapter.listViews?.(command.browserSessionId, scope) ?? [];
                    const view = views.find(view => view.viewId === command.viewId);
                    const page = view && readOpenPage(command.browserSessionId, command.commandId, command.viewId, true);
                    if (!view || !page) return browserCommandDispatchFailure({ commandId: command.commandId, code: 'view_not_found',
                        message: 'The Browser page is no longer available.' });
                    const occupied = occupiedProfileFailure(command.browserSessionId, command.profileId);
                    if (occupied) return failed(command, occupied.disabledReason, 'profile_policy_denied');
                    // While the old pages close, the admitted replacement holds the selected profile.
                    command = { ...command, target: page.target };
                    const replacement = { command, view, closedEvent: undefined as BrowserEventV1 | undefined };
                    profileReplacements.set(command.browserSessionId, replacement);
                    let replaced = false;
                    try {
                        const events: BrowserEventV1[] = [];
                        for (const current of views) {
                            const closed = await dispatchSessionCommand({ kind: 'closeView', browserSessionId: command.browserSessionId,
                                commandId: `${command.commandId}:close:${current.viewId}` }, scope,
                            result => result.adapter.dispatchCommand({ kind: 'closeView', browserSessionId: command.browserSessionId,
                                viewId: current.viewId, commandId: `${command.commandId}:close:${current.viewId}` }, scope));
                            if (closed.status !== 'dispatched') return closed;
                            events.push(...closed.events.filter(event => event.kind !== 'viewClosed' || event.viewId !== command.viewId));
                        }
                        const opened = await dispatchSessionCommand(command, scope, result => result.adapter.dispatchCommand(command, scope));
                        replaced = opened.status === 'dispatched';
                        return opened.status === 'dispatched' ? { ...opened, events: [...events, ...opened.events] } : opened;
                    } finally {
                        profileReplacements.delete(command.browserSessionId);
                        if (!replaced && replacement.closedEvent) {
                            emit(browserEventListeners, replacement.closedEvent);
                            emit(viewListeners, { type: 'unbound', browserSessionId: command.browserSessionId, viewId: command.viewId });
                        }
                    }
                },
                supportsOpenView: (command) =>
                    !disposal && command.target.kind === 'externalUrl' && command.engineOverride !== 'userBrowser',
                ownsView: (view) => {
                    const session = sessions.get(view.browserSessionId);
                    return !session?.closing && Boolean(session?.result?.adapter.ownsView(view));
                },
                dispatchCommand: (command, scope) => dispatchSessionCommand(command, scope,
                    result => result.adapter.dispatchCommand(command, scope)),
            },
            contextCapture: {
                resolveViewportOwner: view => sessions.get(view.browserSessionId)?.result?.contextCapture?.resolveViewportOwner?.(view),
                interactions,
                resolvePageHandle,
                resolveNativeObservation: (view) => resolvePageHandle(view)
                    ? sessions.get(view.browserSessionId)?.result?.contextCapture?.resolveNativeObservation?.(view) : undefined,
                getNavigationEvent: (view) => {
                    const session = sessions.get(view.browserSessionId);
                    return !session?.closing ? session?.result?.contextCapture?.getNavigationEvent?.(view) ?? null : null;
                },
                getNavigationState: (view) => {
                    const session = sessions.get(view.browserSessionId);
                    return !session?.closing ? session?.result?.contextCapture?.getNavigationState?.(view) ?? null : null;
                },
                awaitInitialDocument: async (view) => {
                    const session = sessions.get(view.browserSessionId);
                    if (!session?.result || session.closing) return 'view_closed';
                    return session.result.contextCapture?.awaitInitialDocument?.(view) ?? 'committed';
                },
                subscribeBrowserEvents: (listener) => { browserEventListeners.add(listener); return () => { browserEventListeners.delete(listener); }; },
                resolveProfile: (view) => {
                    const profileId = sessions.get(view.browserSessionId)?.profileId;
                    return profileId && resolvePageHandle(view) ? profileStore.getProfile(profileId) : null;
                },
                transport: {
                    dispatchPageCommand: async (command) => {
                        const targetParts: unknown = JSON.parse(command.targetId);
                        if (!Array.isArray(targetParts) || targetParts.length !== 2) throw new Error('Invalid Browser session handle.');
                        const [sessionId, targetId]: unknown[] = targetParts;
                        if (typeof sessionId !== 'string' || typeof targetId !== 'string') throw new Error('Invalid Browser session handle.');
                        const capture = sessions.get(sessionId)?.result?.contextCapture;
                        if (!capture || sessions.get(sessionId)?.closing) throw new Error('Browser session is unavailable.');
                        const sessionIdParts: unknown = command.sessionId ? JSON.parse(command.sessionId) : undefined;
                        const cdpSessionId = Array.isArray(sessionIdParts) && sessionIdParts[0] === sessionId && typeof sessionIdParts[1] === 'string' ? sessionIdParts[1] : undefined;
                        return capture.transport.dispatchPageCommand({
                            ...command, targetId, sessionId: cdpSessionId,
                        });
                    },
                },
                subscribeCdpEvents: (listener) => { eventListeners.add(listener); return () => { eventListeners.delete(listener); }; },
                subscribeViewLifecycle: (listener) => { viewListeners.add(listener); return () => { viewListeners.delete(listener); }; },
            },
            dispose: () => {
                disposal ??= (async () => {
                    // Runtime disposal is not Session end. Keep workspace bytes and
                    // registrations with the shared store for explicit/Session purge.
                    await Promise.all([...sessions.values()].map(session => session.stop()));
                    sessions.clear();
                    eventListeners.clear();
                    viewListeners.clear();
                    browserEventListeners.clear();
                    interactionListeners.clear();
                })();
                return disposal;
            },
        };
    };
}
