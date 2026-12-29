import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentActionOutputSchemasV1, DeploymentReceiptResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { prepareOwnServerDeploymentJourney } from '../../src/scenarios/deploymentOwnServer.scenario';
import { createEnvironmentFromApp, prepareAutomationsEverywhereDeployment } from '../../src/testkit/automationsEverywhereDeployment';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'deployment-interrupted-health' });

it('settles a replacement that becomes healthy after the daemon restarts and admits a fresh review', async context => {
  const fixture = await startTeamSetupFFixture({ testDir: run.testDir(context.task.name), dbProvider: 'sqlite' });
  try {
    console.info('Interrupted deployment: Home ready');
    const { docker, account, machine, sourceId } = await prepareOwnServerDeploymentJourney(fixture);
    console.info('Interrupted deployment: daemon enrolled');
    const target = { kind: 'machine' as const, machineId: machine.target.machineId };
    const actions = await account.actionsFromEnrolledCli(machine);
    async function invoke(actionId: ActionId, input: unknown) {
      const result = await actions.executeReviewed(actionId, input, {
        externalActionTarget: target, presentUserConfirmation: { actionId },
      });
      if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
      return result.result;
    }
    const imageTag = 'example/s0-app:current';
    const incumbent = await docker.registerImage('app', 'approval-check', { registryReferences: [imageTag] });
    const input = await prepareAutomationsEverywhereDeployment({ serverId: fixture.serverId,
      projectSourceId: sourceId, machine, docker, invoke,
      createEnvironment: draft => createEnvironmentFromApp(fixture, account, machine.target.machineId, {
        ...draft, definition: { from: 'compose', services: ['app'], profiles: [],
          document: JSON.stringify({ services: { app: { image: imageTag } } }) },
      }),
    });
    const first = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', { ...input, requestKey: randomUUID() }));
    if (!first.ok || !('deploymentId' in first) || first.state !== 'succeeded') throw new Error('Incumbent did not settle');
    expect(await docker.readRunningImageConfig('app')).toBe(incumbent.configDigest);
    console.info('Interrupted deployment: incumbent healthy');
    const address = { serverId: fixture.serverId, environmentId: input.environmentId };
    const replacement = await docker.registerImage('app', 'replacement', { registryReferences: [imageTag] });

    await docker.changeNativeHealth('app', 'starting');
    await docker.holdActivationReply(true);
    const interrupted = invoke('deployments.deploy', { ...input, requestKey: randomUUID() });
    try {
      await Promise.race([docker.waitForActivationReplyHeld(), interrupted.then(() => {
        throw new Error('Replacement returned before its health wait');
      })]);
      expect(await docker.readRunningImageConfig('app')).toBe(replacement.configDigest);
      console.info('Interrupted deployment: replacement starting');
      const oldPid = machine.daemon.proc.child.pid;
      const subscriptions = async () => (await docker.readInvocations()).filter(call => call.args.includes('dial-stdio')).length;
      const before = await subscriptions();
      await machine.restart(async () => { await docker.holdActivationReply(false); });
      expect(machine.daemon.proc.child.pid).not.toBe(oldPid);
      const resumed = await account.actionsFromEnrolledCli(machine);
      const readReceipts = async () => {
        const result = await resumed.executeReviewed('deployments.receipts.list', address, { externalActionTarget: target,
          presentUserConfirmation: { actionId: 'deployments.receipts.list' } });
        if (!result.ok) throw new Error(`Receipt list refused (${result.errorCode})`);
        const listed = DeploymentActionOutputSchemasV1['deployments.receipts.list'].parse(result.result);
        if (!listed.ok) throw new Error(`Receipt list refused (${listed.error})`);
        return listed.items.find(receipt => receipt.id !== first.deploymentId);
      };
      await expect.poll(subscriptions, { timeout: 30_000 }).toBeGreaterThan(before);
      console.info('Interrupted deployment: restarted daemon subscribed to Docker');
      const pending = await readReceipts();
      expect(pending?.state).toMatch(/^(running|outcome_unknown)$/u);
      await docker.changeNativeHealth('app', 'healthy');
      await expect.poll(async () => (await readReceipts())?.state, { timeout: 30_000 }).toBe('succeeded');
      const deployed = await readReceipts();
      const servingResult = await resumed.executeReviewed('deployments.environments.get', address, {
        externalActionTarget: target, presentUserConfirmation: { actionId: 'deployments.environments.get' },
      });
      if (!servingResult.ok) throw new Error(`Environment read refused (${servingResult.errorCode})`);
      const serving = DeploymentActionOutputSchemasV1['deployments.environments.get'].parse(servingResult.result);
      if (!serving.ok) throw new Error(`Environment read refused (${serving.error})`);
      expect(serving.targetLinks.find(link => link.id === input.targetLinkId)?.activeDeploymentId).toBe(deployed?.id);
      console.info('Interrupted deployment: Home records replacement as serving');
      const next = await account.executeAsPerson('deployments.deploy', { ...input, requestKey: randomUUID() },
        { externalActionTarget: target });
      expect(next).toMatchObject({ ok: true, result: { ok: true, state: 'succeeded' } });
    } finally {
      await docker.holdActivationReply(false);
      void interrupted.catch(() => undefined);
    }
  } finally { await fixture.stop(); }
});
