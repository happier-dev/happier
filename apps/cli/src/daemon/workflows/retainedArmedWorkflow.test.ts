import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fastify from 'fastify';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealMachineSecretGrantBoxV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { matchesArmedWorkflowRunKeyV1 } from '@happier-dev/protocol/workflows/workflowStepSessionV1';
import { openWorkflowStartEnvironmentsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { expect, it } from 'vitest';

import type { StoredCredentials } from '@/persistence';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createMachineAccessReadFixture } from './machineAccessRead.testkit';
import { acquireWorkflowAutomationRequesterCredentials, acquireWorkflowRequesterCredentials, retainWorkflowRequesterCredentials } from './requesterCustody';
import { runRetainedArmedWorkflow } from './retainedArmedWorkflow';
import { createRetainedArmedWorkflowFixture } from './retainedArmedWorkflow.testkit';
import type { WorkflowClaimForCoordination } from './worker';

const automationId = 'cd4638cd-444a-42fd-93a2-0be35bffdb9c';
const triggerId = 'd64b55a0-33b9-4fdd-b878-c46459a57988';
const runId = 'f64b55a0-33b9-4fdd-b878-c46459a57988';
const attribution = { serverId: 'home-profile', accountId: 'guest', machineId: 'machine', installationId: 'installation' };
const homeId = 'srv_shared-home';
const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'guest-content-key' };
const admission = { actorAccountId: 'guest', custodianAccountId: 'custodian', role: 'use' as const, encryptionMode: 'e2ee' as const };

