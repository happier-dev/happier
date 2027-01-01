import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents/session/state/bindings/publishField';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import { isRecord } from '@happier-dev/protocol/common/records';
import { normalizeMcpServerWireKeyV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/actionSchemasV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { pluginSkillIdV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';
import { BUILT_IN_ROLES_V1 } from '@happier-dev/protocol/prompts/roles/builtInRolesV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import { connectUiPersonActionClient, connectUiSignedInActionClient } from '@happier-tests/ui-action-client';
import { startPluginHostedMcpLoopbackServer } from '../../../../apps/cli/src/mcp/hosted/startPluginHostedMcpLoopbackServer';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../../packages/plugins/design/src/actions/designActionIds';
import { mergeMcpServers, parseMcpConfigs } from '../../src/fixtures/fake-claude-code-cli.helpers.cjs';
import { connectStdioMcp } from '../../src/testkit/externalMcp';
import { readDaemonState, stopDaemonFromHomeDir, waitForDaemonState } from '../../src/testkit/daemon/daemon';
import { startProjectDaemonFixture, type ProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { createIsolatedFakeClaudeControlShim, readFakeClaudeLogEvents, waitForFakeClaudeInvocation, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { isProcessAlive } from '../../src/testkit/process/processTree';
import { redactHarnessLogText } from '../../src/testkit/process/harnessLogRedaction';
import { createRunDirs } from '../../src/testkit/runDir';
import { repoRootDir } from '../../src/testkit/paths';
import { fetchSessionsV2 } from '../../src/testkit/sessions';
import { applyTrustedLocalPluginFixture } from '../../src/testkit/externalSessionLiveLifecycleFixture';

function succeeded(outcome: { ok: true; result: unknown } | { ok: false; errorCode: string }, action: string) {
  if (!outcome.ok) throw new Error(`${action} refused: ${outcome.errorCode}`);
  return outcome.result;
}

const skill = { pluginId: 'com.example.terminal-review', localId: 'search-review' };
const expectedSkillText = 'Use the independent search review checklist.';
const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const targetKey = buildBackendTargetKeyV2(claude);
const expectedKeyword = 'onboarding for a distributed support team';
const keywordListName = 'Terminal launch verification terms';
const text = 'Review the search priorities for this Project.';
const fixtureEnvironmentName = 'HAPPIER_TEST_TYPED_START_CONTEXT';
const missingSecretName = 'HAPPIER_TEST_TYPED_START_MISSING';
const designAction = formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.guide });
const mcpName = 'typed-start-records';
const mcpWireName = normalizeMcpServerWireKeyV1(mcpName);
const mcpTool = 'ext.typed-start.records';

/** `script` gives the command a real terminal and preserves the actual typed start path. */
describe.runIf(process.platform === 'linux')('text typed after the Agent\'s name in a terminal', () => {
  let fixture: ProjectDaemonFixture;
  let testDir: string;
  let managedMcp: Awaited<ReturnType<typeof startPluginHostedMcpLoopbackServer>> | undefined;

  beforeAll(async () => {
    // The source CLI looks for the bundled Account graph at the package root.
    const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
    expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-seo'] }))
      .toMatchObject({ pluginFailures: [] });
  });

  beforeAll(async () => {
    testDir = createRunDirs({ runLabel: 'core' }).testDir(`typed-start-${randomUUID()}`);
    fixture = await startProjectDaemonFixture({
      testDir, dbProvider: 'sqlite', personActionSurface: 'coreAction',
      personActionClient: { connectUiPersonActionClient, connectUiSignedInActionClient },
    });
  }, 0); // Home preparation uses the fixture's migration and startup budgets.
  afterAll(async () => {
    try { await fixture?.stop(); }
    finally { await managedMcp?.dispose(); }
  });

  it('dispatches the configured Project and selected Skill with the same cold and warm terminal start', async () => {
    const person = await fixture.createAccount('person');
    const agent = await createIsolatedFakeClaudeControlShim({
      testDir: join(testDir, 'agent'), captureEnvironmentKeys: [], logFullStdin: true, scenario: 'echo-user-text',
      captureNativeLaunch: true,
    });
    await writeFile(agent.logPath, '', { flag: 'a' });
    const runnerSignIns = Object.fromEntries(Object.keys(process.env)
      .filter(key => /^(?:ANTHROPIC|CLAUDE)/u.test(key)).map(key => [key, undefined]));
    const daemonEnv = { ...runnerSignIns, HAPPIER_CLAUDE_PATH: agent.executablePath };
    const machine = await fixture.enrollDaemon(person, { env: daemonEnv });
    const sourceMachine = await fixture.enrollDaemon(person, { env: daemonEnv });
    const skillRoot = join(testDir, 'remote-skill');
    const skillDir = join(skillRoot, 'skills', skill.localId);
    await mkdir(join(skillRoot, '.happier-plugin'), { recursive: true });
    await mkdir(skillDir, { recursive: true });
    const declaration = definePlugin({ id: skill.pluginId, version: '1.0.0',
      entrypoints: { daemon: './daemon.mjs', development: './daemon.mjs' },
      skills: { [skill.localId]: { directory: `./skills/${skill.localId}` } } });
    await writeFile(join(skillRoot, 'package.json'), JSON.stringify({ name: skill.pluginId, version: '1.0.0', type: 'module' }));
    await writeFile(join(skillRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(declaration.manifest));
    await writeFile(join(skillRoot, 'daemon.mjs'), 'export function activate() {}');
    await writeFile(join(skillDir, 'SKILL.md'),
      `---\nname: ${skill.localId}\ndescription: Verify search evidence\n---\n${expectedSkillText}\n`);
    await applyTrustedLocalPluginFixture({
      daemonPort: sourceMachine.daemon.state.httpPort, controlToken: sourceMachine.daemon.state.controlToken,
      pluginRoot: skillRoot, pluginId: skill.pluginId, interactionId: 'publish-remote-review-skill',
    });
    const project = OpenProjectResultV1Schema.parse(succeeded(await person.executeAsPerson('projects.open', {
      ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
    }), 'open Project'));
    if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error('Opened Project omitted its key');
    const target = { serverId: fixture.serverId, projectKey: project.facts.projectKey };
    const saveKeywords = formatQualifiedPluginActionId({ pluginId: 'happier.seo', localId: 'keywords/save' }) as ActionId;
    const saved = succeeded(await person.executeReviewed(saveKeywords, {
      name: keywordListName, terms: [{ id: 'terminal-launch-term', keyword: expectedKeyword, priority: 1, source: 'manual' }],
    }, { externalActionTarget: { kind: 'machine', machineId: machine.target.machineId } }), 'save SEO Keyword List');
    const listId = (saved as { list?: { id?: string } })?.list?.id;
    if (!listId) throw new Error('Saved SEO Keyword List omitted its id');
    expect(succeeded(await person.executeReviewed('projects.context.update', {
      target, expectedRevision: 'absent', intent: { kind: 'set_keyword_lists', listIds: [listId] },
    }), 'attach SEO Keyword List')).toMatchObject({ ok: true, keywordListIds: [listId] });
    const mcpCatalog = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.servers.list'].parse(succeeded(
      await person.executeAsPerson('mcp.servers.list', {}), 'read MCP catalog',
    ));
    if (mcpCatalog.status !== 'ready') throw new Error(`The MCP catalog is ${mcpCatalog.status}`);
    managedMcp = await startPluginHostedMcpLoopbackServer({ pluginId: 'typed-start', spec: {
      id: 'typed-start.records', name: mcpName,
      transport: { kind: 'hosted', exposure: { kind: 'loopbackHttp', requested: true } },
      hosted: { tools: [{ name: mcpTool, inputSchema: { type: 'object' },
        handler: async () => ({ content: [{ type: 'text' as const, text: 'Search records are available.' }] }) }] },
    } });
    const now = Date.now();
    const mcpEndpoint = managedMcp.endpoint;
    const managedMcpId = randomUUID();
    expect(succeeded(await person.executeAsPerson('mcp.servers.create', {
      expectedRevision: mcpCatalog.revision,
      entries: [{
        entry: { id: managedMcpId, name: mcpName, transport: 'http', env: {}, createdAt: now, updatedAt: now,
          remote: { url: mcpEndpoint.url, headers: { authorization: { t: 'literal', v: mcpEndpoint.headers.authorization } } },
          tools: { default: 'allow_all', overrides: {}, loading: 'every_turn' } },
        where: { kind: 'replace', rules: [{ target: { t: 'allMachines' }, enabled: true }] },
      }],
    }), 'save managed Project MCP')).toMatchObject({ status: 'updated' });
    expect(succeeded(await person.executeAsPerson('actions.policy.set', {
      actionId: designAction, audience: 'agent', mode: 'allowed',
    }), 'enable the Design guide')).toMatchObject({ actionId: designAction, mode: 'allowed', enabled: true });
    const approval = ActionPolicyOutputSchemas['actions.policy.set'].parse(succeeded(await person.executeAsPerson(
      'actions.policy.set', { profileChange: { kind: 'create', profile: {
        name: 'Search session approvals', actions: { [designAction]: { approvalRequiredSurfaces: ['agent'] } },
      } } },
    ), 'create approval profile'));
    if (!('profileChange' in approval) || approval.profileChange.kind !== 'create') {
      throw new Error('Approval profile creation omitted its id');
    }
    const approvalProfileId = approval.profileChange.id;
    const role = RoleActionOutputSchemasV1['roles.create'].parse(succeeded(await person.executeReviewed('roles.create', {
      role: {
        ...BUILT_IN_ROLES_V1.builder, name: 'Terminal launch reviewer', workspaceWrites: 'deny',
        instructions: roleInstructionsFromTextV1('Review the evidence without modifying the workspace.'),
      },
    }), 'save Role'));
    const [selectedPreset, emptyPreset, unavailableSecretPreset] = [randomUUID(), randomUUID(), randomUUID()];
    for (const preset of [
      { id: selectedPreset, name: 'Selected SEO Skill', skillIds: [pluginSkillIdV1(skill)] },
      { id: emptyPreset, name: 'Explicitly empty Skill selection', skillIds: [] },
      { id: unavailableSecretPreset, name: 'Unavailable Saved Secret', skillIds: [],
        envVarRequirements: [{ name: missingSecretName, kind: 'secret', required: true }] },
    ]) {
      const { skillIds, ...identity } = preset;
      succeeded(await person.executeReviewed('launch_profiles.create', { expectedRevision: 'absent', profile: {
        ...identity, v: 3, createdAt: now, updatedAt: now, startsAs: { kind: 'role', roleId: role.roleId },
        preferredAgentTargetKey: targetKey, defaultPermissionModeByTargetKey: { [targetKey]: 'read-only' },
        approvalProfileId, extraEnvironmentVariables: [{ name: fixtureEnvironmentName, value: 'synthetic-context' }],
        capabilitySelection: {
          mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: [managedMcpId], forceExcludeServerIds: [] },
          skills: { v: 1, forceIncludeSkillIds: skillIds, forceExcludeSkillIds: [], excludeNativeSkillNames: [] },
        },
      } }), 'save terminal launch Preset');
    }
    const cli = await resolveCliTestLaunchSpec({ testDir, env: machine.cliEnv }, { preferSourceEntrypoint: true });
    const cwd = await realpath(machine.workspaceDir);
    const sourceCwd = await realpath(sourceMachine.workspaceDir);

    const listSessions = () => fetchSessionsV2(fixture.server.baseUrl, person.auth.token);
    function startTerminal(
      label: string,
      presetId: string,
      options: string[] = [],
      launch = { cwd, env: machine.cliEnv },
    ) {
      const quoted = [cli.command, ...cli.args, 'claude', '--profile', presetId, ...options, text]
        .map(part => `'${part.replaceAll('\'', '\'\\\'\'')}'`).join(' ');
      const terminalLog = join(testDir, `${label}.terminal.log`);
      const terminal = spawn('script', ['-qec', quoted, terminalLog],
        { cwd: launch.cwd, env: { ...launch.env, ...cli.env, TERM: 'xterm-256color' }, stdio: ['pipe', 'ignore', 'ignore'] });
      const ended = once(terminal, 'close');
      return { terminal, terminalLog, ended };
    }

    async function observeFirstDispatch(label: string, presetId: string) {
      const previous = new Set((await readFakeClaudeLogEvents(agent.logPath)).map(event => event.invocationId));
      const previousSessions = new Set((await listSessions()).sessions.map(session => session.id));
      const { terminal, terminalLog, ended } = startTerminal(label, presetId);
      const endedBeforeDispatch = ended.then(async ([code, signal]) => {
        const output = redactHarnessLogText(await readFile(terminalLog, 'utf8').catch(() => ''));
        throw new Error(`${label} terminal closed before native dispatch (${code ?? signal}): ${output.slice(-2200)}`);
      });
      try {
        const invocation = await Promise.race([endedBeforeDispatch, waitForFakeClaudeInvocation(agent.logPath, row =>
          row.mode === 'sdk' && row.cwd === cwd && !previous.has(row.invocationId), { timeoutMs: 300_000 })]);
        if (!invocation.invocationId) throw new Error(`${label} native invocation omitted its id`);
        const firstText = await waitForFakeClaudeUserText(agent.logPath, () => true, { invocationId: invocation.invocationId });
        expect(firstText, `${label} first dispatch`).toContain(text);
        expect.soft(firstText, `${label} SEO contribution`).toContain('Project SEO context.');
        expect.soft(firstText, `${label} configured Keyword List`).toContain(keywordListName);
        expect.soft(firstText, `${label} configured keyword`).toContain(expectedKeyword);
        const pluginRoots = invocation.argv.flatMap((arg, index) => arg === '--plugin-dir' ? [invocation.argv[index + 1]] : []);
        const selected = (await Promise.all(pluginRoots.map(root => readFile(join(root, 'skills', skill.localId, 'SKILL.md'), 'utf8')
          .catch((error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error;
            return undefined;
          })))).filter(content => content !== undefined);
        expect.soft(selected, `${label} selected native Skill`).toEqual(
          presetId === selectedPreset ? [expect.stringContaining(expectedSkillText)] : [],
        );
        const births = (await listSessions()).sessions.filter(session => !previousSessions.has(session.id));
        expect(births.map(birth => birth.projectKey), `${label} Project on the Home birth`).toEqual([target.projectKey]);
        const metadata = await person.readSessionMetadata(births[0].id);
        const nativeLaunch = (await readFakeClaudeLogEvents(agent.logPath)).find(event =>
          event.type === 'native_launch' && event.pid === invocation.pid);
        expect(nativeLaunch?.entrypoint, `${label} native executable`).toBe(agent.executablePath);
        expect(nativeLaunch?.environmentNames, `${label} Preset environment name`).toContain(fixtureEnvironmentName);
        expect.soft(firstText, `${label} Design guide`).toContain(designAction);
        expect.soft(metadata?.workspaceWrites, `${label} Role workspace limit`).toBe('deny');
        const observedApprovalProfileId = readSessionStateFieldFromMetadata(metadata ?? {}, 'intent.approvalProfileId');
        expect.soft(observedApprovalProfileId, `${label} approval profile`).toBe(approvalProfileId);
        const permissionFlag = invocation.argv.indexOf('--permission-mode');
        const mcpServers = mergeMcpServers(parseMcpConfigs(invocation.argv, true));
        const advertisedMcpNames = (invocation.mcpServerNames ?? []).sort();
        expect.soft(advertisedMcpNames, `${label} managed MCP names recorded by the native Agent`).toContain(mcpWireName);
        const managedRelay = mcpServers[mcpWireName];
        const launchable = isRecord(managedRelay) && typeof managedRelay.command === 'string'
          && Array.isArray(managedRelay.args) && isRecord(managedRelay.env);
        expect.soft(launchable, `${label} observer can read the managed stdio relay launch`).toBe(true);
        let tools: string[] = [];
        if (launchable) {
          try {
            const relay = await connectStdioMcp({ command: String(managedRelay.command), args: (managedRelay.args as unknown[]).map(String), cwd,
              env: Object.fromEntries(Object.entries(managedRelay.env ?? {})
                .filter((entry): entry is [string, string] => typeof entry[1] === 'string')),
            });
            try { tools = (await relay.client.listTools()).tools.map(item => item.name).sort(); }
            finally { await relay.client.close(); }
          } catch {
            // The connection's exception may include the relay's private launch configuration.
            expect.soft(false, `${label} managed MCP tool listing through the advertised relay`).toBe(true);
          }
        }
        expect.soft(tools, `${label} managed MCP tools`).toEqual([mcpTool]);
        const sessionAddress = `skills_read and sessionId ${JSON.stringify(births[0].id)}`;
        const firstDispatch = firstText.replace(sessionAddress, 'skills_read and sessionId <new Session ID>');
        // Compare payloads from the live launch. These option values name generated files.
        const launchFileFlags = ['--plugin-dir', '--mcp-config', '--append-system-prompt-file', '--settings'];
        const argv = invocation.argv.map((arg, index) => {
          const preceding = invocation.argv[index - 1];
          if (isAbsolute(arg) && launchFileFlags.includes(preceding)) return `<generated ${preceding} file>`;
          return arg.replaceAll(births[0].id, '<new Session ID>');
        });
        return { cwd: invocation.cwd, firstDispatch, selected, mcpServerNames: advertisedMcpNames, tools,
          launch: { executable: nativeLaunch?.executable, entrypoint: nativeLaunch?.entrypoint,
            environmentNames: nativeLaunch?.environmentNames, argv },
          nativePermissionMode: permissionFlag >= 0 ? invocation.argv[permissionFlag + 1] : null,
          approvalProfileId: observedApprovalProfileId, workspaceWrites: metadata?.workspaceWrites };
      } finally {
        terminal.kill('SIGTERM');
        await ended;
      }
    }

    async function observeRefusal(label: string) {
      const priorInvocations = (await readFakeClaudeLogEvents(agent.logPath))
        .filter(row => row.type === 'invocation' && row.mode === 'sdk').length;
      const { terminal, terminalLog, ended } = startTerminal(label, unavailableSecretPreset, [
        '--secret-ref', `${missingSecretName}=missing-typed-start-secret`,
      ], { cwd: sourceCwd, env: sourceMachine.cliEnv });
      try {
        const [code] = await ended;
        const output = redactHarnessLogText(await readFile(terminalLog, 'utf8'));
        const missing = /selected Saved Secret does not exist|Provider credential is missing|provider_secret_missing/iu.test(output);
        expect.soft(typeof code === 'number' && code !== 0, `${label} refused terminal exit`).toBe(true);
        expect.soft(missing, `${label} visible missing Saved Secret refusal`).toBe(true);
        expect((await readFakeClaudeLogEvents(agent.logPath))
          .filter(row => row.type === 'invocation' && row.mode === 'sdk')).toHaveLength(priorInvocations);
        return { code, missing };
      } finally {
        terminal.kill('SIGTERM');
        await ended;
      }
    }

    await machine.daemon.stop();
    expect(Boolean(await readDaemonState(machine.homeDir))).toBe(false);
    try {
      const cold = await observeFirstDispatch('cold', selectedPreset);
      const ready = await waitForDaemonState(machine.homeDir, { requireMachineControlReady: true });
      const warm = await observeFirstDispatch('warm', selectedPreset);
      expect((await readDaemonState(machine.homeDir))?.pid).toBe(ready.pid);
      await observeFirstDispatch('empty-selection', emptyPreset);
      expect.soft(warm).toEqual(cold);
      // Use the fixture-owned daemon for the refusal pair so stop can await its child exit.
      const refusalDaemon = sourceMachine.daemon;
      await waitForDaemonState(sourceMachine.homeDir, { requireMachineControlReady: true });
      const warmRefusal = await observeRefusal('warm-missing-secret');
      expect((await readDaemonState(sourceMachine.homeDir))?.pid).toBe(refusalDaemon.state.pid);
      await refusalDaemon.stop();
      expect(isProcessAlive(refusalDaemon.state.pid), 'cold refusal starts without the observed daemon').toBe(false);
      const coldRefusal = await observeRefusal('cold-missing-secret');
      expect(warmRefusal).toEqual(coldRefusal);
    } finally {
      await Promise.all([
        stopDaemonFromHomeDir(machine.homeDir),
        stopDaemonFromHomeDir(sourceMachine.homeDir),
      ]);
      await cli.cleanup?.();
    }
  });
});
