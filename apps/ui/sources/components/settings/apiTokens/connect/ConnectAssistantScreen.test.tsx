import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_HOME_CAPABILITIES_V1 } from '@happier-dev/protocol/home/governance';

import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homeGovernanceProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

const boundary = vi.hoisted(() => ({ push: vi.fn(), openExternalUrl: vi.fn(async (_url: string) => true) }));

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock({ router: { push: boundary.push } }).module);
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: boundary.openExternalUrl }));

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { getStorage } = await import('@/sync/domains/state/storageStore');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { refreshHomeGovernanceSnapshot, resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
const { ApiTokenSettingsScope } = await import('../collection/ApiTokenSettingsScope');
const { ConnectAssistantScreen } = await import('./ConnectAssistantScreen');

const ENDPOINT = '/.well-known/oauth-protected-resource/mcp';
const ACCOUNT = 'account-mira';

/** The body `buildProtectedResourceMetadata` sends (`registerRemoteMcpOAuthRoutes.ts`) for a Home at `origin`. */
function endpointBody(origin: string) {
    return {
        resource: `${origin}/mcp`,
        authorization_servers: [origin],
        bearer_methods_supported: ['header'],
        scopes_supported: ['mcp:tools'],
        resource_name: 'Happier Home MCP',
    };
}

let homeCount = 0;
async function addHome(name: string) {
    homeCount += 1;
    const serverId = await harness.addHome({ name, serverUrl: `https://connect-${homeCount}.example`, accountId: ACCOUNT });
    return { serverId, scope: { serverId: resolveServerProfileScopeIdForIdentifier(serverId), accountId: ACCOUNT } };
}

function focus(scope: Readonly<{ serverId: string; accountId: string }>): void {
    getStorage().setState({ profileScope: scope, settingsScope: scope, isDataReady: true });
}

const renderConnect = () => renderScreen(<ApiTokenSettingsScope><ConnectAssistantScreen /></ApiTokenSettingsScope>);
type Screen = Awaited<ReturnType<typeof renderConnect>>;
const shownAddress = (screen: Screen) => screen.findByTestId('connect-assistant.address.field')?.props.value;

let disposeActionLoader: (() => void) | undefined;

beforeEach(async () => {
    boundary.push.mockReset();
    boundary.openExternalUrl.mockClear();
    resetHomeGovernanceEngineForTests();
    resetHomeGovernanceSnapshotsForTests();
    await harness.reset();
});
afterEach(() => { standardCleanup(); });
afterAll(() => disposeActionLoader?.());

describe('ConnectAssistantScreen', () => {
    it('shows the address the Home advertises, not the one this app uses, and asks once across a reopen', async () => {
        const home = await addHome('Studio');
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('https://home.mirakovac.dev') });
        focus(home.scope);
        const first = await renderConnect();
        await waitForHomeGovernance(() => expect(shownAddress(first)).toBe('https://home.mirakovac.dev/mcp'));
        await first.unmount();
        const reopened = await renderConnect();
        expect(shownAddress(reopened)).toBe('https://home.mirakovac.dev/mcp');
        expect(harness.requestsFor(ENDPOINT)).toHaveLength(1);
    });

    it('never shows a late answer from the Home the person left', async () => {
        const slow = createDeferred<void>();
        const before = await addHome('Before');
        const after = await addHome('After');
        harness.answer(before.serverId, ENDPOINT, { body: endpointBody('https://before.example'), respondAfter: slow.promise });
        harness.answer(after.serverId, ENDPOINT, { body: endpointBody('https://after.example') });
        focus(before.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(harness.requestsFor(ENDPOINT)).toHaveLength(1));
        await act(async () => focus(after.scope));
        await waitForHomeGovernance(() => expect(shownAddress(screen)).toBe('https://after.example/mcp'));
        await act(async () => { slow.resolve(); await Promise.resolve(); });
        expect(shownAddress(screen)).toBe('https://after.example/mcp');
    });

    it('says when a Home has no assistant address, and Retry reads it again', async () => {
        const home = await addHome('Older');
        harness.answer(home.serverId, ENDPOINT, { status: 404 });
        focus(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(screen.findByTestId('connect-assistant.problem')).toBeTruthy());
        expect(screen.findByTestId('connect-assistant.address')).toBeNull();
        // No assistant can be connected without the address, so none opens its steps.
        expect(screen.findByTestId('connect-assistant.claude')?.props.disabled).toBe(true);
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('https://older.example') });
        await screen.pressByTestIdAsync('connect-assistant.retry');
        await waitForHomeGovernance(() => expect(shownAddress(screen)).toBe('https://older.example/mcp'));
        expect(screen.findByTestId('connect-assistant.problem')).toBeNull();
        expect(screen.findByTestId('connect-assistant.claude')?.props.disabled).toBeFalsy();
    });

    it('holds back the assistants that call from outside when the address is private, and leads an administrator to this Home’s Reach', async () => {
        const home = await addHome('Den');
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('http://192.168.1.24:3005') });
        harness.answer(home.serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture({
            viewer: { accountId: ACCOUNT, homeRole: 'owner', status: 'active' },
            capabilities: { ...NO_HOME_CAPABILITIES_V1, viewAdministration: true, manageHomeSettings: true },
        }) });
        focus(home.scope);
        await refreshHomeGovernanceSnapshot(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(screen.findByTestId('connect-assistant.reach:network')).toBeTruthy());
        expect(screen.getTextContent()).not.toContain('connectAssistant.addressHint');
        await screen.pressByTestIdAsync('connect-assistant.claude');
        expect(screen.findByTestId('connect-assistant.claude.handoff')?.props.disabled).toBe(true);
        await screen.pressByTestIdAsync('connect-assistant.codex');
        expect(screen.findByTestId('connect-assistant.codex.create-token')?.props.disabled).toBeFalsy();
        await screen.pressByTestIdAsync('connect-assistant.open-reach');
        expect(boundary.push).toHaveBeenCalledWith(`/settings/home/${encodeURIComponent(home.scope.serverId)}/reach`);
    });

    it('offers a member no Reach button, which would refuse them', async () => {
        const home = await addHome('Shared');
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('http://192.168.1.24:3005') });
        focus(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(screen.findByTestId('connect-assistant.reach:network')).toBeTruthy());
        expect(screen.findByTestId('connect-assistant.open-reach')).toBeNull();
    });

    it.each([
        ['codex', 'codex mcp add happier --url https://terminal.example/mcp', 'codex mcp login happier'],
        ['claudeCode', 'claude mcp add --transport http happier https://terminal.example/mcp', 'claude mcp login happier'],
    ] as const)('offers %s native sign-in before the manual token setup', async (id, add, login) => {
        const home = await addHome('Studio');
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('https://terminal.example') });
        focus(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(shownAddress(screen)).toBe('https://terminal.example/mcp'));

        await screen.pressByTestIdAsync(`connect-assistant.${id}`);
        expect(screen.findAllByType(CodeBlockView).map(block => block.props.code)).toEqual([add, login]);
        expect(screen.findByTestId(`connect-assistant.${id}.create-token`)).toBeNull();

        await screen.pressByTestIdAsync(`connect-assistant.${id}.token-fallback`);
        expect(screen.findAllByType(CodeBlockView)[2]?.props.code).toContain('HAPPIER_MCP_TOKEN');
        expect(screen.findByTestId(`connect-assistant.${id}.create-token`)?.props.disabled).toBeFalsy();
    });

    it.each(['cursor', 'grokBot'] as const)('leads %s with OAuth and keeps the token optional', async (id) => {
        const home = await addHome('Studio');
        const address = 'https://oauth.example/mcp';
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('https://oauth.example') });
        focus(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(shownAddress(screen)).toBe(address));
        await screen.pressByTestIdAsync(`connect-assistant.${id}`);
        expect(screen.findByTestId(`connect-assistant.${id}.create-token`)).toBeNull();
        if (id === 'cursor') {
            const command = screen.findAllByType(CodeBlockView)[0];
            expect(JSON.parse(command.props.code)).toEqual({ mcpServers: { happier: { url: address } } });
        }
        await screen.pressByTestIdAsync(`connect-assistant.${id}.token-fallback`);
        expect(screen.findByTestId(`connect-assistant.${id}.create-token`)).toBeTruthy();
    });

    it('keeps two recipes open and hands Claude the address of the Home on screen', async () => {
        disposeActionLoader ??= await installRealActionExecutorModuleLoader();
        const home = await addHome('Studio');
        harness.answer(home.serverId, ENDPOINT, { body: endpointBody('https://handoff.example') });
        focus(home.scope);
        const screen = await renderConnect();
        await waitForHomeGovernance(() => expect(shownAddress(screen)).toBe('https://handoff.example/mcp'));
        await screen.pressByTestIdAsync('connect-assistant.codex');
        await screen.pressByTestIdAsync('connect-assistant.claude');
        expect(screen.findByTestId('connect-assistant.codex.steps')).toBeTruthy();
        await screen.pressByTestIdAsync('connect-assistant.claude.handoff');
        await waitForHomeGovernance(() => expect(boundary.openExternalUrl).toHaveBeenCalledTimes(1));
        expect(new URL(boundary.openExternalUrl.mock.calls[0]![0]).searchParams.get('connectorUrl')).toBe('https://handoff.example/mcp');
    });
});
