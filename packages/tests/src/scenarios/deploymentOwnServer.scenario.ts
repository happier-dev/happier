import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { expect } from 'vitest';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentActionOutputSchemasV1, DeploymentReceiptGetResultV1Schema, DeploymentReceiptResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { sealSavedSecretResourceRecipientEnvelopeV1, sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { SharedSavedSecretMutationOutputV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { createOwnServerDockerBoundary } from '../../../../apps/cli/src/deployments/targets/ownServer/ownServerDeployment.testkit';
import { prepareAutomationsEverywhereDeployment } from '../testkit/automationsEverywhereDeployment';
import type { TeamSetupFFixture } from '../testkit/teamSetupF';
import { runDeploymentOwnServerBackup } from '../testkit/deploymentOwnServerBackup';
import { fetchAccountId } from '../testkit/socialFriends';
import { runFreshDeploymentSourceSmoke } from './deployments.scenario';

/** Real Account, Source and enrolled daemon setup belongs to the journey's fixture lifetime. */
export async function prepareOwnServerDeploymentJourney(fixture: TeamSetupFFixture) {
  const tools = await mkdtemp(join(tmpdir(), 'deployment-journey-docker-'));
  const docker = await createOwnServerDockerBoundary(tools);
  const source = await runFreshDeploymentSourceSmoke(fixture, {
    env: { PATH: `${tools}${delimiter}${process.env.PATH ?? ''}` },
  });
  return { tools, docker, ...source };
}

export type PreparedOwnServerDeploymentJourney = Awaited<ReturnType<typeof prepareOwnServerDeploymentJourney>>;

/** Fake Docker executable is the OS boundary; the daemon, preparation and receipts remain real. */
export async function runOwnServerDeploymentJourney(fixture: TeamSetupFFixture, prepared: PreparedOwnServerDeploymentJourney) {
  const { tools, docker, account, machine, sourceId } = prepared;
  async function invoke(actionId: ActionId, input: unknown) {
    const result = await account.executeReviewed(actionId, input, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId },
    });
    if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
    return result.result;
  }
  const input = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId,
    projectSourceId: sourceId, machine, docker, invoke, volumeBackup: true });
  const deployStartedAt = Date.now();
  const deployed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', input));
  expect(deployed).toMatchObject({ ok: true, state: 'succeeded' });
  if (!deployed.ok || !('deploymentId' in deployed)) throw new Error('Own-server deploy did not settle');
  if (fixture.requestProxy) {
    const environmentPath = `/v1/deployments/environments/${encodeURIComponent(input.environmentId)}`;
    const requests = fixture.requestProxy.entries()
      .filter(request => request.startedAtMs >= deployStartedAt)
      .map(request => ({ method: request.method, path: request.path.split('?')[0] }));
    const admission = requests.findIndex(request => request.method === 'POST' && request.path === `${environmentPath}/deploy`);
    const transition = requests.findIndex(request => request.method === 'POST'
      && request.path === `${environmentPath}/deployments/${encodeURIComponent(deployed.deploymentId)}/transitions`);
    expect(admission).toBeGreaterThanOrEqual(0);
    expect(transition).toBeGreaterThan(admission);
    const startup = requests.slice(admission + 1, transition);
    expect(startup.filter(request => request.method === 'POST' && request.path === environmentPath),
      'controller Environment reads between deployment admission and the running transition').toHaveLength(3);
  }
  const receipt = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', {
    serverId: fixture.serverId, environmentId: input.environmentId, deploymentId: deployed.deploymentId,
  }));
  expect(receipt).toMatchObject({ ok: true, deployment: { state: 'succeeded' } });
  await runDeploymentOwnServerBackup({ fixture, account, machine, docker, tools, ...input, deploymentId: deployed.deploymentId });
  const firstImage = await docker.readRunningImageConfig('app');
  expect(firstImage, 'the first receipt must correspond to a running app').toEqual(expect.any(String));
  const address = { serverId: input.serverId, environmentId: input.environmentId };
  const invokeFromSettings = async (actionId: ActionId, body: unknown) => {
    const result = await account.executeAsPerson(actionId, body, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
    });
    if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
    return result.result;
  };
  const current = DeploymentActionOutputSchemasV1['deployments.environments.get'].parse(await invoke('deployments.environments.get', address));
  if (!current.ok) throw new Error(`Environment unavailable (${current.error})`);
  const resourceId = randomUUID();
  const runtimeValue = randomUUID();
  const accountId = await fetchAccountId(fixture.server.baseUrl, account.credentials.token);
  const encryption = account.credentials.encryption;
  if (encryption?.type !== 'dataKey') throw new Error('Own-server fixture requires an enrolled Account content key');
  const resourceDataKey = Uint8Array.from(randomBytes(32));
  const secretName = 'Journey app credential';
  const secret = await (async () => {
    try {
      return SharedSavedSecretMutationOutputV1Schema.parse(await invoke('secrets.shared.create', {
        resourceId, displayName: secretName, kind: 'token', encryptionMode: 'e2ee',
        storedContent: sealSavedSecretResourceStoredContentV1({ resourceId, mode: 'e2ee', resourceDataKey,
          content: { v: 1, name: secretName, kind: 'token', value: runtimeValue }, randomBytes }),
        keyEnvelopes: [{ recipientAccountId: accountId, ...sealSavedSecretResourceRecipientEnvelopeV1({
          resourceDataKey, recipientContentPublicKey: encryption.publicKey, randomBytes }) }],
      }));
    } finally { resourceDataKey.fill(0); }
  })();
  const bound = DeploymentActionOutputSchemasV1['deployments.bindings.set'].parse(await invokeFromSettings('deployments.bindings.set', {
    ...address, expectedRevision: current.environment.revision,
    set: [{ purpose: 'variable', name: 'APP_CREDENTIAL', phase: 'runtime',
      source: { kind: 'secret', ref: formatSharedSavedSecretRefV1(secret.resourceId), resourceRevision: secret.revision } }],
    remove: [],
  }));
  if (!bound.ok) throw new Error(`Environment binding refused (${bound.error})`);
  if (!bound.preparedArtifact) throw new Error('Environment binding omitted its prepared content reference');
  const nextImage = await docker.registerImage('app', 'upgrade');
  const document = JSON.stringify({
    services: { app: { image: nextImage.registryReference, volumes: ['data:/data'], environment: { APP_CREDENTIAL: '${APP_CREDENTIAL:?}' } } },
    volumes: { data: {} },
  });
  const updated = DeploymentActionOutputSchemasV1['deployments.environments.update'].parse(await invokeFromSettings('deployments.environments.update', {
    ...address, expectedRevision: bound.revision, ...bound.preparedArtifact,
    patch: { definition: { from: 'compose', document, profiles: [], services: ['app'] } },
  }));
  expect(updated).toMatchObject({ ok: true });
  const upgraded = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', { ...input, requestKey: randomUUID() }));
  expect(upgraded).toMatchObject({ ok: true, state: 'succeeded' });
  if (!upgraded.ok || !('deploymentId' in upgraded)) throw new Error('Second own-server deploy did not settle');
  expect(upgraded.deploymentId).not.toBe(deployed.deploymentId);
  expect(await docker.readRunningImageConfig('app')).toBe(nextImage.configDigest);
  expect((await docker.readRuntimeEnvironment('app')).APP_CREDENTIAL === runtimeValue, 'the runtime received the bound Saved Secret').toBe(true);

  const rolledBack = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.rollback', {
    ...address, deploymentId: deployed.deploymentId, requestKey: randomUUID(),
  }));
  expect(rolledBack).toMatchObject({ ok: true, state: 'succeeded' });
  if (!rolledBack.ok || !('deploymentId' in rolledBack)) throw new Error('Own-server rollback did not settle');
  const rollbackReceipt = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', {
    ...address, deploymentId: rolledBack.deploymentId,
  }));
  expect(rollbackReceipt).toMatchObject({ ok: true, deployment: { id: rolledBack.deploymentId,
    state: 'succeeded', rollbackOfDeploymentId: deployed.deploymentId } });
  expect(await docker.readRunningImageConfig('app')).toBe(firstImage);

  const teardown = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.teardown', {
    ...input, reason: 'manual',
  }));
  expect(teardown).toMatchObject({ ok: true, state: 'succeeded' });
  if (!teardown.ok || !('deploymentId' in teardown)) throw new Error('Own-server teardown did not settle');
  const proof = DeploymentReceiptGetResultV1Schema.parse(await invoke('deployments.receipts.get', { serverId: fixture.serverId,
    environmentId: input.environmentId, deploymentId: teardown.deploymentId }));
  expect(proof).toMatchObject({ ok: true, deployment: { state: 'succeeded' } });
  if (!proof.ok) throw new Error('Teardown receipt unavailable');
  const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
    addressAnchorUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
  try {
    const detail = await ui.readDeploymentReceipt(input.environmentId, teardown.deploymentId);
    if (!detail.ok) throw new Error(`Teardown proof unavailable: ${detail.failure.code}`);
    expect(detail.value.content.teardown?.proofs).toEqual(expect.arrayContaining([expect.objectContaining({ step: 'verify' })]));
  } finally { await ui.close(); }
  expect(await docker.readRunningImageConfig('app')).toBeNull();
}

