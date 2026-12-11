import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SessionListQueryV1 } from '@happier-dev/protocol';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';

import { createMachineSessionProjectReclassification } from './reclassifyMachineSessionProjects';
import { readManagedCheckoutAccountUse } from './readManagedCheckoutAccountUse';
import {
  createArchivedManagedCheckoutExitRetry,
  subscribeArchivedManagedCheckoutCleanup,
} from './subscribeArchivedManagedCheckoutCleanup';

afterEach(() => vi.restoreAllMocks());

const HOME = 'srv_home';
const credentials = { token: 'owner-token', encryption: null } as const;
const ref = (id: string, rootPath: string): WorkspaceRefV1 => ({
  id,
  serverId: HOME,
  machineId: 'machine-a',
  rootPath,
  createdAtMs: 1,
});

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('daemon session lifecycle coordination concurrency cost contracts', () => {
  it('reclassifyMachineSessionProjects overlaps bootstrap reads, active/archived scans, and session PATCHes with bounded concurrency', async () => {
    let inFlightBootstrap = 0;
    let maxInFlightBootstrap = 0;
    let inFlightScans = 0;
    let maxInFlightScans = 0;
    let inFlightPatches = 0;
    let maxInFlightPatches = 0;
    const patchedIds: string[] = [];

    const makeRaw = (id: string): RawSessionRecord => {
      const metadata = createTestMetadata({ path: '/work/app', machineId: 'machine-a' });
      const fields = buildSessionMetadataEnvelopeFields({
        writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
        credentials,
        accountEncryptionMode: 'plain',
        storedContentMode: 'plain',
        metadata,
        agentState: null,
      });
      return createSessionRecordFixture({
        id,
        encryptionMode: 'plain',
        metadataVersion: 0,
        agentStateVersion: 0,
        metadataLayoutVersion: 1,
        metadata: fields.sharedMetadata.ciphertext,
        ownerMetadata: fields.ownerMetadata,
        projectKey: null,
        projectKeyNone: true,
        share: null,
      }) as RawSessionRecord;
    };

    const activeRows = Array.from({ length: 12 }, (_, i) => makeRaw(`active-${i}`));
    const archivedRows = Array.from({ length: 12 }, (_, i) => makeRaw(`archived-${i}`));

    vi.spyOn(axios, 'get').mockImplementation(async (url) => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) {
        inFlightBootstrap += 1;
        maxInFlightBootstrap = Math.max(maxInFlightBootstrap, inFlightBootstrap);
        await delay(15);
        inFlightBootstrap -= 1;
        return {
          status: 200,
          data: {
            mode: 'plain',
            version: 1,
            signingKeyFingerprint: null,
            contentKeyFingerprint: null,
            updatedAt: 0,
            recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
          },
        };
      }
      throw new Error(`Unexpected GET ${String(url)}`);
    });

    vi.spyOn(axios, 'patch').mockImplementation(async (url) => {
      const sessionId = String(url).split('/').pop()!;
      inFlightPatches += 1;
      maxInFlightPatches = Math.max(maxInFlightPatches, inFlightPatches);
      await delay(15);
      inFlightPatches -= 1;
      patchedIds.push(sessionId);
      return {
        status: 200,
        data: {
          success: true,
          metadataLayoutVersion: 1,
          sharedMetadata: { version: 1 },
          agentState: { version: 1 },
        },
      };
    });

    const reclassify = createMachineSessionProjectReclassification({
      credentials,
      machineId: 'machine-a',
      resolveHomeServerId: async () => {
        inFlightBootstrap += 1;
        maxInFlightBootstrap = Math.max(maxInFlightBootstrap, inFlightBootstrap);
        await delay(15);
        inFlightBootstrap -= 1;
        return HOME;
      },
      readCandidates: async (query: SessionListQueryV1) => {
        inFlightScans += 1;
        maxInFlightScans = Math.max(maxInFlightScans, inFlightScans);
        await delay(15);
        inFlightScans -= 1;
        return {
          sessions: query.storage === 'active' ? activeRows : archivedRows,
          hasNext: false,
          nextCursor: null,
        };
      },
    });

    await reclassify(
      { scopeKey: 'scope', workspaceRefs: [] },
      { scopeKey: 'scope', workspaceRefs: [ref('app', '/work/app')] },
    );

    expect(patchedIds).toHaveLength(24);
    expect(maxInFlightBootstrap).toBe(2);
    expect(maxInFlightScans).toBe(2);
    expect(maxInFlightPatches).toBeGreaterThanOrEqual(4);
    expect(maxInFlightPatches).toBeLessThanOrEqual(16);
  });

  it('readManagedCheckoutAccountUse overlaps per-session readManagedId probes with bounded concurrency', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const sessions = Array.from({ length: 24 }, (_, i) => ({
      id: `session-${i}`,
      computerMachineBinding: { machineId: 'controller' },
    }));

    const used = await readManagedCheckoutAccountUse({
      sessionId: 'archived-target',
      machineId: 'controller',
      managedId: 'target-sandbox',
      scopeKey: 'scope-a',
      pass: new Map(),
      fetchPage: async () => ({ sessions, hasNext: false, nextCursor: null }),
      readManagedId: async () => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await delay(15);
        inFlight -= 1;
        return 'other-sandbox';
      },
    });

    expect(used).toBe(false);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
    expect(maxInFlight).toBeLessThanOrEqual(8);
  });

  it('subscribeArchivedManagedCheckoutCleanup overlaps inventory discovery, reconcile cleanups, and exit retries', async () => {
    let inFlightDiscovery = 0;
    let maxInFlightDiscovery = 0;
    let inFlightCleanup = 0;
    let maxInFlightCleanup = 0;
    const cleaned: string[] = [];

    const controller = subscribeArchivedManagedCheckoutCleanup({
      onSessionArchivedStateChange: () => () => {},
      listRetainedSessionIds: async () => {
        inFlightDiscovery += 1;
        maxInFlightDiscovery = Math.max(maxInFlightDiscovery, inFlightDiscovery);
        await delay(15);
        inFlightDiscovery -= 1;
        return Array.from({ length: 16 }, (_, i) => `retained-${i}`);
      },
      listRequesterSessionIds: async () => {
        inFlightDiscovery += 1;
        maxInFlightDiscovery = Math.max(maxInFlightDiscovery, inFlightDiscovery);
        await delay(15);
        inFlightDiscovery -= 1;
        return Array.from({ length: 8 }, (_, i) => `requester-${i}`);
      },
      cleanup: async (sessionId) => {
        inFlightCleanup += 1;
        maxInFlightCleanup = Math.max(maxInFlightCleanup, inFlightCleanup);
        await delay(15);
        inFlightCleanup -= 1;
        if (sessionId === 'retained-3') throw new Error('offline');
        cleaned.push(sessionId);
      },
    });

    const result = await controller.reconcile();
    expect(result.failedSessionIds).toEqual(['retained-3']);
    expect(cleaned).toHaveLength(23);
    expect(maxInFlightDiscovery).toBe(2);
    expect(maxInFlightCleanup).toBeGreaterThanOrEqual(4);
    expect(maxInFlightCleanup).toBeLessThanOrEqual(8);

    let inFlightRetry = 0;
    let maxInFlightRetry = 0;
    const retried: string[] = [];
    const retry = createArchivedManagedCheckoutExitRetry(async (sessionId) => {
      inFlightRetry += 1;
      maxInFlightRetry = Math.max(maxInFlightRetry, inFlightRetry);
      await delay(15);
      inFlightRetry -= 1;
      retried.push(sessionId);
    });
    for (let i = 0; i < 16; i += 1) retry.defer(`deferred-${i}`);
    await retry.onSessionExit();
    expect(retried).toHaveLength(16);
    expect(maxInFlightRetry).toBeGreaterThanOrEqual(4);
    expect(maxInFlightRetry).toBeLessThanOrEqual(8);
  });
});