it('starts an encrypted guest\'s due schedule with the Workflow they saved here, and reopens the same Run after a restart', async () => {
  const app = fastify();
  app.get('/v1/machines/machine/access', async () => createMachineAccessReadFixture({
    machineId: 'machine', custodianAccountId: 'custodian', effectiveAccessClass: 'full' }));
  app.get('/v1/account/profile', async () => ({ id: 'guest' }));
  app.get('/v1/account/encryption/currentness', async () => ({ ...witness, updatedAt: 1, signingKeyFingerprint: null }));
  app.post(WORKFLOW_RUN_STORAGE_HTTP_PATH, async () => ({ runs: [] }));
  await app.ready();
  const origin = 'http://retained-workflow.test';
  const restore = installAxiosFastifyAdapter({ app, origin });
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'retained-workflow-'));
  try {
    const installationXWingSeed = new Uint8Array(32).fill(41);
    const holder = { homeId, accountId: 'guest', automationId, triggerId, machineId: 'machine', installationId: 'installation' };
    // Their device read these when they saved: one that has ended since, and one that has not.
    const account = (accountId: string, expiresAtMs: number) => ({ account: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId },
      content: { kind: 'connectedService' as const, authenticationModeId: 'oauth', credentialRevision: `csr_${accountId.padEnd(22, '0')}`,
        payload: { v: 1 as const, values: { accessToken: 'lent', expiresAtMs: String(expiresAtMs) } } } });
    const current = account('current', Date.now() + 86_400_000);
    const ended = account('ended', Date.now() - 1);
    const startEnvironments = [{ selection: { profileId: 'guest-preset' }, values: { PRESET_KEY: 'synthetic-preset-value' } }];
    const { contentRoot, material, armedWorkflow, automationCause: cause, accountXWingPublicKey: guestKey } =
      await createRetainedArmedWorkflowFixture(holder, installationXWingSeed, { defaultsByAgentTargetKey: {}, accounts: [current, ended], startEnvironments });
    const usable = { defaultsByAgentTargetKey: {}, accounts: [current, { account: ended.account, content: { refusal: 'access_only_expired', label: 'ended' } }] };
    const credentials: StoredCredentials = { token: 'guest-token', encryption: null };
    const retained = await retainWorkflowRequesterCredentials({ happyHomeDir, scopeId: triggerId, automationId, attribution,
      credentials, machineAdmission: admission, armedWorkflow });
    expect(await readFile(retained.path, 'utf8')).not.toContain('private words');
    const acquired = await acquireWorkflowRequesterCredentials({ ...attribution, happyHomeDir, scopeId: triggerId, serverHttpBaseUrl: origin });
    await acquired?.release();
    const forRunNow = await acquireWorkflowAutomationRequesterCredentials({ happyHomeDir, serverId: 'home-profile', accountId: 'guest', automationId,
      machineId: 'machine', installationId: 'installation', serverHttpBaseUrl: origin });
    await forRunNow?.release();
    expect(forRunNow?.armedWorkflow).toEqual({ triggerId, sealedStart: armedWorkflow });
    if (!acquired?.armedWorkflow) throw new Error('The Workflow was not kept with the schedule');

    const claim: WorkflowClaimForCoordination = { runId, automationId, attempt: 1, expectedRevision: 1, accountCurrentness: witness,
      definitionEnvelope: 'sealed-for-the-guest', automationCause: cause };
    const { armedWorkflow: kept } = acquired;
    const start = async (change: Partial<WorkflowClaimForCoordination> = {}, from: Partial<typeof attribution> = {}, armedWorkflow = kept) =>
      await runRetainedArmedWorkflow({ claim: { ...claim, ...change }, homeId, home: { token: 'computer', serverId: 'home-profile', serverHttpBaseUrl: origin }, happyHomeDir, installationXWingSeed,
        requester: { credentials: acquired.credentials, attribution: { ...attribution, ...from }, armedWorkflow },
        run: async (opened, held) => {
          const material = opened.restrictedFirstStart;
          if (material && !('runDataKey' in material)) throw new Error('Expected the encrypted first start');
          const observationKey = opened.deriveObservationReservationKey?.();
          try {
            return { runKey: material && encodeBase64(material.runDataKey), opened, held,
              observationKey: observationKey && encodeBase64(observationKey) };
          } finally { observationKey?.fill(0); }
        } });

    const first = await start();
    if (!('held' in first) || first.runKey === undefined) throw new Error('The due schedule did not open its Run key');
    expect(first.opened.restrictedFirstStart).toMatchObject({ definition: material.definition, retainedTriggerId: triggerId });
    expect(first.held).toMatchObject({ token: 'guest-token', encryption: null, accountXWingPublicKey: guestKey,
      heldWorkflowRun: { runId, birth: { runDataKey: first.runKey, signIns: { ...usable, startEnvironments: expect.any(String) } } } });
    const sealedContent = first.held.heldWorkflowRun?.birth.signIns?.startEnvironments;
    if (typeof sealedContent !== 'string') throw new Error('Expected the sealed start environment');
    const scope = { homeId, accountId: 'guest', runId, installationId: 'installation' };
    expect(await openWorkflowStartEnvironmentsV1({ sealedContent, scope, recipientXWingSeed: installationXWingSeed })).toEqual(startEnvironments);
    expect(await openWorkflowStartEnvironmentsV1({ sealedContent, scope: { ...scope, accountId: 'custodian' },
      recipientXWingSeed: installationXWingSeed })).toBeNull();
    expect(JSON.stringify(first.held)).not.toContain('synthetic-preset-value');
    expect(matchesArmedWorkflowRunKeyV1(contentRoot, { ...holder, runId },
      decodeBase64(first.runKey))).toBe(true);
    // Before its first saved snapshot the Run already has its own record; the same Run opens with the same key and seal.
    await retainWorkflowRequesterCredentials({ happyHomeDir, scopeId: runId, attribution, credentials: first.held, machineAdmission: admission, fromRunClaim: true });
    const claimed = await acquireWorkflowRequesterCredentials({ ...attribution, happyHomeDir, scopeId: runId, serverHttpBaseUrl: origin });
    await claimed?.release();
    expect(claimed?.credentials.heldWorkflowRun).toEqual(first.held.heldWorkflowRun);
    const again = await start();
    if (!('held' in again)) throw new Error('The same Run did not open again');
    expect(again.held.heldWorkflowRun).toEqual(first.held.heldWorkflowRun);
    const reopenedStart = again.opened.restrictedFirstStart;
    if (!reopenedStart || !('recipientKeyEnvelopes' in reopenedStart)) throw new Error('Expected the encrypted first start');
    expect(reopenedStart.recipientKeyEnvelopes).toMatchObject([
      { recipientAccountId: 'guest', encryptedDataKey: first.held.heldWorkflowRun?.birth.dataEncryptionKey }]);
    const continued = await start({ acceptedEnvelope: 'accepted' });
    if (!('held' in continued)) throw new Error('The accepted Run did not continue');
    expect(continued.opened.restrictedFirstStart).toBeUndefined();
    expect(continued.held.heldWorkflowRun).toEqual(first.held.heldWorkflowRun);
    expect(continued.observationKey).toEqual(expect.any(String));
    expect(continued.observationKey).toBe(first.observationKey);

    const nextRun = await start({ runId: 'a64b55a0-33b9-4fdd-b878-c46459a57988' });
    if (!('held' in nextRun) || nextRun.runKey === undefined) throw new Error('The next Run did not open its Run key');
    expect(nextRun.runKey).not.toBe(first.runKey);
    // "Run now" runs the same kept copy, with a key of its own.
    const now = await start({ runId: 'c64b55a0-33b9-4fdd-b878-c46459a57988', automationCause: { kind: 'manual', invokedAt: 2000 } });
    if (!('held' in now) || now.runKey === undefined) throw new Error('Run now did not open its Run key');
    expect(now.opened.restrictedFirstStart).toMatchObject({ definition: material.definition, retainedTriggerId: triggerId });
    expect(now.runKey).not.toBe(first.runKey);
    expect(matchesArmedWorkflowRunKeyV1(contentRoot, { ...holder, runId: now.opened.runId },
      decodeBase64(now.runKey))).toBe(true);
    expect(now.held.heldWorkflowRun?.birth.signIns).toEqual({ ...usable, startEnvironments: expect.any(String) });
    const { savedWorkSettings: _savedWorkSettings, ...oldMaterial } = material;
    const oldStart = await sealMachineSecretGrantBoxV1({
      plaintext: new TextEncoder().encode(JSON.stringify(oldMaterial)),
      context: new TextEncoder().encode(`happier:retained-armed-workflow:v1\0${JSON.stringify([
        holder.homeId, holder.accountId, holder.automationId, holder.triggerId, holder.machineId, holder.installationId,
      ])}`),
      recipientXWingPublicKey: (await createXWingDraft11Recipient(installationXWingSeed)).publicKey,
      randomBytes,
    });
    expect(await start({ runId: 'b64b55a0-33b9-4fdd-b878-c46459a57988' }, {}, { triggerId, sealedStart: oldStart }))
      .toEqual({ state: 'failed', reason: 'workflow_trigger_target_save_required', admission: 'refused' });
    for (const [change, from] of [
      [{ automationId: 'other' }], [{ automationCause: { ...cause, triggerId: runId } }],
      [{ accountCurrentness: { ...witness, contentKeyFingerprint: 'changed-key' } }], [{}, { accountId: 'custodian' }], [{}, { installationId: 'replacement' }],
    ] as const) {
      expect(await start({ runId: 'b64b55a0-33b9-4fdd-b878-c46459a57988', ...change } as Partial<WorkflowClaimForCoordination>, from)).toEqual({
        state: 'failed', reason: 'workflow_trigger_target_save_required', admission: 'refused' });
    }
  } finally { restore(); await app.close(); await rm(happyHomeDir, { recursive: true, force: true }); }
});

