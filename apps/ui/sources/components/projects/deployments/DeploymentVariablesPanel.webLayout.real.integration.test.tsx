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

it.each([[1440, 1], [1440, 3], [1440, 30], [390, 1], [390, 30]] as const)('shows every variable whole with what the platform holds at %d with %d', async (viewportWidth, count) => {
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
        const names = Array.from({ length: count }, (_unused, index) => `SETTING_${index + 1}`);
        const detail = { ...base, environment: { ...base.environment, serverId }, content: { ...base.content,
            bindings: names.map(name => ({ purpose: 'variable' as const, name, phase: 'runtime' as const,
                source: { kind: 'value' as const, value: 'https://storefront.example.com' } })) } };
        const targetLink = detail.targetLinks[0]!.targetLink;
        homes.answer(serverId, `GET /v1/deployments/environments/${detail.environment.id}`,
            { body: { ok: true, environment: detail.environment, targetLinks: [targetLink] } });
        const onlyThere = 'ANALYTICS_WRITE_KEY_FROM_THE_PLATFORM';
        await answerExternalActionAccountForHome(homes, serverId, { actionId: 'deployments.observation.get',
            machineId: detail.environment.controllerMachineId, tokenEpoch: 0,
            execute: () => ({ ok: true, environment: detail.environment, targetLink, providerVariables: { v: 1, variables: [...names, onlyThere].map(key => ({
                key, providerId: `fixture-${key}`, present: true, secret: false, owned: key !== onlyThere,
                drift: 'current', providerRevision: 'fixture-revision',
            })) }, credentialPrincipal: { kind: 'account', accountId: 'owner',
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
        // The page's scroller has a height of its own; its content column is as tall as the panel.
        await React.act(async () => root.render(
            <ListPresentationProvider value="page">
                <View style={{ height: 900, width: Math.min(viewportWidth, 680) }}><View><Page /></View></View>
            </ListPresentationProvider>,
        ));
        const viewport = { width: viewportWidth, height: 900 };
        const settle = (replay: () => Promise<void>) => React.act(replay);
        await measureWebLayout(host, { viewport, settle });
        await vi.waitFor(() => expect(host.textContent ?? '').toContain(onlyThere));
        const screenshotPath = process.env.HAPPIER_TEST_VARIABLES_SCREENSHOT;
        const layout = await measureWebLayout(host, { viewport, settle, texts: ['Platform', 'Used at', 'Runtime', 'On the platform', onlyThere, names[0]!],
            ...(screenshotPath ? { screenshotPath: `${screenshotPath}-${viewportWidth}-${count}.png` } : {}) });
        const table = layout.rect('project-deployments.environment.variables.table');
        let above = table.top;
        for (const name of names) {
            const row = layout.rect(`project-deployments.environment.variable.${name}`);
            const status = layout.rect(`project-deployments.environment.variables.provider.${name}`);
            expect.soft(row.top).toBeGreaterThanOrEqual(above);
            expect.soft(row.bottom).toBeLessThanOrEqual(table.bottom);
            expect.soft(status.height).toBeGreaterThan(0);
            expect.soft(status.top).toBeGreaterThanOrEqual(row.top);
            expect.soft(status.bottom).toBeLessThanOrEqual(row.bottom);
            expect.soft(status.right).toBeLessThanOrEqual(table.right);
            above = row.bottom;
        }
        // A name only the platform has stands with the others, after them.
        const there = layout.rect(`project-deployments.environment.variables.provider.${onlyThere}`);
        expect.soft(there.top).toBeGreaterThanOrEqual(above);
        expect.soft(there.bottom).toBeLessThanOrEqual(table.bottom);
        if (!phone) {
            const [header] = layout.textRects('Platform');
            expect(header).toBeDefined();
            expect(layout.textRects('Used at')).toHaveLength(1);
            // The long name reads whole on more than one line.
            expect(layout.textRects(onlyThere)[0]!.clipped).not.toBe(true);
            expect(layout.textRects(onlyThere)[0]!.height).toBeGreaterThan(layout.textRects(names[0]!)[0]!.height);
            // The platform's word stands under its header exactly as "Used at" does under its own.
            const usedAt = layout.textRects('Used at')[0]!.left - layout.textRects('Runtime')[0]!.left;
            expect(Math.abs(header!.left - layout.textRects('On the platform')[0]!.left - usedAt)).toBeLessThanOrEqual(1);
            expect(layout.rect(`project-deployments.environment.variable.${names[0]}`).height).toBeLessThanOrEqual(32);
            // Remove takes only what Happier holds: the platform's own name can't be selected.
            const pressX = (name: string) => React.act(async () => {
                const row = host.querySelector<HTMLElement>(`[data-testid="project-deployments.environment.variable.${name}"]`)!;
                row.focus();
                row.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true }));
            });
            const selectionBar = () => host.querySelector('[data-testid="project-deployments.environment.variables.selection"]');
            await pressX(onlyThere);
            expect(selectionBar()).toBeNull();
            await pressX(names[0]!);
            expect(selectionBar()).not.toBeNull();
        }
    } finally {
        await React.act(async () => root.unmount());
        host.remove();
        restoreLocks();
    }
}, 300_000);
