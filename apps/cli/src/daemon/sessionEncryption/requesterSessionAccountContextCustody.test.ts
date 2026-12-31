import { describe, expect, it } from 'vitest';

import type { TrackedSession } from '../types';
import { createRequesterSessionAccountContextCustody, readScopedRequesterSessionCustody } from './requesterSessionAccountContextCustody';
import { mintSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createRequesterSessionRuntimeContextResolver, type RequesterSessionRuntimeContext } from './requesterSessionCredentials';

const attribution = { v: 1, serverId: 'home-a', accountId: 'requester', machineId: 'machine-a', installationId: 'installation-a' } as const;

/**
 * The real resolver and custody select the tracked requester. The held context
 * stands in for the Account observation: its `isCurrent` is that observation's
 * read, counted here.
 */
function heldRequester() {
  let currentnessReads = 0;
  const context = {
    bootstrap: { attribution, getBoundSessionId: () => 'session-a' },
    isCurrent: async () => { currentnessReads += 1; return true; },
  } as unknown as RequesterSessionRuntimeContext;
  const trackingKey = mintSessionTrackingKey();
  const tracked = { trackingKey, happySessionId: 'session-a', requesterSessionRuntimeContext: context,
    requesterWorkAttributionV1: attribution } as unknown as TrackedSession;
  const trackedSessions = new Map([[trackingKey, tracked]]);
  const resolver = createRequesterSessionRuntimeContextResolver({ trackedSessions,
    getCreateRuntime: () => null, recoverBootstrap: async () => null });
  const custody = createRequesterSessionAccountContextCustody({ trackedSessions,
    resolveRequesterSessionRuntimeContext: resolver, serverId: 'home-a', machineId: 'machine-a',
    externalActionAccountId: 'owner', isRetired: () => false });
  return { custody, context, reads: () => currentnessReads };
}

describe('requester Session account custody', () => {
  it('reads the held requester currentness once per resolve', async () => {
    const { custody, context, reads } = heldRequester();
    expect(await custody.resolveSessionAccountContext('session-a')).toBe(context);
    expect(reads()).toBe(1);
  });

  it('uses held custodian credentials for an admitted owner options read even with a tracked requester', async () => {
    const { custody } = heldRequester();
    expect(await custody.resolveSessionAccountContext('session-a', undefined, undefined, {
      authorization: { kind: 'session.read', sessionId: 'session-a' },
      machineAdmission: {
        actorAccountId: 'owner', custodianAccountId: 'owner', machineId: 'machine-a',
        installationId: 'installation-a', role: 'manage', encryptionMode: 'plain',
      },
    })).toBeNull();
  });
});

