import { randomUUID } from 'node:crypto';
import nacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it } from 'vitest';

import { prepareSessionFollowGuestSourceKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import { MachineSessionFollowSourceGrantV1Schema } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { installSessionFollowGuestSourceKey, readSessionFollowGuestSourceKeyRecipient, removeSessionFollowSource, setSessionFollowSource } from './sessionFollowEdgeService';
import { createGuestFollowPair, createSessionDataKeyCipher } from './sessionFollowGuestSourceKey.testkit';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-follow-guest-key-', initEncrypt: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_FEATURE_SESSIONS_FOLLOWING__ENABLED: 'true' } });
}, 180_000);
afterAll(async () => { await harness?.close(); });

it('stores the opaque carrier on the one edge and refuses a stale write after it is detached', async () => {
    const { accountId, sourceSessionId, destinationSessionId, machine, publicRecipient, custodian } = await createGuestFollowPair();
    const authentication = createPresentUserSessionAccessAuthentication({ env: {} });
    const input = { accountId, sourceSessionId, destinationSessionId, authentication, relation: 'follower' as const };
    const edge = () => db.sessionFollowEdge.findFirst({ where: { sourceSessionId, destinationSessionId, relation: 'follower' },
        select: { guestSourceKey: true } });
    const follow = () => setSessionFollowSource({ ...input, policy: { preset: 'everything' } });
    expect(await follow()).toMatchObject({ ok: true, value: { changed: true } });
    expect(await edge()).toEqual({ guestSourceKey: null });
    const result = await prepareSessionFollowGuestSourceKeyV1({ ...input, requesterAccountId: accountId, machineId: machine.id,
        sourceDataKey: nacl.randomBytes(32), randomBytes: nacl.randomBytes, createSessionCipher: createSessionDataKeyCipher,
        openDestinationDataKey: async () => nacl.randomBytes(32),
        request: async request => {
            const answer = request.method === 'GET' ? await readSessionFollowGuestSourceKeyRecipient(input)
                : await installSessionFollowGuestSourceKey({ ...input, write: request.body });
            return answer.ok ? answer.value : answer;
        },
    });
    expect(result).toEqual({ kind: 'prepared' });
    const stored = MachineSessionFollowSourceGrantV1Schema.parse((await edge())?.guestSourceKey);
    expect(stored.installationId).toBe(publicRecipient.installationId);
    expect(await readSessionFollowGuestSourceKeyRecipient(input)).toEqual({ ok: true, value: { v: 1, outcome: 'installed' } });
    expect(await installSessionFollowGuestSourceKey({ ...input, accountId: custodian.id, write: stored }))
        .toEqual({ ok: false, error: 'session_follow_source_forbidden' });
    expect(await installSessionFollowGuestSourceKey({ ...input, write: { ...stored, installationId: randomUUID() } }))
        .toEqual({ ok: false, error: 'session_follow_source_unavailable' });
    expect(await removeSessionFollowSource(input)).toMatchObject({ ok: true, value: { changed: true } });
    expect(await edge()).toBeNull();
    expect(await installSessionFollowGuestSourceKey({ ...input, write: stored }))
        .toEqual({ ok: false, error: 'session_not_found' });
    expect(await follow()).toMatchObject({ ok: true, value: { changed: true } });
    expect(await installSessionFollowGuestSourceKey({ ...input, write: stored }))
        .toEqual({ ok: false, error: 'session_follow_source_unavailable' });
    expect(await edge()).toEqual({ guestSourceKey: null });
});
