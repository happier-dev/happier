import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  SESSION_DRAFT_PRESENCE_ROUTE, SESSION_DRAFT_V2_ROUTE_MUTATE,
  createSessionDraftPrivatePayloadV2, SessionDraftMutateResponseV2Schema,
  type SessionDraftAddressV2, type SessionDraftStoredContentEnvelopeV2,
} from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { encrypt } from '@/api/encryption';
import { readSessionDraftPresence } from '@/session/drafts/readSessionDraftPresence';
import { createProcessOwnershipReadFixture } from '@/daemon/processes/ownership/processOwnershipFixture.testkit';
import { resolveProcessOwnership } from '@/daemon/processes/ownership/resolveProcessOwnership';
import type { HappierProcessRoot } from '@/daemon/processes/ownership/types';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '@/daemon/types';
import type { LiveWorkInventoryV1 } from '@/daemon/lifecycle/managedActivity';
import { createAuthenticatedTestApp } from '../../../../server/sources/app/api/testkit/sqliteFastify';
import { registerSessionDraftRoutes } from '../../../../server/sources/app/account/sessionDrafts/registerSessionDraftRoutes';
import { db } from '../../../../server/sources/storage/db';
import { createAccountTokenForTests, createLightSqliteHarness } from '../../../../server/sources/testkit/lightSqliteHarness';
import { planIdleSessions } from './guardPlanner';
import { evaluateSessionEligibility } from './sessionEligibility';

let home: Awaited<ReturnType<typeof createLightSqliteHarness>>;
beforeAll(async () => {
  home = await createLightSqliteHarness({ tempDirPrefix: 'happier-guard-draft-clear-', initAuth: true });
  home.resetEnv({ HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
}, 120_000);
afterAll(async () => { await home?.close(); });

it.each([
  ['plain', 'session'], ['plain', 'run'], ['e2ee', 'session'], ['e2ee', 'run'],
] as const)('restarts the idle interval when a synced %s %s draft is cleared', async (encryptionMode, kind) => {
  const account = await db.account.create({ data: { encryptionMode } });
  const session = await db.session.create({
    data: { accountId: account.id, tag: randomUUID(), encryptionMode, metadata: '{}' },
  });
  const stranger = await db.account.create({ data: { encryptionMode } });
  const provenance = { kind: 'account', authority: 'present_user' } as const;
  const token = await createAccountTokenForTests(account.id, provenance);
  const strangerToken = await createAccountTokenForTests(stranger.id, provenance);
  const app = createAuthenticatedTestApp({ authentication: 'real' });
  const requests: string[] = [];
  app.addHook('onRequest', async request => { requests.push(`${request.method} ${request.url}`); });
  registerSessionDraftRoutes(app);
  try {
    const serverHttpBaseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
    const requester = { token, serverHttpBaseUrl, isCurrent: async () => true };
    const exactPath = SESSION_DRAFT_PRESENCE_ROUTE.replace(':sessionId', session.id);
    const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(),
      Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };

    const address: SessionDraftAddressV2 = kind === 'session' ? { kind, sessionId: session.id }
      : { kind, sessionId: session.id, runId: randomUUID() };
    const field = <T>(value: T) => ({ mutationId: randomUUID(), value });
    const payload = createSessionDraftPrivatePayloadV2(address, { v: 1, extensions: {},
      composer: { text: field('unsent'), mentions: field([]), attachments: field([]) },
      target: { kind: 'session', routing: {
        recipient: field(address.kind === 'run' ? { mode: 'manual', recipient: { kind: 'execution_run', runId: address.runId } } : null),
        agentContinuation: field(null), executionRunDelivery: field(null),
      } },
    });
    const content: SessionDraftStoredContentEnvelopeV2 = encryptionMode === 'plain' ? { t: 'plain', v: payload }
      : { t: 'encrypted', c: encodeBase64(encrypt(randomBytes(32), 'legacy', payload)) };
    const mutate = async (expectedRevision: number | 'absent', next: typeof content | null) => {
      const result = await fetch(serverHttpBaseUrl + SESSION_DRAFT_V2_ROUTE_MUTATE, {
        method: 'POST', headers, body: JSON.stringify({ address, expectedRevision, content: next }),
      });
      const body: unknown = await result.json();
      expect(result.status, JSON.stringify(body)).toBe(200);
      const mutation = SessionDraftMutateResponseV2Schema.parse(body);
      if (mutation.status !== 'updated') throw new Error('Draft mutation did not update');
      return mutation.record;
    };

    const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(30), pid: 30,
      happySessionId: session.id, startedBy: 'daemon' };
    const root: HappierProcessRoot = { owner: { kind: 'session', sessionId: session.id },
      pid: tracked.pid, start: { startTimeMs: 1 }, live: true, ownerCreatedAtMs: 1 };
    const principal = { kind: 'uid', value: '1' } as const;
    const snapshot = { status: 'ok' as const, capturedAtMs: 120_000, logicalCpus: 1,
      rows: [{ pid: root.pid, ppid: null, start: root.start, principal,
        name: 'Session', memory: { bytes: 100, kind: 'rss' as const }, cpuTimeUs: 0 }] };
    const ownership = createProcessOwnershipReadFixture({ snapshot, roots: [root],
      rows: resolveProcessOwnership({ snapshot, roots: [root], daemonPrincipal: principal, platform: 'darwin' }) },
    { platform: 'darwin', bootTimeMs: undefined });
    const inventory: LiveWorkInventoryV1 = { coverage: 'complete', items: [
      { category: 'session', ownerRef: tracked, attribution: { kind: 'unknown' }, state: 'settled', settledAt: 1 },
    ] };
    const policy = { enabled: true, afterMs: 60_000, warnBeforeMs: 30_000 };
    const reads: string[][] = [];
    const look = async (now: number) => {
      const from = requests.length;
      const draft = await readSessionDraftPresence({ sessionId: session.id, requester });
      reads.push(requests.slice(from));
      const eligibility = await evaluateSessionEligibility({ tracked, inventory, draft,
        resume: { sessionId: session.id, options: { directory: '/project' } } });
      return planIdleSessions({ inventory, ownership, policy, now, keepRunningAnchors: new Map(),
        targets: [{ kind: 'session', root, tracked, label: 'Session', eligibility }] });
    };

    const written = await mutate('absent', content);
    expect(written.updatedAt).toBeGreaterThan(1 + policy.afterMs);
    expect((await look(written.updatedAt)).items).toEqual([]);

    const cleared = await mutate(written.revision, null);
    expect(cleared.content).toBeNull();
    const deadline = cleared.updatedAt + policy.afterMs;
    for (const now of [cleared.updatedAt, deadline - 1]) {
      expect(await look(now)).toMatchObject({ nextAt: deadline, items: [{ stopAt: deadline }] });
    }
    expect(await look(deadline)).toMatchObject({ items: [{ stopAt: deadline }] });
    expect(reads).toEqual(Array.from({ length: 4 }, () => [`GET ${exactPath}`]));

    const refused = await fetch(serverHttpBaseUrl + exactPath, {
      headers: { ...headers, Authorization: `Bearer ${strangerToken}` },
    });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: 'credential_scope_denied' });
  } finally { await app.close(); }
});
