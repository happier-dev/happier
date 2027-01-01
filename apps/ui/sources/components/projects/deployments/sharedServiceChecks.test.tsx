import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDeploymentReadControllerV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { createDeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSharedHealthItemFixture } from '@/dev/testkit/fixtures/sharedServiceCheckFixtures';
import { createTelemetryCollectorActionBoundary } from '@/dev/testkit/harness/telemetryCollectorActionBoundary';
import {
    createProviderSettingsAccountHarness,
    createProviderSettingsHarness,
    installProviderSettingsRpcBoundary,
} from '@/dev/testkit/harness/providerSettingsHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const route = vi.hoisted(() => ({ params: {} as Record<string, string> }));
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({
    params: () => route.params,
}).module);

const rpc = createProviderSettingsHarness({ machines: [] });
installProviderSettingsRpcBoundary(rpc);
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const { storage } = await import('@/sync/domains/state/storage');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { InboxArtifactSourceBoundary } = await import('@/hooks/inbox/useInboxArtifactSource');
const { MonitoringScreen } = await import('@/components/monitoring/MonitoringScreen');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');
const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { DeploymentEnvironmentSettingsPanel } = await import('./DeploymentEnvironmentSettingsPanel');
const { ServiceCheckPage } = await import('./ServiceCheckPage');
const { serviceCheckRowHref } = await import('./sharedServiceChecks');

const NOW = Date.UTC(2026, 11, 14, 10, 0, 0);
const DOWN = '097cbbfa-5905-4afe-9198-754e9ac338b4';
const UP = '32772ce9-5e96-48d0-b85c-bc18a19b2640';
const serverIdentityId = `srv_${'d'.repeat(32)}`;
const OTHER_MACHINE = 'b0f1b7de-5c86-4c9b-8d6f-1a52c0c5f9d2';
const ENVIRONMENT_TITLE = 'Cedar Invoicing';
const ENVIRONMENTS_PATH = '/v1/deployments/environments';

const environmentListReads = () => account.home.requests.filter(({ path }) => path.split('?')[0] === ENVIRONMENTS_PATH);

function titledEnvironment() {
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
        id: 'env-production', serverId: serverIdentityId, owner: { kind: 'account', accountId: 'account-me' },
    }) });
    return { ...detail, content: { ...detail.content, name: ENVIRONMENT_TITLE } };
}

