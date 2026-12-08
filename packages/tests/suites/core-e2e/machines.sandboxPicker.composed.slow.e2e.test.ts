import { chromium, expect as uiExpect } from '@playwright/test';
import { expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { SessionWorkspaceReturnPreviewV1Schema } from '@happier-dev/protocol/actions/specs/session/projectFilesReturn';
import { MachineIsolationGetResultV1Schema } from '@happier-dev/protocol/machines/machineIsolationPolicyV1';
import { ManagedListOutputV1Schema, unwrapManagedMachineReadV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SessionTranscriptGetSemanticSuccessSchema } from '@happier-dev/protocol/actions/specs/session/transcript';

import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveUiWebBeforeAllTimeoutMs, resolveUiWebScriptFetchTotalTimeoutMs, startUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { buildAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot';
import { gotoCommittedWithRetries, normalizeLoopbackBaseUrl } from '../../src/testkit/uiE2e/pageNavigation';
import { installAuthBootstrapStorageSnapshot } from '../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage';

const run = createRunDirs({ runLabel: 'core' });
const image = process.env.HAPPIER_TEST_SANDBOX_IMAGE;
const uiEnv = process.env;

it.skipIf(!image)('uses the controller and Docker preset chosen in Add Sandbox for placement and Project return', async () => {
  const testDir = run.testDir('sandbox-picker');
  await mkdir(testDir, { recursive: true });
  const agent = join(testDir, 'sandbox-claude');
  execFileSync('cc', [join(repoRootDir(), 'packages/tests/fixtures/machines/sandbox-claude.c'), '-o', agent]);
  const home = await startProjectDaemonFixture({ testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal', guestReachableHome: true,
    personActionSurface: 'coreAction' });
  try {
    const account = await home.createAccount('sandbox-picker-owner');
    const controller = await home.enrollDaemon(account, { env: { HAPPIER_CLAUDE_PATH: agent } });
    const other = await home.enrollDaemon(account);
    const { machineId } = controller.target;
    const marker = `picker-${randomUUID()}`;
    const chooseSandboxPreset = async () => {
      const serverUrl = home.server.baseUrl;
      const storageScope = `sandbox-picker-${run.runId}`;
      const ui = await startUiWeb({ testDir, env: { ...uiEnv,
        EXPO_PUBLIC_HAPPY_SERVER_URL: serverUrl, EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: storageScope } });
      try {
        const browser = await chromium.launch();
        try {
          const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
          const scriptBudget = { timeout: resolveUiWebScriptFetchTotalTimeoutMs(uiEnv) };
          await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({ auth: account.auth, mode: 'dataKey',
            serverUrl, serverIdentityId: home.serverId, storageScope }));
          const baseUrl = normalizeLoopbackBaseUrl(ui.baseUrl);
          await gotoCommittedWithRetries(page, `${baseUrl}/machines?happier_hmr=0`);
          const machineRow = (id: string) => page.getByTestId(`machines.index.row.machine:${home.serverId}:${id}`);
          try {
            await uiExpect(machineRow(other.target.machineId)).toBeVisible(scriptBudget);
          } catch (error) {
            throw new Error(`Controller selection did not load:\n${await page.locator('main').ariaSnapshot()}`, { cause: error });
          }
          await machineRow(machineId).click({ timeout: 60_000 });
          await uiExpect(page).toHaveURL(url => url.pathname === `/machines/${machineId}`);
          await page.getByTestId('machine-setup-tile-isolation').click(scriptBudget);
          await page.getByTestId('machine-isolation-add').click(scriptBudget);
          const provider = page.getByTestId('machine-isolation-add.kind:happier.devcontainer/devcontainer');
          await uiExpect(provider).toBeVisible(scriptBudget);
          await provider.click();
          await page.getByTestId('machine-isolation-add.continue').click(scriptBudget);
          const newPreset = page.getByTestId('machine-isolation-add.new-preset');
          const setupContinue = page.getByTestId('machine-isolation-add.setup-action').and(page.getByRole('button', { name: 'Continue', exact: true }));
          await uiExpect(newPreset.or(setupContinue)).toBeVisible(scriptBudget).catch(async error => {
            throw new Error(`Devcontainer preset selection did not load:\n${await page.locator('body').ariaSnapshot()}`, { cause: error });
          });
          if (await setupContinue.isVisible()) await setupContinue.click();
          await newPreset.click(scriptBudget);

          await page.getByTestId('managed-config.field:configuration.image').fill(image!);
          const script = page.getByTestId('managed-config.field:configuration.setupScript');
          if (!await script.isVisible()) await page.getByTestId('managed-config.advanced.header').click();
          await script.fill(`printf '%s' '${marker}' > /tmp/happier-picker-marker`);
          await page.getByTestId('managed-config.create').click();
          const preset = page.getByTestId(/^machine-isolation-add\.preset:/);
          await uiExpect(preset).toHaveCount(1, scriptBudget);
          const presetId = (await preset.getAttribute('data-testid'))?.replace('machine-isolation-add.preset:', '');
          if (!presetId) throw new Error('The saved preset is missing from the picker');
          await preset.click();
          const confirm = page.getByTestId('machine-isolation-add.confirm');
          await confirm.click();
          await uiExpect(confirm).toBeHidden();
          await uiExpect(page.getByTestId('machine-isolation-sandboxes-table')).toBeVisible({ timeout: 60_000 });
          await page.getByTestId('machine-isolation-target-sessions.trigger').click();
          await page.getByTestId(/^machine-isolation-target-sessions:(?!directly$)[^:]+$/).click();
          await uiExpect(page.getByTestId('machine-isolation-lifecycle-sessions:fresh')).toBeEnabled();
          return presetId;
        } finally { await browser.close(); }
      } finally { await ui.stop(); }
    };
    const presetId = await chooseSandboxPreset();
    await account.withPersonActionClient(async executeAsPerson => {
      const action = async (id: ActionId, input: unknown) => {
        const result = await executeAsPerson(id, input);
        if (!result.ok) throw new Error(`${id} refused: ${result.errorCode}`);
        return result.result;
      };
      const resources = async () => ManagedListOutputV1Schema.parse(await action('machines.managed.list', { homeId: home.serverId }))
        .machines.map(unwrapManagedMachineReadV1);
      const project = controller.workspaceDir;
      await writeFile(join(project, 'host-sentinel.txt'), 'from the original Project\n');
      let sessionId: string | undefined;
      let placementRequested = false;
      try {
        await uiExpect.poll(async () => {
          const state = MachineIsolationGetResultV1Schema.parse(await action('machines.isolation.get', controller.target));
          if (state.status !== 'ready' || state.policy.workKinds.sessions.kind !== 'sandbox') return null;
          return state.policy.configuredSandboxes[state.policy.workKinds.sessions.configuredSandboxId];
        }, { timeout: 60_000 }).toMatchObject({ presetId, provisioner: { pluginId: 'happier.devcontainer', localId: 'devcontainer' } });
        expect(await resources()).toEqual([]);

        const receipt = `WAKE_${randomUUID()}`;
        placementRequested = true;
        const spawned = SessionSpawnNewActionResultV1Schema.parse(await action('session.spawn_new', {
          executionTarget: controller.target, directory: { kind: 'path', path: project }, terminal: { mode: 'plain' },
          agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } },
          initialInput: { text: `Read the Project and reply with ${receipt}` },
          sessionPlacement: { kind: 'machine', target: controller.target, projectFiles: { kind: 'copy_once' } },
        }));
        expect(spawned).toMatchObject({ type: 'success' });
        if (spawned.type !== 'success') throw new Error(`Session placement: ${spawned.type}`);
        sessionId = spawned.sessionId;
        await uiExpect.poll(async () => {
          const transcript = SessionTranscriptGetSemanticSuccessSchema.parse(await action('session.transcript.get',
            { sessionId, roles: ['assistant'] }));
          return transcript.items.some(item => item.text?.includes(receipt));
        }, { timeout: 60_000 }).toBe(true);

        const placed = await resources();
        expect(placed).toMatchObject([{ controller: { machineId }, preset: { id: presetId }, allocation: 'bound' }]);
        const containers = execFileSync('docker', ['ps', '--all', '--filter', `label=happier.managed-machine=${placed[0]!.id}`,
          '--format', '{{.ID}}'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean);
        expect(containers).toHaveLength(1);
        expect(execFileSync('docker', ['exec', containers[0]!, 'cat', '/tmp/happier-picker-marker'], { encoding: 'utf8' })).toBe(marker);

        const reviewed = SessionWorkspaceReturnPreviewV1Schema.parse(await action('session.workspace.return.prepare', { machineId, sessionId }));
        const paths = ['agent-observed.txt', 'agent-edit.txt'];
        expect(reviewed.paths.map(entry => entry.path)).toEqual(expect.arrayContaining(paths));
        await expect(readFile(join(project, 'agent-edit.txt'), 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await action('session.workspace.return.apply', { machineId, sessionId, returnId: reviewed.returnId, paths }))
          .toMatchObject({ appliedPaths: expect.arrayContaining(paths), conflicts: [] });
        expect(await readFile(join(project, 'agent-observed.txt'), 'utf8')).toBe('from the original Project\n');
        expect(await readFile(join(project, 'agent-edit.txt'), 'utf8')).toBe('edit from the sandbox agent\n');
      } finally {
        try {
          if (sessionId) await action('session.stop', { sessionId });
        } finally {
          if (placementRequested) {
            for (const machine of await resources()) {
              if (machine.allocation === 'confirmed-absent' && machine.desired === 'delete') continue;
              await action('machines.managed.delete', { homeId: home.serverId, managedId: machine.id, when: 'now',
                expectedRevision: machine.intentRevision, intent: 'delete', reviewedDependencies: true });
            }
          }
        }
      }
    });
  } finally { await home.stop(); }
}, resolveUiWebBeforeAllTimeoutMs(uiEnv));
