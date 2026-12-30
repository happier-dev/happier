import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { canForkFromMessage, forksSessionByRecap, type SessionForkSupportSource } from '@/sync/domains/sessionFork/forkUiSupport';
import type { OpenSessionForkStrategyModalParams } from './openSessionForkStrategyModal';

/**
 * Source-context continuation — Configure new Session — is this program's
 * capability, not the pre-existing same-engine fork. It therefore consults the
 * same `sessions.agentSwitching` decision the in-Session picker does, resolved
 * once beside Native and Replay by the availability owner.
 *
 * Native and Replay are deliberately untouched: they are the fork product that
 * predates this feature, and gating them would remove working functionality.
 * What this flow must never do is refuse to open: a route the user cannot take
 * is explained by the modal, not by the absence of an affordance.
 */

const openedModals: OpenSessionForkStrategyModalParams[] = [];

vi.mock('./openSessionForkStrategyModal', () => ({
    openSessionForkStrategyModal: (params: OpenSessionForkStrategyModalParams) => {
        openedModals.push(params);
        return 'modal-1';
    },
}));

const sessionsRef = { current: {} as Record<string, unknown> };
const machinesRef = { current: [] as Machine[] };
vi.mock('@/sync/domains/state/storage', () => ({
    storage: { getState: () => ({ sessions: sessionsRef.current, machines: {}, machineListByServerId: { 'server-1': machinesRef.current } }) },
}));

import { openSessionForkStrategyFlow } from './openSessionForkStrategyFlow';

const SESSION_ID = 'session-1';

const FORK_SOURCE = {
    metadata: { flavor: 'claude', machineId: 'machine-1', path: '/repo' },
    serverId: 'server-1',
} satisfies SessionForkSupportSource;

function openFlow(agentSwitchingEnabled: boolean, replayEnabled = true,
    overrides: Partial<Parameters<typeof openSessionForkStrategyFlow>[0]> = {}) {
    const navigateToNewSession = vi.fn();
    const modalId = openSessionForkStrategyFlow({
        sessionId: SESSION_ID,
        forkSupportSource: FORK_SOURCE,
        serverId: 'server-1',
        machineId: 'machine-1',
        forkPoint: { type: 'latest' },
        settings: null,
        replayEnabled,
        executionRunsEnabled: false,
        agentSwitchingEnabled,
        navigateToSession: vi.fn(),
        navigation: { push: vi.fn() },
        navigateToNewSession,
        ...overrides,
    });
    return { modalId, navigateToNewSession, opened: openedModals.at(-1) ?? null };
}

beforeEach(() => {
    openedModals.length = 0;
    sessionsRef.current = {};
    machinesRef.current = [];
});

describe('openSessionForkStrategyFlow source-context gate', () => {
    it('does not offer source-context continuation when the feature is disabled', () => {
        const { modalId, opened } = openFlow(false);

        expect(modalId).toBe('modal-1');
        expect(opened?.configureNewSession).toBeNull();
        // The pre-existing same-engine fork stays exactly as available as it was.
        expect(opened?.availability.replay).toBe(true);
    });

    it('offers source-context continuation when the feature is enabled', () => {
        const { opened } = openFlow(true);

        expect(typeof opened?.configureNewSession).toBe('function');
        expect(opened?.availability.replay).toBe(true);
    });

    it('still opens for a Claude Session with Replay off, carrying the reason Native is closed', () => {
        // The shipped narrowing returned null here, so the header item, the info
        // row and the message button all deleted themselves and the user could
        // not reach any fork surface at all.
        const { modalId, opened } = openFlow(true, false);

        expect(modalId).toBe('modal-1');
        expect(opened?.availability).toEqual({
            native: false,
            replay: false,
            configure: true,
            nativeUnavailableReason: 'agent_unsupported',
        });
        expect(typeof opened?.configureNewSession).toBe('function');
    });

    it.each([['e2ee', 'goes_on_from_recap'], ['plain', 'agent_unsupported']] as const)(
        'says why the Agent can not copy its own conversation on a computer that runs the %s Session without its person\u2019s sign-in', (encryptionMode, nativeUnavailableReason) => {
            sessionsRef.current = { [SESSION_ID]: { encryptionMode } };
            machinesRef.current = [createMachineFixture({ id: 'machine-1', access: { custodian: { accountId: 'ben', displayName: 'Ben' }, role: 'use',
                resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' } })];
            const { opened } = openFlow(false, true, { forkSupportSource: { ...FORK_SOURCE, encryptionMode } });
            expect(opened?.availability).toMatchObject({ native: false, replay: true, nativeUnavailableReason });
            expect(opened?.machineName).toBeTruthy();
        });

    it('opens Replay at the offered cutoff for an encrypted Session on its scoped computer', () => {
        const session = {
            serverId: 'server-1',
            encryptionMode: 'e2ee',
            metadata: {
                path: '/repo', host: 'server-1', machineId: 'machine-1', flavor: 'opencode', opencodeBackendMode: 'server',
                agentRuntimeCapabilitiesV1: {
                    sessionCapabilities: {
                        sessionListing: 'supported',
                        sessionFork: { conversation: 'supported', fromMessage: 'supported' },
                        sessionRollback: { conversation: 'unsupported' },
                    },
                },
            },
        } satisfies SessionForkSupportSource;
        const machine = createMachineFixture({
            id: 'machine-1',
            access: { custodian: { accountId: 'ben', displayName: 'Ben' }, role: 'use',
                resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
        });
        machinesRef.current = [machine];
        sessionsRef.current = { [SESSION_ID]: { encryptionMode: 'plain' } };
        const target = { forkSupportSource: session, forkPoint: { type: 'seq', upToSeqInclusive: 5 } } as const;
        const offer = { session, byRecap: forksSessionByRecap({ session, machine }), agentSwitchingEnabled: false, messageSeq: 5 };

        expect(canForkFromMessage({ ...offer, replayEnabled: false })).toBe(false);
        expect(openFlow(false, false, target).modalId).toBeNull();

        expect(canForkFromMessage({ ...offer, replayEnabled: true })).toBe(true);
        const { modalId, opened } = openFlow(false, true, target);
        expect(modalId).toBe('modal-1');
        expect(opened?.availability).toMatchObject({ native: false, replay: true, nativeUnavailableReason: 'goes_on_from_recap' });
    });

    it('opens nothing only when no route exists at all', () => {
        const { modalId, opened } = openFlow(false, false);

        expect(modalId).toBeNull();
        expect(opened).toBeNull();
    });

    it('opens the first-prompt route when Replay and Configure are unavailable', () => {
        const { modalId, opened } = openFlow(false, false, {
            forkPoint: { type: 'seq', upToSeqInclusive: 3 }, sourceMessageRole: 'user', firstUserSequence: 3,
        });

        expect(modalId).toBe('modal-1');
        expect(opened?.availability).toMatchObject({ firstPrompt: true, native: false, replay: false, configure: false });
    });
});
