import * as React from 'react';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { buildApiTokenDeploymentVersionAnswerGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { createApiTokenSettingsControllerHarness, disposeApiTokenSettingsControllerHarnesses } from '@/components/settings/apiTokens/apiTokenSettingsControllerTestHarness';
import { renderScreen, standardCleanup, waitForTestEvent } from '@/dev/testkit';
import type { CustomModalChromeConfig } from '@/modal';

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

it('makes, shows once, lists and removes the plain key of one Environment on an encrypted Account', async () => {
    const { controller, requests, scope } = await createApiTokenSettingsControllerHarness({ mode: 'e2ee' });
    const { AppServerKeySheet } = await import('./AppServerKey');
    await controller.refreshEncryptionAvailability();
    const draftFor = (id: string) => controller.setCreateDraft({ label: `App server ${id}`, expiryPreset: '90d', access: 'limited', grant: buildApiTokenDeploymentVersionAnswerGrantV1(id) });
    draftFor('env-other');
    await controller.createToken();
    const otherId = controller.getState().reveal!.apiToken.tokenId;
    controller.clearReveal();
    draftFor('env-test');

    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const footer = async () => {
        const chrome = setChrome.mock.calls.at(-1)?.[0];
        if (chrome?.kind !== 'card') throw new Error('Expected the key sheet');
        return await renderScreen(<>{chrome.footer}</>);
    };
    const app = { environmentId: 'env-test', environmentName: 'Test', homeUrl: 'https://home.example.test/', scope };
    const screen = await renderScreen(<AppServerKeySheet controller={controller} app={app} onClose={() => {}} setChrome={setChrome} />);
    // The key of another Environment does not count: this one has none, so the sheet asks for a name and an end.
    await waitForTestEvent(screen.subscribe, () => { expect(screen.findByTestId('settings-api-tokens-create-label')).not.toBeNull(); });
    expect(screen.findByTestId('settings-api-tokens-access:full')).toBeNull();
    const submit = (await footer()).findByTestId('settings-api-tokens-create-submit')!;
    await React.act(async () => { await submit.props.onPress({ nativeEvent: {} }); });
    await waitForTestEvent(controller.subscribe, () => { expect(controller.getState().reveal?.token).toBeTruthy(); });

    const { token, apiToken } = controller.getState().reveal!;
    expect(token).toMatch(/^hap_v1_/);
    const sent = requests.filter((row) => row.path.endsWith('/create')).at(-1)!.body;
    expect(sent.encryption).toBeUndefined();
    expect(sent.grant).toEqual(buildApiTokenDeploymentVersionAnswerGrantV1('env-test'));
    await waitForTestEvent(screen.subscribe, () => { expect(screen.findByTestId('visitor-app-key.code')).not.toBeNull(); });
    const code = String(screen.findByTestId('visitor-app-key.code')!.props.children);
    expect(code).toContain('https://home.example.test/v1/deployments/environments/env-test/versions/answer');
    expect(code).not.toContain(token);
    await screen.unmount();
    controller.clearReveal();

    const again = await renderScreen(<AppServerKeySheet controller={controller} app={app} onClose={() => {}} setChrome={setChrome} />);
    await waitForTestEvent(again.subscribe, () => { expect(again.findByTestId(`visitor-app-key.row:${apiToken.tokenId}`)).not.toBeNull(); });
    expect(again.findByTestId(`visitor-app-key.row:${otherId}`)).toBeNull();
    expect(again.getTextContent()).not.toContain(token);
});

it('offers the Team access choice only after the Home says the key needs it', async () => {
    const { controller, requests, scope } = await createApiTokenSettingsControllerHarness({ mode: 'plain', failure: 'team-authentication-required' });
    const { AppServerKeySheet } = await import('./AppServerKey');
    await controller.refreshEncryptionAvailability();
    controller.setCreateDraft({ label: 'App server', expiryPreset: '90d', access: 'limited', grant: buildApiTokenDeploymentVersionAnswerGrantV1('env-test') });
    const setChrome = vi.fn<(chrome: CustomModalChromeConfig | null) => void>();
    const screen = await renderScreen(<AppServerKeySheet controller={controller} onClose={() => {}} setChrome={setChrome}
        app={{ environmentId: 'env-test', environmentName: 'Test', homeUrl: 'https://home.example.test', scope }} />);
    const create = async () => {
        const chrome = setChrome.mock.calls.at(-1)?.[0];
        if (chrome?.kind !== 'card') throw new Error('Expected the key sheet');
        const submit = (await renderScreen(<>{chrome.footer}</>)).findByTestId('settings-api-tokens-create-submit')!;
        await React.act(async () => { await submit.props.onPress({ nativeEvent: {} }); });
    };
    await waitForTestEvent(screen.subscribe, () => { expect(screen.findByTestId('settings-api-tokens-create-label')).not.toBeNull(); });
    const choice = () => screen.findByTestId('settings-api-tokens-unattended-team-access');
    expect(choice()).toBeNull();
    await create();
    await waitForTestEvent(screen.subscribe, () => { expect(choice()).not.toBeNull(); });
    expect(controller.getState().reveal).toBeNull();
    await React.act(async () => { choice()!.props.onValueChange(true); });
    await create();
    await waitForTestEvent(controller.subscribe, () => { expect(controller.getState().reveal?.token).toBeTruthy(); });
    expect(requests.filter((row) => row.path.endsWith('/create')).map((row) => row.body.authorizeUnattendedTeamAccess)).toEqual([undefined, true]);
});
