// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import 'fake-indexeddb/auto';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { installBrowserStorageLockBoundary } from '@/dev/testkit/harness/browserStorageLockBoundary';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router/build/react-navigation/native/index', async () => (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const routing = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock());
vi.mock('expo-router', () => routing.module);
vi.mock('socket.io-client', async original => (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(original));

installWebLayoutBridge();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);

it.each([1440, 768, 560, 390])('keeps the platform choices whole and pressable inside their own Variables row at %d', async viewportWidth => {
    const phone = viewportWidth < 480;
    const restoreLocks = installBrowserStorageLockBoundary();
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    try {
        await homes.reset();
        const serverId = await homes.addHome({ name: 'Variables', serverUrl: 'https://variables-layout.test',
            serverIdentityId: `srv_${'4'.repeat(32)}`, accountId: 'owner', currentAccount: true });
        const base = createDeploymentEnvironmentDetailV1();
        const bindings = ['LOG_LEVEL', 'PORT'].map(name => ({
            purpose: 'variable' as const, name, phase: 'runtime' as const, source: { kind: 'value' as const, value: 'sample' },
        }));
        const detail = { ...base, environment: { ...base.environment, serverId },
            content: { ...base.content, bindings } };
        const targetLink = detail.targetLinks[0]!.targetLink;
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`,
            { body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
            machineId: detail.environment.controllerMachineId, tokenEpoch: 0,
            execute: () => ({ ok: true, environment: detail.environment, targetLink, providerVariables: { v: 1, variables: [{
                key: 'LOG_LEVEL', providerId: 'fixture-variable', present: true, secret: false, owned: true,
                drift: 'changed', providerRevision: 'fixture-revision',
            }] }, credentialPrincipal: { kind: 'account', accountId: 'owner',
                purpose: { consumer: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, purpose: 'manage' },
                target: { kind: 'account', account: { service: { pluginId: 'happier.deploy-vercel', localId: 'vercel' }, accountId: 'credential' } },
            } }) });
        const lifetime = { scope: { serverId, accountId: 'owner' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
        const { createDeploymentActions } = await import('./deploymentActions');
        const setBindings = createDeploymentActions(lifetime, detail.environment.projectSourceId).setBindings;
        const { useEnvironmentSecretBindingsDraft } = await import('./useEnvironmentSecretBindingsDraft');
        const { DeploymentVariablesPanel } = await import('./DeploymentVariablesPanel');
        await import('@/sync/ops/actions/defaultActionExecutor');
        function Page() {
            const draft = useEnvironmentSecretBindingsDraft({ environmentId: detail.environment.id, lifetime,
                snapshot: { status: 'ready', value: detail, failure: null }, setBindings });
            return <DeploymentVariablesPanel draft={draft} phone={phone} environmentName={() => null} sealedOn={null}
                review={{ pendingId: null, request() {}, open() {} }} environmentId={detail.environment.id}
                projectSourceId={detail.environment.projectSourceId} providerTargetLinkId={targetLink.id} providerVariablesActive
                scope={lifetime.scope} lifetime={lifetime} />;
        }
        await React.act(async () => root.render(
            <ListPresentationProvider value="page">
                <View style={{ width: Math.min(viewportWidth, 900) }}><Page /></View>
            </ListPresentationProvider>,
        ));
        const viewport = { width: viewportWidth, height: 1000 };
        const settle = (replay: () => Promise<void>) => React.act(replay);
        await measureWebLayout(host, { viewport, settle });
        const choiceId = 'project-deployments.environment.variables.provider.LOG_LEVEL.keepTheirs';
        await vi.waitFor(() => expect(host.querySelector(`[data-testid="${choiceId}"]`), host.textContent ?? '').not.toBeNull());
        const screenshotPath = process.env.HAPPIER_TEST_VARIABLES_SCREENSHOT;
        const layout = await measureWebLayout(host, { viewport, settle,
            focusedTestId: choiceId, ...(screenshotPath ? { screenshotPath } : {}) });
        const choice = layout.rect(choiceId);
        const row = layout.rect('project-deployments.environment.variable.LOG_LEVEL');
        const nextRow = layout.rect('project-deployments.environment.variable.PORT');
        expect.soft(choice.top).toBeGreaterThanOrEqual(row.top);
        expect.soft(choice.bottom).toBeLessThanOrEqual(row.bottom);
        expect.soft(choice.bottom).toBeLessThanOrEqual(nextRow.top);
        // At rest: focusing a control scrolls a cut-off one into view.
        const resting = await measureWebLayout(host, { viewport, settle });
        const useOurs = resting.rect('project-deployments.environment.variables.provider.LOG_LEVEL.useOurs');
        const status = resting.rect('project-deployments.environment.variables.provider.LOG_LEVEL');
        const section = resting.rect('project-deployments.environment.variables');
        expect.soft(row.right).toBeLessThanOrEqual(section.right);
        for (const part of [status, useOurs, resting.rect(choiceId)]) {
            expect.soft(part.left).toBeGreaterThanOrEqual(row.left);
            expect.soft(part.right).toBeLessThanOrEqual(section.right);
        }
        expect.soft(row.right).toBeLessThanOrEqual(viewportWidth);
        expect(choice.receivesPointer).toBe(true);
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
        restoreLocks();
    }
}, 300_000);
