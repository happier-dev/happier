import { once } from 'node:events';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';

import { LocalServiceLauncherSnapshotV1Schema } from '@happier-dev/protocol/local/services/launcher/v1';

import { encodeWorkbenchPageSubPath } from '../../../../plugins/database-workbench/src/ui/surface/subPath';

import { prepareDatabaseWorkbenchPostgresService, startDatabaseWorkbenchInsightsFixture } from '../databaseWorkbench';
import type { trackDatabaseWorkbenchDeployments } from '../databaseWorkbenchDeployments';
import type { ShipFindingDraft } from '../databaseWorkbenchShipCapture';
import { ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID } from '../../../../plugins/database-workbench/src/ui/surface/views';

type Fixture = Awaited<ReturnType<typeof startDatabaseWorkbenchInsightsFixture>>;
type CompleteTerminalConnect = NonNullable<Parameters<typeof startDatabaseWorkbenchInsightsFixture>[0]['completeTerminalConnect']>;

export type WorkbenchFixtureRequest =
  | { kind: 'start'; testDir: string; workspaceDir: string; launchPostgres?: boolean }
  | { kind: 'approved' }
  | { kind: 'observe-cli-authentication' }
  | { kind: 'connect'; label: string }
  | { kind: 'sql'; database: string; input: string }
  | { kind: 'ship-capture-and-deployment' }
  | { kind: 'ship-draft-edited'; originalText: string }
  | { kind: 'worktree-ready' }
  | { kind: 'worktree-sql'; input: string };

export type WorkbenchFixtureReply =
  | { kind: 'pair'; options: Omit<Parameters<CompleteTerminalConnect>[0], 'waitForSuccess'> }
  | { kind: 'cli-authenticated' }
  | { kind: 'ready'; scope: Fixture['scope']; runtime: Fixture['runtime']; postgresService?: { id: string } }
  | { kind: 'connected'; subPath: string }
  | { kind: 'ship-deployment'; address: { environmentId: string; projectSourceId: string }; view: string; subPath: string }
  | ({ kind: 'ship-finding' } & ShipFindingDraft)
  | { kind: 'ship-draft-unsent' }
  | { kind: 'sql'; output: string }
  | { kind: 'worktree-ready' }
  | { kind: 'failed'; error: string };

export async function serveDatabaseWorkbenchFixture(path: string) {
  const socket = createConnection({ path });
  await once(socket, 'connect');
  const messages = createInterface({ input: socket, crlfDelay: Infinity })[Symbol.asyncIterator]();
  const send = (reply: WorkbenchFixtureReply) => {
    if (socket.writable) socket.write(`${JSON.stringify(reply)}\n`);
  };
  const receive = async (): Promise<WorkbenchFixtureRequest | undefined> => {
    const message = await messages.next();
    return message.done ? undefined : JSON.parse(message.value);
  };

  let fixture: Fixture | undefined;
  let deployments: ReturnType<typeof trackDatabaseWorkbenchDeployments> | undefined;
  let postgres: Awaited<ReturnType<typeof prepareDatabaseWorkbenchPostgresService>> | undefined;
  try {
    const start = await receive();
    if (start?.kind !== 'start') return;
    fixture = await startDatabaseWorkbenchInsightsFixture({
      testDir: start.testDir,
      ...(start.launchPostgres && { guestReachableHome: { host: '127.0.0.1' } }),
      workspaceDir: start.workspaceDir,
      async prepareWorkspace(directory) {
        if (!start.launchPostgres) return undefined;
        postgres = await prepareDatabaseWorkbenchPostgresService(directory);
        return postgres.databaseUrl;
      },
      async completeTerminalConnect({ waitForSuccess, ...options }) {
        send({ kind: 'pair', options });
        const decision = await receive();
        if (decision?.kind !== 'approved' && decision?.kind !== 'observe-cli-authentication') {
          throw new Error('Browser closed during Terminal Connect');
        }
        await waitForSuccess();
        if (decision.kind === 'observe-cli-authentication') send({ kind: 'cli-authenticated' });
      },
    });
    let postgresService;
    if (postgres) {
      const observed = await fixture.owner.execute('localServices.launcher.snapshot', {
        machineId: fixture.machine.target.machineId, workspaceRoot: fixture.machine.workspaceDir,
      });
      if (!observed.ok) throw new Error(`DBW launcher snapshot refused (${observed.errorCode})`);
      const snapshot = LocalServiceLauncherSnapshotV1Schema.parse(observed.result);
      const target = snapshot.targets.find(row => row.declaration?.selection.kind === 'manifest'
        && row.declaration.selection.name === 'postgres');
      if (!target?.actions.includes('start')) throw new Error('DBW manifest PostgreSQL is missing its Start action');
      postgresService = { id: target.id };
    }
    send({ kind: 'ready', scope: fixture.scope, runtime: fixture.runtime, postgresService });
    for (let request = await receive(); request; request = await receive()) {
      if (request.kind === 'connect') {
        const descriptor = await fixture.connectDatabase(fixture.postgres.selectedDatabaseUrl, request.label);
        send({ kind: 'connected', subPath: encodeWorkbenchPageSubPath(descriptor) });
      } else if (request.kind === 'sql') {
        send({ kind: 'sql', output: await fixture.postgres.sql(request.database, request.input) });
      } else if (request.kind === 'ship-capture-and-deployment') {
        if (!postgresService) throw new Error('DBW ship journey did not declare a worktree PostgreSQL service');
        const current = fixture;
        const [{ trackDatabaseWorkbenchDeployments }, { exerciseShipCapture }, { exerciseShipDeployment }] = await Promise.all([
          import('../databaseWorkbenchDeployments'),
          import('../databaseWorkbenchShipCapture'),
          import('../databaseWorkbenchShipDeployment'),
        ]);
        const tracked = deployments = trackDatabaseWorkbenchDeployments(current, start.testDir);
        const descriptor = await exerciseShipCapture(current, start.testDir, postgresService.id, async (draft, checkUnsent) => {
          send({ kind: 'ship-finding', ...draft });
          const edited = await receive();
          if (edited?.kind !== 'ship-draft-edited') throw new Error('Browser closed before editing the ship finding');
          await checkUnsent();
          send({ kind: 'ship-draft-unsent' });
          return edited.originalText;
        }, agent => exerciseShipDeployment(current, tracked, agent));
        if (!('environment' in descriptor.target)) throw new Error('Expected the deployed Environment address');
        send({ kind: 'ship-deployment', address: descriptor.target.environment, view: ENVIRONMENT_WORKBENCH_PAGE_VIEW_ID,
          subPath: encodeWorkbenchPageSubPath(descriptor, undefined, 'deploymentEnvironment') });
      } else if (request.kind === 'worktree-ready' || request.kind === 'worktree-sql') {
        if (!postgres) throw new Error('DBW browser fixture did not declare a worktree PostgreSQL service');
        if (request.kind === 'worktree-ready') {
          await postgres.ready();
          send({ kind: 'worktree-ready' });
        } else {
          send({ kind: 'sql', output: await postgres.sql(request.input) });
        }
      }
    }
  } catch (error) {
    send({ kind: 'failed', error: error instanceof Error ? error.message : String(error) });
  } finally {
    try {
      try {
        try { await deployments?.cleanup(); } finally { await postgres?.cleanup(); }
      } finally { await fixture?.stop(); }
    } finally {
      await messages.return?.();
      socket.end();
    }
  }
}
