import { expect, it } from 'vitest';

import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { isRunningSessionConversation, readSessionConversationLink } from './runningSessionConversation';

const session = createSessionFixture({ id: 'session-1', currentStorageState: 'machine_only', metadata: {
    path: '/work', host: 'computer', machineId: 'machine-1', agent: 'codex', codexSessionId: 'thread-1',
    externalSessionV1: { v: 1, agentId: 'codex', machineId: 'machine-1', remoteSessionId: 'thread-1',
        source: { kind: 'codexHome', home: 'user' }, linkedAtMs: 1 },
} });
const readOn = (isShared: boolean) => readSessionConversationLink(
    { machines: { 'machine-1': createMachineFixture({ id: 'machine-1', isShared }) } }, session);

it("reads a conversation on one's own computer from the computer", () => {
    expect(readOn(false)).toMatchObject({ remoteSessionId: 'thread-1', source: { kind: 'codexHome' } });
});

it("asks the running Session for a conversation on somebody else's computer, though the record names the place", () => {
    const link = readOn(true);
    expect(link).toMatchObject({ machineId: 'machine-1', remoteSessionId: 'session-1' });
    expect(isRunningSessionConversation(link)).toBe(true);
    // The same object each time: readers compare it.
    expect(readOn(true)).toBe(link);
});

it('can read a guest conversation before the computer inventory arrives', () => {
    const firstLink = readSessionConversationLink({ machines: {} }, session);
    expect(firstLink).toMatchObject({ remoteSessionId: session.id, source: { kind: 'runningSession' } });
    expect(readOn(true)).toBe(firstLink);
});
