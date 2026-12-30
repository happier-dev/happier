import type { ConnectedServiceBindingsV2 } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { buildProviderAccountUsageMaterialChangesV1 } from '@happier-dev/protocol/changes/providerAccountUsage';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { USAGE_COACH_DISMISS_ACTION_ID } from '@happier-dev/protocol/usage/usageActionIdsV1';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import type { UsageWidgetBodyModel } from './useUsageWidgetResource';
import { ConnectedPresentationRecordV1Schema, ConnectedPresentationRowMutationV1Schema } from '@happier-dev/protocol/connect/connectedAccountPresentationRowsV1';
import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { buildUsageSourceDismissalsKvKey } from '@happier-dev/protocol/usage/usageSources';
import { dispatchKvFeedChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { USAGE_COACH_SUPPRESSIONS_KV_KEY } from '@happier-dev/protocol/usage/coach/coachActions';
import { decodeAccountStoredJsonContent, encodeAccountStoredJsonContent } from '@/sync/encryption/accountStoredJsonContent';
import { CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD, ConnectedServicePoolSelectionGetRequestV1Schema, ConnectedServicePoolSelectionGetResponseV1Schema } from '@happier-dev/protocol/connect/connectedServicePoolSelection';
import type { ServerScopedMachineRpcParams } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedRpcTypes';
import { publishHomeAccountChangeWake } from '@/sync/runtime/orchestration/homeAccountChange';

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
installDisconnectedServerSocketBoundary();
vi.mock('@/sync/ops/actions/frontDoorRuntimeActionExecutor', async (importOriginal) => {
    const original = await importOriginal<typeof import('@/sync/ops/actions/frontDoorRuntimeActionExecutor')>();
    const { createFrontDoorActionExecuteForVitest } = await import('@/dev/testkit/harness/frontDoorActionExecutorBoundary');
    return { ...original, createFrontDoorActionExecute: createFrontDoorActionExecuteForVitest(original) };
});

const { renderMountedCurrentUiContext } = await import('@/dev/testkit/harness/mountedCurrentUiContext');
const { useOptionalCurrentUiContextReader } = await import('@/components/appShell/currentUiContext/CurrentUiContextProvider');
const { useCurrentUiContextLocalCommands } = await import('@/components/appShell/currentUiContext/CurrentUiContextCommands');
const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
const { ACTION_ID_FAMILIES_V1 } = await import('@happier-dev/protocol/actions/actionIds');
const { renderHook } = await import('@/dev/testkit/hooks/renderHook');
const { useMountedActionExecution } = await import('@/components/approvals/useMountedActionExecution');
const { loadSyncSingletonForTests } = await import('@/dev/testkit/harness/syncSingletonLoader');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
const { UsageCapacityAlertsSettingsGroup } = await import('../session/UsageCapacityAlertsSettingsGroup');
const { ProviderUsageGaugeSettingsGroup } = await import('../connectedServices/ProviderUsageGaugeSettingsGroup');
const { UsageNightShiftWidget } = await import('./widgets/UsageNightShiftWidget');
const { formatUsageClockHour } = await import('./widgets/usageHowYouWorkPresentation');
const { UsageCoachWidget } = await import('./widgets/UsageCoachWidget');
const { UsageModelPricesEditor, UsageModelPricesLine } = await import('./widgets/UsageModelPrices');
const { UsageSubscriptionPriceEditor } = await import('./widgets/plans/UsagePlanActions');
const { FieldTextInput } = await import('@/components/ui/forms/FieldTextInput');
const { SessionModelRoutingHint } = await import('@/components/sessions/modelPicker/SessionModelRoutingHint');
const { MeterBar } = await import('@/components/ui/lists/MeterBar');
const { createResolvedAgentCatalogEntryFixture } = await import('@/dev/testkit/fixtures/agentCatalogFixtures');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { TokenStorage } = await import('@/auth/storage/tokenStorage');
const { restoreConnectionToActiveServer, disconnectActiveServerConnection } = await import('@/sync/runtime/orchestration/connectionManager');
const { getActiveServerAccountScope, captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { UsageSourcesMachines } = await import('./widgets/UsageSourcesWidget');
const { DropdownMenu } = await import('@/components/ui/forms/dropdown/DropdownMenu');
const { normalizeUsageQuery, getUsageQueryKey } = await import('@happier-dev/protocol/inputs/usageQuery');
const [{ ApprovalRequestV2Schema}, { AccountProfileSchema}] = await Promise.all([import('@happier-dev/protocol/approvals/approvalRequestV1'), import('@happier-dev/protocol/account/profile')]);
const { z } = await import('zod/mini');
const machineRpc = await import('@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc');
const { t } = await import('@/text');

// Use the canonical testkit's real AppShell modal host; Ask on UI is answered in place.
const renderScreen = (children: React.ReactNode) => renderMountedCurrentUiContext(children, { withModalProvider: true });
function confirmationControl(screen: Awaited<ReturnType<typeof renderScreen>>, decision: 'approve' | 'reject') {
    const reviewed = `actions.confirmation-review.decision-${decision}`;
    const alert = decision === 'approve' ? 'web-modal-confirm' : 'web-modal-cancel';
    return screen.findByTestId(reviewed) ?? screen.findByTestId(alert);
}
async function confirm(screen: Awaited<ReturnType<typeof renderScreen>>, decision: 'approve' | 'reject' = 'approve') {
    const control = await waitForHomeGovernance(() => {
        const button = confirmationControl(screen, decision);
        expect(button).toBeTruthy();
        return button!;
    });
    expect(harness.artifacts(serverId).list()).toEqual([]);
    await screen.pressByTestIdAsync(control.props.testID);
}

const settingsInput = z.object({ content: z.object({ t: z.literal('plain'), v: z.record(z.string(), z.unknown()) }), expectedVersion: z.number() });
let serverId: string;
let raw: Record<string, unknown>;
let version: number;
let mountedReader: ReturnType<typeof useOptionalCurrentUiContextReader> = null;
function ForegroundPickerControl() {
    useCurrentUiContextLocalCommands([{ key: 'dismiss', title: 'Dismiss picker', invoke: () => {} }], { foregroundOverlay: true });
    return null;
}

function CaptureCommands() {
    mountedReader = useOptionalCurrentUiContextReader();
    return null;
}

beforeEach(async () => {
    standardCleanup();
    await harness.reset();
    await loadSyncSingletonForTests();
    serverId = await harness.addHome({ name: 'Usage settings', serverUrl: 'https://usage-settings.test', accountId: 'usage-account', currentAccount: true });
    primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features: createRootLayoutFeaturesResponse() } });
    raw = {};
    version = 1;
    storage.setState({ settings: settingsParse(raw), settingsScope: { serverId, accountId: 'usage-account' }, profileScope: { serverId, accountId: 'usage-account' }, settingsVersion: version });
    harness.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { content: { t: 'plain', v: raw }, version } }) });
    // Persisted settings and its CAS are the genuine HTTP boundary. All declaration, Action and
    // approval logic above it stays real, including the store projection after acknowledgement.
    harness.answer(serverId, 'POST /v2/account/settings', { select: input => {
        const parsed = settingsInput.parse(input);
        expect(parsed.expectedVersion).toBe(version);
        raw = parsed.content.v;
        return { body: { success: true, version: ++version } };
    } });
    harness.answer(serverId, '/v1/auth/ping', { body: {} });
    harness.answer(serverId, '/v2/sessions', { body: { sessions: [], nextCursor: null, hasNext: false } });
    harness.answer(serverId, '/v2/sessions/active', { body: { sessions: [], nextCursor: null, hasNext: false } });
    for (const path of ['/v1/machines', '/v2/session-organization']) harness.answer(serverId, path, {
        select: async (_input, request) => {
            const response = createEmptyAccountBootstrapHttpResponse(new URL(request.url).pathname, request.init);
            if (!response) throw new Error('Missing empty Account bootstrap fixture');
            return { body: await response.json() };
        },
    });
    const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
    if (!credentials) throw new Error('The synthetic Home credential is missing');
    await restoreConnectionToActiveServer(credentials);
    const { sync } = await import('@/sync/sync');
    const settingsQueue = Reflect.get(sync, 'settingsSync') as import('@/utils/sessions/sync').InvalidateSync;
    await settingsQueue.awaitQueue();
    storage.setState({ settings: settingsParse(raw), settingsScope: { serverId, accountId: 'usage-account' }, profileScope: { serverId, accountId: 'usage-account' }, settingsVersion: version });
    expect(getActiveServerAccountScope()).toEqual({ serverId, accountId: 'usage-account' });
    // Seed policy only after restoration: before this point the harness correctly
    // seeds the saved Home, not the not-yet-applied Account's live settings.
    await harness.requireUiApproval(serverId, 'settings.set');
    raw = { ...storage.getState().settings };
    await settingsQueue.awaitQueue();
    expect(storage.getState().settings.actionsSettingsV1.actions['settings.set']).toMatchObject({ approvalRequiredSurfaces: ['ui'] });
    harness.answer(serverId, 'GET /v2/account/settings', { select: () => ({ body: { content: { t: 'plain', v: raw }, version } }) });
});
afterEach(async () => { standardCleanup(); await disconnectActiveServerConnection(); });

function approvalFor(anchor: string) {
    return harness.artifacts(serverId).list().find(artifact => {
        const request = ApprovalRequestV2Schema.safeParse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null'));
        return request.success && request.data.actionId === 'settings.set'
            && request.data.actionArgs && typeof request.data.actionArgs === 'object'
            && 'anchor' in request.data.actionArgs && request.data.actionArgs.anchor === anchor;
    });
}

async function renderNight() {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 }, metric: 'tokens', granularity: 'day' });
    const slice = { key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, pending: false, sources: [] };
    const identity = { query, authority: { serverId, accountId: 'usage-account' } };
    const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice, pending: false, error: null, freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} };
    const screen = await renderScreen(<><CaptureCommands /><UsageNightShiftWidget id="usage_night_shift" testID="night" serverId={serverId} query={query} slice={slice} model={model} /></>);
    await screen.pressByTestIdAsync('night.hours-header');
    return screen;
}

function priceSlice() {
    const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 } });
    const tokens = { input: 10, output: 5, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 15 };
    const contribution = { id: 'c1', observedAtMs: 150, sessionId: null, turnId: null, agentId: null, modelId: 'qa-private-model',
        machineId: null, projectKey: null, workspaceId: null, source: null, tokens, cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } };
    return { query, slice: { key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, pending: false,
        sources: [{ source: 'accounting' as const, status: 'available' as const }],
        accounting: { v: 1 as const, totals: { eventCount: 1, tokens, cost: contribution.cost }, contributions: [contribution] } } };
}

function routingPoolBindings(
    service: Parameters<typeof buildQualifiedPluginContributionKey>[0],
    groupId: string,
): ConnectedServiceBindingsV2 {
    return { v: 2, bindingsByServiceId: {
        [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'group', groupId },
    } };
}

