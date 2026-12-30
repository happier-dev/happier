import type { BrowserRequestRulesV1 } from '@happier-dev/protocol/browser/requestRules/v1';
import type {
    BrowserRuntimeAutomationAdapter,
    BrowserRuntimeDiagnosticsAdapter,
    BrowserRuntimeControlAdapter,
    BrowserRuntimeWorkspaceOpeningAdapter,
} from './runtimeActionExecutor';
import { admittedClientAgentSession, areServerAccountScopesEqual, serverAccountScopedResourceKey, type AdmittedClientAgentSession, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { isManagedBrowserView } from '../control/commands';
import type { BrowserControlViewState } from '../control/state';

type BrowserRuntimeControlRegistrationToken = Readonly<{
    id: symbol;
}>;

type BrowserRuntimeControlRegistration = Readonly<{
    token: BrowserRuntimeControlRegistrationToken;
    control: BrowserRuntimeControlAdapter;
    automation?: BrowserRuntimeAutomationAdapter;
    diagnostics?: BrowserRuntimeDiagnosticsAdapter;
    managedAutomationMachineId?: string;
}>;

export type BrowserRuntimeControlAdapterRegistration = Readonly<{
    browserSessionId: string;
    control: BrowserRuntimeControlAdapter;
    automation?: BrowserRuntimeAutomationAdapter | null | undefined;
    diagnostics?: BrowserRuntimeDiagnosticsAdapter | null | undefined;
    managedAutomationMachineId?: string;
}>;

const registrationsBySessionId = new Map<string, BrowserRuntimeControlRegistration[]>();
const viewListeners = new Set<() => void>();
// Workspace presentation is registered here with the other Browser runtime owners. It does not
// register a view or create control state; Account qualification prevents same-id Home collisions.
const workspaceOpeners = new Map<string, BrowserRuntimeWorkspaceOpeningAdapter[]>();

export function registerBrowserRuntimeWorkspaceOpeningAdapter(owner: BrowserRuntimeWorkspaceOpeningAdapter): () => void {
    const lifetime = owner.accountLifetime;
    if (!lifetime?.isCurrent()) return () => {};
    const keys = [...new Set([owner.scopeId, ...(owner.sessionAddress ? [owner.sessionAddress.sessionId] : [])])]
        .map(scopeId => serverAccountScopedResourceKey(lifetime.scope, scopeId));
    for (const key of keys) workspaceOpeners.set(key, [...(workspaceOpeners.get(key) ?? []), owner]);
    const dispose = () => {
        for (const key of keys) {
            const remaining = (workspaceOpeners.get(key) ?? []).filter(candidate => candidate !== owner);
            if (remaining.length) workspaceOpeners.set(key, remaining);
            else workspaceOpeners.delete(key);
        }
    };
    const retirement = lifetime.onRetire(dispose);
    return () => { retirement.dispose(); dispose(); };
}

/** The pane column a UI open came from; Details is kept off it (drawer over a side list). */
export type BrowserWorkspaceOpenerRegion = 'main' | 'side';
export type BrowserWorkspaceOpenedView = Readonly<{
    browserSessionId: string;
    viewId: string;
    setLiveRequestRules?: (rules: BrowserRequestRulesV1) => Promise<unknown>;
    reload?: () => Promise<unknown>;
    capturePagePicture?: (url: string, signal: AbortSignal) => Promise<string | null>;
}>;

// The scope's current opener keeps deciding every open (platform, policy, tab). A UI caller in
// another pane column only lends the region it opened from, for the duration of its own command.
// Agents and external callers lend nothing, so their opens keep the owner's own region.
type WorkspaceOpenPresentation = Readonly<{
    region?: BrowserWorkspaceOpenerRegion | null;
    liveRequestRules?: BrowserRequestRulesV1;
    onOpened?: (view: BrowserWorkspaceOpenedView) => void;
}>;
const claimedWorkspaceOpenPresentation = new Map<string, WorkspaceOpenPresentation>();

function workspaceOpenCommandKey(scope: ServerAccountScope, scopeId: string, commandId: string): string {
    return JSON.stringify([serverAccountScopedResourceKey(scope, scopeId), commandId]);
}

/** Carries local presentation facts for the duration of one admitted open command. */
export function claimBrowserRuntimeWorkspaceOpenPresentation(
    input: WorkspaceOpenPresentation & Readonly<{ scope: ServerAccountScope; scopeId: string; commandId: string }>,
): () => void {
    const key = workspaceOpenCommandKey(input.scope, input.scopeId, input.commandId);
    claimedWorkspaceOpenPresentation.set(key, { region: input.region, onOpened: input.onOpened, liveRequestRules: input.liveRequestRules });
    return () => { claimedWorkspaceOpenPresentation.delete(key); };
}

export function readClaimedBrowserRuntimeWorkspaceOpenPresentation(
    scope: ServerAccountScope,
    scopeId: string,
    commandId: string,
): WorkspaceOpenPresentation | null {
    return claimedWorkspaceOpenPresentation.get(workspaceOpenCommandKey(scope, scopeId, commandId)) ?? null;
}

export function readRegisteredBrowserRuntimeWorkspaceOpeningAdapter(
    scope: ServerAccountScope,
    scopeId: string,
    context?: ActionExecutorContext & AdmittedClientAgentSession,
): BrowserRuntimeWorkspaceOpeningAdapter | null {
    const owners = workspaceOpeners.get(serverAccountScopedResourceKey(scope, scopeId)) ?? [];
    for (let index = owners.length - 1; index >= 0; index--) {
        if (owners[index].scopeId === scopeId && owners[index].accountLifetime?.isCurrent()) return owners[index];
    }
    // Allow the Agent's own Session address from either the replay origin
    // or the admitted Machine continuation when no App approval was needed.
    const origin = context?.approvedActionReplay?.origin;
    const direct = context?.[admittedClientAgentSession];
    const agentSessionId = origin
        ? origin.surface === 'agent' && origin.accountId === scope.accountId && origin.caller?.kind === 'session'
            ? origin.caller.sessionId : undefined
        : areServerAccountScopesEqual(direct, scope) ? direct?.sessionId : undefined;
    if (agentSessionId !== scopeId) return null;
    for (let index = owners.length - 1; index >= 0; index--) {
        const owner = owners[index];
        if (owner.accountLifetime?.isCurrent() && owner.sessionAddress?.sessionId === scopeId
            && owner.sessionAddress.isAvailable()) return owner;
    }
    return null;
}

function normalizeBrowserSessionId(browserSessionId: string): string {
    return browserSessionId.trim();
}

/** Hears when a mounted Browser shows another page, or comes or goes; what it shows is read from its adapter. */
export function subscribeRegisteredBrowserViews(listener: () => void): () => void {
    viewListeners.add(listener);
    return () => { viewListeners.delete(listener); };
}

/** The mounted Browser says that its views changed. */
export function publishRegisteredBrowserViews(): void {
    for (const listener of [...viewListeners]) listener();
}

export function registerBrowserRuntimeControlAdapter(
    input: BrowserRuntimeControlAdapterRegistration,
): () => void {
    const browserSessionId = normalizeBrowserSessionId(input.browserSessionId);
    if (!browserSessionId) {
        return () => {};
    }

    const token = { id: Symbol(browserSessionId) };
    const registrations = registrationsBySessionId.get(browserSessionId) ?? [];
    registrations.push({
        token,
        control: input.control,
        ...(input.automation ? { automation: input.automation } : {}),
        ...(input.diagnostics ? { diagnostics: input.diagnostics } : {}),
        managedAutomationMachineId: input.managedAutomationMachineId,
    });
    registrationsBySessionId.set(browserSessionId, registrations);
    publishRegisteredBrowserViews();

    return () => {
        const current = registrationsBySessionId.get(browserSessionId);
        if (!current) return;
        const remaining = current.filter(registration => registration.token !== token);
        if (remaining.length) registrationsBySessionId.set(browserSessionId, remaining);
        else registrationsBySessionId.delete(browserSessionId);
        publishRegisteredBrowserViews();
    };
}

/** Enumerate the current mounted views on picker intent. Retained copies use the same registry order as dispatch. */
export function listRegisteredManagedBrowserViews(scope: ServerAccountScope) {
    function pickerRow(key: string, view: BrowserControlViewState) {
        return { key, browserSessionId: view.browserSessionId, viewId: view.viewId,
            navigationGeneration: view.navigationGeneration, platform: view.platform, title: view.title, url: view.currentUrl };
    }
    const views = new Map<string, {
        machineId: string;
        row: ReturnType<typeof pickerRow>;
        read(): ReturnType<typeof pickerRow> | null;
    }>();
    function readView(browserSessionId: string, viewId: string, machineId: string, key: string) {
        const owner = readRegistration(browserSessionId, viewId, scope);
        const view = owner?.control.readState()?.viewsById[viewId];
        if (owner?.managedAutomationMachineId !== machineId || !view || !isManagedBrowserView(view)) return null;
        return pickerRow(key, view);
    }
    for (const [browserSessionId, registrations] of registrationsBySessionId) {
        for (const registration of registrations) {
            const machineId = registration.managedAutomationMachineId;
            const lifetime = registration.control.accountLifetime;
            if (!machineId || !lifetime?.isCurrent() || !areServerAccountScopesEqual(scope, lifetime.scope)) continue;
            const state = registration.control.readState();
            if (!state) continue;
            for (const view of Object.values(state.viewsById)) {
                if (view.browserSessionId !== browserSessionId || !isManagedBrowserView(view)) continue;
                const { viewId } = view;
                const key = JSON.stringify([browserSessionId, viewId]);
                views.set(key, { machineId, row: pickerRow(key, view), read: () => readView(browserSessionId, viewId, machineId, key) });
            }
        }
    }
    return Array.from(views.values());
}

function readRegistration(browserSessionId: string, viewId?: string, scope?: ServerAccountScope,
    capability?: 'saveDownload'): BrowserRuntimeControlRegistration | null {
    const sessionId = normalizeBrowserSessionId(browserSessionId);
    const registrations = registrationsBySessionId.get(sessionId) ?? [];
    // A Session can have several mounted tabs. Resolve an existing view at its actual host;
    // registration order only selects the host for a new view, or a relocated copy of one view.
    for (let index = registrations.length - 1; index >= 0; index--) {
        const registration = registrations[index];
        if (scope && (!registration.control.accountLifetime?.isCurrent()
            || !areServerAccountScopesEqual(scope, registration.control.accountLifetime.scope))) continue;
        if (capability && !registration.control[capability]) continue;
        if (!viewId || registration.control.readState()?.viewsById[viewId]?.browserSessionId === sessionId) return registration;
    }
    return null;
}

export function readRegisteredBrowserRuntimeControlAdapter(
    browserSessionId: string,
    viewId?: string,
    scope?: ServerAccountScope,
): BrowserRuntimeControlAdapter | null {
    return readRegistration(browserSessionId, viewId, scope)?.control ?? null;
}

/** A retained copy without an admitted stream cannot shadow the view's live byte owner. */
export function readRegisteredBrowserRuntimeDownloadSaver(
    browserSessionId: string,
    viewId: string,
    scope: ServerAccountScope,
): BrowserRuntimeControlAdapter['saveDownload'] | null {
    return readRegistration(browserSessionId, viewId, scope, 'saveDownload')?.control.saveDownload ?? null;
}

export function readRegisteredBrowserRuntimeAutomationAdapter(
    browserSessionId: string,
    viewId?: string,
    scope?: ServerAccountScope,
): BrowserRuntimeAutomationAdapter | null {
    return readRegistration(browserSessionId, viewId, scope)?.automation ?? null;
}

export function readRegisteredBrowserRuntimeDiagnosticsAdapter(browserSessionId: string, viewId: string,
    scope: ServerAccountScope | null | undefined): BrowserRuntimeDiagnosticsAdapter | null {
    return scope ? readRegistration(browserSessionId, viewId, scope)?.diagnostics ?? null : null;
}

export function clearBrowserRuntimeControlRegistryForTests(): void {
    registrationsBySessionId.clear();
    workspaceOpeners.clear();
    claimedWorkspaceOpenPresentation.clear();
}