/** Holder archive files of one deployment origin in this daemon's native deployment roots. */
async function readHolderArchives(homeDir: string, deploymentId: string): Promise<readonly string[]> {
  const found: string[] = [];
  const list = async (path: string) => readdir(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as string[];
    throw error;
  });
  for (const server of await list(join(homeDir, 'servers'))) {
    const deployments = join(homeDir, 'servers', server, 'deployments');
    for (const environment of await list(deployments)) {
      const origin = join(deployments, environment, 'image-archives', deploymentId);
      for (const file of await list(origin)) if (file.endsWith('.tar')) found.push(join(origin, file));
    }
  }
  return found;
}

/** FLEET-REPLAY-1123 cut 52: a reviewed Delete left every holder archive. The real Home root
 * history read, through the daemon's receipt-list storage, decides what this Delete retires. */
export async function runOwnServerEnvironmentDeleteArchiveJourney(fixture: TeamSetupFFixture, prepared: PreparedOwnServerDeploymentJourney) {
  const { docker, account, machine, sourceId } = prepared;
  async function invoke(actionId: ActionId, input: unknown) {
    const result = await account.executeReviewed(actionId, input, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId },
    });
    if (!result.ok) throw new Error(`${actionId}: ${JSON.stringify(result)}`);
    return result.result;
  }
  const deploy = async (input: unknown) => {
    const deployed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', input));
    if (!deployed.ok || !('deploymentId' in deployed) || deployed.state !== 'succeeded') throw new Error(`Deploy: ${JSON.stringify(deployed)}`);
    return deployed.deploymentId;
  };
  const staging = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId, projectSourceId: sourceId,
    name: 'Delete staging', machine, docker, invoke });
  const promotedOrigin = await deploy(staging);
  const unreferenced = await deploy(staging);
  const production = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId, projectSourceId: sourceId,
    name: 'Delete production', protection: 'production', machine, docker, invoke });
  const promoted = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.promote', { serverId: fixture.serverId,
    environmentId: production.environmentId, sourceEnvironmentId: staging.environmentId, sourceDeploymentId: promotedOrigin,
    artifact: 'image' }));
  expect(promoted, JSON.stringify(promoted)).toMatchObject({ ok: true, state: 'succeeded' });
  const kept = await readHolderArchives(machine.homeDir, promotedOrigin);
  const retired = await readHolderArchives(machine.homeDir, unreferenced);
  expect(kept.length, 'promoted origin holder archives before Delete').toBeGreaterThan(0);
  expect(retired.length, 'unreferenced holder archives before Delete').toBeGreaterThan(0);
  const removed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.teardown', {
    ...staging, reason: 'manual', removeEnvironment: true,
  }));
  expect(removed, JSON.stringify(removed)).toMatchObject({ ok: true, state: 'succeeded', environmentRemoved: true });
  // Retirement needs Home's live references on every history page; a missing page would keep both.
  expect(await readHolderArchives(machine.homeDir, unreferenced)).toEqual([]);
  expect(await readHolderArchives(machine.homeDir, promotedOrigin)).toEqual(kept);
}
