import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { createNativeSoftwareInstallFixture } from '@/testkit/machines/nativeSoftwareInstall';
import { nativeTerminal, packageOs } from '@/testkit/machines/nativeSoftwareOs';
import { isActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { MachineSetupApplyInputV1Schema, MachineSetupApplyResultV1Schema, MachineSetupPlanInputV1Schema, MachineSetupPlanResultV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import { createMachineSetupEffectPlan } from '@happier-dev/cli-common/machineSetup';
import { BACKUP_RECEIVER_RECIPE_REF_V1 } from '@happier-dev/protocol/machines/setup/machineRecipeReferenceV1';
import { BACKUP_RECEIVER_RECIPE } from '../../../../../packages/plugins/machine-recipes/src/backupReceiver';
import { prepareBackupAnotherMachineForHost } from '@/deployments/backups/anotherMachineForHost';
import { projectBackupReceiverResults, projectBackupReceiverPlanResults } from './backupReceiverResult';

const publicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIJXmQhNPw7NtvqN7BA5pjk3OmlG6GgD2uXfMWLNa7z5h';
const evidence = { status: 'ready' as const, publicKey, fingerprint: computeSshHostKeyFingerprint(publicKey.split(' ')[1]!) };
const selection = { ref: BACKUP_RECEIVER_RECIPE_REF_V1, inputs: {
  username: 'archive-receiver', chrootPath: '/srv/backups', repositoryPath: '/srv/backups/project/archive',
  senderPublicKey: publicKey, administrator: { username: 'root', host: 'receiver', address: '127.0.0.1' }, sshServiceUnit: 'ssh.service', endpoint: { host: 'fd00::2', port: 2205 },
  connection: { host: 'sender', address: 'fd00::1' },
} };
const identity = { machineId: 'receiver', installationId: 'installation-b' };

describe('receiving daemon backup receiver result', () => {
  it.each(['first', 'later', 'no script'] as const)('returns the receiver result after native Setup settles (%s)', async recoverScript => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'happier-receiver-action-'));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const account = userInfo(), keyPath = join(root, 'host_ed25519'), policy = join(root, 'receiver.conf');
    await writeFile(`${keyPath}.pub`, `${publicKey} receiver\n`);
    await writeFile(policy, 'receiver policy', { mode: 0o600 });
    // This declaration isolates the evidence carrier, not receiver provisioning.
    // Home and process IO use the canonical native Software fixture; all Setup
    // preparation, native interpretation, result parsing and projection stay real.
    const fixture = await createNativeSoftwareInstallFixture({ scenario: 'apt', additionalPlugins: [{ files: {}, manifest: {
      schemaVersion: 2, id: BACKUP_RECEIVER_RECIPE_REF_V1.pluginId, version: '1.0.0', displayName: 'Receiver carrier fixture', runtime: { apiVersion: 1 },
      contributes: { machineRecipes: [{ id: BACKUP_RECEIVER_RECIPE_REF_V1.recipeId, revision: '1', title: 'Receiver carrier',
        inputSchema: BACKUP_RECEIVER_RECIPE.inputSchema, steps: [{ id: 'receiver-policy', kind: 'file', path: policy,
          owner: account.username, group: account.username, mode: 0o600, content: { kind: 'literal', value: 'receiver policy' },
          probe: { kind: 'sshd', publicHostKeyEvidence: true, contexts: [{ user: account.username, host: 'sender', address: '127.0.0.1',
            expected: { forcecommand: 'internal-sftp' } }] } }], removeSteps: [] }] },
    } }] });
    // Satisfied Setup is rechecked by the daemon without elevation. Both Plan
    // and Apply must see the same receiver on the OS process boundary.
    packageOs.redirectExecFile = (command, args) => {
      let stdout: string;
      if (command === 'getent' && args.at(-1) === account.username) {
        stdout = args.includes('passwd')
          ? `${account.username}:x:${account.uid}:${account.gid}:fixture:${account.homedir}:/bin/sh\n`
          : `${account.username}:x:${account.gid}:\n`;
      } else if (command === '/usr/sbin/sshd' && args[0] === '-T') {
        stdout = `hostkey ${keyPath}\nforcecommand internal-sftp\n`;
      } else if (command === '/usr/sbin/sshd' && args[0] === '-t') {
        stdout = '';
      } else {
        return null;
      }
      return { file: process.execPath, args: ['-e', 'process.stdout.write(process.argv[1])', stdout] };
    };
    onTestFinished(() => { packageOs.redirectExecFile = null; });
    if (recoverScript === 'no script') {
      const senderPublicKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN1ir6uUERF9XyRYueuc2N9bO9XGthGuw1v/YXPNIOlJ';
      const network = { provider: { pluginId: 'happier.access.tailscale', localId: 'tailscale' },
        networkIdentity: 'shared-private-network', displayName: null, dnsName: null, state: 'ready' as const,
        interfaceName: null, sourceRanges: [], magicDnsEnabled: null };
      const receiverInputs = selection.inputs;
      const settled = await prepareBackupAnotherMachineForHost({ serverId: 'srv_home',
        setup: { kind: 'anotherMachine', machineId: fixture.machine.id, expectedInstallationId: fixture.installation.installationId,
          receiverInputs, senderIdentity: { publicKey: senderPublicKey,
            sshPrivateKey: { kind: 'secret', ref: 'happier:shared-secret:v1:sender-key', resourceRevision: 1 },
            repositoryPassword: { kind: 'secret', ref: 'happier:shared-secret:v1:repository-password', resourceRevision: 1 },
          } },
        context: { surface: 'ui', hostReviewedChild: { async invoke(child) {
          if (child.action === 'machines.setup.plan') {
            const input = MachineSetupPlanInputV1Schema.parse(child.input);
            const context = fixture.context('machines.setup.plan', input.sources ? 'receiver-review' : 'receiver-read');
            return { ok: true, result: await fixture.machineSetupPlan({ input, context }) };
          }
          const input = MachineSetupApplyInputV1Schema.parse(child.input);
          const result = await fixture.machineSetupApply({ input, context: fixture.context('machines.setup.apply', 'receiver-apply') });
          return isActionExecuteFailure(result) ? result : { ok: true, result };
        } } } }, { name: 'Backup', audience: {}, expectedScopeKey: 'fixture', signal: new AbortController().signal,
        readCredentials: async () => null, sourceMachineId: 'backup-sender',
        async readMachinePrivateNetworks(machineId) {
          if (machineId === fixture.machine.id) return { installationId: fixture.installation.installationId,
            networks: [{ ...network, addresses: [receiverInputs.endpoint.host] }] };
          expect(machineId).toBe('backup-sender');
          return { installationId: 'sender-installation', networks: [{ ...network, addresses: [receiverInputs.connection.address] }] };
        },
      });
      expect(settled).toMatchObject({ status: 'ready', setupOperation: { operationId: expect.any(String) },
        senderIdentity: { publicKey: senderPublicKey }, config: { ...receiverInputs.endpoint, username: receiverInputs.username,
          path: '/project/archive', hostKey: `[fd00::2]:2205 ${publicKey}` }, fingerprint: evidence.fingerprint });
      return;
    }
    const sources = [{ kind: 'direct' as const, setup: { items: [{ kind: 'setupRecipe' as const, selection }],
      scripts: [...(recoverScript === 'later' ? [{ body: 'printf FIRST', affects: 'none' as const }] : []),
        { body: 'exit 23', affects: 'none' as const }] } }];
    const plan = MachineSetupPlanResultV1Schema.parse(await fixture.machineSetupPlan({ input: { homeId: 'srv_home',
      machineId: fixture.machine.id, sources, mode: 'effects' }, context: fixture.context('machines.setup.plan') }));
    const input = { homeId: 'srv_home', machineId: fixture.machine.id,
      desiredRevision: plan.desiredRevision, sources: plan.sources, exclusions: plan.exclusions, recipePlans: plan.recipePlans ?? [] };
    nativeTerminal.onLaunch = () => queueMicrotask(() =>
      nativeTerminal.exit?.(nativeTerminal.launches.at(-1)?.args.at(-1) === 'exit 23' ? 23 : 0));
    const result = await fixture.apply({ input, context: fixture.context('machines.setup.apply') });
    expect(result).toMatchObject({ ok: false, errorCode: 'machine_setup_setup_failed',
      details: { kind: 'finiteCommand', phase: 'setup', step: recoverScript === 'first' ? 0 : 1, exitCode: 23 } });
    expect(await fixture.client.getMachineSetupDesiredSnapshot()).toMatchObject({ status: 'ready',
      policy: { revision: plan.desiredRevision + 1,
        sourceFacts: { direct: { pendingScripts: [recoverScript === 'first' ? 0 : 1] } } } });
    const retry = fixture.context('machines.setup.apply', 'receiver-retry');
    const authorization = retry.externalActionExecutionAuthorization!;
    const context = { ...retry, externalActionExecutionAuthorization: { ...authorization, binding: { ...authorization.binding,
      workflowActionOrigin: { runId: 'receiver-setup', requestId: 'receiver-retry' } } } };
    const recipeEffects = fixture.rootLaunches.length;
    nativeTerminal.onLaunch = () => queueMicrotask(() => nativeTerminal.exit?.(0));
    const resumed = await fixture.apply({ input, context });
    expect(fixture.rootLaunches).toHaveLength(recipeEffects);
    // A resumed script does not repeat the native SSH probe or claim old Plan evidence.
    expect(resumed).toMatchObject({ backupReceivers: [{ status: 'unavailable', machineId: fixture.machine.id,
      endpoint: selection.inputs.endpoint, reason: 'ssh_configuration_unavailable' }] });
  });

  it('binds the public witness to the selected endpoint and SFTP-visible path in the public setup result', () => {
    const backupReceivers = projectBackupReceiverResults({ ...identity,
      recipes: [{ sourceIndex: 0, itemIndex: 1, selection, evidence }] });
    expect(MachineSetupApplyResultV1Schema.parse({ operationId: 'setup-operation', backupReceivers }))
      .toMatchObject({ backupReceivers: [{ status: 'ready', sourceIndex: 0, itemIndex: 1, ...identity,
        endpoint: { host: 'fd00::2', port: 2205 }, username: 'archive-receiver', path: '/project/archive',
        hostKey: `[fd00::2]:2205 ${publicKey}`, fingerprint: evidence.fingerprint }] });
    expect(projectBackupReceiverResults({ ...identity, recipes: [{ sourceIndex: 0, itemIndex: 1, evidence,
      selection: { ...selection, inputs: { ...selection.inputs, endpoint: { host: 'receiver.example', port: 22 } } } }] }))
      .toMatchObject([{ hostKey: `receiver.example ${publicKey}` }]);
  });

  it('never promotes selection or stale Plan evidence into settled receiver evidence', () => {
    const step = { id: 'policy', kind: 'file' as const, path: '/etc/ssh/sshd_config.d/receiver.conf', owner: 'root', group: 'root',
      mode: 0o600, content: { kind: 'literal' as const, value: 'policy' },
      probe: { kind: 'sshd' as const, contexts: [{ user: 'archive-receiver', host: 'sender', address: '127.0.0.1' }], publicHostKeyEvidence: true as const } };
    const plan = createMachineSetupEffectPlan({ basis: { kind: 'setup', machineId: identity.machineId, desiredRevision: 0, selection },
      steps: [step], nativeFacts: [{ stepId: step.id, status: 'satisfied', facts: { sshHostKeyEvidence: evidence } }] });
    const input = { ...identity, entries: [{ sourceIndex: 0, itemIndex: 1, plan }] };
    expect(projectBackupReceiverPlanResults(input)).toMatchObject([{ status: 'ready' }]);
    expect(projectBackupReceiverPlanResults({ ...input, nativeHostKeys: [] }))
      .toMatchObject([{ status: 'unavailable', reason: 'ssh_configuration_unavailable', ...identity }]);
    expect(projectBackupReceiverPlanResults({ ...input, nativeHostKeys: [{ planIndex: 1, stepId: step.id, evidence }] }))
      .toMatchObject([{ status: 'unavailable' }]);
    expect(projectBackupReceiverPlanResults({ ...input, planIndexOffset: 1,
      nativeHostKeys: [{ planIndex: 1, stepId: step.id, evidence }] })).toMatchObject([{ status: 'ready' }]);
  });

  it('reports invalid receiver paths and missing public keys without inventing receiver readiness', () => {
    const project = (inputs: typeof selection.inputs, unavailable?: { status: 'unavailable'; reason: 'host_key_unreadable' }) =>
      projectBackupReceiverResults({ ...identity, recipes: [{ sourceIndex: 0, itemIndex: 1,
        selection: { ...selection, inputs }, ...(unavailable ? { evidence: unavailable } : {}) }] });
    expect(project(selection.inputs)).toMatchObject([{ status: 'unavailable', reason: 'ssh_configuration_unavailable' }]);
    expect(project(selection.inputs, { status: 'unavailable', reason: 'host_key_unreadable' }))
      .toMatchObject([{ status: 'unavailable', reason: 'host_key_unreadable' }]);
    expect(project({ ...selection.inputs, repositoryPath: '/srv/backups-sibling/archive' }))
      .toMatchObject([{ status: 'unavailable', reason: 'receiver_inputs_unavailable' }]);
  });
});
