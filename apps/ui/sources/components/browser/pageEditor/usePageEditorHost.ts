import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ComponentProps } from 'react';

import { prepareDesignLivePageRoundAttachment } from '@happier-dev/plugins-design/visitor-test';

import { openDeploymentOnlyUsPage } from '@/components/projects/deployments/versions/openDeploymentOnlyUsPage';
import { readDeploymentEventWeek } from '@/components/projects/deployments/versions/projectDeploymentEvents';
import { useDeploymentEvents, type DeploymentEventView } from '@/components/projects/deployments/versions/useDeploymentEvents';
import { useDeploymentPages } from '@/components/projects/deployments/versions/useDeploymentPages';
import { useDeploymentAccountController } from '@/components/projects/deployments/useDeploymentProject';
import { useDeploymentCollection } from '@/components/projects/deployments/useDeploymentReads';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { randomUUID } from '@/platform/randomUUID';
import type { BrowserControlViewState } from '@/sync/domains/browser/control';
import { t } from '@/text';
import { findLast } from '@/utils/findLast';
import type { PageEditor, PageEditorEventRule, PageEditorOperationResult, PageEditorPick, PageEditorPoint, PageEditorPress, PageEditorPublishedVersion, PageEditorResult, PageEditorView } from '@/sync/domains/browser/pageEdits/types';
import { readPageEditorAvailability, reopenConnectedPageInManagedBrowser } from '@/sync/domains/browser/pageEdits/availability';
import { isSamePart } from '@/sync/domains/browser/pageEdits/draft';
import { createPageEditorVersions } from '@/sync/domains/browser/pageEdits/versions';
import { createPageEditorPreview } from '@/sync/domains/browser/pageEdits/preview';
import { emptyPageEditorRequestRules } from '@/sync/domains/browser/pageEdits/previewDelivery';
import { storage } from '@/sync/domains/state/storage';
import { workspaceScopeFromProject } from '@/sync/domains/workspaces/workspaceScope';
import { readReachableSourceCheckout, useReachableSourceCheckout } from '@/sync/store/useReachableSourceCheckout';
import { areServerAccountScopesEqual, readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { subscribePageEditorRequest, takePageEditorRequest, useOpenPageEditor, type OpenedPageEditorRequest, type OpenPageEditorRequest } from './openPageEditor';
import type { PageEditorNewSessionAuthoring } from './PageEditorNewSessionAuthoring';
import { findPagePart, type FoundPagePart } from './findPagePart';
import { usePageEditor, type PageEditorBinding } from './usePageEditor';
import { readPageEditorDraftState, type PageEditorRecordBinding } from './usePageEditorRecord';
import { usePageEditorRecordSource } from './usePageEditorRecordSource';
import { usePageEditorSay, type PageEditorNewSession, type PageEditorRoundMessage, type PageEditorSayAgent, type PageEditorSayBrowserContext, type PageEditorSayFiles } from './usePageEditorSay';

type PageEditorHostView = PageEditorView['browser'] & Pick<BrowserControlViewState, 'browserSessionId' | 'viewId' | 'navigationGeneration'>;
/** `look`: nothing is changed, the page only stands as different people get it. */
export type PageEditorMode = 'change' | 'count' | 'look';
export type PageEditorPending = Readonly<{
    mode: PageEditorMode;
    kind: 'opening' | 'noEnvironment' | 'connectedChrome' | 'unsupportedTarget' | 'unavailable';
    openManaged(): Promise<PageEditorOperationResult>;
    close(): void;
}>;
export type PageEditorHostInput = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    view: PageEditorHostView | null;
    diagnostics?: Readonly<{
        picker?: PageEditorBinding['picker'];
        preview?: Omit<Parameters<typeof createPageEditorPreview>[0], 'view'>;
        readBrowserContext?: () => PageEditorSayBrowserContext | null;
    }>;
    deviceShown?: PageEditor['deviceShown'];
    record?: (lifetime: ServerAccountScopeLifetime, request: OpenPageEditorRequest & { key: string }) => PageEditorRecordBinding | undefined;
    publishedRules?: Readonly<{
        environmentId: string;
        address: string;
        rules: readonly PageEditorEventRule[];
    }>;
}>;

