import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { MACHINE_HOME_CLIENT_CERTIFICATE_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';

import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { getServerProfile } from '@/server/serverProfiles';
import { updateSettings } from '@/persistence';

import { createHarness, resetFilesystemApprovalSocketBoundary } from './executeExternalAction.filesystemApprovals.testkit';

afterEach(() => {
  vi.restoreAllMocks();
  resetFilesystemApprovalSocketBoundary();
  resetServerFeaturesClientForTests();
});

const actionId = MACHINE_HOME_CLIENT_CERTIFICATE_SET_ACTION_ID_V1;
const input = { machineId: 'machine', credential: null };
const serverId = 'srv_n2';

it.each([
  { surface: 'cli', policy: 'default' },
  { surface: 'cli', policy: 'allowed' },
  { surface: 'mcp', policy: 'default' },
  { surface: 'mcp', policy: 'allowed' },
] as const)('uses the receiving daemon on $surface with $policy approval policy', async ({ surface, policy }) => {
  const h = await createHarness(actionId, policy, false, 'srv_n2', undefined, false, false,
    { authentication: 'terminal', ...(policy === 'allowed' ? { allowedActionIds: [actionId] } : {}) });
  try {
    const binding = {
      origin: 'https://home.example.test',
      certificatePath: join(h.directory, 'client-cert.pem'),
      keyPath: join(h.directory, 'client-key.pem'),
    };
    await updateSettings(settings => ({
      ...settings,
      servers: { ...settings.servers!, [serverId]: { ...settings.servers![serverId]!, clientCertificate: binding } },
    }));
    expect((await getServerProfile(serverId)).clientCertificate).toEqual(binding);
    if (surface === 'mcp') {
      await h.connectInstalledMachine();
      const pending = h.runSavedProfileMcp(input, actionId, true);
      if (policy === 'default') {
        await Promise.race([
          expect.poll(() => h.hasApproval(), { timeout: 5000 }).toBe(true),
          pending.then(result => { throw new Error(`Certificate removal completed before approval: ${JSON.stringify(result)}`); }),
        ]);
        expect((await getServerProfile(serverId)).clientCertificate).toEqual(binding);
        expect(await h.approval()).toMatchObject({ status: 'open', actionId, requestedSurface: 'mcp' });
        const decided = await h.decide('approve');
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'approved' } });
      }
      const result = await pending;
      expect(result, JSON.stringify({ result, paths: h.networkPaths, outcomes: h.rpcOutcomes }))
        .toMatchObject({ status: 'removed' });
      expect((await getServerProfile(serverId)).clientCertificate).toBeUndefined();
      if (policy === 'default') expect((await h.approval()).execution).toMatchObject({ ok: true, result: { status: 'removed' } });
      expect(h.hasApproval()).toBe(policy === 'default');
      return;
    }
    let observedBeforeApproval = false;
    const result = await h.runPublicCli(input, actionId, {
      yes: true, machineId: input.machineId,
      requestId: '20fe7087-0c1a-4255-b208-fccfd776ca75',
      beforeApproval: () => { observedBeforeApproval = true; },
    });
    expect(result, JSON.stringify(h.rpcOutcomes.filter(outcome =>
      outcome && typeof outcome === 'object' && 'errorCode' in outcome).map(outcome => outcome.errorCode)))
      .toMatchObject({ ok: true, data: { status: 'removed' } });
    expect((await getServerProfile(serverId)).clientCertificate).toBeUndefined();
    expect(observedBeforeApproval).toBe(policy === 'default');
    expect(h.hasApproval()).toBe(policy === 'default');
  } finally { await h.close(); }
}, 120_000);