/** A member whose colleague Maya set checks up on a shared Environment: Home and Maya's Machine answer over HTTP. */
async function openMember(input: Readonly<{
    render?: () => React.ReactElement;
    beforeRender?: (serverId: string) => Promise<void>;
    discovery?: () => { status?: number; body: unknown };
    watcher?: (triggerIds: readonly string[]) => Readonly<{ items: readonly unknown[] }> | Readonly<{ errorCode: string }> | undefined;
    environment?: ReturnType<typeof titledEnvironment>;
}> = {}) {
    const watched = (triggerId: string, authorAccountId: string) => ({ environmentId: 'env-production', triggerId, machineId: 'maya-server',
        installationId: 'maya-server-installation', authorAccountId });
    const discoveries: unknown[] = [];
    const asked: (readonly string[])[] = [];
    const scope = await account.restore({
        // The watcher read is an Action of the signed-in Account.
        accountId: 'account-me', currentAccount: true, serverIdentityId, machines: [],
        httpAnswers: {
            'POST /v3/automations/query': { select: (body) => {
                if (!(body as { savedHealthWatchers?: unknown }).savedHealthWatchers) return { body: { automations: [], nextCursor: null } };
                discoveries.push(body);
                return input.discovery?.() ?? { body: { savedHealthWatchers: [
                    watched(DOWN, 'account-maya'), watched(UP, 'account-maya'),
                ], nextCursor: null } };
            } },
            'POST /v1/user/profiles': { body: { users: [{ id: 'account-maya', name: 'Maya Chen', firstName: 'Maya', lastName: 'Chen',
                avatar: null, username: 'maya', bio: null, status: 'none', publicKey: null }] } },
        },
    });
    // Maya's Machine reads its own checkpoint for the member over the signed codec; the reader holds no access to it.
    const watcher = createTelemetryCollectorActionBoundary({ accountId: 'account-me', custodianAccountId: 'account-maya', serverIdentityId,
        machineId: 'maya-server', readSavedHealth: ({ triggerIds }) => {
            asked.push(triggerIds);
            return input.watcher?.(triggerIds) ?? { items: [
                createSharedHealthItemFixture({ id: 'receipt', ...(!input.environment && { name: 'Receipt page' }), triggerId: DOWN, now: NOW, state: 'down' }),
                createSharedHealthItemFixture({ id: 'checkout', name: 'Checkout', kind: 'keyFlow', triggerId: UP, now: NOW, state: 'up' }),
            ] };
        } });
    for (const path of ['/v1/actions/action.invoke/execution-authorization', '/v1/actions/action.invoke']) {
        account.home.answer(account.serverId, `POST ${path}`, { select: async (body) => {
            const response = watcher.handle({ path, body })!;
            return { status: response.status, body: await response.json() };
        } });
    }
    if (input.environment) {
        const { environment, content } = input.environment;
        account.home.answer(account.serverId, ENVIRONMENTS_PATH, { body: { ok: true, items: [environment], nextCursor: null } });
        const fixture = await captureLazyActionAccountContext(account.serverId);
        try {
            await fixture.createArtifactDocument({ artifactId: environment.contentArtifactId,
                header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name }, body: JSON.stringify(content) });
        } finally { fixture.dispose(); }
    }
    await input.beforeRender?.(scope.serverId);
    storage.setState({ isDataReady: true, automationDefinitionNextCursor: null });
    const screen = await renderScreen(
        <InboxArtifactSourceBoundary><AppPaneProvider>{input.render?.() ?? <MonitoringScreen />}</AppPaneProvider></InboxArtifactSourceBoundary>,
    );
    return { scope, screen, discoveries, asked };
}
/** Shorter than the case itself, so a miss prints what stood on screen. */
const SETTLES = { timeout: 15_000 } as const;
const rowOf = (id: string, triggerId: string) => `services.checks.row.shared-${id}.${triggerId}`;

