import { afterEach, describe, expect, it } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { storage } from '@/sync/domains/state/storage';
import { canSendUserMessageToSession } from './sessionMessageSendEligibility';

const initial = storage.getState();
afterEach(() => { storage.setState(initial, true); });

const guestAccess = { custodian: { accountId: 'owner', displayName: 'Owner' }, role: 'use' as const, resourceMode: 'plain' as const, accessState: 'ready' as const };
// What a person's own record says of a Session on somebody else's Machine: where it runs, not the Agent's conversation there.
const guestRecord = { machineId: 'machine', path: '/project', host: 'host', homeDir: '/home' };
const ownRecord = { ...guestRecord, flavor: 'codex', codexSessionId: 'conversation' };

describe('sending to a stopped Session', () => {
    it.each([
        { who: 'a guest, on a Machine that continues their Session itself', metadata: guestRecord, access: { ...guestAccess, sessionStart: 'scoped' as const }, sends: true },
        { who: "a guest, on a Machine that can't continue it", metadata: guestRecord, access: guestAccess, sends: false },
        { who: 'a guest, on a Machine they no longer see', metadata: guestRecord, access: null, sends: false },
        { who: "the Machine's owner, with a conversation to continue", metadata: ownRecord, access: undefined, sends: true },
        { who: "the Machine's owner, without one", metadata: guestRecord, access: undefined, sends: false },
    ])('$who: $sends', ({ metadata, access, sends }) => {
        if (access !== null) storage.getState().applyMachines([createMachineFixture({ id: 'machine', ...(access ? { access } : {}) })], true);
        expect(canSendUserMessageToSession(createSessionFixture({ active: false, metadata }))).toBe(sends);
    });
});