export type PageEditorHost = Readonly<{
    start(mode: PageEditorMode): void;
    reopenPage(): Promise<PageEditorOperationResult> | undefined;
    onPagePress?: PageEditorPress<Promise<PageEditorPick | PageEditorResult>>;
    pending: PageEditorPending | null;
    active: Readonly<{
        mode: PageEditorMode;
        editor: PageEditor;
        request: OpenPageEditorRequest;
        draftIdentity: object;
        close(): void;
        counted(part: NonNullable<PageEditor['selectedPart']>): { name: string; perWeek: number } | null;
        /** Finds the part somebody described; null while the page can't be read or no computer holds the Project. */
        findPart: ((sentence: string, signal: AbortSignal) => Promise<FoundPagePart>) | null;
        openPublishedOnlyUs(): Promise<boolean>;
        publishEvent(name: string): Promise<PageEditorOperationResult>;
        sessionAuthoring: ComponentProps<typeof PageEditorNewSessionAuthoring> | null;
        agent: PageEditorSayAgent | null;
        stop: (() => Promise<void>) | null;
        files: PageEditorSayFiles | null;
        opened: PageEditorOperationResult | null;
        /** Another round: words ready in the field until the person writes own ones. */
        preparedWish: string | null;
    }> | null;
}>;

type ActiveView = Pick<PageEditorHostView, 'browserSessionId' | 'viewId'> & Readonly<{
    lifetime: ServerAccountScopeLifetime;
    origin: string;
    mode: PageEditorMode;
}>;

type OpenIntent = Readonly<{
    lifetime: ServerAccountScopeLifetime | null;
    browserSessionId: string | undefined;
    viewId: string | undefined;
    origin: string | null;
    mode: PageEditorMode;
}>;

type OpenDraft = ActiveView & Readonly<{
    request: OpenPageEditorRequest & { key: string };
    source: ReturnType<typeof createPageEditorVersions>;
    /** What the draft was opened with. */
    asked: OpenPageEditorRequest;
    reopen: boolean;
}>;

const noAddress = { projectSourceId: null, environmentId: null };
const inactiveDemand = { mounted: false, visible: false, focused: false };
const activeDemand = { mounted: true, visible: true, focused: true };
const subscribeToNoSession = () => () => {};
const noCheckoutInUse = () => false;
const allEnvironments = { allPages: true } as const;
const noCountVersions: readonly PageEditorPublishedVersion[] = [];
const unavailable = { kind: 'unavailable' } as const;

function webOrigin(address: string | null): string | null {
    if (!address) return null;
    try {
        const url = new URL(address);
        return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null;
    } catch {
        return null;
    }
}

function requestedChangeKey({ key, from, visitorTest }: OpenPageEditorRequest): string | undefined {
    return key ?? (visitorTest ? from?.key : undefined);
}

function openDraft(active: ActiveView, request: OpenPageEditorRequest): OpenDraft {
    const savedKey = request.event?.key ?? requestedChangeKey(request);
    const source = createPageEditorVersions();
    source.addVersion();
    return { ...active, request: { ...request, key: savedKey ?? randomUUID() }, reopen: savedKey !== undefined, asked: request, source };
}

/** A changed draft waits when its view closes, until the Home has it or the Account goes. */
const waitingDrafts = new Map<OpenDraft['source'], OpenDraft>();