describe('Monitoring for a member of a shared Environment', () => {
    afterEach(async () => {
        standardCleanup();
        await account.reset();
        rpc.reset();
    });

    it('lists a colleague’s checks from one request and says whose they are', async () => {
        const { screen, discoveries, asked } = await openMember();
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId(rowOf('receipt', DOWN)), screen.getTextContent()).not.toBeNull(), SETTLES);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Set up by Maya Chen'), SETTLES);
            const text = screen.getTextContent();
            expect(text).toContain('Receipt page');
            expect(text).toContain('Checkout');
            // Its state and figures, from the same owner as the reader's own rows.
            expect(text).toContain('Down');
            expect(text).toContain('1 down');
            // A colleague's failing check is not the reader's to fix.
            expect(text).not.toContain('Needs you');
            expect(screen.findHostByTestId('monitoring.empty')).toBeNull();
            expect(asked).toEqual([[DOWN, UP]]);
            // Home is asked under its own identity, for every Environment at once.
            expect(discoveries).toEqual([{ savedHealthWatchers: { serverId: serverIdentityId } }]);
        } finally { await screen.unmount(); }
    });

    it('shows separate results for two checks saved on the same trigger', async () => {
        const { screen } = await openMember({ watcher: () => ({ items: [
            createSharedHealthItemFixture({ id: 'receipt', name: 'Receipt page', triggerId: DOWN, now: NOW, state: 'down' }),
            createSharedHealthItemFixture({ id: 'checkout', name: 'Checkout', kind: 'keyFlow', triggerId: DOWN, now: NOW, state: 'up' }),
        ] }) });
        try {
            await vi.waitFor(() => {
                expect(screen.findHostByTestId(rowOf('receipt', DOWN))).not.toBeNull();
                expect(screen.findHostByTestId(rowOf('checkout', DOWN))).not.toBeNull();
            }, SETTLES);
            expect(screen.getTextContent()).toContain('1 down');
            expect(screen.getTextContent()).toContain('1 passing');
        } finally { await screen.unmount(); }
    });

    it('says why checks can’t be read and reads them again on Retry', async () => {
        let reachable = false;
        const { screen } = await openMember({ watcher: () => reachable ? undefined : { errorCode: 'target_unavailable' } });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('monitoring.shared.issue.target_unavailable'), screen.getTextContent()).not.toBeNull(), SETTLES);
            // Nothing unread is shown as a result, and Monitoring doesn't claim there are no checks.
            expect(screen.findHostByTestId(rowOf('receipt', DOWN))).toBeNull();
            expect(screen.findHostByTestId('monitoring.empty')).toBeNull();
            reachable = true;
            await screen.pressByTestIdAsync('monitoring.shared.retry.target_unavailable');
            await vi.waitFor(() => expect(screen.findHostByTestId(rowOf('receipt', DOWN)), screen.getTextContent()).not.toBeNull(), SETTLES);
            expect(screen.findHostByTestId('monitoring.shared.issue.target_unavailable')).toBeNull();
        } finally { await screen.unmount(); }
    });

    it('keeps Home’s refusal and offers no Retry where only access can change the answer', async () => {
        const { screen, asked } = await openMember({ discovery: () => ({ status: 403, body: { error: 'source_access_denied', errorCode: 'source_access_denied' } }) });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('monitoring.shared.issue.source_access_denied')).not.toBeNull(), SETTLES);
            expect(screen.findHostByTestId('monitoring.shared.retry.source_access_denied')).toBeNull();
            expect(asked).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('shows the ordinary empty page after one request when nobody shares a check', async () => {
        const { screen, discoveries, asked } = await openMember({ discovery: () => ({ body: { savedHealthWatchers: [], nextCursor: null } }) });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('monitoring.empty')).not.toBeNull(), SETTLES);
            expect(discoveries).toHaveLength(1);
            expect(asked).toEqual([]);
        } finally { await screen.unmount(); }
    });

    it('rejects a Machine’s answer for a check it was not asked about', async () => {
        const { screen } = await openMember({ watcher: () => ({ items: [
            createSharedHealthItemFixture({ id: 'forged', name: 'Forged', triggerId: OTHER_MACHINE, now: NOW, state: 'up' })] }) });
        try {
            await vi.waitFor(() => expect(screen.findHostByTestId('monitoring.shared.issue.invalid_response'), screen.getTextContent()).not.toBeNull(), SETTLES);
            expect(screen.getTextContent()).not.toContain('Forged');
        } finally { await screen.unmount(); }
    });
});

describe('An Environment’s Health checks section for a member', () => {
    afterEach(async () => {
        standardCleanup();
        await account.reset();
        rpc.reset();
    });

    it('uses the admitted Environment title for an unnamed shared check without listing Environments again', async () => {
        const detail = titledEnvironment();
        const controller = createDeploymentReadControllerV1({
            scope: { serverId: serverIdentityId, accountId: 'account-me', projectSourceId: detail.environment.projectSourceId },
            transport: {
                listEnvironments: async () => ({ ok: true, value: { items: [], nextCursor: null } }),
                readEnvironment: async () => ({ ok: true, value: detail }),
                listHistory: async () => ({ ok: true, value: { ok: true, items: [], nextCursor: null } }),
                readReceipt: async () => ({ ok: false, failure: { code: 'not_demanded', retryable: false } }),
            },
        });
        const demand = { mounted: true, visible: true, focused: true };
        const { screen, discoveries } = await openMember({ environment: detail, render: () => (
            <ListPresentationProvider value="page">
                <DeploymentEnvironmentSettingsPanel controller={controller} demand={demand} lifetime={captureActiveServerAccountScopeLifetime()}
                    detail={{ ...detail, runtimeTargetLink: selectDeploymentRuntimeTargetLinkV1(detail) ?? null, memberVersions: {}, secretRevisions: [], builtInUrls: [] }}
                    definitionDocument={{ document: '', changed: false, change() {}, readDraft: () => null }} machineName={(id) => id}
                    environmentTitle={(id) => id === detail.environment.id ? detail.content.name : null} />
            </ListPresentationProvider>
        ) });
        const section = 'project-deployments.environment.settings.checks-alerts';
        try {
            await vi.waitFor(() => expect(screen.findByTestId(`${section}.shared.${DOWN}.receipt`), screen.getTextContent()).not.toBeNull(), SETTLES);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Set up by Maya Chen'), SETTLES);
            await vi.waitFor(() => {
                const row = screen.findByTestId(`${section}.shared.${DOWN}.receipt`);
                expect(row?.findAll((node) => node.children.some((child) => typeof child === 'string'
                    && child.includes(ENVIRONMENT_TITLE))).length).toBeGreaterThan(0);
            }, SETTLES);
            const text = screen.getTextContent();
            expect(text).toMatch(/Down · checked /);
            expect(discoveries).toEqual([{ savedHealthWatchers: { serverId: serverIdentityId, environmentId: 'env-production' } }]);
            expect(environmentListReads()).toHaveLength(0);
        } finally {
            await screen.unmount();
            controller.retire();
        }
    });
});

