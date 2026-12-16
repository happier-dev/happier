import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentActionInputSchemasV1, DeploymentReceiptResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { prepareOwnServerDeploymentJourney } from '../../src/scenarios/deploymentOwnServer.scenario';
import { prepareAutomationsEverywhereDeployment } from '../../src/testkit/automationsEverywhereDeployment';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'deployment-stored-bind' });

it('saves and deploys a captured bind through the enrolled daemon', async context => {
  const fixture = await startTeamSetupFFixture({ testDir: run.testDir(context.task.name), dbProvider: 'sqlite' });
  try {
    const { docker, account, machine, sourceId } = await prepareOwnServerDeploymentJourney(fixture);
    const actions = await account.actionsFromEnrolledCli(machine);
    const target = { kind: 'machine' as const, machineId: machine.target.machineId };
    async function invoke(actionId: ActionId, input: unknown) {
      const result = await actions.executeReviewed(actionId, input, {
        externalActionTarget: target, presentUserConfirmation: { actionId },
      });
      if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
      return result.result;
    }

    const image = await docker.registerImage('app', 'stored-bind');
    const sidecar = { path: 'config/app.conf', content: 'MODE=captured\n' };
    const input = await prepareAutomationsEverywhereDeployment({
      serverId: fixture.serverId, projectSourceId: sourceId, machine, docker,
      invoke: (actionId, draft) => actionId === 'deployments.environments.create' ? invoke(actionId, {
        ...DeploymentActionInputSchemasV1[actionId].parse(draft), definition: { from: 'compose', services: ['app'], profiles: [], publicFiles: [sidecar],
          document: JSON.stringify({ services: { app: { image: image.registryReference, volumes: [
            { type: 'bind', source: `./${sidecar.path}`, target: '/app.conf', read_only: true },
          ] } } }) },
      }) : invoke(actionId, draft),
    });
    const deployed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', { ...input, requestKey: randomUUID() }));
    expect(deployed).toMatchObject({ ok: true, state: 'succeeded' });
    const activation = (await docker.readInvocations()).findLast(invocation => invocation.args.includes('up'));
    const projectDirectoryFlag = activation?.args.indexOf('--project-directory') ?? -1;
    const releaseFolder = projectDirectoryFlag >= 0 ? activation?.args[projectDirectoryFlag + 1] : undefined;
    if (!releaseFolder) throw new Error('Native activation omitted the captured source folder');
    await expect(readFile(join(releaseFolder, sidecar.path), 'utf8')).resolves.toBe(sidecar.content);
  } finally { await fixture.stop(); }
}, 0);
