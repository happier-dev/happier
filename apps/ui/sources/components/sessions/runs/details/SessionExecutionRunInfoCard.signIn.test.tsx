import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExecutionRunPublicStateSchema } from '@happier-dev/protocol/execution/runs/responseSchemas';

import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { act, renderScreen, reportPopoverContentLayout, standardCleanup, withPopoverWebGlobals } from '@/dev/testkit';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { profileDefaults } from '@/sync/domains/profiles/profile';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const serviceKey = 'happier.agent.codex/openai-codex';
const accountBinding = { source: 'connected', selection: 'profile', profileId: 'opaque-account-id' };
const poolBinding = { source: 'connected', selection: 'group', groupId: 'opaque-pool-id' };
const accountLabel = 'Codex account opaq…t-id';

const account = createProviderSettingsAccountHarness();
let serverId: string;
let restorePopoverGlobals: () => void;

beforeEach(async () => {
    restorePopoverGlobals = withPopoverWebGlobals();
    await account.restore({ accountId: 'account-a' });
    // Another Home's Account names come from its own answer; the active one's from the synced profile.
    serverId = await account.addHome({ name: 'Run Home', serverUrl: 'https://run-sign-in-home.test', accountId: 'account-a', active: false });
    account.home.answer(serverId, 'GET /v1/account/profile', { body: AccountProfileSchema.parse({ ...profileDefaults, id: 'account-a',
        connectedAccountsV4: [{ accountId: 'opaque-account-id', displayName: 'Work' }, { accountId: 'unnamed-account-id' }].map(({ accountId, ...name }) => ({
            ref: { service, accountId }, ...name, status: 'connected', authenticationModeId: 'manual',
            providerIdentity: { email: 'ana@example.com' },
            revisionSemantics: 'revisioned', credentialRevision: 'csr_abcdefghijklmnopqrstuvwxyz', configurationReady: false,
            configurationRevision: null, scopes: [],
        })),
        connectedAccountGroupsV4: [{
            v: 1, ref: { service, groupId: 'opaque-pool-id' }, incarnation: 'pool:1', displayName: 'Night shift',
            policy: { autoSwitch: true },
            activeConnectedAccountId: 'opaque-account-id', generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 0, updatedAt: 0,
            members: [{ v: 1, connectedAccountId: 'opaque-account-id', priority: 0, enabled: true, state: {}, createdAt: 0, updatedAt: 0 }],
        }],
    }) });
});
afterEach(async () => {
    standardCleanup();
    restorePopoverGlobals();
    await account.reset();
});

async function openDetails(fields: Readonly<{ binding?: object; signIn?: readonly { label: string }[]; startedByAccountId?: string }>) {
    const { SessionExecutionRunInfoCard } = await import('./SessionExecutionRunInfoCard');
    const { binding, ...run } = fields;
    const screen = await renderScreen(<SessionExecutionRunInfoCard serverId={serverId} machineName="Studio Mac" run={ExecutionRunPublicStateSchema.parse({
        runId: 'run-helper', callId: 'call', sidechainId: 'side', intent: 'delegate',
        backendTarget: { kind: 'builtInAgent', agentId: 'codex' }, permissionMode: 'read_only',
        retentionPolicy: 'resumable', runClass: 'long_lived', ioMode: 'streaming', status: 'running', startedAtMs: 1,
        resolvedSelection: { source: 'inherited', modelId: 'gpt-6-luna',
            ...(binding ? { connectedServices: { v: 2, bindingsByServiceId: { [serviceKey]: binding } } } : {}) },
        ...run,
    })} />);
    await screen.pressByTestIdAsync('session-run-details-actions-menu');
    await act(async () => reportPopoverContentLayout(screen.tree, { width: 340, height: 500 }));
    const read = (id: string) => {
        const row = screen.findByTestId(`session-run-menu-fact-${id}`);
        return row ? screen.getTextContent(row) : null;
    };
    return { screen, read };
}

describe('the sign-in on a helper\'s page', () => {
    it.each([
        { used: 'account', binding: accountBinding, signIn: [{ label: accountLabel }], name: 'Work' },
        { used: 'account that has only an address', binding: { ...accountBinding, profileId: 'unnamed-account-id' },
            signIn: [{ label: 'Codex account unnam•••id' }], name: 'an•••@e•••.com' },
        { used: 'pool', binding: poolBinding, signIn: [{ label: 'Codex pool opaq…l-id' }], name: 'Night shift' },
    ])('names the $used, once, without an address or the pool\'s current member', async ({ binding, signIn, name }) => {
        const { screen, read } = await openDetails({ binding, signIn });
        await waitForHomeGovernance(() => expect(read('account')).toContain(name));
        expect(read('account')).toBe(`Runs through ChatGPT · ${name}`);
        expect(read('agent')).not.toContain(name);
        expect(screen.getTextContent()).not.toContain('ana@example.com');
        if (name === 'Night shift') expect(screen.getTextContent()).not.toContain('Work');
    });

    it('says that the Agent used its own sign-in, and on which computer', async () => {
        const { read } = await openDetails({ signIn: [{ label: 'This computer’s own sign-in' }] });
        expect(read('account')).toBe('Runs through Codex’s own sign-in on Studio Mac');
    });

    it('never tells the viewer that somebody else\'s own sign-in is theirs', async () => {
        const { read } = await openDetails({ signIn: [{ label: 'Your own sign-in on this computer' }], startedByAccountId: 'account-guest' });
        await waitForHomeGovernance(() => expect(read('account')).toMatch(/^Runs through(?! Codex) .+ own sign-in on Studio Mac$/));
        expect(read('account')).not.toContain('Your');
    });

    it('shows a person who doesn\'t hold the account only what the host published', async () => {
        const { read } = await openDetails({ binding: { ...accountBinding, profileId: 'somebody-elses' }, signIn: [{ label: 'Codex account some…lses' }] });
        expect(read('account')).toBe('Runs through Codex account some…lses');
    });

    it('shows nothing for a Run from before the sign-in was recorded', async () => {
        const { screen, read } = await openDetails({ binding: accountBinding });
        await waitForHomeGovernance(() => expect(read('agent')).toContain('Work'));
        expect(screen.findByTestId('session-run-menu-fact-account')).toBeNull();
    });
});
