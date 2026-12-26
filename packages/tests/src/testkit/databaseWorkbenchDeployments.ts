import { execFile } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { DeploymentTeardownResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DeploymentTeardownPreviewV1Schema } from '@happier-dev/protocol/deployments/deploymentTeardownVolumesV1';

import { resolveOwnServerDeploymentEnvironmentInstanceIdForHost } from '../../../../apps/cli/src/deployments/targets/ownServer/paths';
import { resolveEnvironmentComposeProjectName } from '../../../../apps/cli/src/workspaces/projectSetup/projectNativeResolution';
import {
  DBW_COMPOSE_CLEANUP_DIR,
  downDatabaseWorkbenchComposeProject,
  readDatabaseWorkbenchComposeResources,
} from '../../scripts/databaseWorkbenchComposeCleanup.mjs';
import type { startDatabaseWorkbenchFixture } from './databaseWorkbench';

const docker = promisify(execFile);

type Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchFixture>>;
type Account = Awaited<ReturnType<Fixture['createAccount']>>;
type Machine = Awaited<ReturnType<Fixture['enrollDaemon']>>;

/** Track teardown through the latest deployed Link for each Environment. */
export function trackDatabaseWorkbenchDeployments(fixture: Fixture, testDir: string) {
  const root = process.env[DBW_COMPOSE_CLEANUP_DIR] ?? testDir;
  const cleanups: Array<() => Promise<void>> = [];

  async function cleanup() {
    const errors: unknown[] = [];
    for (const dispose of cleanups.splice(0).reverse()) {
      try { await dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length) throw new AggregateError(errors, 'DBW deployment cleanup failures');
  }

  return {
    cleanup,
    async recordInitialDeploy(account: Account, machine: Machine, placement: { environmentId: string; targetLinkId: string }) {
      const target = { serverId: fixture.serverId, ...placement, reason: 'manual' };
      const environmentInstanceId = resolveOwnServerDeploymentEnvironmentInstanceIdForHost(fixture.serverId, placement.environmentId);
      const project = resolveEnvironmentComposeProjectName({ environmentInstanceId, services: [] });
      // Record before the Action can create a network, even if no receipt is returned.
      const directory = join(root, project);
      await mkdir(directory, { recursive: true });
      cleanups.push(async () => {
        const before = await readDatabaseWorkbenchComposeResources(project);
        if (![...before.containers, ...before.networks, ...before.volumes].length) return;
        try {
          const cli = await account.actionsFromEnrolledCli(machine);
          const context = { externalActionTarget: { kind: 'machine' as const, machineId: machine.target.machineId } };
          const preview = await cli.execute('deployments.teardown', { ...target, mode: 'preview' }, context);
          if (!preview.ok) throw new Error(`Teardown preview refused (${preview.errorCode})`);
          const inventory = DeploymentTeardownPreviewV1Schema.parse(preview.result);
          const removed = await cli.executeReviewed('deployments.teardown', { ...target, removeEnvironment: true,
            volumes: inventory.volumes.map(({ machineId, name }) => ({ machineId, name, disposition: 'delete', confirmation: name })) },
          { ...context, presentUserConfirmation: { actionId: 'deployments.teardown' } });
          if (!removed.ok) throw new Error(`Teardown refused (${removed.errorCode})`);
          const settled = DeploymentTeardownResultV1Schema.parse(removed.result);
          if (!settled.ok || !('state' in settled ? settled.state === 'succeeded' : 'environmentRemoved' in settled)) {
            throw new Error('Teardown did not settle successfully');
          }
          const remaining = await readDatabaseWorkbenchComposeResources(project);
          const remainingVolumes = new Set(remaining.volumes);
          if (inventory.volumes.length) {
            const { stdout } = await docker('docker', ['volume', 'ls', '--format', '{{.Name}}']);
            const nativeVolumes = new Set(stdout.trim().split(/\r?\n/u));
            for (const { name } of inventory.volumes) {
              if (nativeVolumes.has(name)) remainingVolumes.add(name);
            }
          }
          if (remaining.containers.length || remaining.networks.length || remainingVolumes.size) {
            throw new Error(`Product Delete left resources for ${project}: ${JSON.stringify({ ...remaining, volumes: [...remainingVolumes] })}`);
          }
          console.log(`[dbw-compose] Product Delete removed ${project}`);
        } catch (error) {
          try {
            await downDatabaseWorkbenchComposeProject(directory, project);
          } catch (fallbackError) {
            throw new AggregateError([error, fallbackError], `Product and Compose cleanup failed for ${project}`);
          }
          throw new Error(`Product cleanup failed for ${project}; Compose cleanup ran`, { cause: error });
        }
      });
      return project;
    },
    async run(body: () => Promise<void>) {
      const errors: unknown[] = [];
      try {
        await body();
      } catch (error) {
        errors.push(error);
      } finally {
        for (const dispose of [cleanup, () => fixture.stop()]) {
          try { await dispose(); } catch (error) { errors.push(error); }
        }
      }
      if (errors.length === 1) throw errors[0];
      if (errors.length) throw new AggregateError(errors, 'DBW fixture and cleanup failures');
    },
  };
}
