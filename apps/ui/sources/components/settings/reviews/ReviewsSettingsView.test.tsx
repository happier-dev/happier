import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS, RPC_ERROR_CODES } from '@happier-dev/protocol/rpc';
import { RpcError } from '@happier-dev/protocol/rpcErrors';

import { renderSettingsView as renderSettingsScreen } from '@/dev/testkit/harness/settingsViewHarness';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

const HOME_IDENTITY = 'srv_reviews_settings_target';

installSettingsViewCommonModuleMocks({
    router: async () => ({
        useRouter: () => ({ push: vi.fn() }),
        usePathname: () => '/settings/reviews',
        useLocalSearchParams: () => ({}),
    }),
    storage: 'real',
});

// Home HTTP and daemon Socket RPC are the boundaries; settings, selection and Actions stay real.
const { createProviderSettingsAccountHarness, createProviderSettingsHarness, installProviderSettingsRpcBoundary } = await import('@/dev/testkit/harness/providerSettingsHarness');
const { createMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { storage } = await import('@/sync/domains/state/storage');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { MACHINE_ADMINISTRATION_SELECTION_KEYS_V1 } = await import('@/sync/domains/machines/administration/selectionPreferences');
const { standardCleanup } = await import('@/dev/testkit/cleanup/standardCleanup');
const machine = createMachineFixture({ id: 'machine-target', activeAt: Date.now(), presenceProtocolVersion: 1,
    metadata: createMachineMetadataFixture({ displayName: 'Machine Target', host: 'target.local', platform: 'linux' }) });
const rpc = createProviderSettingsHarness({ machines: [machine] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
let accountRestored = false;

function viewSettings() {
    return settingsParse({ ...storage.getState().settings,
        'scm.diffSummary.enabled': false, 'scm.diffSummary.prefetch': false, 'scm.diffSummary.runnerV1': null });
}

async function restoreViewAccount() {
    if (accountRestored) return;
    await account.restore({ currentAccount: true, serverIdentityId: HOME_IDENTITY, machines: [machine], settings: viewSettings() });
    await account.selectMachine(account.serverId, machine.id, MACHINE_ADMINISTRATION_SELECTION_KEYS_V1.sourceControl);
    accountRestored = true;
}

async function renderView(element: React.ReactElement) {
    await restoreViewAccount();
    return renderSettingsScreen(element);
}

const [{ ReviewDetailHost }, { ReviewDetailView }] = await Promise.all([
    import('@/components/reviews/detail/ReviewDetailHost'),
    import('@/components/reviews/detail/ReviewDetailView'),
]);
const { ReviewsSettingsView } = await import('./ReviewsSettingsView');
const { AgentInputChipPickerPopover } = await import('@/components/sessions/agentInput/components/AgentInputChipPickerPopover');
const { LLM_TASK_RUNNER_AUTO_OPTION_ID } = await import('@/components/settings/llmTasks/LlmTaskRunnerPicker');

beforeEach(() => {
    accountRestored = false;
    rpc.reset();
    rpc.intercept(RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE, async () => {
        throw new RpcError('Unsupported projection', RPC_ERROR_CODES.METHOD_NOT_AVAILABLE);
    });
});

afterEach(async () => {
    standardCleanup();
    await account.reset();
});

describe('ReviewsSettingsView', () => {
    it('discovers the Review quality preference through the Settings Action', async () => {
        await restoreViewAccount();
        const { createDefaultActionExecutor } = await import('@/sync/ops/actions/defaultActionExecutor');
        const scope = storage.getState().settingsScope!;
        const result = await createDefaultActionExecutor().execute('settings.list', {
            pageId: 'reviews',
        }, { surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId });
        expect(result).toMatchObject({ ok: true, result: { items: expect.arrayContaining([
            expect.objectContaining({ anchor: 'sourceControl.reviewQualityAggregation', readable: true, writable: true,
                allowedValues: ['lowest', 'median'] }),
        ]) } });
    });

    it('shows why changing the Review quality preference is refused when the Settings Action is off', async () => {
        const { ActionsSettingsV1Schema } = await import('@happier-dev/protocol/actions/actionSettings');
        await account.restore({ currentAccount: true, serverIdentityId: HOME_IDENTITY, machines: [machine], settings: {
            ...viewSettings(), reviewQualityAggregation: 'lowest', actionsSettingsV1: ActionsSettingsV1Schema.parse({
                v: 1, actions: { 'settings.set': { disabledSurfaces: ['ui'] } },
            }),
        } });
        accountRestored = true;
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alert');
        const screen = await renderView(<ReviewsSettingsView />);
        try {
            await screen.pressByTestIdAsync('settings.reviews.reviewQualityAggregation:median');
            await vi.waitFor(() => expect(alert).toHaveBeenCalled());
            expect(storage.getState().settings.reviewQualityAggregation).toBe('lowest');
        } finally {
            await screen.unmount();
            alert.mockRestore();
        }
    });

    it('changes the open Review Host from the lowest score to the median through the mounted Settings control', async () => {
        const artifact: DecryptedArtifact = {
            id: 'quality-review', title: 'Quality Review', isDecrypted: true,
            header: { kind: 'review.v1', v: 1, reviewId: 'quality-review', title: 'Quality Review' },
            body: JSON.stringify({ v: 1, rounds: [{ ordinal: 1, state: 'completed', startedAt: 1, finishedAt: 2,
                reviewerIds: ['a', 'b'], runs: [], reviewerQuality: [
                    { reviewerId: 'a', score: 1, rationale: 'Problems remain' },
                    { reviewerId: 'b', score: 5, rationale: 'Ready' },
                ] }] }),
            access: 'owner', headerVersion: 1, bodyVersion: 1, seq: 1, createdAt: 1, updatedAt: 1,
        };
        await restoreViewAccount();
        const addressedScope = captureActiveServerAccountScopeLifetime()?.scope;
        if (!addressedScope) throw new Error('Expected the mounted Settings Account');
        rpc.intercept(RPC_METHODS.SCM_DIFF_SUMMARY_RESULT_LIST, async () => ({ success: true, results: [], count: 0, bytes: 0 }));
        const screen = await renderView(<>
            <ReviewsSettingsView />
            <ReviewDetailHost artifact={artifact} addressedScope={addressedScope} bodyState="ready" onRetry={() => {}} />
        </>);
        const readQuality = () => screen.tree.findByType(ReviewDetailView).props.quality;
        expect(readQuality()).toMatchObject({ aggregation: 'lowest', score: 1 });
        await screen.pressByTestIdAsync('settings.reviews.reviewQualityAggregation:median');
        await vi.waitFor(() => {
            expect(storage.getState().settings.reviewQualityAggregation).toBe('median');
            expect(readQuality()).toMatchObject({ aggregation: 'median', score: 3 });
        });
    });

    it('turns the other Walkthrough controls off while Explain changes is off', async () => {
        const screen = await renderView(React.createElement(ReviewsSettingsView));
        try {
            expect(screen.findByTestId('settings.reviews.outputLanguage')!.props.disabled).toBe(true);
            screen.pressRowByTitle('walkthroughSettings.enabled');
            await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.enabled']).toEqual(true));
            await vi.waitFor(() => expect(screen.findByTestId('settings.reviews.outputLanguage')!.props.disabled).toBeFalsy());
        } finally { await screen.unmount(); }
    });

    it('writes explicit explain preferences but does not offer prefetch without an eligible selected model', async () => {
        const screen = await renderView(React.createElement(ReviewsSettingsView));
        screen.pressRowByTitle('walkthroughSettings.enabled');
        screen.pressRowByTitle('walkthroughSettings.prefetch');
        await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.enabled']).toEqual(true));
        expect(storage.getState().settings['scm.diffSummary.prefetch']).toBe(false);
    });

    it('keeps the quality score, and only that, while source control operations are off', async () => {
        vi.stubEnv('EXPO_PUBLIC_HAPPIER_BUILD_FEATURES_DENY', 'scm.writeOperations');
        try {
            const screen = await renderView(<ReviewsSettingsView />);
            expect(screen.findRowByTitle('walkthroughSettings.qualityScoreTitle')).not.toBeNull();
            expect(screen.findRowByTitle('walkthroughSettings.enabled')).toBeNull();
            expect(screen.findRowByTitle('walkthroughSettings.saved')).toBeNull();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('saves the chosen summary model', async () => {
        const screen = await renderView(<ReviewsSettingsView />);
        const summaryPicker = screen.findAll(node => node.props?.task === 'scm_diff_summary' && typeof node.props?.onChange === 'function')[0]!
            .findAll(node => node.type === AgentInputChipPickerPopover)[0]!;
        await act(async () => { summaryPicker.props.onSelect(LLM_TASK_RUNNER_AUTO_OPTION_ID); });
        await vi.waitFor(() => expect(storage.getState().settings['scm.diffSummary.runnerV1'])
            .toEqual({ v: 1, mode: 'auto', permissionMode: 'read_only' }));
    });
});
