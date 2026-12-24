import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createDefaultWorkspaceContentPolicyV1 } from '@happier-dev/protocol/sessions/control/handoff/workspaceSyncSchemas';
import { connectUiPersonActionClient } from '@happier-tests/ui-action-client';
import { createTempDirHandle, type TempDirHandle } from '../../src/testkit/fs/tempDir';
import { createRunDirs } from '../../src/testkit/runDir';
import { startTeamSetupFFixture, type TeamSetupFFixture } from '../../src/testkit/teamSetupF';
import { waitFor } from '../../src/testkit/timing';

const testDir = createRunDirs({ runLabel: 'core' }).testDir(`project-copy-${randomUUID()}`);
let folders: TempDirHandle | undefined;
let sourcePath: string;
let targetPath: string;
let fixture: TeamSetupFFixture | undefined;
let ui: Awaited<ReturnType<typeof connectUiPersonActionClient>> | undefined;
let account: Awaited<ReturnType<TeamSetupFFixture['createAccount']>>;
let source: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;
let target: Awaited<ReturnType<TeamSetupFFixture['enrollDaemon']>>;

beforeAll(async () => {
  // Outside this repository, so that only the Project's own files are copied.
  folders = await createTempDirHandle({ prefix: 'project-copy-' });
  sourcePath = join(folders.path, 'source');
  targetPath = join(folders.path, 'target');
  await mkdir(sourcePath);
  await writeFile(join(sourcePath, 'README.md'), '# From the first computer\n');
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { cwd: sourcePath });
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Start');
  fixture = await startTeamSetupFFixture({ testDir, dbProvider: 'sqlite' });
  account = await fixture.createAccount('project-copy');
  source = await fixture.enrollDaemon(account);
  target = await fixture.enrollDaemon({ ...account, name: 'project-copy-target' });
}, 0);

// The App client reads this file's Home list, which is reset before every test.
beforeEach(async () => {
  const person = await connectUiPersonActionClient({ serverUrl: fixture!.server.baseUrl, accountSecret: account.auth.accountSigningSeed });
  ui = person;
  await waitFor(() => person.isAccountReady() && person.isMachineControlReady(source.target.machineId)
    && person.isMachineControlReady(target.target.machineId), { timeoutMs: 60_000, context: 'both computers ready' });
}, 0);

afterEach(async () => { await ui?.close(); }, 0);

afterAll(async () => {
  try { await fixture?.stop(); }
  finally { await folders?.cleanup(); }
}, 0);

async function action(id: ActionId, input: unknown): Promise<unknown> {
  const result = await ui!.executeConfirmed(id, input, { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: ui!.serverId, serverIdentityId: fixture!.serverId, actionRequestId: randomUUID() });
  expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
  return getActionSpec(id).outputSchema?.parse(result.ok ? result.result : undefined);
}

it('opens a Project on another computer as a copy of its files', async () => {
  const serverId = fixture!.serverId;
  const opened = await action('projects.open', { serverId, machineId: source.target.machineId,
    source: { kind: 'folder', path: sourcePath }, materialization: { kind: 'attach' } });
  expect(opened).toMatchObject({ kind: 'opened' });
  const { workspace: checkout } = opened as { workspace: { workspaceId: string } };

  const copied = await action('projects.open', { serverId, machineId: target.target.machineId,
    source: { kind: 'workspace', workspaceId: checkout.workspaceId, checkout },
    materialization: { kind: 'sync', targetPath,
      workspaceAction: { kind: 'copy_once', contentPolicy: createDefaultWorkspaceContentPolicyV1() } } });

  expect(copied, JSON.stringify(copied)).toMatchObject({ kind: 'opened', workspace: { machineId: target.target.machineId } });
  expect(await readFile(join(targetPath, 'README.md'), 'utf8')).toBe('# From the first computer\n');
});
