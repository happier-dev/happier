import { ActionApprovalRequestCreatedResultSchema, type ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { BrowserWorkspaceOpenResultV1Schema } from '@happier-dev/protocol/browser/control/v1';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import type { BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import { useCallback } from 'react';

import { useOptionalAppPaneContext } from '@/components/appShell/panes/AppPaneContext';
import { usePaneRegion } from '@/components/appShell/panes/paneRegionContext';
import { requestWorkspaceBrowserOpen } from '@/components/browser/surfaces/openBrowserTargetInWorkspace';
import type { BrowserWorkspaceOpenedView } from '@/sync/domains/browser/actions/runtimeControlRegistry';
import { emptyPageEditorRequestRules } from '@/sync/domains/browser/pageEdits/previewDelivery';
import { randomUUID } from '@/platform/randomUUID';
import type { PageEditorOperationResult } from '@/sync/domains/browser/pageEdits/types';
import { resolveExternalUrlTargetFromInput } from '@/sync/domains/browser/shell/address';
import { serverAccountScopedResourceKey, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

export type OpenPageEditorRequest = Readonly<{
    projectSourceId: string;
    environmentId: string;
    address: string;
    key?: string;
    from?: Readonly<{ key: string; versionId: string }>;
    event?: Readonly<{ name?: string; key?: string }>;
    /** Only shows the saved change as different people get it: who gets this version, and how many of a hundred. */
    look?: Readonly<{ versionId: string; us: boolean; names: readonly string[]; share: number }>;
}>;

type PageEditorDeliveryControl = Pick<BrowserWorkspaceOpenedView, 'setLiveRequestRules' | 'reload' | 'capturePagePicture'>;

export type OpenedPageEditorRequest = OpenPageEditorRequest & { deliveryControl?: PageEditorDeliveryControl };

export type OpenPageEditor = (request: OpenPageEditorRequest) => Promise<PageEditorOperationResult>;

type OpenPageEditorWorkspace = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    open: (target: BrowserViewTargetV1, options: Readonly<{
        engineOverride: 'managed';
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

export async function openPageEditor(request: OpenPageEditorRequest, opener: OpenPageEditorWorkspace): Promise<PageEditorOperationResult> {
    const target = resolveExternalUrlTargetFromInput(request.address);
    const { lifetime } = opener;
    if (target?.kind !== 'externalUrl' || !lifetime.isCurrent()) return unavailable;
    const opened: { view?: BrowserWorkspaceOpenedView } = {};
    const page = request.event ? target : { ...target, targetId: randomUUID() };
    const response = await opener.open(page, {
        engineOverride: 'managed',
        ...(!request.event ? { liveRequestRules: emptyPageEditorRequestRules(new URL(target.url).origin) } : {}),
        onOpened: view => { opened.view = view; },
    });
    if (!lifetime.isCurrent()) return unavailable;
    if (!response.ok) return { kind: 'refused', failure: response };
    const approval = ActionApprovalRequestCreatedResultSchema.safeParse(response.result);
    if (approval.success) return { kind: 'approvalNeeded', approvalId: approval.data.artifactId };
    const receipt = BrowserWorkspaceOpenResultV1Schema.safeParse(response.result);
    if (!opened.view || !receipt.success || receipt.data.status !== 'dispatched' || receipt.data.outcome !== 'workspaceTab') return unavailable;
    const key = addressedView(lifetime, opened.view);
    pendingRequests.get(key)?.dispose();
    const retirement = lifetime.onRetire(() => pendingRequests.delete(key));
    const { reload, setLiveRequestRules, capturePagePicture } = opened.view;
    const addressed = reload && setLiveRequestRules
        ? { ...request, deliveryControl: { reload, setLiveRequestRules, capturePagePicture } } : request;
    pendingRequests.set(key, { request: addressed, dispose: () => { retirement.dispose(); pendingRequests.delete(key); } });
    requestListeners.get(key)?.forEach(listener => listener());
    return { kind: 'ok' };
}

export function useOpenPageEditor(lifetime: ServerAccountScopeLifetime | null): OpenPageEditor {
    const getPaneState = useOptionalAppPaneContext(value => value.getReadState);
    const region = usePaneRegion();
    return useCallback(async (request: OpenPageEditorRequest) => {
        const scopeId = getPaneState?.().activeScopeId;
        if (!lifetime || !scopeId) return unavailable;
        return openPageEditor(request, { lifetime, open: (target, options) => requestWorkspaceBrowserOpen({
            scopeId, accountLifetime: lifetime, target, region: region === 'main' || region === 'side' ? region : null,
            ...options,
        }) });
    }, [getPaneState, lifetime, region]);
}
