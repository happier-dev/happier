import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { DesignLivePageVisitorTest } from '@happier-dev/plugins-design/visitor-test';
import { type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserWorkspaceOpenResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import type { BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { useCallback, useEffect, useRef } from 'react';

import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { usePaneRegion } from '@/components/appShell/panes/paneRegionContext';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { requestWorkspaceBrowserOpen } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import { buildProjectRouteHref } from '@/components/projects/detail/projectRouteState';
import { projectSourceRoute } from '@/components/projects/sources/projectSourceNavigation';
import { readRegisteredBrowserRuntimeWorkspaceOpeningAdapter, type BrowserWorkspaceOpenedView } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { emptyPageEditorRequestRules } from '@/sync/domains/browser/pageEdits/previewDelivery';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { randomUUID } from '@/platform/randomUUID';
import type { PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';
import { resolveExternalUrlTargetFromInput } from '@/sync/domains/browser/shell/address';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { readServerAccountScopeOwnerLifetime, serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { resolveMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { isProjectAccountRowsCensusComplete, readCurrentProjectAccountRows } from '@/sync/store/domains/projectAccountRows';
import { readReachableSourceCheckout } from '@/sync/store/useReachableSourceCheckout';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

export type OpenPageEditorRequest = Readonly<{
    projectSourceId: string;
    environmentId: string;
    address: string;
    key?: string;
    from?: Readonly<{ key: string; versionId: string }>;
    flag?: boolean;
    goalEvent?: string;
    visitorTest?: DesignLivePageVisitorTest;
    event?: Readonly<{ name?: string; key?: string }>;
    /** Only shows the saved change as different people get it: who gets this version, and how many of a hundred. */
    look?: Readonly<{ versionId: string; us: boolean; names: readonly string[]; share: number }>;
}>;

type PageEditorDeliveryControl = Pick<BrowserWorkspaceOpenedView, 'setLiveRequestRules' | 'reload' | 'capturePagePicture'> & Readonly<{
    /** Opens this page again at the address it was on, in the place it had. */
    reopenPage: (address?: string) => Promise<PageEditorOperationResult>;
}>;

export type OpenedPageEditorRequest = OpenPageEditorRequest & { deliveryControl?: PageEditorDeliveryControl; reopened?: true };

export type OpenPageEditor = (request: OpenPageEditorRequest) => Promise<PageEditorOperationResult>;

type OpenPageEditorWorkspace = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    open: (target: BrowserViewTargetV1, options: Readonly<{
        engineOverride: 'managed';
        signal?: AbortSignal;
        liveRequestRules?: BrowserRequestRulesV1;
        onOpened: (view: BrowserWorkspaceOpenedView) => void;
    }>) => Promise<ActionExecuteResult>;
}>;

const pendingRequests = new Map<string, Readonly<{ request: OpenedPageEditorRequest; dispose(): void }>>();
const requestListeners = new Map<string, Set<() => void>>();
const unavailable = { kind: 'unavailable' } as const;

function addressedView(lifetime: ServerAccountScopeLifetime, view: BrowserWorkspaceOpenedView): string {
    return serverAccountScopedResourceKey(lifetime.scope, JSON.stringify([view.browserSessionId, view.viewId]));
}

export function takePageEditorRequest(lifetime: ServerAccountScopeLifetime, view: BrowserWorkspaceOpenedView): OpenedPageEditorRequest | null {
    if (!lifetime.isCurrent()) return null;
    const pending = pendingRequests.get(addressedView(lifetime, view));
    pending?.dispose();
    return pending?.request ?? null;
}

export function subscribePageEditorRequest(lifetime: ServerAccountScopeLifetime, view: BrowserWorkspaceOpenedView, listener: () => void) {
    const key = addressedView(lifetime, view);
    const listeners = requestListeners.get(key) ?? new Set();
    requestListeners.set(key, listeners);
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) requestListeners.delete(key);
    };
}

/** A page of its own beside a visited one, and the same one again for the same page. It goes to the computer, so it names no people. */
function pageEditorTargetId({ projectSourceId, environmentId, address, key, from, look, flag }: OpenPageEditorRequest): string {
    return `page-editor:${JSON.stringify([projectSourceId, environmentId, address, key ?? null,
        from ? [from.key, from.versionId] : null, look ? [look.versionId, look.us] : null, ...(flag ? ['flag'] : [])])}`;
}

export async function openPageEditor(request: OpenPageEditorRequest, opener: OpenPageEditorWorkspace,
    { signal, reopened, currentAddress }: Readonly<{ signal?: AbortSignal; reopened?: true; currentAddress?: string }> = {}): Promise<PageEditorOperationResult> {
    const first = resolveExternalUrlTargetFromInput(request.address);
    const target = currentAddress ? resolveExternalUrlTargetFromInput(currentAddress) : first;
    const { lifetime } = opener;
    if (first?.kind !== 'externalUrl' || target?.kind !== 'externalUrl' || !lifetime.isCurrent()) return unavailable;
    const opened: { view?: BrowserWorkspaceOpenedView } = {};
    const page = { ...target, targetId: request.event ? first.targetId : pageEditorTargetId(request) };
    const response = await opener.open(page, {
        engineOverride: 'managed',
        ...(signal ? { signal } : {}),
        ...(!request.event ? { liveRequestRules: emptyPageEditorRequestRules(new URL(target.url).origin) } : {}),
        onOpened: view => { opened.view = view; },
    });
    if (!lifetime.isCurrent() || signal?.aborted) return unavailable;
    if (!response.ok) return { kind: 'refused', failure: response };
    const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(response.result);
    if (approval.success) return { kind: 'approvalNeeded', approvalId: approval.data.artifactId };
    const receipt = BrowserWorkspaceOpenResultV1Schema.safeParse(response.result);
    if (!opened.view || !receipt.success || receipt.data.status !== 'dispatched' || receipt.data.outcome !== 'workspaceTab') return unavailable;
    const key = addressedView(lifetime, opened.view);
    pendingRequests.get(key)?.dispose();
    const retirement = lifetime.onRetire(() => pendingRequests.delete(key));
    const { reload, setLiveRequestRules, capturePagePicture } = opened.view;
    const addressed = reload && setLiveRequestRules
        ? { ...request, reopened, deliveryControl: {
            reload, setLiveRequestRules, capturePagePicture,
            reopenPage: (currentAddress?: string) => openPageEditor(request, opener, { reopened: true, currentAddress }),
        } } : request;
    pendingRequests.set(key, { request: addressed, dispose: () => { retirement.dispose(); pendingRequests.delete(key); } });
    requestListeners.get(key)?.forEach(listener => listener());
    return { kind: 'ok' };
}

/** The route parameter that names the page a Project opens as soon as its Browser is there. */
const PAGE_EDITOR_OPENING_PARAM = 'openPage';
export function readPageEditorOpening(params: Readonly<Record<string, string | string[] | undefined>>): string | null {
    const token = params[PAGE_EDITOR_OPENING_PARAM];
    return typeof token === 'string' ? token : null;
}
const projectRequests = new Map<string, Readonly<{ lifetime: ServerAccountScopeLifetime; request: OpenPageEditorRequest; dispose(): void }>>();

/** Only a Project or a Session has a Browser, so from anywhere else the page opens in the person's checkout of its Project. */
function openPageEditorInProject(request: OpenPageEditorRequest, reader: ServerAccountScopeLifetime, open: (href: string) => void): PageEditorOperationResult {
    // The page that asks is left on the way; its Account stays.
    const lifetime = readServerAccountScopeOwnerLifetime(reader);
    if (!lifetime.isCurrent()) return unavailable;
    const { serverId } = lifetime.scope;
    const state = storage.getState();
    const selected = readReachableSourceCheckout(state, request.projectSourceId, serverId, 'machine');
    if (!selected) {
        // Rows that are still read, or could not be, don't say that there is no checkout.
        if (!isProjectAccountRowsCensusComplete(readCurrentProjectAccountRows(state))) return unavailable;
        void Modal.confirm(t('pageChanges.noFolder'), t('pageChanges.noFolderBody'), { confirmText: t('pageChanges.toProject') }).then(confirmed => {
            if (confirmed && lifetime.isCurrent()) open(projectSourceRoute(request.projectSourceId, serverId));
        });
        return { kind: 'ok' };
    }
    const { ref: checkout, online } = selected;
    if (online === false && checkout.machineId) {
        const machine = resolveServerScopedMachine(state, serverId, checkout.machineId);
        if (!machine) return unavailable;
        const computer = getMachineDisplayName(machine, resolveMachinesForActiveServerFromState(state, { serverId }));
        void Modal.alert(t('pageChanges.computerOffline', { computer }), t('pageChanges.computerOfflineBody'));
        return { kind: 'ok' };
    }
    const token = randomUUID();
    const retirement = lifetime.onRetire(() => projectRequests.delete(token));
    projectRequests.set(token, { lifetime, request, dispose: () => { retirement.dispose(); projectRequests.delete(token); } });
    open(buildProjectRouteHref({ workspaceRefId: checkout.id, serverId: checkout.serverId, activeRootPath: checkout.rootPath,
        defaultRootPath: checkout.rootPath, routeParams: { [PAGE_EDITOR_OPENING_PARAM]: token } }));
    return { kind: 'ok' };
}

/** A Project whose own page was hidden behind an earlier one has no Browser until it shows again. */
export function useShowProjectForAddressedPage(scopeId: string, token: string | null): void {
    const dispatch = useOptionalAppPaneContext(value => value.dispatch);
    const hidden = useOptionalAppPaneContext(value => token !== null && projectRequests.has(token)
        && value.state.scopes[scopeId]?.mainHidden === true) === true;
    useEffect(() => {
        if (hidden) dispatch?.({ type: 'setMainHidden', scopeId, hidden: false });
    }, [dispatch, hidden, scopeId]);
}

/** Opens the page this Project was opened for. Leaving the Project before that ends it. */
export function useOpenAddressedPage({ scopeId, lifetime, token, onSettled }: Readonly<{
    scopeId: string;
    lifetime: ServerAccountScopeLifetime | null;
    token: string | null;
    onSettled: (result: PageEditorOperationResult) => void;
}>): void {
    const settle = useEventCallback(onSettled);
    const opening = useRef<AbortController | null>(null);
    useEffect(() => {
        const addressed = token ? projectRequests.get(token) : undefined;
        if (!lifetime || !addressed) return;
        addressed.dispose();
        if (!addressed.lifetime.isCurrent()) return;
        opening.current?.abort();
        const left = opening.current = new AbortController();
        void openPageEditor(addressed.request, { lifetime: addressed.lifetime, open: (target, options) => requestWorkspaceBrowserOpen({
            scopeId, accountLifetime: addressed.lifetime, target, region: 'main', ...options,
        }) }, { signal: left.signal }).then(result => { if (!left.signal.aborted) settle(result); });
    }, [lifetime, scopeId, settle, token]);
    useEffect(() => () => opening.current?.abort(), []);
}

export function useOpenPageEditor(lifetime: ServerAccountScopeLifetime | null): OpenPageEditor {
    const getPaneState = useOptionalAppPaneContext(value => value.getReadState);
    const region = usePaneRegion();
    const router = useRouter();
    return useCallback(async (request: OpenPageEditorRequest) => {
        if (!lifetime) return unavailable;
        const scopeId = getPaneState?.().activeScopeId;
        if (!scopeId || !readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(lifetime.scope, scopeId)) {
            return openPageEditorInProject(request, lifetime, href => router.push(href as never));
        }
        return openPageEditor(request, { lifetime, open: (target, options) => requestWorkspaceBrowserOpen({
            scopeId, accountLifetime: lifetime, target, region: region === 'main' || region === 'side' ? region : null,
            ...options,
        }) });
    }, [getPaneState, lifetime, region, router]);
}
