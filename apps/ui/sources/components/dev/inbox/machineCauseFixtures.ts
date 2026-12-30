import * as React from 'react';

import type { InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';

import { QUESTION_FIXTURE_HOME as HOME } from './questionAttentionFixtures';

const MINUTE = 60_000;
const MACHINE = 'specimen-workshop';
const WORKERS = { 'tax-service': 'Tax service', 'receipt-templates': 'Receipt templates', 'builder-two': 'Builder 2' } as const;
const IDLE = { 'stock-list': 'Stock list', 'price-check': 'Price check' } as const;

/** One computer that went away under three workers, and the same one back: each worker says only what it did itself. */
export function createMachineCauseFixture(now: number, repaired: boolean): readonly InboxSharedCause[] {
    const standings = repaired ? ['resumed', 'unknown', 'needs_you'] as const : ['waiting', 'waiting', 'needs_you'] as const;
    return [{
        kind: 'machine', key: 'specimen-cause', serverId: HOME, machineId: MACHINE, standing: repaired ? 'repaired' : 'blocked',
        sinceMs: now - 9 * MINUTE, repairedAtMs: repaired ? now - 2 * MINUTE : null, workerCount: 5,
        idle: Object.keys(IDLE).map(sessionId => ({ serverId: HOME, sessionId })),
        affected: Object.keys(WORKERS).map((id, index) => ({ itemKey: `session:${id}`, standing: standings[index]!,
            address: { kind: 'session', serverId: HOME, id }, titleSource: { serverId: HOME, sessionId: id } })),
    }];
}

/** The row reads its computer's and its workers' names from the store, as in the App. */
export function useMachineCauseNames(shown: boolean): void {
    React.useLayoutEffect(() => {
        if (!shown) return;
        const rows = Object.fromEntries(Object.entries({ ...WORKERS, ...IDLE }).map(([id, name]) => [id, buildSessionListRenderableFromSession(
            createSessionFixture({ id, serverId: HOME, encryptionMode: 'plain', ...(id === 'tax-service' ? { latestTurnId: 'went-on', latestTurnStatus: 'in_progress' } : null), metadata: { path: '/shop', host: 'workshop', name, flavor: 'claude' } }))]));
        storage.setState(state => ({ sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [HOME]: rows } }));
        storage.getState().applyMachines([createMachineFixture({ id: MACHINE, metadata: createMachineMetadataFixture({ host: 'workshop', displayName: 'Workshop' }) })],
            true, { sourceServerId: HOME });
    }, [shown]);
}