describe('scoped Session requester custody', () => {
  // The record executeSpawnSessionRequest keeps for a scoped start: the Home-signed requester, named by its Home id.
  const signed = { serverId: 'home-identity', accountId: 'guest', machineId: 'machine-a', installationId: 'installation-a' };
  const expected = { ...signed, serverId: 'home-a' };
  const track = () => {
    const tracked: TrackedSession = { trackingKey: mintSessionTrackingKey(), pid: process.pid, startedBy: 'daemon',
      happySessionId: 'session-a', scopedSessionRequester: { attribution: signed, homeServerIdentityId: 'home-identity' } };
    return { tracked, trackedSessions: new Map([[tracked.trackingKey, tracked]]) };
  };
  const read = (trackedSessions: ReturnType<typeof track>['trackedSessions'], overrides: Partial<{ sessionId: string; attribution: typeof expected }> = {}) =>
    readScopedRequesterSessionCustody({ trackedSessions, sessionId: 'session-a', serverId: 'home-a',
      serverHttpBaseUrl: 'https://home.test', attribution: expected, isCurrent: async () => true, ...overrides });

  it("names only the signed requester's exact Session and holds no sign-in", async () => {
    const { trackedSessions } = track();
    const custody = read(trackedSessions);
    expect(custody).toMatchObject({ attribution: expected, homeServerIdentityId: 'home-identity' });
    expect(custody).not.toHaveProperty('credentials');
    expect(custody?.getBoundSessionId()).toBe('session-a');
    expect(await custody?.isCurrent()).toBe(true);
    expect(read(trackedSessions, { attribution: { ...expected, accountId: 'someone-else' } })).toBeNull();
    expect(read(trackedSessions, { attribution: { ...expected, installationId: 'installation-b' } })).toBeNull();
    expect(read(trackedSessions, { sessionId: 'session-b' })).toBeNull();
  });

  it('ends with the tracked Session and never stands in for a retained sign-in', async () => {
    const { tracked, trackedSessions } = track();
    const custody = read(trackedSessions);
    trackedSessions.delete(tracked.trackingKey);
    expect(await custody?.isCurrent()).toBe(false);
    const withRuntime = track();
    withRuntime.tracked.requesterSessionRuntimeContext = {} as RequesterSessionRuntimeContext;
    expect(read(withRuntime.trackedSessions)).toBeNull();
  });

  it("refuses the person's Account work without their sign-in, and still serves its process", async () => {
    const forMachineOwner = (externalActionAccountId: string, context: RequesterSessionRuntimeContext | null = null) => {
      const { trackedSessions } = track();
      return createRequesterSessionAccountContextCustody({ trackedSessions, externalActionAccountId, serverId: 'home-a',
        machineId: 'machine-a', isRetired: () => false, resolveRequesterSessionRuntimeContext: async () => context });
    };
    const refusal = { code: 'requester_account_material_unavailable', retryable: false };
    const shared = forMachineOwner('owner');
    await expect(shared.resolveSessionAccountContext('session-a')).rejects.toMatchObject(refusal);
    await expect(shared.withSessionAccountContext('session-a', async () => 'ran')).rejects.toMatchObject(refusal);
    await expect(shared.assertSessionAccountCurrent('session-a', null)).rejects.toMatchObject(refusal);
    expect(await shared.withSessionProcessContext('session-a', async context => context)).toBeNull();
    await expect(shared.assertSessionProcessCurrent('session-a', null)).resolves.toBeUndefined();
    // On their own computer the same start runs as this Machine's Account.
    expect(await forMachineOwner('guest').resolveSessionAccountContext('session-a')).toBeNull();
    const signedIn = { bootstrap: { attribution: expected }, isCurrent: async () => false } as RequesterSessionRuntimeContext;
    expect(await forMachineOwner('owner', signedIn).resolveSessionAccountContext('session-a')).toBe(signedIn);
    await expect(shared.assertSessionProcessCurrent('session-a', signedIn)).rejects.toThrow('requester_session_not_current');
  });

  it('lets the signed start answer only while the sign-in is not here', async () => {
    const requesterOf = async (sealsRequesterSignIn: boolean, session: Partial<TrackedSession>, kept: RequesterSessionRuntimeContext | null) => {
      const { tracked, trackedSessions } = track();
      const scoped = { ...tracked.scopedSessionRequester!, start: { v: 1, token: 'signed-start',
        binding: { ...(sealsRequesterSignIn ? { sealsRequesterSignIn } : {}) } } } as unknown as NonNullable<TrackedSession['scopedSessionRequester']>;
      Object.assign(tracked, { scopedSessionRequester: scoped }, session);
      const custody = createRequesterSessionAccountContextCustody({ trackedSessions, externalActionAccountId: 'owner', serverId: 'home-a',
        machineId: 'machine-a', isRetired: () => false, resolveRequesterSessionRuntimeContext: async () => kept });
      return await custody.readSignedStartRequester(tracked) === scoped ? 'signed start' : 'sign-in';
    };
    const signIn = { bootstrap: { attribution: expected }, isCurrent: async () => true } as RequesterSessionRuntimeContext;
    expect(await requesterOf(false, {}, null)).toBe('signed start');
    // Started with Full access.
    expect(await requesterOf(true, { requesterSessionRuntimeContext: signIn }, signIn)).toBe('sign-in');
    // Started again after the access was lowered.
    expect(await requesterOf(true, {}, null)).toBe('signed start');
    // A restarted daemon opens the kept sign-in at its first use, and finds none once the access was lowered.
    expect(await requesterOf(true, { reattachedFromDiskMarker: true }, signIn)).toBe('sign-in');
    expect(await requesterOf(true, { reattachedFromDiskMarker: true }, null)).toBe('signed start');
  });
});
