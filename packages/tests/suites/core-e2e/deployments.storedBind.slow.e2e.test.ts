import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { DeploymentChildRpcV1Schema } from '@happier-dev/protocol/deployments/deploymentChildRpcV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentServiceCopiesResultV1Schema } from '@happier-dev/protocol/deployments/deploymentServiceCopiesV1';
import { readDeploymentSavedServiceCopiesV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { DeploymentActionInputSchemasV1, DeploymentReceiptResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { prepareOwnServerDeploymentJourney } from '../../src/scenarios/deploymentOwnServer.scenario';
import { createEnvironmentFromApp, prepareAutomationsEverywhereDeployment } from '../../src/testkit/automationsEverywhereDeployment';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture } from '../../src/testkit/teamSetupF';

const run = createRunDirs({ runLabel: 'deployment-stored-bind' });
const exec = promisify(execFile);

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
});

it('applies service copies through the confirmed App and enrolled CLI Actions on the serving release', async context => {
  const postgres = await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  try {
    const fixture = await startTeamSetupFFixture({
      testDir: run.testDir(context.task.name), dbProvider: 'postgres',
      serverEnv: { DATABASE_URL: postgres.homeDatabaseUrl },
      captureUpgradedMessages: true, advertiseRequestObservationEndpoint: true,
    });
    try {
      const { docker, account, machine, sourceId } = await prepareOwnServerDeploymentJourney(fixture);
      const cli = await account.actionsFromEnrolledCli(machine);
      const machineId = machine.target.machineId;
      const externalActionTarget = { kind: 'machine' as const, machineId };
      const fromCli = (actionId: ActionId, input: unknown) => cli.executeReviewed(actionId, input, {
        externalActionTarget, presentUserConfirmation: { actionId },
      });
      const invoke = async (actionId: ActionId, input: unknown) => {
        const result = await fromCli(actionId, input);
        if (!result.ok) throw new Error(`${actionId} refused (${result.errorCode})`);
        return result.result;
      };

      const image = await docker.registerImage('app', 'copies');
      const fixed = await docker.registerImage('fixed', 'copies');
      const stored = await docker.registerImage('stored', 'copies');
      const input = await prepareAutomationsEverywhereDeployment({
        serverId: fixture.serverId, projectSourceId: sourceId, machine, docker, invoke,
        createEnvironment: draft => createEnvironmentFromApp(fixture, account, machineId, {
          ...draft, definition: { from: 'compose', services: ['app', 'fixed', 'stored'], profiles: [],
            document: JSON.stringify({
              services: {
                app: { image: image.registryReference, scale: 1 },
                fixed: { image: fixed.registryReference, container_name: 'fixed-copies' },
                stored: { image: stored.registryReference, volumes: ['data:/data'] },
              },
              volumes: { data: {} },
            }),
          },
        }),
      });
      const deployed = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', { ...input, requestKey: randomUUID() }));
      if (!deployed.ok || !('deploymentId' in deployed) || deployed.state !== 'succeeded') {
        throw new Error('Own-server deploy did not settle');
      }

      const ui = await connectUiPersonActionClient({ serverUrl: fixture.actionServerApiUrl,
        addressAnchorUrl: fixture.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
      try {
        const fromApp = (actionId: ActionId, actionInput: unknown) => ui.executeConfirmed(actionId, actionInput, {
          externalActionTarget, surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
          serverId: ui.serverId, serverIdentityId: fixture.serverId, actionRequestId: randomUUID(),
        });
        const address = { serverId: fixture.serverId, environmentId: input.environmentId };
        const copiesAction = DEPLOYMENT_SERVICE_COPIES_ACTION_ID_V1;
        const runningCopies = async (service: string) => {
          const { stdout } = await exec(docker.executablePath, ['ps',
            '--filter', `label=com.docker.compose.service=${service}`, '--format', '{{.ID}}']);
          return stdout.split('\n').filter(Boolean).length;
        };
        const expectServing = async (copies: number) => {
          const detail = await ui.readDeploymentEnvironment(input.environmentId);
          if (!detail.ok) throw new Error(`Environment read refused (${detail.failure.code})`);
          const { environment, content, targetLinks } = detail.value;
          if (!content) throw new Error('Environment content is unavailable');
          expect(await readDeploymentSavedServiceCopiesV1(content.definition)).toContainEqual({ service: 'app', copies });
          expect(targetLinks.find(link => link.targetLink.id === input.targetLinkId)?.targetLink.activeDeploymentId)
            .toBe(deployed.deploymentId);
          expect(await docker.readRunningImageConfig('app')).toBe(image.configDigest);
          expect(await runningCopies('app')).toBe(copies);
          return environment.revision;
        };

        let expectedRevision = await expectServing(1);
        for (const [caller, execute] of [['App', fromApp], ['enrolled CLI', fromCli]] as const) {
          for (const copies of [2, 1]) {
            const result = await execute(copiesAction, { ...address, service: 'app', copies, expectedRevision });
            if (!result.ok) throw new Error(`${caller} applying ${copies} copies was refused (${result.errorCode})`);
            const applied = DeploymentServiceCopiesResultV1Schema.parse(result.result);
            expect(applied.members).toMatchObject([{ machineId, state: 'applied', running: copies }]);
            expectedRevision = await expectServing(copies);
            expect(expectedRevision).toBe(applied.revision);
          }
        }

        for (const [service, reason] of [['fixed', 'container_name'], ['stored', 'writable_volume']] as const) {
          for (const copies of [2, { least: 1, most: 2, targetCpu: 80 }]) {
            const refused = await fromCli(copiesAction, { ...address, service, copies, expectedRevision });
            expect.soft(refused).toMatchObject({
              ok: false, errorCode: 'deployment_service_copies_unavailable', details: { reason },
            });
            const detail = await ui.readDeploymentEnvironment(input.environmentId);
            if (!detail.ok) throw new Error(`Environment read refused (${detail.failure.code})`);
            expect.soft(detail.value.environment.revision).toBe(expectedRevision);
            expect.soft(await readDeploymentSavedServiceCopiesV1(detail.value.content!.definition))
              .not.toContainEqual({ service, copies });
            expectedRevision = detail.value.environment.revision;
            expect(await runningCopies(service)).toBe(1);
          }
        }
        // The signed routing for serviceCopies is the exact child job. Parse a check emitted by the enrolled CLI.
        const childChecks = fixture.requestProxy!.upgradedMessages().flatMap(message => {
          const prefix = /^42\d*/u.exec(message)?.[0];
          if (!prefix || !message.startsWith(`[${JSON.stringify(SOCKET_RPC_EVENTS.REQUEST)},`, prefix.length)) return [];
          let packet: unknown;
          try { packet = JSON.parse(message.slice(prefix.length)); } catch { return []; }
          if (!Array.isArray(packet)) return [];
          const rpc = readRecord(packet[1]);
          if (rpc.method !== `${machineId}:${RPC_METHODS.DAEMON_DEPLOYMENT_CHILD}`) return [];
          const routing = readRecord(readRecord(readRecord(rpc.workspaceSyncSourceExecution).externalActionExecution).deploymentChildRouting);
          if (routing.kind !== 'serviceCopies' || routing.checkOnly !== true) return [];
          return [DeploymentChildRpcV1Schema.parse(routing)];
        });
        expect(childChecks).toEqual(expect.arrayContaining([
          expect.objectContaining({ kind: 'serviceCopies', checkOnly: true, deploymentId: deployed.deploymentId,
            input: expect.objectContaining({ environmentId: input.environmentId, service: 'stored', copies: 2 }) }),
        ]));

        const next = DeploymentReceiptResultV1Schema.parse(await invoke('deployments.deploy', { ...input, requestKey: randomUUID() }));
        expect(next).toMatchObject({ ok: true, state: 'succeeded' });
        expect(await runningCopies('fixed')).toBe(1);
        expect(await runningCopies('stored')).toBe(1);
      } finally { await ui.close(); }
    } finally { await fixture.stop(); }
  } finally { await postgres.stop(); }
});
