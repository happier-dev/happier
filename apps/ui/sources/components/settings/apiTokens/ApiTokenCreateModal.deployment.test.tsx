import * as React from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { API_TOKEN_CI_DEPLOY_ACTION_IDS_V1, API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import { createApiTokenSettingsControllerHarness, disposeApiTokenSettingsControllerHarnesses } from './apiTokenSettingsControllerTestHarness';
import type { CustomModalChromeConfig } from '@/modal';
import type { ApiTokenSettingsController } from './apiTokenSettingsController';
let ApiTokenCreateModal: typeof import('./ApiTokenCreateModal')['ApiTokenCreateModal'];

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('socket.io-client', async (importOriginal) =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

beforeAll(async () => {
    await import('@/sync/domains/state/storageStore');
    await import('@/sync/ops/actions/defaultActionExecutor');
}, 600_000);
afterEach(async () => {
    await standardCleanup();
    await disposeApiTokenSettingsControllerHarnesses();
});

// The platform shell owns chrome. Render its published footer without feeding
// mocked layout objects back into the content, as in the token owner's tests.
async function renderDeploymentModal(controller: ApiTokenSettingsController, title: string) {
    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const screen = await renderScreen(<ApiTokenCreateModal controller={controller} deploymentTitle={title}
        onClose={() => {}} setChrome={setChrome} />);
    return { screen, async footer() {
        const chrome = setChrome.mock.calls.at(-1)?.[0];
        if (chrome?.kind !== 'card') throw new Error('Expected token modal chrome');
        return await renderScreen(<>{chrome.footer}</>);
    } };
}

it('creates only the selected Environment deployment grant while allowing its saved Ask choice', async () => {
    const { controller, requests } = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
    ({ ApiTokenCreateModal } = await import('./ApiTokenCreateModal'));
    await controller.refreshEncryptionAvailability();
    controller.setCreateDraft({ label: 'Staging CI', expiryPreset: '90d', access: 'limited', grant: {
        ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1] },
        targets: { sessions: [], machines: [], environments: ['env-staging'] }, deployApproval: 'automatic',
    } });
    const { screen, footer } = await renderDeploymentModal(controller, 'Staging');
    expect(screen.findByTestId('settings-api-tokens-access:full')).toBeNull();
    await (await footer()).pressByTestIdAsync('settings-api-tokens-create-continue');
    expect(screen.findByTestId('api-token-grant-actions')).toBeNull();
    expect(screen.findByTestId('api-token-grant-targets')).toBeNull();
    await screen.pressByTestIdAsync('api-token-grant-deploy-approval:ask');
    // A real press hands its event to the button's action.
    const submit = (await footer()).findByTestId('settings-api-tokens-create-submit')!;
    await React.act(async () => { await submit.props.onPress({ nativeEvent: {} }); });
    await waitForTestEvent(controller.subscribe, () => { expect(controller.getState().reveal?.token).toBeTruthy(); });
    const request = requests.find(row => row.path.endsWith('/create'));
    expect(Date.parse(String(request?.body.expiresAt))).toBeGreaterThan(Date.now());
    expect(request?.body.grant).toEqual({ ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1] },
        targets: { sessions: [], machines: [], environments: ['env-staging'] },
    });
    expect(controller.getState().reveal?.token).toBeTruthy();
    expect(request?.body.encryption).toBeUndefined();
    expect(request?.body.authorizeUnattendedTeamAccess).not.toBe(true);
});

it('gives the token only the work the person turns on, and keeps listing it for its Environment', async () => {
    const { controller, requests, scope } = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
    ({ ApiTokenCreateModal } = await import('./ApiTokenCreateModal'));
    await controller.refreshEncryptionAvailability();
    controller.setCreateDraft({ label: 'Staging CI', expiryPreset: '90d', access: 'limited', grant: {
        ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1] },
        targets: { sessions: [], machines: [], environments: ['env-staging'] }, deployApproval: 'automatic',
    } });
    const { screen, footer } = await renderDeploymentModal(controller, 'Staging');
    await (await footer()).pressByTestIdAsync('settings-api-tokens-create-continue');
    const toggle = async (id: string, value: boolean) => await React.act(async () => {
        screen.findByTestId(`settings-api-tokens-ci-allow:${id}`)!.props.onValueChange(value);
    });
    for (const id of ['deployments.rollback', 'deployments.restart', 'deployments.backups.run']) {
        expect(screen.findByTestId(`settings-api-tokens-ci-allow:${id}`)!.props.value).toBe(false);
    }
    await toggle('deployments.rollback', true);
    await toggle('deployments.restart', true);
    await toggle('deployments.restart', false);
    await (await footer()).pressByTestIdAsync('settings-api-tokens-create-submit');
    await waitForTestEvent(controller.subscribe, () => { expect(controller.getState().reveal?.token).toBeTruthy(); });
    const request = requests.find(row => row.path.endsWith('/create'));
    expect(request?.body.grant).toMatchObject({ targets: { sessions: [], machines: [], environments: ['env-staging'] },
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1, 'deployments.rollback'] } });
    const tokenId = controller.getState().reveal!.apiToken.tokenId;
    controller.clearReveal();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account lifetime');
    const { DeploymentCiSheet } = await import('@/components/projects/deployments/DeploymentCiToken');
    const sheet = await renderScreen(<DeploymentCiSheet controller={controller} onClose={() => {}}
        input={{ environmentId: 'env-staging', name: 'Staging',
            serverIdentityId: scope.serverId, serverApiUrl: 'https://home.example.test', scope, lifetime }} />);
    await waitForTestEvent(sheet.subscribe, () => {
        expect(sheet.findByTestId(`settings-api-tokens-row:${tokenId}`)).not.toBeNull();
    });
});