it.each([true, false])('uses a kept subscription only when the scheduled computer belongs to the requester (%s)', async ownMachine => {
  const installationXWingSeed = new Uint8Array(32).fill(41);
  const happyHomeDir = await mkdtemp(join(tmpdir(), 'retained-subscription-'));
  const account = { service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' }, accountId: 'kept-subscription' };
  const entry = { account, content: { kind: 'connectedService' as const, authenticationModeId: 'setup-token',
    credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS', payload: { v: 1 as const, values: { token: 'requester-subscription' } } } };
  const tokenFor = (id: string) => `test.${Buffer.from(JSON.stringify({ sub: id })).toString('base64url')}.signature`;
  try {
    const { armedWorkflow: sealedStart, automationCause } = await createRetainedArmedWorkflowFixture({
      homeId, accountId: attribution.accountId, automationId, triggerId, machineId: attribution.machineId, installationId: attribution.installationId,
    }, installationXWingSeed, { defaultsByAgentTargetKey: {}, accounts: [entry] });
    const accounts = await runRetainedArmedWorkflow({
      claim: { runId, automationId, attempt: 1, expectedRevision: 1, accountCurrentness: witness, definitionEnvelope: 'sealed', automationCause },
      requester: { credentials: { token: tokenFor('guest'), encryption: null }, attribution, armedWorkflow: { triggerId, sealedStart } },
      homeId, home: { token: tokenFor(ownMachine ? 'guest' : 'custodian'), serverId: 'home-profile', serverHttpBaseUrl: 'http://retained-workflow.test' },
      happyHomeDir, installationXWingSeed,
      run: async (_opened, held) => held.heldWorkflowRun?.birth.signIns?.accounts,
    });
    expect(accounts).toEqual(ownMachine ? [entry] : [{ account, content: { refusal: 'connected_account_own_machine_required', label: 'kept-subscription' } }]);
  } finally { await rm(happyHomeDir, { recursive: true, force: true }); }
});