describe('Usage settings UI Action admission', () => {
    it('shows and edits Coach, model prices and night hours for the viewed Home', async () => {
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { UsageWidgetPageAuthorityContext } = await import('./widgets/usageWidgetPageContext');
        const { readSettingWithPreview } = await import('@/sync/store/settingsPreview');
        const { Modal } = await import('@/modal');
        const other = await harness.addHome({ name: 'Other Usage Home', serverUrl: 'https://other-usage.test', accountId: 'other-usage-account' });
        const resolved = await resolveServerCredentialAccountScope(other);
        if (resolved.kind !== 'bound') throw new Error('Second Home did not bind');
        const authority = captureServerCredentialAccountScopeLifetime(resolved);
        const price = (rate: number) => ({ kind: 'rates' as const, inputUsdPerMillion: rate, outputUsdPerMillion: rate });
        const foreground = {
            usageCoachPreferencesV1: { v: 1 as const, disabledChecks: [], modelSuggestion: 'suggest_with_estimates' as const },
            usageModelPriceOverridesV1: { 'qa-private-model': price(3) },
            usageNightHoursV1: { startHour: 21, endHour: 5 },
        };
        const background = {
            usageCoachPreferencesV1: { v: 1 as const, disabledChecks: [], modelSuggestion: 'complete_only' as const },
            usageModelPriceOverridesV1: { 'qa-private-model': price(9) },
            usageNightHoursV1: { startHour: 23, endHour: 7 },
        };
        Object.assign(raw, foreground);
        storage.getState().applySettings(settingsParse(raw), ++version);
        let otherVersion = 2;
        let otherRaw: Record<string, unknown> = {
            ...background, actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        };
        harness.answer(other, 'GET /v2/account/settings', { select: () => ({ body: { content: { t: 'plain', v: otherRaw }, version: otherVersion } }) });
        harness.answer(other, 'POST /v2/account/settings', { select: input => {
            const parsed = settingsInput.parse(input);
            expect(parsed.expectedVersion).toBe(otherVersion);
            expect(readSettingWithPreview('usageCoachPreferencesV1')).toEqual(foreground.usageCoachPreferencesV1);
            expect(readSettingWithPreview('usageModelPriceOverridesV1')).toEqual(foreground.usageModelPriceOverridesV1);
            expect(readSettingWithPreview('usageNightHoursV1')).toEqual(foreground.usageNightHoursV1);
            otherRaw = parsed.content.v;
            return { body: { success: true, version: ++otherVersion } };
        } });
        const { query, slice } = priceSlice();
        const identity = { query, authority: authority.scope };
        const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice, pending: false, error: null,
            freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} };
        const screen = await renderScreen(<UsageWidgetPageAuthorityContext.Provider value={authority}>
            <CaptureCommands />
            <UsageCoachWidget id="usage_coach" testID="coach" serverId={other} {...{ query, slice, model }} />
            <UsageNightShiftWidget id="usage_night_shift" testID="night" serverId={other} {...{ query, slice, model }} />
            <UsageModelPricesLine slice={slice} serverId={other} testID="prices" />
        </UsageWidgetPageAuthorityContext.Provider>);
        const dropdown = (testID: string) => screen.findAllByType(DropdownMenu).find(node => node.props.testID === testID)!;
        await screen.pressByTestIdAsync('coach.configure-header');
        await screen.pressByTestIdAsync('night.hours-header');
        await waitForHomeGovernance(() => {
            expect(dropdown('coach.preferences.model').props.selectedId).toBe('complete_only');
            expect(dropdown('night.startHour').props.selectedId).toBe('23');
            expect(dropdown('night.endHour').props.selectedId).toBe('7');
        });
        expect(harness.requestsFor('/v2/account/settings')
            .filter(request => request.serverId === other && request.method === 'GET')).toHaveLength(1);
        await screen.pressByTestIdAsync('prices.open');
        const row = 'prices.editor.model.qa-private-model';
        await screen.pressByTestIdAsync(`${row}.set`);
        const priceInput = () => screen.findAllByType(FieldTextInput).find(node => node.props.testID === `${row}.input`)!;
        expect.soft(priceInput().props.value).toBe('9');

        await act(async () => { priceInput().props.onChangeText('12'); });
        await screen.pressByTestIdAsync(`${row}.save`);
        await waitForHomeGovernance(() => expect(otherRaw.usageModelPriceOverridesV1).toEqual({
            'qa-private-model': { ...price(9), inputUsdPerMillion: 12 },
        }));
        await act(async () => { Modal.hideAll(); });
        await screen.pressByTestIdAsync('prices.open');
        await screen.pressByTestIdAsync(`${row}.set`);
        expect(priceInput().props.value).toBe('12');
        await act(async () => { Modal.hideAll(); });
        await screen.pressByTestIdAsync('coach.preferences.check.mcp_overhead');
        await waitForHomeGovernance(() => expect(otherRaw.usageCoachPreferencesV1).toEqual({
            ...background.usageCoachPreferencesV1, disabledChecks: ['mcp_overhead'],
        }));
        await act(async () => { dropdown('night.startHour').props.onSelect('22'); });
        await waitForHomeGovernance(() => expect(otherRaw.usageNightHoursV1).toEqual({ startHour: 22, endHour: 7 }));
        await waitForHomeGovernance(() => expect(dropdown('night.startHour').props.selectedId).toBe('22'));

        let refusedHours: unknown;
        harness.answer(other, 'POST /v2/account/settings', { select: input => {
            refusedHours = settingsInput.parse(input).content.v.usageNightHoursV1;
            return { status: 403, body: { error: 'credential_scope_denied' } };
        } });
        const refusedOption = mountedReader!.readCurrentUiContext()!.commands.find(command =>
            command.title.endsWith(`${t('usage.board.howYouWork.nightStart')}: ${formatUsageClockHour(20)}`))!;
        await act(async () => {
            expect(await createDefaultActionExecutor().execute(ACTION_ID_FAMILIES_V1.current_ui_context[1],
                { commandId: refusedOption.id }, { surface: 'ui', authority: 'present_user' })).toMatchObject({ ok: false });
        });
        expect(refusedHours).toEqual({ startHour: 20, endHour: 7 });
        expect(otherRaw.usageNightHoursV1).toEqual({ startHour: 22, endHour: 7 });
        expect(screen.findAllByType(DropdownMenu)
            .filter(control => control.props.testID?.startsWith('night.'))
            .map(control => control.props.selectedId)).toEqual(['22', '7']);
        expect(raw).toMatchObject(foreground);
        expect(storage.getState().settings).toMatchObject(foreground);
        await screen.unmount();
    });

    it.each((['prices', 'coach'] as const).flatMap(editor => (['delayed', 'failed', 'failed after a good read'] as const).map(read => [editor, read] as const)))(
        'keeps the other %s of a Home whose settings read is %s', async (editor, read) => {
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { refreshScopedAccountSettings } = await import('@/sync/ops/account/scopedAccountSettings');
        const { UsageWidgetPageAuthorityContext } = await import('./widgets/usageWidgetPageContext');
        const { UsageCoachSettingsGroup } = await import('./UsageCoachSettingsGroup');
        const other = await harness.addHome({ name: 'Slow Usage Home', serverUrl: 'https://slow-usage.test', accountId: 'slow-usage-account' });
        const resolved = await resolveServerCredentialAccountScope(other);
        if (resolved.kind !== 'bound') throw new Error('Second Home did not bind');
        const authority = captureServerCredentialAccountScopeLifetime(resolved);
        const price = (rate: number) => ({ kind: 'rates' as const, inputUsdPerMillion: rate, outputUsdPerMillion: rate });
        const coach = { v: 1 as const, disabledChecks: ['repeated_file_reads'], modelSuggestion: 'complete_only' as const };
        let otherVersion = 2;
        let otherRaw: Record<string, unknown> = { usageCoachPreferencesV1: coach,
            usageModelPriceOverridesV1: { 'qa-private-model': price(9), 'another-model': price(7) },
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } };
        // Only the page's own read is late or refused; the Home answers every later one, so a write would go through.
        let interrupted = read === 'failed after a good read' ? 0 : 1;
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        harness.answer(other, 'GET /v2/account/settings', { select: () => {
            const interrupt = interrupted > 0;
            if (interrupt) interrupted -= 1;
            if (interrupt && read !== 'delayed') return { status: 503, body: { error: 'unavailable' } };
            return { ...(interrupt ? { respondAfter: held } : {}), body: { content: { t: 'plain', v: otherRaw }, version: otherVersion } };
        } });
        harness.answer(other, 'POST /v2/account/settings', { select: input => {
            otherRaw = settingsInput.parse(input).content.v;
            return { body: { success: true, version: ++otherVersion } };
        } });
        const { slice } = priceSlice();
        const screen = await renderScreen(<UsageWidgetPageAuthorityContext.Provider value={authority}>
            {editor === 'coach' ? <UsageCoachSettingsGroup serverId={other} testID="coach" />
                : <>
                    <UsageModelPricesEditor slice={slice} serverId={other} testID="prices" />
                    <UsageModelPricesEditor slice={{ ...slice, accounting: { ...slice.accounting, contributions: [] } }} serverId={other} testID="no-models" />
                </>}
        </UsageWidgetPageAuthorityContext.Provider>);
        const row = 'prices.model.qa-private-model';
        const input = (field: 'input' | 'output') => screen.findAllByType(FieldTextInput).find(node => node.props.testID === `${row}.${field}`);
        const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 300)); });
        const edit = async () => {
            if (editor === 'coach') {
                if (screen.findByTestId('coach.check.mcp_overhead')) await screen.pressByTestIdAsync('coach.check.mcp_overhead');
                return;
            }
            if (!input('input') && screen.findByTestId(`${row}.set`)) await screen.pressByTestIdAsync(`${row}.set`);
            for (const field of ['input', 'output'] as const) await act(async () => { input(field)?.props.onChangeText('12'); });
            const save = screen.findByTestId(`${row}.save`);
            if (save && !save.props.disabled && !save.props.accessibilityState?.disabled) await screen.pressByTestIdAsync(`${row}.save`);
        };
        const loaded = () => editor === 'coach' ? expect(screen.findByTestId('coach.check.mcp_overhead')).toBeTruthy()
            : expect(screen.findByTestId(`${row}.set`)).toBeTruthy();
        const writes = () => harness.requestsFor('/v2/account/settings').filter(request => request.serverId === other && request.method === 'POST');
        if (read === 'failed after a good read') {
            await waitForHomeGovernance(loaded);
            if (editor === 'prices') {
                await screen.pressByTestIdAsync(`${row}.set`);
                await waitForHomeGovernance(() => expect(input('input')?.props.value).toBe('9'));
            }
            interrupted = 1;
            await act(async () => { refreshScopedAccountSettings(authority); });
        }
        await settle();
        await edit();
        await settle();
        expect(writes()).toEqual([]);
        // Without a recorded model the saved prices are unread too, not absent.
        if (editor === 'prices' && read === 'failed') {
            expect(screen.findByTestId('no-models.settings-retry')).toBeTruthy();
            expect(screen.findByTestId('no-models.empty')).toBeNull();
        }

        if (read === 'delayed') await act(async () => { release(); });
        else {
            // What was typed before the read failed is still there.
            if (editor === 'prices' && read === 'failed after a good read') expect(input('input')?.props.value).toBe('12');
            await screen.pressByTestIdAsync(`${editor}.settings-retry`);
        }
        await waitForHomeGovernance(() => { loaded(); expect(screen.findByTestId(`${editor}.settings-retry`)).toBeNull(); });
        await edit();
        await waitForHomeGovernance(() => expect(otherRaw).toMatchObject({
            usageModelPriceOverridesV1: { 'qa-private-model': price(editor === 'prices' ? 12 : 9), 'another-model': price(7) },
            usageCoachPreferencesV1: { ...coach, disabledChecks: ['repeated_file_reads', ...(editor === 'coach' ? ['mcp_overhead'] : [])] },
        }));
        await screen.unmount();
    });

    it('keeps both prices when a second model is saved while the first is still saving on another Home', async () => {
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { UsageWidgetPageAuthorityContext } = await import('./widgets/usageWidgetPageContext');
        const other = await harness.addHome({ name: 'Busy Usage Home', serverUrl: 'https://busy-usage.test', accountId: 'busy-usage-account' });
        const resolved = await resolveServerCredentialAccountScope(other);
        if (resolved.kind !== 'bound') throw new Error('Second Home did not bind');
        const price = (rate: number) => ({ kind: 'rates' as const, inputUsdPerMillion: rate, outputUsdPerMillion: rate });
        const nightHours = { startHour: 23, endHour: 7 };
        let otherVersion = 2;
        let otherRaw: Record<string, unknown> = { usageNightHoursV1: nightHours,
            usageModelPriceOverridesV1: { 'first-model': price(9), 'second-model': price(7) },
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } } };
        let release = () => {};
        const held = new Promise<void>(resolve => { release = resolve; });
        let writes = 0;
        harness.answer(other, 'GET /v2/account/settings', { select: () => ({ body: { content: { t: 'plain', v: otherRaw }, version: otherVersion } }) });
        harness.answer(other, 'POST /v2/account/settings', { select: input => {
            otherRaw = settingsInput.parse(input).content.v;
            return { ...(++writes === 1 ? { respondAfter: held } : {}), body: { success: true, version: ++otherVersion } };
        } });
        const screen = await renderScreen(<UsageWidgetPageAuthorityContext.Provider value={captureServerCredentialAccountScopeLifetime(resolved)}>
            <UsageModelPricesEditor slice={priceSlice().slice} serverId={other} testID="prices" />
        </UsageWidgetPageAuthorityContext.Provider>);
        const row = (model: string) => `prices.model.${model}`;
        const canSave = (model: string) => {
            const save = screen.findByTestId(`${row(model)}.save`);
            return Boolean(save && !save.props.disabled && !save.props.accessibilityState?.disabled);
        };
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${row('first-model')}.set`)).toBeTruthy());
        for (const model of ['first-model', 'second-model']) {
            await screen.pressByTestIdAsync(`${row(model)}.set`);
            for (const field of ['input', 'output']) await act(async () => {
                screen.findAllByType(FieldTextInput).find(node => node.props.testID === `${row(model)}.${field}`)!.props.onChangeText('12');
            });
        }
        await act(async () => { screen.pressByTestId(`${row('first-model')}.save`); });
        await waitForHomeGovernance(() => expect(writes).toBe(1));
        if (canSave('second-model')) await act(async () => { screen.pressByTestId(`${row('second-model')}.save`); });
        await act(async () => { release(); });
        // What was typed for the second model is still there to save once the first price is stored.
        if (writes === 1) {
            await waitForHomeGovernance(() => expect(canSave('second-model')).toBe(true));
            await act(async () => { screen.pressByTestId(`${row('second-model')}.save`); });
        }
        await waitForHomeGovernance(() => expect(writes).toBe(2));
        expect(otherRaw).toMatchObject({ usageNightHoursV1: nightHours,
            usageModelPriceOverridesV1: { 'first-model': price(12), 'second-model': price(12) } });
        await screen.unmount();
    });

    it('keeps both Coach choices when a second check is pressed during a save on another Home', async () => {
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { UsageWidgetPageAuthorityContext } = await import('./widgets/usageWidgetPageContext');
        const { UsageCoachSettingsGroup } = await import('./UsageCoachSettingsGroup');
        const { createDeferred } = await import('@/dev/testkit/hooks/createDeferred');
        const other = await harness.addHome({ name: 'Busy Coach Home', serverUrl: 'https://busy-coach.test', accountId: 'busy-coach-account' });
        const resolved = await resolveServerCredentialAccountScope(other);
        if (resolved.kind !== 'bound') throw new Error('Second Home did not bind');
        const authority = captureServerCredentialAccountScopeLifetime(resolved);
        const firstCheck = 'repeated_file_reads';
        const secondCheck = 'mcp_overhead';
        const coach = { v: 1, disabledChecks: [], modelSuggestion: 'complete_only' };
        let otherVersion = 2;
        let otherRaw: Record<string, unknown> = {
            usageCoachPreferencesV1: coach,
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { 'settings.set': ['ui'] } },
        };
        const before = storage.getState().settings.usageCoachPreferencesV1;
        const held = createDeferred<void>();
        let writes = 0;
        harness.answer(other, 'GET /v2/account/settings', { select: () => ({ body: { content: { t: 'plain', v: otherRaw }, version: otherVersion } }) });
        harness.answer(other, 'POST /v2/account/settings', { select: input => {
            otherRaw = settingsInput.parse(input).content.v;
            return { ...(++writes === 1 ? { respondAfter: held.promise } : {}), body: { success: true, version: ++otherVersion } };
        } });
        const screen = await renderScreen(<UsageWidgetPageAuthorityContext.Provider value={authority}>
            <UsageCoachSettingsGroup serverId={other} testID="coach" />
        </UsageWidgetPageAuthorityContext.Provider>);
        const row = (check: string) => `coach.check.${check}`;
        const canChoose = (check: string) => {
            const control = screen.findByTestId(row(check));
            return Boolean(control && !control.props.disabled && !control.props.accessibilityState?.disabled);
        };
        try {
            await waitForHomeGovernance(() => expect(canChoose(firstCheck)).toBe(true));
            await act(async () => { screen.pressByTestId(row(firstCheck)); });
            await waitForHomeGovernance(() => expect(writes).toBe(1));
            const secondWasAvailable = canChoose(secondCheck);
            if (secondWasAvailable) {
                await act(async () => { screen.pressByTestId(row(secondCheck)); });
            }
            await act(async () => { held.resolve(); });
            if (!secondWasAvailable) {
                await waitForHomeGovernance(() => expect(canChoose(secondCheck)).toBe(true));
                await act(async () => { screen.pressByTestId(row(secondCheck)); });
            }
            await waitForHomeGovernance(() => expect(writes).toBe(2));
            expect(otherRaw.usageCoachPreferencesV1).toEqual({ ...coach, disabledChecks: [firstCheck, secondCheck] });
            expect(storage.getState().settings.usageCoachPreferencesV1).toEqual(before);
        } finally {
            held.resolve();
            await screen.unmount();
        }
    });

    it('hides and restores a Coach finding only on the viewed Home', async () => {
        const { applyUsageCoachPreferences, evaluateUsageCoach } = await import('@happier-dev/protocol/usage/coach/evaluateUsageCoach');
        const { resolveServerCredentialAccountScope, captureServerCredentialAccountScopeLifetime } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const { UsageWidgetPageAuthorityContext } = await import('./widgets/usageWidgetPageContext');
        const other = await harness.addHome({ name: 'Viewed Coach Home', serverUrl: 'https://viewed-coach.test', accountId: 'viewed-coach-account' });
        const resolved = await resolveServerCredentialAccountScope(other);
        if (resolved.kind !== 'bound') throw new Error('Second Home did not bind');
        const authority = captureServerCredentialAccountScopeLifetime(resolved);
        const actionId = USAGE_COACH_DISMISS_ACTION_ID;
        raw.actionsSettingsV1 = { v: 1, actions: { [actionId]: { enabled: false } } };
        storage.getState().applySettings(settingsParse(raw), ++version);
        harness.answer(other, 'GET /v2/account/settings', { body: { content: { t: 'plain', v: {
            actionsSettingsV1: { v: 1, approvalWaivedSurfaces: { [actionId]: ['ui'] } },
        } }, version: 1 } });
        const kv = createAccountKvHttpFixture();
        for (const route of ['POST /v1/kv/bulk', 'POST /v1/kv']) {
            harness.answer(other, route, { select: async (_input, request) => {
                const response = await kv.handleFetch(request.url, request.init);
                if (!response) throw new Error('Expected Account KV route');
                return { status: response.status, body: await response.json() };
            } });
        }
        const { query, slice: seedSlice } = priceSlice();
        const coach = evaluateUsageCoach({ queryKey: seedSlice.key, period: { startMs: 0, endMs: 1000 }, asOfMs: 1000,
            currentness: 'current', detail: { coverage: 'partial', compactions: [10, 20, 30].map((observedAtMs, index) => ({
                evidenceId: `c${index}`, observedAtMs, sessionId: 'session', turnId: 'turn', immediateRefillToLimit: true,
            })) } }, bundledUsageModelPriceCatalog);
        const finding = coach.findings[0]!;
        const slice = { ...seedSlice, coach };
        const model = { refresh: async () => {} };
        const renderCoach = (shownCoach: typeof coach) => {
            const shownSlice = { ...slice, coach: shownCoach };
            return <UsageWidgetPageAuthorityContext.Provider value={authority}>
                <UsageCoachWidget id="usage_coach" testID="coach" serverId={other} query={query} slice={shownSlice}
                    model={model} />
            </UsageWidgetPageAuthorityContext.Provider>;
        };
        const screen = await renderScreen(renderCoach(coach));
        const findingId = `coach.finding.${finding.detectorId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${findingId}.more`)).toBeTruthy());
        await screen.pressByTestIdAsync(`${findingId}.more`);
        await screen.pressByTestIdAsync('dismiss');
        const readSuppressions = async () => {
            const row = kv.read(USAGE_COACH_SUPPRESSIONS_KV_KEY);
            return row && await decodeAccountStoredJsonContent({ encoded: row.value, expectedMode: 'plain', encryption: null });
        };
        await waitForHomeGovernance(async () => expect(await readSuppressions())
            .toMatchObject({ suppressions: [{ kind: 'dismissed', evidenceKey: finding.evidenceKey }] }));
        const { UsageCoachSuppressionStateV1Schema } = await import('@happier-dev/protocol/usage/coach/coachActions');
        const persisted = UsageCoachSuppressionStateV1Schema.parse(await readSuppressions());
        await screen.update(renderCoach(applyUsageCoachPreferences(coach, persisted, 1_000)));
        await screen.pressByTestIdAsync('coach.hidden-header');
        await screen.pressByTestIdAsync(`coach.hidden.${finding.detectorId}.restore`);
        await waitForHomeGovernance(async () => expect(await readSuppressions()).toMatchObject({ suppressions: [] }));
        expect(harness.requestsFor('/v1/kv').filter(request => request.method === 'POST').map(request => request.serverId))
            .toEqual([other, other]);
        expect(getActiveServerAccountScope()).toEqual({ serverId, accountId: 'usage-account' });
        await screen.unmount();
    });

    it.each(['disabled', 'approval'] as const)('announces a Coach failure and distinguishes a waiting native confirmation: %s', async (admission) => {
        const { evaluateUsageCoach } = await import('@happier-dev/protocol/usage/coach/evaluateUsageCoach');
        const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 } });
        const key = getUsageQueryKey(query);
        const coach = evaluateUsageCoach({ queryKey: key, period: { startMs: 0, endMs: 1000 }, asOfMs: 1000,
            currentness: 'current', detail: { coverage: 'partial', compactions: [10, 20, 30].map((observedAtMs, index) => ({
                evidenceId: `c${index}`, observedAtMs, sessionId: 'session', turnId: 'turn', immediateRefillToLimit: true,
            })) } }, bundledUsageModelPriceCatalog);
        raw.actionsSettingsV1 = { v: 1, actions: { 'usage.coach.dismiss': admission === 'disabled'
            ? { enabled: false } : { approvalRequiredSurfaces: ['ui'] } } };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const { slice: { accounting, sources } } = priceSlice();
        const slice = { key, requestedQuery: query, shownQuery: query, pending: false, sources, accounting, coach };
        const identity = { query, authority: { serverId, accountId: 'usage-account' } };
        const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice, pending: false, error: null,
            freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} };
        const screen = await renderScreen(<UsageCoachWidget id="usage_coach" testID="coach" serverId={serverId}
            query={query} slice={slice} model={model} />);
        const findingId = `coach.finding.${coach.findings[0]!.detectorId}`;
        await waitForHomeGovernance(() => expect(screen.findByTestId(`${findingId}.more`)).toBeTruthy());
        await screen.pressByTestIdAsync(`${findingId}.more`);
        await screen.pressByTestIdAsync('dismiss');
        if (admission === 'disabled') {
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${findingId}.error`)).toBeTruthy());
            const announced = screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'alert');
            expect(announced.some(node => node.findAll(child => child.props.testID === `${findingId}.error`).length > 0)).toBe(true);
            expect(screen.getTextContent()).toContain(t('actionConfirmations.turnedOffUnnamedMessage'));
            expect(screen.getTextContent()).not.toContain('action_disabled');
            await screen.pressByTestIdAsync(`${findingId}.error.technicalDetails`);
            expect(screen.getTextContent()).toContain('action_disabled');
            expect(screen.findByTestId('usage-coach-approval-pending')).toBeNull();
        } else {
            await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
            expect(screen.findByTestId(`${findingId}.error`)).toBeNull();
            expect(screen.findAll(node => typeof node.type === 'string' && node.props.accessibilityRole === 'alert')).toHaveLength(0);
            await confirm(screen, 'reject');
        }
        expect(screen.findByTestId(findingId)).toBeTruthy();
        await screen.unmount();
    });

    it('updates and clears the mounted Plan fit price without reacquiring usage', async () => {
        const { ProviderAccountUsageSnapshotV1Schema, buildProviderAccountUsageRecordId} = await import('@happier-dev/protocol/connect/account-usage-primitives');
        const { captureUiUsageQueryAccountContext, decodeUsageQueryResource, getUsageQueryResourceStore } =
            await import('@/sync/api/account/usageQueryResource');
        const { UsagePlanFitWidget } = await import('./widgets/UsagePlanFitWidget');
        const { projectNativeJsonValueForTransport } = await import('@happier-dev/protocol/json/strictJsonValue');
        const ref = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'personal' };
        const source = { ref, bindingKind: 'account' as const };
        const recordKey = { providerId: 'claude', accountSubjectId: ref.accountId, subjectKind: 'account' as const, quotaScope: 'account' as const };
        const now = Date.now();
        const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({ v: 1, recordId: buildProviderAccountUsageRecordId(recordKey), recordKey,
            providerId: 'claude', accountSubject: { kind: 'providerSubject', id: ref.accountId }, observedAtMs: now, fetchedAtMs: now,
            staleAfterMs: 60000, source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', meters: [{ meterId: 'weekly', label: 'Weekly', used: 40, limit: 100,
                utilizationPct: 40, unit: 'requests', status: 'ok', resetsAt: now + 86_400_000, windowDurationMs: 604_800_000, details: {} }] });
        const profile = AccountProfileSchema.parse({ id: 'usage-account', connectedAccountsV4: [{ ref,
            status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
            revisionSemantics: 'legacy_unfenced', credentialRevision: null }] });
        storage.setState({ profile });
        harness.answer(serverId, '/v1/account/profile', { body: profile });
        let record = ConnectedPresentationRecordV1Schema.parse({ v: 1, entries: [] });
        let revision = 1;
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: record } } }),
        });
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/acknowledgements', {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } },
        });
        harness.answer(serverId, 'POST /v1/account/entity-rows/connected-metadata/presentation', { select: input => {
            const body = ConnectedPresentationRowMutationV1Schema.parse(input);
            expect(body.expectedRevision).toBe(revision);
            if (body.content?.t !== 'plain') throw new Error('Expected keyless personal metadata');
            record = body.content.v;
            return { body: { status: 'updated', revision: ++revision, cursor: revision } };
        } });
        const credentials = (await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test'))!;
        const captured = captureUiUsageQueryAccountContext(credentials)!;
        const query = normalizeUsageQuery({ includeQuota: true, includeQuotaHistory: false, includeAccounting: false,
            includeSessionEvidence: false, includeTranscriptEvidence: false, includeWorkEvidence: false });
        const entry = getUsageQueryResourceStore(captured).getEntry({ hostRead: 'usage.query',
            input: projectNativeJsonValueForTransport({ queries: [query] }) });
        const subscribe = (listener: () => void) => entry.subscribe(listener, true);
        const shownPrice = () => {
            const value = entry.getSnapshot().value;
            return value && decodeUsageQueryResource(value).results[0]?.quota?.[0]?.current?.subscription?.enteredMonthlyPrice?.amount;
        };
        function MountedPlanFit() {
            const snapshot = React.useSyncExternalStore(subscribe, entry.getSnapshot);
            const slice = snapshot.value && decodeUsageQueryResource(snapshot.value).results[0];
            if (!slice) return null;
            const identity = { query, authority: captured.accountLifetime.scope };
            const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice,
                pending: false, error: snapshot.error ?? null, freshness: snapshot.freshness, updatingPreviousPeriod: false,
                refreshing: snapshot.pending !== 'idle', refresh: async () => { await entry.refresh(); } };
            return <UsagePlanFitWidget id="usage_plan_fit" testID="fit" serverId={serverId} query={query} slice={slice} model={model} />;
        }
        const { pushRuntimeFetchOverlay } = await import('@/utils/system/runtimeFetch');
        const { serveProviderUsageCoverage } = await import('@/dev/testkit/harness/providerUsageCoverageHttpBoundary');
        const { PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH } = await import('@happier-dev/protocol/connect/qualifiedConnectedAccountsV4');
        const requested = { batches: 0, sources: 0, records: 0 };
        // The Home governance harness serves the Action write. Use its sibling
        // HTTP fixture for the Resource's streamed quota acquisition.
        const restoreFetch = pushRuntimeFetchOverlay(next => async (input, init) => {
            const url = new URL(input instanceof Request ? input.url : input);
            if (url.origin !== 'https://usage-settings.test' || url.pathname !== PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_BATCH_PATH
                || init?.method !== 'POST') return next(input, init);
            const headers = new Headers(init.headers);
            expect(headers.get('Authorization') === `Bearer ${credentials.token}`).toBe(true);
            requested.batches++;
            return serveProviderUsageCoverage({
                home: serverId, method: 'POST', path: url.pathname, url, accountId: profile.id, headers,
                body: JSON.parse(String(init.body)), signal: init.signal,
            }, {
                resolve: requestedSource => {
                    if (requestedSource.bindingKind !== 'account' || requestedSource.ref.accountId !== ref.accountId) return null;
                    requested.sources++;
                    return { source, recordId: snapshot.recordId, providerAccountId: ref.accountId, fetchedAt: now, staleAfterMs: 60_000 };
                },
                readRecord: recordId => {
                    if (recordId !== snapshot.recordId) return null;
                    requested.records++;
                    return { content: { t: 'plain', v: snapshot }, metadata: { fetchedAt: now, staleAfterMs: 60_000, status: 'ok' }, sources: [source] };
                },
            })!;
        });
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><MountedPlanFit /></InjectedAuthProvider>)
            .catch(error => { restoreFetch(); throw error; });
        try {
            await act(async () => { await entry.refresh(); });
            await waitForHomeGovernance(() => {
                expect(entry.getSnapshot().subscription).toBe('live');
                expect(entry.getSnapshot().pending).toBe('idle');
                expect(decodeUsageQueryResource(entry.getSnapshot().value!).results[0]?.quota?.[0]?.current?.recordId).toBe(snapshot.recordId);
                expect(screen.findByTestId('fit.plan.personal.details-header')).toBeTruthy();
            });
            const editor = 'fit.plan.personal.priceEditor';
            const field = (name: string) => screen.findAllByType(FieldTextInput).find(input => input.props.testID === `${editor}.${name}`);
            const openEditor = async () => {
                if (field('amount')) return;
                if (!screen.findByTestId(`${editor}-header`)) await screen.pressByTestIdAsync('fit.plan.personal.details-header');
                await screen.pressByTestIdAsync(`${editor}-header`);
            };
            await openEditor();
            const counts = () => [
                requested.batches, requested.sources, requested.records,
                harness.requestsFor('/v2/pending/reset-starts/read').length,
                harness.requestsFor('/v2/usage/query-batch').length,
            ];
            expect(requested.records).toBeGreaterThan(0);
            const before = counts();
            await act(async () => { field('amount')!.props.onChangeText('1.23'); field('currency')!.props.onChangeText('USD'); });
            await screen.pressByTestIdAsync(`${editor}.save`);
            await waitForHomeGovernance(() => {
                expect(record.entries[0]?.subscriptionMonthlyPrice).toMatchObject({ amount: 1.23, currency: 'USD' });
                expect(shownPrice()).toBe(1.23);
                expect(entry.getSnapshot().pending).toBe('idle');
            });
            const afterSave = counts();
            console.info('[usage-waste] price save additional batches, source, record, Pending and accounting reads', afterSave.map((n, i) => n - before[i]!));
            expect.soft(afterSave, 'Saving the mounted Plan price does not reacquire usage').toEqual(before);
            await openEditor();
            await screen.pressByTestIdAsync(`${editor}.clear`);
            await waitForHomeGovernance(() => {
                expect(record.entries).toEqual([]);
                expect(shownPrice()).toBeUndefined();
                expect(screen.findByTestId(`${editor}.clear`)).toBeNull();
                expect(entry.getSnapshot().pending).toBe('idle');
            });
            const afterClear = counts();
            console.info('[usage-waste] price clear additional batches, source, record, Pending and accounting reads', afterClear.map((n, i) => n - afterSave[i]!));
            expect.soft(afterClear, 'Clearing the mounted Plan price does not reacquire usage').toEqual(afterSave);
            await openEditor();
            expect(field('amount')!.props.value).toBe('');
            expect(revision).toBe(3);
        } finally {
            restoreFetch();
            await screen.unmount();
        }
    });

    it('sets and clears a monthly price in Plan fit before the owned account has a quota reading', async () => {
        const { UsagePlanFitWidget } = await import('./widgets/UsagePlanFitWidget');
        const { projectProviderAccountUsageQuotaReadV1 } = await import('@happier-dev/protocol/connect/providerAccountUsageHistory');
        const { resolveUsagePageAggregation } = await import('@happier-dev/protocol/usage/resolveUsagePageAggregation');
        const { bundledUsageModelPriceCatalog } = await import('@happier-dev/protocol/usage/usageModelPriceCatalog');
        const { resetConnectedMetadataCatalogEngineForTests } = await import('@/sync/engine/settings/connectedMetadataCatalogEngine');
        const { resetConnectedMetadataCatalogSnapshotsForTests } = await import('@/sync/store/settings/connectedMetadataCatalogSnapshot');
        resetConnectedMetadataCatalogEngineForTests();
        resetConnectedMetadataCatalogSnapshotsForTests();
        const ref = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'personal' };
        const other = { ...ref, accountId: 'other' };
        const source = { ref, bindingKind: 'account' as const };
        const profile = AccountProfileSchema.parse({ id: 'usage-account', connectedAccountsV4: [ref, other].map(account => ({ ref: account,
            status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
            revisionSemantics: 'legacy_unfenced', credentialRevision: null })) });
        storage.setState({ profile });
        harness.answer(serverId, '/v1/account/profile', { body: profile });
        let record = ConnectedPresentationRecordV1Schema.parse({ v: 1, entries: [
            { v: 1, subject: { kind: 'account', account: other }, label: '',
                subscriptionMonthlyPrice: { amount: 91, currency: 'USD', enteredAtMs: 1 } },
            { v: 1, subject: { kind: 'account', account: ref }, label: '',
                subscriptionMonthlyPrice: { amount: 17, currency: 'CAD', enteredAtMs: 1 } },
        ] });
        const otherEntry = record.entries[0];
        let revision = 1;
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: record } } }),
        });
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/acknowledgements', {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } },
        });
        harness.answer(serverId, 'POST /v1/account/entity-rows/connected-metadata/presentation', { select: input => {
            const body = ConnectedPresentationRowMutationV1Schema.parse(input);
            expect(body.expectedRevision).toBe(revision);
            if (body.content?.t !== 'plain') throw new Error('Expected keyless personal metadata');
            record = body.content.v;
            return { body: { status: 'updated', revision: ++revision, cursor: revision } };
        } });
        const nowMs = Date.now();
        const query = normalizeUsageQuery({});
        const read = projectProviderAccountUsageQuotaReadV1({ input: { source }, current: null, nowMs });
        const slice = resolveUsagePageAggregation({ queries: [query], nowMs, quota: { status: 'available', value: [read] } },
            bundledUsageModelPriceCatalog).results[0]!;
        const identity = { query, authority: { serverId, accountId: profile.id } };
        const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice, pending: false, error: null, freshness: 'fresh',
            refreshing: false, updatingPreviousPeriod: false, refresh: async () => {} };
        const screen = await renderScreen(<UsagePlanFitWidget id="usage_plan_fit" testID="fit" serverId={serverId} {...{ query, slice, model }} />);
        const details = 'fit.plan.personal.details-header';
        const editor = 'fit.plan.personal.priceEditor';
        try {
            expect(screen.findByTestId(details)).toBeTruthy();
            await screen.pressByTestIdAsync(details);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${editor}-header`)).toBeTruthy());
            await screen.pressByTestIdAsync(`${editor}-header`);
            const field = (name: string) => screen.findAllByType(FieldTextInput).find(input => input.props.testID === `${editor}.${name}`)!;
            expect(field('amount').props.value).toBe('17');
            expect(field('currency').props.value).toBe('CAD');
            await act(async () => { field('amount').props.onChangeText('24.50'); field('currency').props.onChangeText('EUR'); });
            await screen.pressByTestIdAsync(`${editor}.save`);
            await waitForHomeGovernance(() => expect(record.entries).toEqual(expect.arrayContaining([otherEntry,
                expect.objectContaining({ subject: { kind: 'account', account: ref },
                    subscriptionMonthlyPrice: expect.objectContaining({ amount: 24.5, currency: 'EUR' }) }),
            ])));
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${editor}.clear`)).toBeTruthy());
            expect(screen.findByTestId('fit.plan.personal.enteredPrice')).toBeTruthy();
            await screen.pressByTestIdAsync(`${editor}-header`);
            await screen.pressByTestIdAsync(`${editor}-header`);
            expect(Number(field('amount').props.value)).toBe(24.5);
            expect(field('currency').props.value).toBe('EUR');
            expect(screen.findByTestId('fit.plan.personal.value')).toBeNull();
            await screen.pressByTestIdAsync(`${editor}.clear`);
            await waitForHomeGovernance(() => expect(record.entries).toEqual([otherEntry]));
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${editor}.clear`)).toBeNull());
            expect(screen.findByTestId('fit.plan.personal.enteredPrice')).toBeNull();
        } finally { await screen.unmount(); }
    });
    it.each([
        ['save', false], ['clear', false], ['save', true], ['clear', true],
    ] as const)('subscription price %s persists through the mounted front door (explicit Ask: %s)', async (operation, requireApproval) => {
        const actionId = 'connectedServices.subscription.price.set';
        const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'personal' };
        let record = ConnectedPresentationRecordV1Schema.parse({ v: 1, entries: [{ v: 1, label: '', subject: { kind: 'account', account: ref },
            subscriptionMonthlyPrice: { amount: 11, currency: 'EUR', enteredAtMs: 1 } }] });
        let revision = 1;
        const original = record;
        const profile = AccountProfileSchema.parse({ id: 'usage-account', connectedAccountsV4: [{ ref,
            status: 'connected', authenticationModeId: 'oauth', configurationReady: true, configurationRevision: null,
            revisionSemantics: 'legacy_unfenced', credentialRevision: null }] });
        storage.setState({ profile });
        harness.answer(serverId, '/v1/account/profile', { body: profile });
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/presentation', {
            select: () => ({ body: { status: 'present', revision, content: { t: 'plain', v: record } } }),
        });
        harness.answer(serverId, 'GET /v1/account/entity-rows/connected-metadata/acknowledgements', {
            body: { status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, entries: [] } } },
        });
        harness.answer(serverId, 'POST /v1/account/entity-rows/connected-metadata/presentation', { select: input => {
            const body = ConnectedPresentationRowMutationV1Schema.parse(input);
            expect(body.expectedRevision).toBe(revision);
            if (body.content?.t !== 'plain') throw new Error('Expected keyless personal metadata');
            record = body.content.v;
            return { body: { status: 'updated', revision: ++revision, cursor: revision } };
        } });
        if (requireApproval) {
            await harness.requireUiApproval(serverId, actionId);
            raw = { ...storage.getState().settings };
            const { sync } = await import('@/sync/sync');
            await (Reflect.get(sync, 'settingsSync') as import('@/utils/sessions/sync').InvalidateSync).awaitQueue();
            expect(storage.getState().settings.actionsSettingsV1.actions[actionId]).toMatchObject({ approvalRequiredSurfaces: ['ui'] });
        }
        const account: React.ComponentProps<typeof UsageSubscriptionPriceEditor>['account'] = { key: 'subscription', source: { ref, bindingKind: 'account' },
            service: ref.service, accountId: ref.accountId, groupId: null, planLabel: null, accountLabel: null,
            state: { source: 'quota', status: 'available' }, read: null, windows: [], headline: null, quotaExhausted: false, stale: false,
            observedAtMs: null, subscription: { status: 'subscribed', renewal: 'unknown', observedAtMs: 1, staleAfterMs: 1000,
                enteredMonthlyPrice: { amount: 11, currency: 'EUR', enteredAtMs: 1 } },
            prices: { paid: null, list: null, entered: null }, recoveryCredits: undefined };
        const settled = vi.fn();
        const screen = await renderScreen(<UsageSubscriptionPriceEditor account={account} serverId={serverId} testID="subscription" onSettled={settled} />);
        await screen.pressByTestIdAsync('subscription-header');
        const change = (name: string, value: string) => screen.findAllByType(FieldTextInput)
            .find(input => input.props.testID === `subscription.${name}`)!.props.onChangeText(value);
        await act(async () => { change('amount', '17'); change('currency', 'USD'); });
        expect(screen.findByTestId(`subscription.${operation}`)?.props.disabled).toBe(false);
        const approvals = () => harness.artifacts(serverId).list().filter(artifact => {
            const request = ApprovalRequestV2Schema.safeParse(JSON.parse(harness.artifacts(serverId).readPlainBody(artifact.id) ?? 'null'));
            return request.success && request.data.actionId === actionId;
        });
        // Ask is a native confirmation; cancellation must leave the persisted price unchanged.
        await act(async () => { screen.pressByTestId(`subscription.${operation}`); });
        if (requireApproval) {
            await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
            expect(record).toEqual(original);
            await confirm(screen, 'reject');
            await waitForHomeGovernance(() => expect(screen.findByTestId(`subscription.${operation}`)?.props.disabled).toBe(false));
            expect(record).toEqual(original);
            expect(settled).not.toHaveBeenCalled();
            await act(async () => { screen.pressByTestId(`subscription.${operation}`); });
            await confirm(screen);
        } else expect(approvals()).toHaveLength(0);
        await waitForHomeGovernance(() => expect(record.entries).toMatchObject(operation === 'clear' ? [] : [{
            subject: { kind: 'account', account: ref }, subscriptionMonthlyPrice: { amount: 17, currency: 'USD' },
        }]));
        expect(revision).toBe(2);
        await waitForHomeGovernance(() => expect(settled).toHaveBeenCalledTimes(1));
        await screen.unmount();
    });

    it('restores the same discovered source after Not now and a remount', async () => {
        const lifetime = captureActiveServerAccountScopeLifetime()!;
        const machineId = 'dismiss-machine';
        const sourceId = 'dismiss-source';
        const input = { serverId, machineId, sourceId };
        const source = { ...input, agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
            root: { kind: 'default', path: '/fixture' }, consent: 'disabled', status: 'found',
            coverage: 'unknown', pendingCount: 0, asOfMs: null } as const;
        const menuSource = { ...source, sourceId: 'menu-source' };
        const kv = createAccountKvHttpFixture();
        const key = buildUsageSourceDismissalsKvKey(machineId);
        for (const route of ['POST /v1/kv/bulk', 'POST /v1/kv']) {
            harness.answer(serverId, route, { select: async (_body, request) => {
                const response = await kv.handleFetch(request.url, request.init);
                if (!response) throw new Error('Expected Account KV route');
                return { status: response.status, body: await response.json() };
            } });
        }
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(params: ServerScopedMachineRpcParams<A>) => {
            const requested = (params.payload as { sourceId?: string }).sourceId;
            return { sources: [source, menuSource].filter(row => requested === undefined || row.sourceId === requested) } as R;
        });
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
        const render = () => renderScreen(<InjectedAuthProvider credentials={credentials}>
            <UsageSourcesMachines lifetime={lifetime} serverId={serverId}
                machines={[{ id: machineId, name: 'Fixture machine', online: true }]} testID="sources"
                input={{ agents: [], machines: [], sources: [] }} />
        </InjectedAuthProvider>);
        const card = (id: string) => `sources.machine.${machineId}.source.${id}`;
        const context = { surface: 'ui', authority: 'present_user', serverId, expectedAccountId: lifetime.scope.accountId } as const;
        try {
            const screen = await render();
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${card(sourceId)}.add`)).toBeTruthy());
            await act(async () => {
                expect(await createDefaultActionExecutor().execute('usage.sources.dismiss', input, context))
                    .toMatchObject({ ok: true, result: { status: 'dismissed' } });
                dispatchKvFeedChanges({ credentials, keys: [key], cursor: 1 });
            });
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${card(sourceId)}.add`)).toBeFalsy());
            expect(await createDefaultActionExecutor().execute('usage.sources.get', input, context))
                .toMatchObject({ ok: true, result: { sources: [source] } });

            const menu = card(menuSource.sourceId);
            await screen.pressByTestIdAsync(`${menu}.options`);
            await screen.pressByTestIdAsync(`${menu}.notNow`);
            await waitForHomeGovernance(() => expect(screen.findByTestId(`${menu}.add`)).toBeFalsy());
            await screen.unmount();

            const remounted = await render();
            expect(await createDefaultActionExecutor().execute('usage.sources.get', { serverId, machineId }, context))
                .toMatchObject({ ok: true, result: { sources: [] } });
            expect(remounted.findByTestId(`${card(sourceId)}.add`)).toBeFalsy();
            expect(remounted.findByTestId(`${menu}.add`)).toBeFalsy();
            const dismissed = `sources.machine.${machineId}.dismissed.toggle`;
            expect(remounted.findByTestId(dismissed)).toBeTruthy();
            await remounted.pressByTestIdAsync(dismissed);
            expect(remounted.findByTestId(`${menu}.restore`)).toBeTruthy();
            await remounted.pressByTestIdAsync(`${menu}.restore`);
            await waitForHomeGovernance(() => expect(remounted.findByTestId(`${menu}.add`)).toBeTruthy());
            expect(remounted.findByTestId(`${card(sourceId)}.add`)).toBeFalsy();
            await remounted.unmount();
            const afterRestore = await render();
            await waitForHomeGovernance(() => expect(afterRestore.findByTestId(`${menu}.add`)).toBeTruthy());
            expect(afterRestore.findByTestId(`${card(sourceId)}.add`)).toBeFalsy();
            await afterRestore.unmount();

            const hook = await renderHook(() => useMountedActionExecution(lifetime.scope));
            await act(async () => { await harness.switchAccount(serverId, 'other-account'); });
            expect(await hook.getCurrent().execute('usage.sources.dismiss', input))
                .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
            await hook.unmount();
        } finally { rpc.mockRestore(); }
    });

    it('retries model-price Refresh after confirmation cancellation and refuses a retired control', async () => {
        let refreshes = 0;
        harness.answer(serverId, 'POST /v1/account/usage/prices/refresh', { select: () => {
            refreshes++;
            const fetchStatus = refreshes === 1 ? 'ready' : 'error';
            return { body: { v: 1, models: { 'qa-private-model': { inputUsdPerMillion: 2, outputUsdPerMillion: 4 } },
                provenance: { source: 'litellm', origin: 'bundled', asOfMs: 100, revision: 'refreshed', fetchStatus } } };
        } });
        await harness.requireUiApproval(serverId, 'usage.prices.refresh');
        raw = { ...storage.getState().settings };
        const { sync } = await import('@/sync/sync');
        await (Reflect.get(sync, 'settingsSync') as import('@/utils/sessions/sync').InvalidateSync).awaitQueue();
        expect(storage.getState().settings.actionsSettingsV1.actions['usage.prices.refresh'])
            .toMatchObject({ approvalRequiredSurfaces: ['ui'] });
        const { slice } = priceSlice();
        const screen = await renderScreen(<UsageModelPricesEditor slice={slice} serverId={serverId} testID="prices" />);
        const refreshId = 'prices.provenance.refresh';
        await act(async () => { screen.pressByTestId(refreshId); });
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(refreshes).toBe(0);
        expect(screen.findByTestId(refreshId)?.props.accessibilityState?.disabled).toBe(true);
        await confirm(screen, 'reject');
        await waitForHomeGovernance(() => expect(screen.findByTestId(refreshId)?.props.accessibilityState?.disabled).toBe(false));
        expect(screen.getTextContent()).not.toContain(t('usage.board.page.pricesFetchFailed'));
        await act(async () => { screen.pressByTestId(refreshId); });
        await confirm(screen);
        await waitForHomeGovernance(() => {
            expect(refreshes).toBe(1);
            expect(screen.findByTestId(refreshId)?.props.accessibilityState?.disabled).toBe(false);
            expect(screen.getTextContent()).toContain(t('usage.board.page.priceCatalog'));
        });
        await act(async () => { screen.pressByTestId(refreshId); });
        await confirm(screen);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain(t('usage.board.page.pricesFetchFailed'));
            expect(screen.getTextContent()).toContain(t('usage.board.page.priceCatalog'));
        });
        const retiredPress = screen.findByTestId(refreshId)!.props.onPress;
        await act(async () => { await harness.switchAccount(serverId, 'other-account'); });
        const beforeRetiredPress = harness.artifacts(serverId).list().map(artifact => artifact.id);
        await act(async () => { retiredPress(); });
        expect(refreshes).toBe(2);
        expect(harness.artifacts(serverId).list().map(artifact => artifact.id)).toEqual(beforeRetiredPress);
        await screen.unmount();
    });
    it('shows unpriced token coverage alongside a partial model tariff', async () => {
        const { slice } = priceSlice();
        const contribution = slice.accounting.contributions[0]!;
        const modelId = contribution.modelId;
        const partial = { ...slice, accounting: { ...slice.accounting,
            contributions: [{ ...contribution, tokens: { ...contribution.tokens, cacheRead: 2 } }],
            priceCatalog: { ...bundledUsageModelPriceCatalog, models: {
                [modelId]: { inputUsdPerMillion: 2, outputUsdPerMillion: 4 },
            } },
        } };
        const screen = await renderScreen(<UsageModelPricesEditor slice={partial} serverId={serverId} testID="prices" />);
        expect(screen.getTextContent()).toContain(t('usage.board.page.priceCatalog'));
        expect(screen.getTextContent()).toContain(t('usage.board.page.costRowPartUnpriced'));
        expect(screen.getTextContent()).toContain('15');
        await screen.unmount();
    });
    it('offers newly fetched model tariffs as mapping targets after Refresh', async () => {
        const newTarget = 'qa-newly-priced-mapping-target';
        let refreshes = 0;
        harness.answer(serverId, 'POST /v1/account/usage/prices/refresh', { select: () => {
            refreshes++;
            return { body: { v: 1, models: {
                [newTarget]: { inputUsdPerMillion: 2, outputUsdPerMillion: 4 },
            }, provenance: { source: 'litellm', origin: 'fetched', asOfMs: 100, revision: 'refreshed', fetchStatus: 'ready' } } };
        } });
        const { slice } = priceSlice();
        const beforeRefresh = { ...slice, accounting: { ...slice.accounting,
            priceCatalog: { ...bundledUsageModelPriceCatalog, models: {} },
        } };
        const screen = await renderScreen(<UsageModelPricesEditor slice={beforeRefresh} serverId={serverId} testID="prices" />);
        await screen.pressByTestIdAsync('prices.model.qa-private-model.set');
        const mapping = () => screen.findByTestId('prices.model.qa-private-model.map');
        expect(mapping()?.props.accessibilityState?.disabled).toBe(true);
        await screen.pressByTestIdAsync('prices.provenance.refresh');
        await waitForHomeGovernance(() => {
            expect(refreshes).toBe(1);
            expect(mapping()?.props.accessibilityState?.disabled).toBe(false);
        });
        await screen.unmount();
    });
    it('shows the typed refusal when the Home denies model-price Refresh', async () => {
        harness.answer(serverId, 'POST /v1/account/usage/prices/refresh', {
            status: 403, body: { error: 'credential_scope_denied' },
        });
        const { slice } = priceSlice();
        const screen = await renderScreen(<UsageModelPricesEditor slice={slice} serverId={serverId} testID="prices" />);
        await act(async () => { screen.pressByTestId('prices.provenance.refresh'); });
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain(t('errors.permissionDenied')));
        expect(screen.findByTestId('prices.provenance.refresh')?.props.disabled).toBe(false);
        await screen.unmount();
    });

    it('draws the rows the sheet can show in its opening commit and the rest in one deferred commit (R138 Prices cost)', async () => {
        const { slice } = priceSlice();
        // Scale-shaped: a heavy Account prices a few dozen models.
        const contribution = slice.accounting.contributions[0]!;
        const models = Array.from({ length: 40 }, (_, index) => `qa-model-${String(index).padStart(2, '0')}`);
        const many = { ...slice, accounting: { ...slice.accounting, contributions: models.map(modelId => ({ ...contribution, id: modelId, modelId })) } };
        const commits: string[] = [];
        const screen = await renderScreen(<React.Profiler id="prices" onRender={(_id, phase) => { commits.push(phase); }}>
            <UsageModelPricesEditor slice={many} serverId={serverId} testID="prices" />
        </React.Profiler>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('prices.rowsBelowFold')).toBeNull());
        expect(models.every(modelId => screen.findByTestId(`prices.model.${modelId}.set`) !== null)).toBe(true);
        // The opening commit mounts, then the deferred rows land; recorded for the lane's before/after.
        expect(commits[0]).toBe('mount');
        console.info(`[R138 prices] commits to settle with ${models.length} rows: ${commits.length}`);
        await screen.unmount();
    });
    it.each([false, true])('sets and resets a model price through its Account owner (explicit Ask: %s)', async requireApproval => {
        if (!requireApproval) {
            raw.actionsSettingsV1 = { v: 1, actions: {} };
            storage.getState().applySettings(settingsParse(raw), ++version);
        }
        const { slice } = priceSlice();
        const screen = await renderScreen(<UsageModelPricesEditor slice={slice} serverId={serverId} testID="prices" />);
        await screen.pressByTestIdAsync('prices.model.qa-private-model.set');
        const field = (name: string) => screen.findAllByType(FieldTextInput).find(input => input.props.testID === `prices.model.qa-private-model.${name}`)!;
        await act(async () => { field('input').props.onChangeText('3'); field('output').props.onChangeText('15'); });
        await act(async () => { screen.pressByTestId('prices.model.qa-private-model.save'); });
        if (requireApproval) {
            expect(storage.getState().settings.usageModelPriceOverridesV1).toEqual({});
            await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
            await confirm(screen, 'approve');
        } else expect(approvalFor('usage.modelPrices')).toBeUndefined();
        await act(async () => { await waitForHomeGovernance(() => expect(storage.getState().settings.usageModelPriceOverridesV1).toEqual({
            'qa-private-model': { kind: 'rates', inputUsdPerMillion: 3, outputUsdPerMillion: 15 } })); });
        const previous = new Set(harness.artifacts(serverId).list().map(row => row.id));
        // An approved save closes the row; Reset lives in the open row with the other ways to price it.
        if (!screen.findByTestId('prices.model.qa-private-model.reset')) await screen.pressByTestIdAsync('prices.model.qa-private-model.set');
        await waitForHomeGovernance(() => expect(screen.findByTestId('prices.model.qa-private-model.reset')).toBeTruthy());
        await act(async () => { screen.pressByTestId('prices.model.qa-private-model.reset'); });
        const next = () => harness.artifacts(serverId).list().find(row => !previous.has(row.id));
        if (requireApproval) {
            await confirm(screen);
        } else expect(next()).toBeUndefined();
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageModelPriceOverridesV1).toEqual({}));
        await screen.unmount();
    });

    it('persists Coach check and model choices only after approval, preserving dismissed evidence', async () => {
        const suppression = { v: 1, suppressions: [{ kind: 'dismissed', evidenceKey: 'keep-dismissed' }] };
        const kv = createAccountKvHttpFixture({ rows: new Map([[USAGE_COACH_SUPPRESSIONS_KV_KEY, {
            key: USAGE_COACH_SUPPRESSIONS_KV_KEY, version: 1,
            value: await encodeAccountStoredJsonContent({ mode: 'plain', value: suppression, encryption: null }),
        }]]) });
        for (const route of [`GET /v1/kv/${encodeURIComponent(USAGE_COACH_SUPPRESSIONS_KV_KEY)}`, 'POST /v1/kv']) {
            harness.answer(serverId, route, { select: async (_input, request) => {
                const response = await kv.handleFetch(request.url, request.init);
                if (!response) throw new Error('Expected Account KV route');
                return { status: response.status, body: await response.json() };
            } });
        }
        raw.usageCoachPreferencesV1 = { v: 1 };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const query = normalizeUsageQuery({ period: { startMs: 0, endMs: 1000 } });
        const slice = { key: getUsageQueryKey(query), requestedQuery: query, shownQuery: query, pending: false, sources: [] };
        const identity = { query, authority: { serverId, accountId: 'usage-account' } };
        const model: UsageWidgetBodyModel = { requestedQuery: identity, shownQuery: identity, slice, pending: false, error: null,
            freshness: 'fresh', updatingPreviousPeriod: false, refreshing: false, refresh: async () => {} };
        const screen = await renderScreen(<UsageCoachWidget id="usage_coach" testID="coach" serverId={serverId} query={query} slice={slice} model={model} />);
        await screen.pressByTestIdAsync('coach.configure-header');
        await screen.pressByTestIdAsync('coach.preferences.check.mcp_overhead');
        expect(storage.getState().settings.usageCoachPreferencesV1.disabledChecks).toEqual([]);
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageCoachPreferencesV1.disabledChecks).toEqual(['mcp_overhead']));
        const dropdown = screen.findAllByType(DropdownMenu).find(row => row.props.testID === 'coach.preferences.model')!;
        await act(async () => { dropdown.props.onOpenChange(true); });
        await act(async () => { dropdown.props.onSelect('complete_only'); });
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(storage.getState().settings.usageCoachPreferencesV1.modelSuggestion).toBe('suggest_with_estimates');
        await confirm(screen);
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageCoachPreferencesV1.modelSuggestion).toBe('complete_only'));
        expect(raw.usageCoachPreferencesV1).toEqual({ v: 1, disabledChecks: ['mcp_overhead'], modelSuggestion: 'complete_only' });
        const suppressionRow = kv.read(USAGE_COACH_SUPPRESSIONS_KV_KEY);
        expect(suppressionRow).toBeDefined();
        expect(await decodeAccountStoredJsonContent({ encoded: suppressionRow!.value, expectedMode: 'plain', encryption: null }))
            .toEqual({ v: 1, suppressions: [{ kind: 'dismissed', evidenceKey: 'keep-dismissed' }] });
        await screen.unmount();
    });
    it('does not bypass a disabled settings Action when the routing preference is pressed', async () => {
        raw.actionsSettingsV1 = { v: 1, actions: { 'settings.set': { enabled: false } } };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderScreen(<ProviderUsageGaugeSettingsGroup />);
        await screen.pressByTestIdAsync('settings-session-providerUsageGauge-routingHints');
        expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(true);
        expect(raw.usageRoutingHintsEnabled).toBe(true);
        expect(approvalFor('session.providerLimits.routingHints')).toBeUndefined();
        await screen.unmount();
    });

    it('keeps the pace target and individual alert choices unchanged until their declared Actions are approved', async () => {
        const screen = await renderScreen(<UsageCapacityAlertsSettingsGroup />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings-usage-alerts-pace')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-usage-alerts-pace');
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(storage.getState().settings.usageQuotaNotificationsV1.pace).toBe(false);
        expect(raw.usageQuotaNotificationsV1).toMatchObject({ pace: false });
        await confirm(screen);
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageQuotaNotificationsV1.pace).toBe(true));
        expect(screen.findByTestId('settings-usage-alerts-depletion')).toBeNull();
        await screen.pressByTestIdAsync('settings-usage-pace-target:0.75');
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(storage.getState().settings.usagePacingTargetsV1).toEqual([]);
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(storage.getState().settings.usagePacingTargetsV1).toEqual([expect.objectContaining({ scope: { kind: 'personal' }, utilizationFraction: 0.75 })]));
        await screen.unmount();
    });

    it('shows custom alert thresholds and lead times from the persisted preference as the chosen option, not Off', async () => {
        raw.usageQuotaNotificationsV1 = { pace: true, almostOutRemainingFraction: 0.15, endingBeforeMs: 36 * 60 * 60 * 1000, creditExpiryBeforeMs: 3 * 24 * 60 * 60 * 1000 };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderScreen(<UsageCapacityAlertsSettingsGroup />);
        const checked = (testID: string) => screen.findByTestId(testID)?.props.accessibilityState?.checked;
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings-usage-alerts-almostOut:off')).toBeTruthy());
        expect(checked('settings-usage-alerts-almostOut:0.15')).toBe(true);
        expect(checked('settings-usage-alerts-almostOut:off')).toBe(false);
        expect(checked(`settings-usage-alerts-ending:${36 * 60 * 60 * 1000}`)).toBe(true);
        expect(checked(`settings-usage-alerts-creditExpiry:${3 * 24 * 60 * 60 * 1000}`)).toBe(true);
        expect(checked('settings-usage-alerts-ending:off')).toBe(false);
        await screen.pressByTestIdAsync('settings-usage-alerts-almostOut:off');
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageQuotaNotificationsV1.almostOutRemainingFraction).toBeNull());
        await screen.unmount();
    });

    it('stores the approved ring number choice without changing the drawn windows', async () => {
        raw.sessionProviderUsageGaugeWindowModes = ['session', 'weekly'];
        raw.sessionProviderUsageGaugeNumberWindowMode = 'most_constrained';
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderScreen(<ProviderUsageGaugeSettingsGroup />);
        const trigger = 'settings-session-providerUsageGauge-number-trigger';
        const weekly = 'settings-session-providerUsageGauge-number:weekly';
        await waitForHomeGovernance(() => expect(screen.findByTestId(trigger)).toBeTruthy());
        await screen.pressByTestIdAsync(trigger);
        await waitForHomeGovernance(() => expect(screen.findByTestId(weekly)).toBeTruthy());
        await screen.pressByTestIdAsync(weekly);
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(raw.sessionProviderUsageGaugeNumberWindowMode).toBe('most_constrained');
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(raw.sessionProviderUsageGaugeNumberWindowMode).toBe('weekly'));
        expect(storage.getState().settings.sessionProviderUsageGaugeNumberWindowMode).toBe('weekly');
        expect(raw.sessionProviderUsageGaugeWindowModes).toEqual(['session', 'weekly']);
        expect(storage.getState().settings.sessionProviderUsageGaugeWindowModes).toEqual(['session', 'weekly']);
        await screen.unmount();
    });

    it('keeps the routing hint enabled when approval is rejected', async () => {
        const screen = await renderScreen(<ProviderUsageGaugeSettingsGroup />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings-session-providerUsageGauge-routingHints')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-session-providerUsageGauge-routingHints');
        expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(true);
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        await confirm(screen, 'reject');
        expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(true);
        await screen.unmount();
    });

    it('applies routing hint, notification and pacing edits directly by default through the settings owner', async () => {
        raw.actionsSettingsV1 = { v: 1, actions: {} };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderScreen(<ProviderUsageGaugeSettingsGroup />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('settings-session-providerUsageGauge-routingHints')).toBeTruthy());
        await screen.pressByTestIdAsync('settings-session-providerUsageGauge-routingHints');
        await act(async () => { await waitForHomeGovernance(() => expect(raw.usageRoutingHintsEnabled).toBe(false)); });
        expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(false);
        expect(screen.findByTestId('settings-session-providerUsageGauge-routingHints-toggle')?.props.value).toBe(false);
        await screen.pressByTestIdAsync('settings-session-providerUsageGauge-routingHints');
        await waitForHomeGovernance(() => expect(raw.usageRoutingHintsEnabled).toBe(true));
        expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(true);
        expect(approvalFor('session.providerLimits.routingHints')).toBeUndefined();
        await screen.unmount();
        const alerts = await renderScreen(<UsageCapacityAlertsSettingsGroup />);
        await alerts.pressByTestIdAsync('settings-usage-alerts-pace');
        await waitForHomeGovernance(() => expect(raw.usageQuotaNotificationsV1).toMatchObject({ pace: true }));
        await alerts.pressByTestIdAsync('settings-usage-pace-target:0.75');
        await waitForHomeGovernance(() => expect(raw.usagePacingTargetsV1).toEqual([expect.objectContaining({ utilizationFraction: 0.75 })]));
        expect(approvalFor('session.providerLimits.alertPace')).toBeUndefined();
        expect(approvalFor('session.providerLimits.personalPaceTarget')).toBeUndefined();
        await alerts.unmount();
    });

    const poolPaceAnchor = 'session.providerLimits.poolPaceTarget';
    const claudePool = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, groupId: 'team' };
    const codexPool = { service: { pluginId: 'happier.agent.codex', localId: 'codex-subscription' }, groupId: 'team' };

    async function renderPoolPace(
        groups: readonly (typeof claudePool & { memberIds?: readonly string[] })[],
        targets: unknown[] = [],
    ) {
        const profile = AccountProfileSchema.parse({ id: 'usage-account', connectedAccountGroupsV4: groups.map(({ memberIds = [], ...ref }) => ({
            v: 1, ref, incarnation: 'team:1', displayName: 'Team', policy: {},
            activeConnectedAccountId: null, generation: 1, runtimeStateRevision: 1, state: {},
            createdAt: 0, updatedAt: 0,
            members: memberIds.map(connectedAccountId => ({ v: 1, connectedAccountId, state: {}, createdAt: 0, updatedAt: 0 })),
        })) });
        harness.answer(serverId, '/v1/account/profile', { body: profile });
        storage.getState().applyProfile(profile);
        raw.actionsSettingsV1 = { v: 1, actions: {} };
        raw.usagePacingTargetsV1 = targets;
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderScreen(<UsageCapacityAlertsSettingsGroup />);
        const invoke = await renderHook(() => useMountedActionExecution({ serverId, accountId: 'usage-account' }));
        const read = () => invoke.getCurrent().execute('settings.get', { anchor: poolPaceAnchor });
        return { screen, invoke, read };
    }

    it('names same-name pools by service and applies and clears each qualified pace target', async () => {
        const { screen, invoke, read } = await renderPoolPace([claudePool, codexPool]);
        const { connectedEntitySubjectKeyV1 } = await import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1');
        const prefix = (group: typeof claudePool) => `settings-usage-pool-pace-target-${connectedEntitySubjectKeyV1({ kind: 'group', ...group })}`;
        try {
            const names = screen.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityRole === 'radiogroup'
                && node.props.accessibilityLabel?.includes('Team')).map(node => node.props.accessibilityLabel);
            expect(names).toEqual([expect.stringMatching(/Claude.*Team/i), expect.stringMatching(/Codex.*Team/i)]);
            for (const name of names) expect(screen.findAllByProps({ children: name }).length).toBeGreaterThan(0);
            await screen.pressByTestIdAsync(`${prefix(claudePool)}:0.75`);
            await waitForHomeGovernance(() => expect(raw.usagePacingTargetsV1).toEqual([
                expect.objectContaining({ scope: { kind: 'pool', group: claudePool }, utilizationFraction: 0.75 }),
            ]));
            await screen.pressByTestIdAsync(`${prefix(codexPool)}:0.5`);
            await waitForHomeGovernance(() => expect(raw.usagePacingTargetsV1).toEqual([
                expect.objectContaining({ scope: { kind: 'pool', group: claudePool }, utilizationFraction: 0.75 }),
                expect.objectContaining({ scope: { kind: 'pool', group: codexPool }, utilizationFraction: 0.5 }),
            ]));
            expect(await read()).toMatchObject({ ok: true, result: { value: [
                { group: claudePool, utilizationFraction: 0.75 }, { group: codexPool, utilizationFraction: 0.5 },
            ] } });
            await screen.pressByTestIdAsync(`${prefix(claudePool)}:off`);
            await waitForHomeGovernance(() => expect(raw.usagePacingTargetsV1).toEqual([
                expect.objectContaining({ scope: { kind: 'pool', group: codexPool }, utilizationFraction: 0.5 }),
            ]));
            expect(await read()).toMatchObject({ ok: true, result: { value: [{ group: codexPool, utilizationFraction: 0.5 }] } });
        } finally {
            await invoke.unmount();
            await screen.unmount();
        }
    });

    it('distinguishes same-name pools in one service using their existing account counts', async () => {
        const { screen, invoke } = await renderPoolPace([
            { ...claudePool, memberIds: ['work'] },
            { ...claudePool, groupId: 'team-other', memberIds: ['work', 'personal'] },
        ]);
        try {
            const names = screen.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityRole === 'radiogroup'
                && node.props.accessibilityLabel?.includes('Team')).map(node => node.props.accessibilityLabel);
            expect(names).toEqual([
                expect.stringMatching(/Claude.*Team.*1 account$/i),
                expect.stringMatching(/Claude.*Team.*2 accounts$/i),
            ]);
            for (const name of names) expect(screen.findAllByProps({ children: name }).length).toBeGreaterThan(0);
        } finally {
            await invoke.unmount();
            await screen.unmount();
        }
    });

    it('shows the same effective target as the mounted Action for legacy repeated pool records', async () => {
        const scope = { kind: 'pool', group: claudePool };
        const { screen, invoke, read } = await renderPoolPace([claudePool], [
            { id: 'older', scope, utilizationFraction: 0.5 }, { id: 'newer', scope, utilizationFraction: 0.75 },
        ]);
        try {
            const radios = screen.findAll(node => typeof node.type === 'string'
                && node.props.accessibilityRole === 'radio' && node.props.testID?.startsWith('settings-usage-pool-pace-target-'));
            expect(radios.filter(node => node.props.accessibilityState?.checked).map(node => node.props.accessibilityLabel)).toEqual(['75%']);
            expect(await read()).toMatchObject({ ok: true, result: { value: [{ group: claudePool, utilizationFraction: 0.75 }] } });
        } finally {
            await invoke.unmount();
            await screen.unmount();
        }
    });

    it('keeps an Action-written 74.9% distinct from the exact 75% pool preset', async () => {
        const { screen, invoke, read } = await renderPoolPace([claudePool]);
        const radio = (label: string) => screen.findAll(node => typeof node.type === 'string'
            && node.props.accessibilityRole === 'radio' && node.props.testID?.startsWith('settings-usage-pool-pace-target-')
            && node.props.accessibilityLabel === label)[0];
        try {
            const value = { group: claudePool, utilizationFraction: 0.749 };
            await act(async () => {
                expect(await invoke.getCurrent().execute('settings.set', { anchor: poolPaceAnchor, value })).toMatchObject({ ok: true });
            });
            expect(await read()).toMatchObject({ ok: true, result: { value: [value] } });
            expect(radio('74.9%')?.props.accessibilityState?.checked).toBe(true);
            expect(radio('75%')?.props.accessibilityState?.checked).toBe(false);
            await screen.pressByTestIdAsync(radio('75%')!.props.testID);
            await waitForHomeGovernance(() => expect(radio('75%')?.props.accessibilityState?.checked).toBe(true));
            expect(await read()).toMatchObject({ ok: true, result: { value: [{ ...value, utilizationFraction: 0.75 }] } });
        } finally {
            await invoke.unmount();
            await screen.unmount();
        }
    });

    it('opens the pool reason from the foreground model picker', async () => {
        const entry = createResolvedAgentCatalogEntryFixture({ agentId: 'claude' });
        const declaration = entry.connectedAccounts[0]!;
        expect(entry.identity).toBeTruthy();
        expect(declaration).toBeTruthy();
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
        const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><ForegroundPickerControl /><SessionModelRoutingHint entry={entry} machineId={null} connectedServices={routingPoolBindings(declaration.service, 'fallbacks')} /></InjectedAuthProvider>);
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-model-routing-hint.hide')).toBeTruthy());

        const reason = t('usage.board.plans.pooledValueMissingWitness');
        const details = 'session-model-routing-hint.pooledValueDetails-header';
        const estimateSlots = () => screen.findAll(node => typeof node.type === 'string'
            && /pooledUnusedValue|pooledEstimate/.test(node.props.testID ?? ''));
        expect(estimateSlots()).toHaveLength(0);
        expect(screen.getTextContent()).not.toContain(reason);
        await screen.pressByTestIdAsync(details);
        expect(screen.getTextContent()).toContain(reason);
        expect(estimateSlots()).toHaveLength(0);
        await screen.pressByTestIdAsync(details);
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(details)?.props.accessibilityState?.expanded).toBe(false));
        await screen.unmount();
    });

    it('keeps a picker dismissal on this device when the picker reopens, without changing the Account preference', async () => {
        const entry = createResolvedAgentCatalogEntryFixture({ agentId: 'claude' });
        const declaration = entry.connectedAccounts[0]!;
        expect(entry.identity).toBeTruthy();
        const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
        const renderHint = () => renderScreen(<InjectedAuthProvider credentials={credentials}>
            <SessionModelRoutingHint entry={entry} machineId={null} connectedServices={routingPoolBindings(declaration.service, 'fallbacks')} />
        </InjectedAuthProvider>);
        const hide = 'session-model-routing-hint.hide';
        const screen = await renderHint();
        try {
            await waitForHomeGovernance(() => expect(screen.findByTestId(hide)).toBeTruthy());
            await screen.pressByTestIdAsync(hide);
            expect(screen.findAllByTestId(hide)).toHaveLength(0);
            expect(approvalFor('session.providerLimits.routingHints')).toBeUndefined();
            expect(storage.getState().settings.usageRoutingHintsEnabled).toBe(true);
            expect(raw.usageRoutingHintsEnabled).toBe(true);
        } finally { await screen.unmount(); }
        const reopened = await renderHint();
        try {
            expect(reopened.findAllByTestId(hide)).toHaveLength(0);
        } finally { await reopened.unmount(); }

        raw.actionsSettingsV1 = { v: 1, actions: {} };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const settings = await renderScreen(<ProviderUsageGaugeSettingsGroup />);
        try {
            const toggle = 'settings-session-providerUsageGauge-routingHints';
            await settings.pressByTestIdAsync(toggle);
            await waitForHomeGovernance(() => expect(raw.usageRoutingHintsEnabled).toBe(false));
            await settings.pressByTestIdAsync(toggle);
            await waitForHomeGovernance(() => expect(raw.usageRoutingHintsEnabled).toBe(true));
            const shown = await renderHint();
            try {
                await waitForHomeGovernance(() => expect(shown.findByTestId(hide)).toBeTruthy());
            } finally { await shown.unmount(); }
        } finally { await settings.unmount(); }
    });

    it.each(['transport', 'connected_account_daemon_owner_unavailable', 'connected_account_daemon_runtime_unavailable'] as const)(
        'distinguishes a failed routing read (%s) and recovers when the picker closes and reopens', async failure => {
        const entry = createResolvedAgentCatalogEntryFixture({ agentId: 'claude' });
        const declaration = entry.connectedAccounts[0]!;
        const group = { service: declaration.service, groupId: 'fallbacks' };
        const selected = { profileId: 'second-member', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: null };
        const fallback = { ...selected, profileId: 'first-member', priority: 2 };
        const response = ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group, observedAtMs: 1,
            selection: { selected, reason: 'selected', excluded: [], decisionTrace: {
                activeProfileId: selected.profileId, reason: 'selected', strategy: 'least_limited', selectionBasis: 'preference', sticky: false,
                orderedEligibleCandidates: [selected, fallback], candidates: [
                    { profileId: selected.profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent: 75 } },
                    { profileId: fallback.profileId, decision: 'eligible', quotaEvidence: { status: 'fresh', remainingPercent: 20 } },
                ],
            } },
        });
        let requests = 0;
        // Machine RPC is the network boundary; routing reads, Action admission and U3 validation stay real.
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            expect(input.method).toBe(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD);
            input.onIssued?.();
            if (++requests === 1) {
                if (failure === 'transport') throw new Error('RPC discovery temporarily unavailable');
                return ConnectedServicePoolSelectionGetResponseV1Schema.parse({ status: 'unavailable', code: failure }) as R;
            }
            return response as R;
        });
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
            const { buildSessionAgentPickerDetailContent } = await import('@/components/sessions/agentPicker/buildSessionAgentPickerDetailContent');
            const detail = buildSessionAgentPickerDetailContent({
                backendTarget: { kind: 'backend', backendId: 'claude' }, agentCatalogEntry: entry, runtimeCarrierAgentId: 'claude',
                selectedMachineId: 'routing-machine', capabilityServerId: serverId, cwd: null, settings: storage.getState().settings,
                connectedServices: routingPoolBindings(group.service, group.groupId), selection: { modelId: 'default', sessionModeId: null, configOverrides: {} },
                onSelectionChange() {},
            });
            const content = <InjectedAuthProvider credentials={credentials}>{detail}</InjectedAuthProvider>;
            const screen = await renderScreen(content);
            await waitForHomeGovernance(() => expect(screen.findAllByProps({ children: t('usage.board.plans.hintReadFailed') }).length).toBeGreaterThan(0));
            if (failure !== 'transport') {
                await screen.pressByTestIdAsync('session-model-routing-hint.fallbacks.technicalDetails');
                expect(screen.getTextContent()).toContain(failure);
            }
            expect(screen.findAllByProps({ children: t('usage.board.plans.hintUnavailable') })).toHaveLength(0);
            expect(requests).toBe(1);
            await screen.unmount();
            const reopened = await renderScreen(content);
            await waitForHomeGovernance(() => expect(reopened.findAllByProps({ children: t('usage.board.plans.cellLeft', { percent: '75%' }) }).length).toBeGreaterThan(0));
            expect(reopened.findAllByProps({ children: t('usage.board.plans.hintReadFailed') })).toHaveLength(0);
            expect(requests).toBe(2);
            await reopened.unmount();
        } finally { rpc.mockRestore(); }
    });

    it.each([[75, 'neutral'], [5, 'warning']] as const)('meters the used-first account with %i percent left in the %s tone', async (remainingPercent, tone) => {
        const entry = createResolvedAgentCatalogEntryFixture({ agentId: 'claude' });
        const group = { service: entry.connectedAccounts[0]!.service, groupId: 'fallbacks' };
        const selected = { profileId: 'first-member', priority: 1, createdAtMs: 1, enabled: true, leastLimitedScore: null };
        const response = ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group, observedAtMs: 1,
            selection: { selected, reason: 'selected', excluded: [], decisionTrace: {
                activeProfileId: selected.profileId, reason: 'selected', strategy: 'priority', selectionBasis: 'preference', sticky: false,
                orderedEligibleCandidates: [selected], candidates: [
                    { profileId: selected.profileId, decision: 'selected', quotaEvidence: { status: 'fresh', remainingPercent } },
                ],
            } },
        });
        // Machine RPC is the network boundary; the routing read and its presentation stay real.
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            input.onIssued?.();
            return response as R;
        });
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
            const screen = await renderScreen(<InjectedAuthProvider credentials={credentials}><SessionModelRoutingHint
                entry={entry} serverId={serverId} machineId="routing-machine"
                connectedServices={routingPoolBindings(group.service, group.groupId)} /></InjectedAuthProvider>);
            const meterId = 'session-model-routing-hint.fallbacks.meter';
            await waitForHomeGovernance(() => expect(screen.findByTestId(meterId)).toBeTruthy());
            expect(screen.findByType(MeterBar).props).toMatchObject({ testID: meterId, tone, fillFraction: remainingPercent / 100 });
            await screen.unmount();
        } finally { rpc.mockRestore(); }
    });

    it('updates selection and preserves a typed refusal while the same picker is open', async () => {
        const entry = createResolvedAgentCatalogEntryFixture({ agentId: 'claude' });
        const group = { service: entry.connectedAccounts[0]!.service, groupId: 'fallbacks' };
        const member = (profileId: string, priority: number) => ({
            profileId, priority, createdAtMs: 1, enabled: true, leastLimitedScore: null,
        });
        const response = (selectedId: string, otherId: string, remainingPercent: number | null) => {
            const selected = member(selectedId, 1);
            const sticky = remainingPercent === null;
            return ConnectedServicePoolSelectionGetResponseV1Schema.parse({ group, observedAtMs: remainingPercent ?? 1,
                selection: { selected, reason: 'selected', excluded: [], decisionTrace: {
                    activeProfileId: selectedId, reason: 'selected', strategy: 'least_limited',
                    selectionBasis: sticky ? 'active_stickiness' : 'preference', sticky,
                    orderedEligibleCandidates: [selected, member(otherId, 2)], candidates: [
                        { profileId: selectedId, decision: 'selected', quotaEvidence: remainingPercent === null
                            ? { status: 'stale_or_missing' } : { status: 'fresh', remainingPercent } },
                        { profileId: otherId, decision: 'eligible', quotaEvidence: { status: 'fresh', remainingPercent: 5 } },
                    ],
                } },
            });
        };
        let selection = response('first-member', 'second-member', null);
        const quotaChanges = buildProviderAccountUsageMaterialChangesV1('paug_v1_firstmember');
        const publishQuotaChange = () => publishHomeAccountChangeWake(serverId, {
            t: 'account-change',
            changeKinds: ['account'],
            entityIds: quotaChanges.map(change => change.entityId),
        }, 'socket');
        const rpc = vi.spyOn(machineRpc, 'machineRpcWithServerScope').mockImplementation(async <R, A>(input: ServerScopedMachineRpcParams<A>) => {
            expect(input.method).toBe(CONNECTED_SERVICE_POOL_SELECTION_RPC_METHOD);
            input.onIssued?.();
            const request = ConnectedServicePoolSelectionGetRequestV1Schema.parse(input.payload);
            return (request.modelId === 'other-model' ? response('first-member', 'second-member', 63) : selection) as R;
        });
        try {
            const credentials = await TokenStorage.getCredentialsForServerUrl('https://usage-settings.test');
            const picker = (modelId: string) => <InjectedAuthProvider credentials={credentials}><SessionModelRoutingHint
                entry={entry} serverId={serverId} machineId="routing-machine" modelId={modelId}
                connectedServices={routingPoolBindings(group.service, group.groupId)} />
            </InjectedAuthProvider>;
            const screen = await renderScreen(picker('first-model'));
            const matchingReading = (percent: string) => screen.findAllByProps({ children: t('usage.board.plans.cellLeft', { percent }) });
            const staleStickyReading = [t('usage.board.plans.whyEvidenceMissing'), t('usage.board.plans.hintSticky')].join(' · ');
            const missingReading = () => screen.findAllByProps({ children: staleStickyReading });
            try {
                await waitForHomeGovernance(() => expect(missingReading().length).toBeGreaterThan(0));
                expect(missingReading().every(text => text.props.numberOfLines === undefined)).toBe(true);
                selection = response('first-member', 'second-member', 75);
                await act(async () => { publishQuotaChange(); });
                await waitForHomeGovernance(() => expect(matchingReading('75%').length).toBeGreaterThan(0));
                expect(missingReading()).toHaveLength(0);
                selection = response('second-member', 'first-member', 90);
                await act(async () => { publishQuotaChange(); });
                await waitForHomeGovernance(() => expect(matchingReading('90%').length).toBeGreaterThan(0));
                expect(matchingReading('75%')).toHaveLength(0);

                const errorCode = 'connected_account_daemon_owner_unavailable';
                selection = ConnectedServicePoolSelectionGetResponseV1Schema.parse({ status: 'unavailable', code: errorCode });
                await act(async () => { publishQuotaChange(); });
                await waitForHomeGovernance(() => expect(matchingReading('90%')).toHaveLength(0));
                const details = screen.findByTestId('session-model-routing-hint.fallbacks.technicalDetails');
                expect(details).toBeTruthy();
                expect(screen.findAllByProps({ children: errorCode })).toHaveLength(0);
                await screen.pressByTestIdAsync('session-model-routing-hint.fallbacks.technicalDetails');
                expect(screen.findAllByProps({ children: errorCode }).length).toBeGreaterThan(0);

                await screen.update(picker('other-model'));
                await waitForHomeGovernance(() => expect(matchingReading('63%').length).toBeGreaterThan(0));
                expect(screen.findAllByProps({ children: errorCode })).toHaveLength(0);
            } finally { await screen.unmount(); }
        } finally { rpc.mockRestore(); }
    });

    it('does not persist partial night hours and withholds a complete range until approval', async () => {
        const screen = await renderNight();
        await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('23'); });
        expect(approvalFor('usage.nightHours')).toBeUndefined();
        expect(storage.getState().settings.usageNightHoursV1).toBeNull();
        raw.actionsSettingsV1 = { v: 1, actions: { 'settings.set': {
            disabledSurfaces: ['agent'], approvalRequiredSurfaces: ['ui'],
        } } };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const endHour = mountedReader!.readCurrentUiContext()!.commands.find(command =>
            command.title.endsWith(`${t('usage.board.howYouWork.nightEnd')}: ${formatUsageClockHour(7)}`));
        expect(endHour).toBeDefined();
        await act(async () => {
            expect(await createDefaultActionExecutor().execute(ACTION_ID_FAMILIES_V1.current_ui_context[1],
                { commandId: endHour!.id }, { surface: 'agent', authority: 'account_automation' })).toMatchObject({ ok: false });
        });
        expect(approvalFor('usage.nightHours')).toBeUndefined();
        expect(raw.usageNightHoursV1).toBeNull();
        await act(async () => { screen.findAllByType(DropdownMenu)[1]!.props.onSelect('7'); });
        expect(storage.getState().settings.usageNightHoursV1).toBeNull();
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageNightHoursV1).toEqual({ startHour: 23, endHour: 7 }));
        const retiredPress = screen.findAllByType(DropdownMenu)[0]!.props.onSelect;
        await act(async () => { await harness.switchAccount(serverId, 'other-account'); });
        const replacementHours = storage.getState().settings.usageNightHoursV1;
        await act(async () => { retiredPress('clear'); });
        expect(storage.getState().settings.usageNightHoursV1).toEqual(replacementHours);
        expect(raw.usageNightHoursV1).toEqual({ startHour: 23, endHour: 7 });
        await screen.unmount();
    });

    it('clears chosen night hours only after approval and discards a partial draft when the Account changes', async () => {
        raw.usageNightHoursV1 = { startHour: 23, endHour: 7 };
        storage.getState().applySettings(settingsParse(raw), ++version);
        const screen = await renderNight();
        await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('clear'); });
        await waitForHomeGovernance(() => expect(confirmationControl(screen, 'approve')).toBeTruthy());
        expect(storage.getState().settings.usageNightHoursV1).toEqual({ startHour: 23, endHour: 7 });
        await confirm(screen, 'reject');
        await waitForHomeGovernance(() => expect(screen.findAllByType(DropdownMenu).map(control => control.props.selectedId)).toEqual(['23', '7']));
        expect(storage.getState().settings.usageNightHoursV1).toEqual({ startHour: 23, endHour: 7 });
        await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('clear'); });
        await confirm(screen, 'approve');
        await waitForHomeGovernance(() => expect(storage.getState().settings.usageNightHoursV1).toBeNull());
        await act(async () => { screen.findAllByType(DropdownMenu)[0]!.props.onSelect('23'); });
        await act(async () => {
            await harness.switchAccount(serverId, 'other-account');
            storage.setState({ settingsScope: { serverId, accountId: 'other-account' } });
        });
        expect(screen.findAllByType(DropdownMenu).map(control => control.props.selectedId)).toEqual([null, null]);
        await screen.unmount();
    });
});