it('says before creating a token that CI cannot deploy for an encrypted Account', async () => {
    const { controller, requests, scope, lifetime } = await createApiTokenSettingsControllerHarness({ mode: 'e2ee' });
    const { DeploymentCiSheet } = await import('@/components/projects/deployments/DeploymentCiToken');
    const { createApiTokenModalLifecycle } = await import('./showApiTokenCreateModal');
    const { Modal } = await import('@/modal');
    const lifecycle = createApiTokenModalLifecycle(controller, Modal, controller.retire);
    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const screen = await renderScreen(<DeploymentCiSheet controller={controller} onClose={lifecycle.onHostUnmount} setChrome={setChrome}
        input={{ environmentId: 'env-production', name: 'Production',
            serverIdentityId: scope.serverId, serverApiUrl: 'https://home.example.test', scope, lifetime }} />);
    await React.act(async () => {
        await waitForTestEvent(controller.subscribe, controller.getState, state =>
            state.phase === 'ready' && state.encryptionAvailability === 'ready');
    });
    expect(screen.findByTestId('project-deployments.environment.ci.encrypted-account')).not.toBeNull();
    expect(screen.findByTestId('settings-api-tokens-create-label')).toBeNull();
    expect(screen.findByTestId('project-deployments.environment.ci.step')).toBeNull();
    const chrome = setChrome.mock.calls.at(-1)?.[0];
    if (chrome?.kind !== 'card') throw new Error('Expected the CI sheet chrome');
    expect((await renderScreen(<>{chrome.footer}</>)).getTextContent()).not.toContain('settingsApiTokens.create.submit');
    expect(requests.some(row => row.path.endsWith('/create'))).toBe(false);
});

it('reopens an existing Environment token as its nonsecret summary and CI step', async () => {
    const { controller, requests, scope } = await createApiTokenSettingsControllerHarness({ mode: 'plain' });
    await controller.refreshEncryptionAvailability();
    controller.setCreateDraft({ label: 'Staging CI', expiryPreset: '90d', access: 'limited', grant: {
        ...API_TOKEN_FULL_GRANT_V1,
        actions: { families: [], ids: [...API_TOKEN_CI_DEPLOY_ACTION_IDS_V1] },
        targets: { sessions: [], machines: [], environments: ['env-staging'] }, deployApproval: 'automatic',
    } });
    await controller.createToken();
    const revealed = controller.getState().reveal!;
    expect(revealed.token).toBeTruthy();
    controller.clearReveal();
    const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) throw new Error('Missing fixture Account lifetime');
    const { DeploymentCiSheet } = await import('@/components/projects/deployments/DeploymentCiToken');
    const screen = await renderScreen(<DeploymentCiSheet controller={controller} onClose={() => {}}
        input={{ environmentId: 'env-staging', name: 'Staging',
            serverIdentityId: scope.serverId, serverApiUrl: 'https://home.example.test', scope, lifetime }} />);
    await waitForTestEvent(screen.subscribe, () => {
        expect(screen.findByTestId(`settings-api-tokens-row:${revealed.apiToken.tokenId}`)).not.toBeNull();
        expect(screen.findByTestId('project-deployments.environment.ci.step')).not.toBeNull();
    });
    expect(JSON.stringify(screen.tree.toJSON())).not.toContain(revealed.token);
    expect(screen.findByTestId('settings-api-tokens-create-label')).toBeNull();
    expect(requests.filter(row => row.path.endsWith('/create'))).toHaveLength(1);
});