function keepWaiting(draft: OpenDraft): void {
    const { source, lifetime } = draft;
    if (!waitingDrafts.has(source)) readServerAccountScopeOwnerLifetime(lifetime).onRetire(() => waitingDrafts.delete(source));
    const { request, asked } = draft;
    waitingDrafts.set(source, request.visitorTest ? { ...draft,
        request: { ...request, visitorTest: undefined }, asked: { ...asked, visitorTest: undefined } } : draft);
}

/** What the person changed on this page and the Home doesn't have. A change it doesn't have at all has no key to ask for. */
function readWaitingDraft(lifetime: ServerAccountScopeLifetime, incoming: OpenPageEditorRequest): OpenDraft | undefined {
    const { projectSourceId, environmentId, address, from, flag } = incoming;
    const key = requestedChangeKey(incoming);
    return findLast([...waitingDrafts.values()], ({ request, source, asked, lifetime: { scope } }) => {
        if (!areServerAccountScopesEqual(scope, lifetime.scope) || request.projectSourceId !== projectSourceId
            || request.environmentId !== environmentId
            || (request.address !== address && (key !== undefined || asked.address !== address))) return false;
        const { saved, changed } = readPageEditorDraftState(source);
        return changed && (key ? request.key === key : !saved && !asked.key && Boolean(asked.flag) === Boolean(flag) && asked.from?.key === from?.key && asked.from?.versionId === from?.versionId);
    });
}

export function readCountedPagePart(
    part: NonNullable<PageEditor['selectedPart']>,
    rules: readonly PageEditorEventRule[],
    events: readonly Pick<DeploymentEventView, 'name' | 'days'>[],
) {
    const rule = rules.find(rule => 'targets' in rule && rule.targets.some(target => isSamePart(target, part.target)));
    if (!rule) return null;
    const event = events.find(event => event.name === rule.name);
    return { name: rule.name, perWeek: event ? readDeploymentEventWeek(event) : 0 };
}

/** Carries the current keyboard admission through a stable Browser press callback. */
export function usePageEditorPress<T>(handle: (point: PageEditorPoint) => T, writing: boolean, onPointer?: (inside: boolean) => void): PageEditorPress<T> {
    const press = useEventCallback(handle);
    const isWriting = useEventCallback(() => writing);
    const pointer = useEventCallback((inside: boolean) => onPointer?.(inside));
    return useMemo(() => Object.defineProperties((point: PageEditorPoint) => press(point), { writing: { get: isWriting }, pointer: { value: pointer } }), [press, isWriting, pointer]);
}