describe('A colleague’s check page', () => {
    afterEach(async () => { route.params = {}; standardCleanup(); await account.reset(); rpc.reset(); });

    it('shows what the check observed and who set it up, and offers nothing that changes it', async () => {
        const environment = titledEnvironment();
        const { screen, scope } = await openMember({ environment, render: () => <ServiceCheckPage />, beforeRender: async serverId => {
            const focused = await account.addHome({ name: 'Focused Home', serverUrl: 'https://other-checks.test',
                serverIdentityId: 'srv_other_checks', accountId: 'other-account', currentAccount: true });
            const { setActiveServer } = await import('@/sync/domains/server/serverRuntime');
            await setActiveServer({ serverId: focused, scope: 'device' });
            const { switchConnectionToActiveServer } = await import('@/sync/runtime/orchestration/connectionManager');
            await switchConnectionToActiveServer();
            expect(captureActiveServerAccountScopeLifetime()?.scope.serverId).toBe('srv_other_checks');
            route.params = { automation: 'shared-receipt', trigger: DOWN, environment: environment.environment.id, serverId };
        } });
        try {
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(ENVIRONMENT_TITLE), SETTLES);
            await vi.waitFor(() => expect(screen.getTextContent()).toContain('Maya Chen'), SETTLES);
            const text = screen.getTextContent();
            // Unnamed, it is told apart by the Environment it watches.
            expect(text).toContain(ENVIRONMENT_TITLE);
            expect(environmentListReads().map(request => request.serverId)).toEqual([scope.serverId]);
            expect(account.home.requests.filter(request => request.path === '/v1/actions/action.invoke')
                .map(request => request.serverId)).toEqual([scope.serverId]);
            expect(screen.findByTestId('services.check.failing')).not.toBeNull();
            expect(screen.findByTestId('services.check.history.receipt')).not.toBeNull();
            expect(screen.findByTestId('services.check.results')).not.toBeNull();
            for (const control of ['services.check.menu', 'services.check.checkNow', 'services.check.settings', 'services.check.settings.paused.switch']) {
                expect(screen.findByTestId(control), control).toBeNull();
            }
        } finally { await screen.unmount(); }
    });
});

it('opens a colleague’s check through its Environment, and the reader’s own without one', () => {
    const row = { automationId: 'a', triggerId: 't', scope: { serverId: 'srv_checks' }, environment: { id: 'env-production', title: null } };
    expect(serviceCheckRowHref({ ...row, kind: 'sharedCheck' } as never)).toContain('environment=env-production');
    const saved = serviceCheckRowHref({ ...row, kind: 'configuredCheck' } as never);
    expect(saved).toContain('serverId=srv_checks');
    expect(saved).not.toContain('environment=');
});