export function usePageEditorHost(input: PageEditorHostInput): PageEditorHost {
    const { lifetime, view, diagnostics, deviceShown, record: suppliedRecord, publishedRules: suppliedRules } = input;
    const browserSessionId = view?.browserSessionId;
    const viewId = view?.viewId;
    const currentUrl = view?.currentUrl ?? null;
    const address = view?.pendingUrl ?? currentUrl ?? (view?.target.kind === 'externalUrl' ? view.target.url : null);
    const origin = webOrigin(address);
    const [opening, setOpening] = useState<OpenIntent | null>(null);
    const [failedOpen, setFailedOpen] = useState<OpenIntent | null>(null);
    const [selection, setDraft] = useState<Readonly<{
        draft: OpenDraft;
        deliveryControl?: OpenedPageEditorRequest['deliveryControl'];
    }> | null>(null);
    const draft = selection?.draft ?? null;
    const openInWorkspace = useOpenPageEditor(lifetime);
    // A view that has just opened has no address yet; that is not another page.
    const isSameView = (owner: OpenIntent) => owner.lifetime === lifetime
        && owner.browserSessionId === browserSessionId && owner.viewId === viewId && (address === null || owner.origin === origin);
    const pending = opening && isSameView(opening) ? opening : null;
    const active = draft && lifetime?.isCurrent() && isSameView(draft) ? draft : null;
    if (selection && active && currentUrl && view?.pendingUrl == null && currentUrl !== active.request.address
        && (active.mode === 'change' || active.mode === 'count') && !active.reopen && !active.asked.from && !active.request.visitorTest) {
        const { saved, changed } = readPageEditorDraftState(active.source);
        if (!saved && !changed) {
            // Commit the new address with the new page, before the editor can accept input there.
            setDraft({ ...selection, draft: { ...active, request: { ...active.request, address: currentUrl } } });
        }
    }
    const deliveryControl = active ? selection?.deliveryControl : undefined;
    const reopenPage = useEventCallback(() => deliveryControl?.reopenPage(address ?? undefined));

    const leave = useEventCallback(() => {
        setOpening(null);
        setDraft(null);
    });
    const close = useEventCallback(() => {
        if (draft && !readPageEditorDraftState(draft.source).changed) waitingDrafts.delete(draft.source);
        leave();
    });
    const start = useEventCallback((mode: PageEditorMode) => {
        setDraft(null);
        setOpening({ lifetime, browserSessionId, viewId, origin, mode });
    });

    useLayoutEffect(() => {
        if (draft && !active) setDraft(null);
        if (opening && !pending) setOpening(null);
    }, [active, draft, opening, pending]);
    useEffect(() => {
        const retirement = lifetime?.onRetire(leave);
        return () => retirement?.dispose();
    }, [lifetime, leave]);
    useEffect(() => { if (active?.mode === 'change') keepWaiting(active); }, [active]);

    useLayoutEffect(() => {
        if (!lifetime || !browserSessionId || !viewId) return;
        const identity = { browserSessionId, viewId };
        const receive = () => {
            const delivered = takePageEditorRequest(lifetime, identity);
            if (!delivered) return;
            const { deliveryControl, reopened, ...request } = delivered;
            const origin = webOrigin(request.address);
            if (!origin) return;
            setOpening(null);
            const owner = { ...identity, lifetime, origin, mode: request.event ? 'count' : request.look ? 'look' : 'change' } as const;
            const waiting = owner.mode === 'change' ? readWaitingDraft(lifetime, request) : undefined;
            setDraft(current => {
                if (current && current.draft.lifetime === lifetime && current.draft.browserSessionId === browserSessionId
                    && current.draft.viewId === viewId) {
                    // A recovered page has new delivery handlers and keeps the editor's draft.
                    if (reopened) return { draft: current.draft, deliveryControl };
                    if (waiting?.source === current.draft.source && current.draft.request.goalEvent === request.goalEvent
                        && current.draft.request.visitorTest === request.visitorTest) return current;
                }
                const draft = waiting ? { ...waiting, ...owner, reopen: false, asked: { ...waiting.asked },
                    request: { ...waiting.request, from: undefined, goalEvent: request.goalEvent, visitorTest: request.visitorTest } }
                    : openDraft(owner, request);
                return { draft, deliveryControl };
            });
        };
        const release = subscribePageEditorRequest(lifetime, identity, receive);
        receive();
        return release;
    }, [lifetime, browserSessionId, viewId]);

    const availability = readPageEditorAvailability(view, null);
    const canDiscover = Boolean(pending && origin && lifetime?.isCurrent() && availability.kind !== 'unsupportedTarget');
    const discoveryDemand = canDiscover ? activeDemand : inactiveDemand;
    const controller = useDeploymentAccountController(lifetime, canDiscover, discoveryDemand);
    const { snapshot: environments } = useDeploymentCollection(controller, discoveryDemand, allEnvironments);
    const matches = canDiscover && environments.status === 'ready' && environments.value?.coverage !== 'partial'
        ? environments.value?.items.filter(({ liveAddress }) => webOrigin(liveAddress ?? null) === origin) : undefined;
    const environment = matches?.length === 1 ? matches[0]?.environment : undefined;
    const connected = availability.kind === 'connectedChrome';
    useEffect(() => {
        if (!pending || !environment || connected || !lifetime || !origin || !browserSessionId || !viewId
            || !currentUrl || webOrigin(currentUrl) !== origin) return;
        const owner = { lifetime, browserSessionId, viewId, origin, mode: pending.mode };
        const request = { address: currentUrl, projectSourceId: environment.projectSourceId, environmentId: environment.id };
        if (owner.mode === 'count') {
            setDraft({ draft: openDraft(owner, { ...request, event: {} }) });
            setOpening(null);
            return;
        }
        let current = true;
        void openInWorkspace(request).then(result => {
            if (!current) return;
            if (result.kind === 'ok') setOpening(intent => intent === pending ? null : intent);
            else setFailedOpen(pending);
        }, () => { if (current) setFailedOpen(pending); });
        return () => { current = false; };
    }, [browserSessionId, connected, currentUrl, environment, lifetime, openInWorkspace, origin, pending, viewId]);

    const openManaged = useEventCallback(async () => {
        if (!pending || !environment) return unavailable;
        const result = await reopenConnectedPageInManagedBrowser(view, target => target.kind === 'externalUrl'
            ? openInWorkspace({ address: target.url, projectSourceId: environment.projectSourceId, environmentId: environment.id,
                ...(pending.mode === 'count' ? { event: {} } : {}) })
            : unavailable);
        if (result?.kind === 'ok') setOpening(current => current === pending ? null : current);
        return result ?? unavailable;
    });
    let pendingKind: PageEditorPending['kind'] = 'opening';
    if (!lifetime?.isCurrent() || (pending && failedOpen === pending)) pendingKind = 'unavailable';
    else if (!origin || availability.kind === 'unsupportedTarget') pendingKind = 'unsupportedTarget';
    else if (environment && connected) pendingKind = 'connectedChrome';
    else if (environments.status === 'unavailable' || (environments.status === 'ready' && (!matches || matches.length > 1))) pendingKind = 'unavailable';
    else if (matches?.length === 0) pendingKind = 'noEnvironment';

    const request = active?.request;
    const addresses = request ?? noAddress;
    const deploymentPages = useDeploymentPages(lifetime, addresses);
    const countRequested = active?.mode === 'count';
    const looking = active?.mode === 'look';
    const events = useDeploymentEvents(lifetime, countRequested ? addresses : noAddress, countRequested ? activeDemand : inactiveDemand);

    const generation = view?.navigationGeneration;
    const previewInput = diagnostics?.preview;
    // The opening request identifies this activation even when its page address follows the view.
    const draftIdentity = active?.asked;
    const draftOrigin = active?.origin;
    const updateCleanupDelivery = useRef<((delivery: typeof deliveryControl) => void) | null>(null);
    useEffect(() => {
        if (!draftIdentity || !draftOrigin) return;
        let latest: typeof deliveryControl;
        updateCleanupDelivery.current = delivery => { latest = delivery; };
        return () => {
            updateCleanupDelivery.current = null;
            const { setLiveRequestRules, reload } = latest ?? {};
            void setLiveRequestRules?.(emptyPageEditorRequestRules(draftOrigin)).then(result => {
                if (result && typeof result === 'object' && 'changed' in result && result.changed === true) return reload?.();
            }).catch(() => undefined);
        };
    }, [draftIdentity, draftOrigin]);
    // The draft's cleanup uses its latest delivery, even if the page was reopened.
    useEffect(() => { updateCleanupDelivery.current?.(deliveryControl); }, [draftIdentity, draftOrigin, deliveryControl]);
    const [previewState, setPreview] = useState<{
        draft: OpenDraft;
        document: string;
        input: typeof previewInput;
        deliveryControl: typeof deliveryControl;
        binding: ReturnType<typeof createPageEditorPreview>;
    } | null>(null);
    const document = JSON.stringify([browserSessionId, viewId, generation, currentUrl]);
    const preview = previewState && previewState.draft === active && previewState.document === document && previewState.input === previewInput
        && previewState.deliveryControl === deliveryControl
        ? previewState.binding : undefined;
    useEffect(() => {
        if (!active || !previewInput || !currentUrl || webOrigin(currentUrl) !== active.origin || generation === undefined) return;
        const binding = createPageEditorPreview({ ...previewInput,
            ...(deliveryControl ? { delivery: { ...deliveryControl, environmentId: active.request.environmentId,
                pageAddress: active.request.address } } : {}), view: { browserSessionId: active.browserSessionId,
            viewId: active.viewId, currentUrl, navigationGeneration: generation } });
        setPreview({ draft: active, document, input: previewInput, deliveryControl, binding });
        return () => binding.dispose();
    }, [active, currentUrl, deliveryControl, document, generation, previewInput]);
    const readBrowser = useEventCallback(() => {
        const browser = active ? diagnostics?.readBrowserContext?.() : null;
        return browser && browser.view.viewId === viewId && browser.view.navigationGeneration === generation ? browser : null;
    });
    const [newSession, setNewSession] = useState<PageEditorNewSession | null>(null);
    const pendingRound = useRef<{ draft: OpenDraft; message: PageEditorRoundMessage } | null>(null);
    const say = usePageEditorSay({ lifetime, draftIdentity: active?.source ?? null, readBrowser, newSession,
        draftKey: active ? JSON.stringify([active.request.projectSourceId, active.request.environmentId, active.request.key]) : undefined,
        readRound: () => pendingRound.current?.draft === active ? pendingRound.current.message : null,
        takeRound: message => { if (pendingRound.current?.message === message) pendingRound.current = null; },
    });
    const projectSourceId = request?.projectSourceId;
    const recordSource = usePageEditorRecordSource(lifetime, projectSourceId, request?.environmentId);
    const prepareRecord = suppliedRecord ?? recordSource?.record;
    const readCountPage = recordSource?.readCountPage;
    const [countPage, setCountPage] = useState<{
        draft: OpenDraft;
        page: NonNullable<Awaited<ReturnType<NonNullable<typeof readCountPage>>>>;
    } | null>(null);
    useEffect(() => {
        if (!active || !countRequested || !currentUrl || !readCountPage) return;
        const controller = new AbortController();
        void readCountPage(currentUrl, controller.signal).then(page => {
            if (page && !controller.signal.aborted) setCountPage({ draft: active, page });
        }, () => {
            if (!controller.signal.aborted) setCountPage(null);
        });
        return () => controller.abort();
    }, [active, countRequested, currentUrl, readCountPage]);
    const currentCountPage = countPage?.draft === active && countPage.page.address === currentUrl ? countPage.page : undefined;
    const publishedRules = suppliedRules ?? currentCountPage;
    const serverId = lifetime?.scope.serverId;
    const candidate = useReachableSourceCheckout(projectSourceId, serverId)?.ref ?? null;
    const checkoutInUse = useSyncExternalStore(say.session?.subscribe ?? subscribeToNoSession,
        say.session?.isCheckoutInUse ?? noCheckoutInUse, noCheckoutInUse);
    const draftSource = active?.source;
    const heldCheckout = useRef<{ draftSource: typeof draftSource; checkout: typeof candidate } | null>(null);
    const held = heldCheckout.current;
    const checkout = checkoutInUse && held && held.draftSource === draftSource ? held.checkout : candidate;
    useLayoutEffect(() => {
        heldCheckout.current = { draftSource, checkout };
    }, [draftSource, checkout]);
    const sessionAuthoring = useMemo(() => active && !looking && checkout ? {
        checkout: workspaceScopeFromProject(checkout, checkout.rootPath),
        workspaceRef: checkout, lifetime: active.lifetime, draftIdentity: active.source, onChange: setNewSession,
    } : null, [active, checkout, looking]);
    const record = useMemo(() => active && prepareRecord ? prepareRecord(active.lifetime, active.request) : undefined, [active, prepareRecord]);
    const openTarget: PageEditorView['openTarget'] = useEventCallback(async target => request && target.kind === 'externalUrl'
        ? openInWorkspace({ ...request, visitorTest: undefined, address: target.url }) : unavailable);
    const editor = usePageEditor(active && view ? {
        browser: view, environmentId: active.request.environmentId,
        navigationKey: document, accountId: active.lifetime.scope.accountId, projectSourceId: active.request.projectSourceId,
        captureToday: deliveryControl?.capturePagePicture,
        draftSource: active.source, preview, previewDevice: deviceShown,
        countVersions: countRequested ? currentCountPage?.versions ?? noCountVersions : undefined,
        picker: looking ? undefined : previewInput ? preview?.picker : diagnostics?.picker, session: say.session ?? undefined, deploymentPages, record, openTarget,
    } : null);

    const from = active?.request.from;
    const seed = useMemo(() => active && prepareRecord && from && !active.reopen
        ? prepareRecord(active.lifetime, { ...active.request, key: from.key }) : undefined, [active, from, prepareRecord]);
    const [opened, setOpened] = useState<{ draft: OpenDraft; result: PageEditorOperationResult } | null>(null);
    const canReopen = editor.availability.kind === 'ready';
    const reopen = editor.reopen;
    useEffect(() => {
        if (!active || !canReopen || (active.reopen ? !record : !seed)) return;
        let current = true;
        const result = async (): Promise<PageEditorOperationResult> => {
            if (active.reopen) {
                const reopened = await reopen();
                if (current && reopened.kind === 'ok') {
                    if (active.request.visitorTest) {
                        const version = active.source.getSnapshot().versions.find(({ id }) => id === from?.versionId);
                        if (!version) return unavailable;
                        active.source.selectVersion(version.id);
                    } else if (active.mode === 'look') active.source.selectVersion('today');
                }
                return reopened;
            }
            if (!seed || !from) return unavailable;
            const source = await seed.owner.reopen();
            if (source.kind !== 'ok') return source;
            const version = source.value?.draft.versions.find(version => version.id === from.versionId);
            if (!current || !version) return unavailable;
            const id = active.source.getSnapshot().versions[0]?.id;
            if (!id) return unavailable;
            active.source.replaceVersions([{ id, entries: version.entries }]);
            return { kind: 'ok' };
        };
        void result().then(result => { if (current) setOpened({ draft: active, result }); }, () => {
            if (current) setOpened({ draft: active, result: unavailable });
        });
        return () => { current = false; };
    }, [active, canReopen, from, record, reopen, seed]);

    const counted = useEventCallback((part: NonNullable<PageEditor['selectedPart']>) =>
        countRequested && events.status === 'ready' && publishedRules?.environmentId === request?.environmentId
            && publishedRules?.address === currentUrl && publishedRules
            ? readCountedPagePart(part, publishedRules.rules, events.items) : null);
    const listParts = countRequested ? preview?.picker.list : undefined;
    const findPart = useEventCallback(async (sentence: string, signal: AbortSignal): Promise<FoundPagePart> => {
        if (!lifetime || !projectSourceId || !listParts) return { kind: 'failed' };
        const selected = readReachableSourceCheckout(storage.getState(), projectSourceId, lifetime.scope.serverId, 'machine');
        if (!selected?.ref.machineId) return { kind: 'failed' };
        const { machineId, rootPath, serverId } = selected.ref;
        const parts = await listParts();
        if (!parts || signal.aborted) return { kind: 'failed' };
        return findPagePart({ lifetime, workspace: { machineId, rootPath, serverId }, sentence, parts, title: t('pageEditor.lookingFor'), signal });
    });
    const publishEvent = useEventCallback((name: string) => countRequested
        ? editor.publish({ audience: 'everybody', compareWithToday: false, name, share: null }) : Promise.resolve(unavailable));

    const openPublishedOnlyUs = useEventCallback(() => active
        ? openDeploymentOnlyUsPage(active.lifetime, { environmentId: active.request.environmentId, url: active.request.address })
        : Promise.resolve(false));

    const initialResult = opened && opened.draft === active ? opened.result : null;
    /** `wish`: B still stands in the page with its facts, so the prepared words fit. */
    const [preparedRound, setPreparedRound] = useState<Readonly<{ draft: OpenDraft; wish: boolean }> | null>(null);
    const visitorTest = request?.visitorTest;
    const { picture } = editor;
    const { stageRoundPicture, removeRoundPicture } = say;
    const awaitingPreview = Boolean(previewInput && currentUrl && origin === active?.origin && generation !== undefined && !preview);
    // A waiting draft already has its entries and selection. Its fresh round comes from this request.
    const retainedRound = canReopen && initialResult === null && visitorTest && active?.reopen === false && !active.asked.visitorTest;
    const roundReady = initialResult?.kind === 'ok' || retainedRound;
    const prepareRound = roundReady && (!awaitingPreview || preparedRound?.draft === active);
    useEffect(() => {
        if (!active || !visitorTest || !prepareRound) return;
        const { source } = active;
        const version = source.getSnapshot().activeVersionId;
        if (version !== visitorTest.comparisonVersionId) return;
        let current = true;
        let staged: ReturnType<typeof stageRoundPicture> = [];
        const unsubscribe = source.subscribe(() => {
            if (source.getSnapshot().activeVersionId === version) return;
            current = false;
            if (pendingRound.current?.draft === active) {
                pendingRound.current = null;
                removeRoundPicture(staged);
            }
            setPreparedRound({ draft: active, wish: false });
            unsubscribe();
        });
        void picture(version).catch(() => null).then(image => {
            if (!current || !active.lifetime.isCurrent()) return;
            staged = stageRoundPicture(image);
            pendingRound.current = { draft: active, message: { pageAddress: visitorTest.pageAddress,
                attachment: prepareDesignLivePageRoundAttachment(visitorTest, randomUUID()) } };
            setPreparedRound({ draft: active, wish: true });
        });
        return () => {
            current = false;
            unsubscribe();
            if (pendingRound.current?.draft === active) pendingRound.current = null;
        };
    }, [active, picture, prepareRound, removeRoundPicture, stageRoundPicture, visitorTest]);

    const finishingOpen = (initialResult === null && (active?.reopen ? record : seed) && canReopen)
        || Boolean(visitorTest && roundReady && editor.activeVersionId === visitorTest.comparisonVersionId && preparedRound?.draft !== active);
    const presented = active !== null && !finishingOpen;
    const press = usePageEditorPress(async (point): Promise<PageEditorPick | PageEditorResult> => {
        if (active?.mode === 'change' && editor.selectedPart?.words) {
            const result = await editor.writeOnPage(point);
            if (result.kind !== 'differentPart') return result;
        }
        return editor.pick(point);
    }, editor.writing, inside => (preview?.picker ?? diagnostics?.picker)?.pointer?.(inside));
    return {
        start,
        reopenPage,
        pending: pending ? { mode: pending.mode, kind: pendingKind, openManaged, close }
            : finishingOpen && active ? { mode: active.mode, kind: 'opening', openManaged, close } : null,
        onPagePress: presented && canReopen && !looking && (preview?.picker || diagnostics?.picker) ? press : undefined,
        active: presented ? { mode: active.mode, request: active.request, draftIdentity: active.asked, editor, close, counted, publishEvent, findPart: listParts && checkout ? findPart : null, openPublishedOnlyUs,
            sessionAuthoring, agent: say.agent, stop: say.stop, files: say.files, opened: initialResult,
            preparedWish: preparedRound?.draft === active && preparedRound.wish ? t('pageEditor.anotherRoundWish') : null } : null,
    };
}
