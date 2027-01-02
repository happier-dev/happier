import { describe, expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { ActionSpecSchema, getActionSpec, PUBLIC_ACTION_OUTPUT_SCHEMAS, resolveActionExecutionPlacementForInput } from './actionSpecs.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { PROJECT_ACTION_INPUT_SCHEMAS_V1 } from './projectActionFamily.js';
import {
  isValidProjectComputeEnvKey,
  PROJECT_COMPUTE_ENV_MAX_ENTRIES,
  validateProjectComputeEnv,
} from '../workspaces/projectComputeEnvV1.js';
import { resolveWorkspaceSubpathV1, type WorkspaceSubpathResolutionV1 } from '../workspaces/index.js';
import { describeApprovalActionFields } from './actionApprovalPresentation.js';
import { createActionExecutor } from './actionExecutor.js';
import { freezeActionCompletionContractV1 } from './actionCompletion.js';
import { readCompleteActionSpecV1 } from './actionSpecSections.js';

describe('Project preparation Action contracts', () => {
  it.each([true, false])('returns the Project Script spec and complete completion contract through action.spec.get (output schema: %s)', async includeOutputSchema => {
    const executor = createActionExecutor({});
    const discovered = await readCompleteActionSpecV1({
      actionId: 'projects.script.run',
      includeOutputSchema,
      read: async input => {
        const result = await executor.execute('action.spec.get', input, { surface: 'mcp' });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        if (!result.ok) throw new Error(result.errorCode);
        return PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(result.result);
      },
    });
    expect(discovered.id).toBe('projects.script.run');
    expect(discovered.completion).toEqual(includeOutputSchema
      ? freezeActionCompletionContractV1(getActionSpec('projects.script.run').completion!) : undefined);
    expect(discovered.outputSchema !== undefined).toBe(includeOutputSchema);
  });

  it('omits terminal output from inline CLI discovery and serves an explicitly requested section', async () => {
    const executor = createActionExecutor({});
    const id = 'projects.script.run';
    const base = { id, includeOutputSchema: false };
    const inputOnly = await executor.execute('action.spec.get', base, { surface: 'cli' });
    expect(inputOnly.ok).toBe(true);
    if (!inputOnly.ok) throw new Error(inputOnly.errorCode);
    const discovery = PUBLIC_ACTION_OUTPUT_SCHEMAS['action.spec.get'].parse(inputOnly.result);
    expect(discovery.actionSpec).not.toHaveProperty('completion');
    expect(discovery.actionSpec).not.toHaveProperty('outputSchema');
    const schemaPath = '/completion/terminalOutputSchema';
    const section = await executor.execute('action.spec.get', { ...base, schemaPath }, { surface: 'cli' });
    expect(section).toMatchObject({ ok: true, result: { schemaSection: { path: schemaPath, schema: { type: 'object' } } } });
  });

  it('asks by default for remembered setup consent on agent, MCP and CLI, and honors a surface waiver', () => {
    const spec = getActionSpec('projects.prepare');
    const input = { workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' },
      phase: 'setup', heldOperationId: 'held', expectedEffectDigest: 'reviewed', consentScope: 'untilChanged' };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(spec.inputSchema.safeParse({ ...input, heldOperationId: undefined }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ ...input, skipForInvocation: true }).success).toBe(false);
    expect(resolveActionExecutionPlacementForInput(spec, input, undefined, 'ui')).toBe('account');
    expect(resolveActionExecutionPlacementForInput(spec, { ...input, consentScope: 'thisTime' }, undefined, 'ui')).toBe('machine');
    for (const surface of ['agent', 'mcp', 'cli'] as const) {
      expect(spec.surfaces[surface]).toBe(true);
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input, context: { surface, authority: 'account_automation' },
        settings: ActionsSettingsV1Schema.parse({ v: 1 }),
      })).toMatchObject({ required: true, flow: 'deferred' });
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input, context: { surface, authority: 'account_automation' },
        settings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'projects.prepare': [surface] } }),
      }).required).toBe(false);
    }
  });
  it('publishes Project page discovery as a closed client read with qualified plugin destinations', () => {
    const spec = getActionSpec(ActionIdSchema.parse('projects.pages.list'));
    expect(spec).toMatchObject({ safety: 'safe', sideEffectClass: 'read', executionPlacement: 'client',
      surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true } });
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, context: { surface: 'agent' } }).required).toBe(false);
    const input = { workspaceRefId: 'checkout', serverId: 'home' };
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(spec.inputSchema.safeParse({ workspaceRefId: 'checkout' }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ ...input, machineId: 'machine' }).success).toBe(false);
    const builtin = { id: 'overview', kind: 'builtin', title: 'Overview', icon: 'info',
      href: '/projects/checkout?serverId=home', disabledReason: null };
    const plugin = { ...builtin, id: 'acme.builds:builds', kind: 'plugin', title: 'Builds', icon: 'action',
      href: '/projects/checkout/plugins/acme.builds/builds?serverId=home', destination: { pluginId: 'acme.builds', localId: 'builds' } };
    expect(spec.outputSchema.parse({ pages: [builtin, plugin] })).toEqual({ pages: [builtin, plugin] });
    for (const page of [{ ...plugin, destination: undefined }, { ...builtin, destination: plugin.destination },
      { ...plugin, placement: 'hidden' }, { ...plugin, destination: { ...plugin.destination, authority: true } }]) {
      expect(spec.outputSchema.safeParse({ pages: [page] }).success).toBe(false);
    }
  });
  it.each([
    { kind: 'named', name: 'fresh' },
    { kind: 'native', source: { kind: 'native', tool: 'make', file: 'Makefile', target: 'fresh' } },
  ])('shows the exact checkout, script and placement before approval: $kind', (selection) => {
    const workspace = { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' };
    const choice = { kind: 'primary' };
    const actionArgs = PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.script.run'].parse({ workspace, selection, choice });
    const presentation = describeApprovalActionFields({ actionId: 'projects.script.run', actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    for (const [path, value] of Object.entries({ workspace, selection })) {
      expect(presentation.rows).toContainEqual(expect.objectContaining({ kind: 'value', path, value: JSON.stringify(value) }));
    }
    expect(presentation.rows).toContainEqual(expect.objectContaining({ kind: 'value', path: 'choice', value: 'Primary' }));
  });
  it('withholds approval when a required checkout cannot be represented', () => {
    const presentation = describeApprovalActionFields({ actionId: 'projects.script.run', actionArgs: { selection: { kind: 'named', name: 'fresh' } } });
    expect(presentation.unrepresentable).toEqual({ path: 'workspace', reason: 'missing_required_context' });
  });
  it.each([
    ['projects.prepare', { workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' }, phase: 'teardown', skipForInvocation: false, expectedEffectDigest: 'reviewed' }],
    ['projects.compute.exec', { workspace: { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' }, executable: 'printf', argv: ['a b', 'c'], cwd: '/repo/subdir', choice: { kind: 'primary' } }],
    ['projects.trust.revoke', { project: { serverId: 'home', projectId: 'project' }, expectedRevision: 1, expectedEffectDigest: 'reviewed' }],
  ] as const)('represents each reviewed operand of %s', (actionId, input) => {
    const actionArgs = PROJECT_ACTION_INPUT_SCHEMAS_V1[actionId].parse(input);
    const presentation = describeApprovalActionFields({ actionId, actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows.map(row => row.path)).toEqual(expect.arrayContaining(Object.keys(actionArgs)));
  });
  it('accepts actual finite completion declarations at the canonical catalog validator', () => {
    for (const id of ['projects.prepare', 'projects.script.run', 'projects.compute.exec'] as const) {
      expect(ActionSpecSchema.safeParse(getActionSpec(id)).success).toBe(true);
    }
  });
  it('accepts a Project alone or a complete setup review for revocation', () => {
    const project = { serverId: 'home', projectId: 'project' };
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.trust.revoke'].safeParse({ project }).success).toBe(true);
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.trust.revoke'].safeParse({ project, expectedRevision: 1 }).success).toBe(false);
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.trust.revoke'].safeParse({ project, expectedRevision: 1, expectedEffectDigest: 'reviewed' }).success).toBe(true);
  });
  it('uses an exact admitted Workspace address, not caller-owned persisted row fields', () => {
    const workspace = { serverId: 'home', workspaceId: 'workspace', machineId: 'machine', rootPath: '/repo' };
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.prepare'].safeParse({ workspace, phase: 'setup' }).success).toBe(true);
    expect(PROJECT_ACTION_INPUT_SCHEMAS_V1['projects.prepare'].safeParse({ workspace: { ...workspace, projectKey: 'forged' }, phase: 'setup' }).success).toBe(false);
  });
  it('registers trust reads and configurable dangerous preparation without a trust-grant Action', () => {
    const ids = ['projects.trust.list', 'projects.trust.revoke', 'projects.prepare', 'projects.script.run', 'projects.compute.exec'] as const;
    for (const id of ids) expect(ActionIdSchema.safeParse(id).success).toBe(true);
    expect(ActionIdSchema.safeParse('projects.trust.grant').success).toBe(false);
    for (const id of ids) {
      const spec = getActionSpec(id as Parameters<typeof getActionSpec>[0]);
      expect(spec.inputSchema.safeParse({ unexpected: true }).success).toBe(false);
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec,
        context: { surface: 'agent' } }).required).toBe(id !== 'projects.trust.list');
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec,
        context: { surface: 'agent' }, settings: ActionsSettingsV1Schema.parse({ v: 1,
          approvalWaivedSurfaces: { [id]: ['agent'] },
        }) }).required).toBe(false);
    }
  });

  it('declares workspace contextualDefaults on project compute and worker read actions', () => {
    expect(getActionSpec('projects.script.run').contextualDefaults).toEqual({ workspace: 'current_session_workspace' });
    expect(getActionSpec('projects.compute.exec').contextualDefaults).toEqual({ workspace: 'current_session_workspace' });
    expect(getActionSpec('projects.worker.preferences.get').contextualDefaults).toEqual({ workspace: 'current_session_workspace_config' });
    expect(getActionSpec('projects.worker.status').contextualDefaults).toEqual({ workspace: 'current_session_workspace_config' });
  });

  it('validates canonical env overrides, blocks dangerous keys, and exposes approvalPresentation parity on projects.compute.exec', () => {
    const spec = getActionSpec('projects.compute.exec');
    const workspace = { serverId: 'home', workspaceId: 'workspace', machineId: 'primary-1', rootPath: '/repo' };
    const workerChoice = { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } } as const;
    const valid = {
      workspace,
      executable: 'pnpm',
      argv: ['test', '--run'],
      cwd: '/repo/apps/cli',
      env: { CI: '1', VITEST_MAX_WORKERS: '1', NODE_ENV: 'test' },
      choice: workerChoice,
    };
    expect(spec.inputSchema.parse(valid)).toEqual(valid);
    expect(validateProjectComputeEnv({ CI: '1', VITEST_MAX_WORKERS: '1' })).toEqual({
      ok: true,
      value: { CI: '1', VITEST_MAX_WORKERS: '1' },
    });

    // Reject blocked loader/shell/git/Happier/prototype keys and invalid identifiers.
    for (const badKey of [
      'PATH',
      'path',
      'LD_PRELOAD',
      'ld_library_path',
      'DYLD_INSERT_LIBRARIES',
      'GCONV_PATH',
      'gconv_path',
      'SYSTEMROOT',
      'WINDIR',
      'USERPROFILE',
      'FPATH',
      'HOSTALIASES',
      'LOCPATH',
      'NLSPATH',
      'HAPPIER_SERVER_URL',
      'happier_token',
      'NODE_OPTIONS',
      'GIT_SSH_COMMAND',
      'GIT_CONFIG_KEY_0',
      'BASH_FUNC_x',
      'HTTP_PROXY',
      'SSL_CERT_FILE',
      '__proto__',
      'constructor',
      'prototype',
      'BAD=KEY',
      '1STARTS_WITH_DIGIT',
      'HAS SPACE',
      '',
    ]) {
      expect(isValidProjectComputeEnvKey(badKey), badKey).toBe(false);
      const env = Object.create(null) as Record<string, string>;
      env[badKey] = '1';
      expect(validateProjectComputeEnv(env).ok, badKey).toBe(false);
      expect(spec.inputSchema.safeParse({ ...valid, env }).success, badKey).toBe(false);
    }

    // Reject NUL in env values and excessive entry counts.
    expect(spec.inputSchema.safeParse({ ...valid, env: { OK: 'bad\0val' } }).success).toBe(false);
    const tooMany = Object.fromEntries(
      Array.from({ length: PROJECT_COMPUTE_ENV_MAX_ENTRIES + 1 }, (_, i) => [`KEY_${i}`, '1']),
    );
    expect(spec.inputSchema.safeParse({ ...valid, env: tooMany }).success).toBe(false);

    // Description and env hint explicitly warn against secrets in env.
    expect(spec.description).toMatch(/non-secret/i);
    expect(spec.description).toContain('environmentBindings');
    const envFieldHint = spec.inputHints?.fields.find((field) => field.path === 'env');
    expect(envFieldHint?.description).toMatch(/non-secret/i);
    expect(envFieldHint?.description).toContain('environmentBindings');

    expect(spec.safety).toBe('danger');
    expect(spec.approvalPresentation?.referenceForField?.('workspace.machineId', 'primary-1', valid))
      .toEqual({ kind: 'machine', id: 'primary-1', serverId: 'home' });
    expect(spec.approvalPresentation?.referenceForField?.('choice.destination.machineId', 'worker-1', valid))
      .toEqual({ kind: 'machine', id: 'worker-1', serverId: 'home' });
    expect(spec.approvalPresentation?.referenceForField?.('choice.destination.poolId', 'pool-1', {
      ...valid,
      choice: { kind: 'workers', destination: { kind: 'pool', poolId: '00000000-0000-4000-8000-000000000001', selection: 'automatic' } },
    })).toEqual({ kind: 'machinePool', id: 'pool-1' });

    const summary = spec.approvalPresentation?.summary?.({
      ...valid,
      env: { CI: 'secret-like-value-never-shown', VITEST_MAX_WORKERS: '2' },
    });
    expect(summary).toContain('pnpm test --run');
    expect(summary).toContain('worker-1');
    expect(summary).toContain('/repo');
    expect(summary).toContain('Directory "/repo/apps/cli"');
    expect(summary).toContain('Env keys: "CI", "VITEST_MAX_WORKERS"');
    expect(summary).not.toContain('secret-like-value-never-shown');

    const rootSummary = spec.approvalPresentation?.summary?.({
      ...valid,
      cwd: '/repo',
      env: undefined,
    });
    expect(rootSummary).not.toContain('Directory ');
    expect(rootSummary).not.toContain('Env keys:');

    const presentation = describeApprovalActionFields({ actionId: 'projects.compute.exec', actionArgs: valid });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows.map(row => row.path)).toContain('env');
  });

  it('resolves relative and absolute subpaths inside a workspace root and rejects traversal escapes, drive-relative paths, and extended-length device escapes', () => {
    const check = (root: string, candidate: string): WorkspaceSubpathResolutionV1 => resolveWorkspaceSubpathV1(root, candidate);
    expect(check('/repo', 'subdir')).toEqual({ ok: true, path: '/repo/subdir' });
    expect(check('/repo/', './apps/cli')).toEqual({ ok: true, path: '/repo/apps/cli' });
    expect(check('/repo', '.')).toEqual({ ok: true, path: '/repo' });
    expect(check('/repo', 'apps/cli/..')).toEqual({ ok: true, path: '/repo/apps' });
    expect(check('/repo', '/repo/apps/cli')).toEqual({ ok: true, path: '/repo/apps/cli' });
    expect(check('/repo', '../outside')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('/repo', 'apps/../../outside')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('/repo', '/repo/../outside')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('/repo', '/etc')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('/repo ', ' notes ')).toEqual({ ok: true, path: '/repo / notes ' });
    expect(check('/repo ', '/repo /notes ')).toEqual({ ok: true, path: '/repo /notes ' });
    expect(check('/repo ', '/repo/notes ')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('/repo ', '..\\escape')).toEqual({ ok: true, path: '/repo /..\\escape' });
    expect(check('/repo ', '../escape')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('C:\\repo', 'apps\\cli')).toEqual({ ok: true, path: 'C:\\repo\\apps\\cli' });
    expect(check('C:\\repo', '..\\outside')).toEqual({ ok: false, reason: 'outside_root' });

    // H3: Reject Windows drive-relative paths.
    expect(check('C:\\repo', 'C:')).toEqual({ ok: false, reason: 'invalid_path' });
    expect(check('C:\\repo', 'C:foo')).toEqual({ ok: false, reason: 'invalid_path' });
    expect(check('C:\\repo', 'D:..\\secret')).toEqual({ ok: false, reason: 'invalid_path' });
    expect(check('/repo', 'C:foo')).toEqual({ ok: false, reason: 'invalid_path' });

    // M3: Handle Windows extended-length device prefixes (`\\?\C:\...` and `\\?\UNC\server\share\...`).
    expect(check('C:\\', '\\\\?\\C:\\')).toEqual({ ok: true, path: '\\\\?\\c:\\' });
    expect(check('C:\\repo', '\\\\?\\C:\\repo\\apps')).toEqual({ ok: true, path: '\\\\?\\c:\\repo\\apps' });
    expect(check('C:\\repo', '\\\\?\\C:\\repo\\..\\outside')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('\\\\?\\C:\\', '\\\\?\\C:\\..\\outside')).toEqual({ ok: false, reason: 'outside_root' });
    expect(check('\\\\?\\UNC\\server\\share\\repo', '\\\\?\\UNC\\server\\share\\repo\\sub')).toEqual({
      ok: true,
      path: '\\\\?\\UNC\\server\\share\\repo\\sub',
    });
    expect(check('\\\\?\\UNC\\server\\share\\repo', '\\\\?\\UNC\\server\\share\\..\\other\\repo')).toEqual({
      ok: false,
      reason: 'outside_root',
    });
    expect(check('\\\\?\\UNC\\server\\share', '\\\\?\\UNC\\server\\share\\sub\\..')).toEqual({
      ok: true,
      path: '\\\\?\\UNC\\server\\share',
    });
  });

  it('produces descriptive approval summaries for projects.script.run across named and native selections and all placements', () => {
    const spec = getActionSpec('projects.script.run');
    const workspace = { serverId: 'home', workspaceId: 'ws-1', machineId: 'primary-1', rootPath: '/repo' };
    const defaultSummary = spec.approvalPresentation?.summary?.({
      workspace,
      selection: { kind: 'named', name: 'qa-witness' },
    });
    expect(defaultSummary).toContain('"qa-witness"');
    expect(defaultSummary).toContain('/repo');
    expect(defaultSummary).toContain('primary-1');

    const poolSummary = spec.approvalPresentation?.summary?.({
      workspace,
      selection: { kind: 'named', name: 'qa-witness' },
      choice: { kind: 'workers', destination: { kind: 'pool', poolId: '00000000-0000-4000-8000-000000000001', selection: 'automatic' } },
    });
    expect(poolSummary).toContain('"qa-witness"');
    expect(poolSummary).toContain('00000000-0000-4000-8000-000000000001');

    const primarySummary = spec.approvalPresentation?.summary?.({
      workspace,
      selection: { kind: 'named', name: 'qa-witness' },
      choice: { kind: 'primary' },
    });
    expect(primarySummary).toContain('"qa-witness"');
    expect(primarySummary).toContain('Primary');

    // L2: Format placement + checkout for `selection.kind === 'native'` too.
    const nativeWorkerSummary = spec.approvalPresentation?.summary?.({
      workspace,
      selection: { kind: 'native', source: { kind: 'native', tool: 'make', file: 'Makefile', target: 'test' } },
      choice: { kind: 'workers', destination: { kind: 'machine', machineId: 'worker-1' } },
    });
    expect(nativeWorkerSummary).toContain('make');
    expect(nativeWorkerSummary).toContain('"test"');
    expect(nativeWorkerSummary).toContain('Makefile');
    expect(nativeWorkerSummary).toContain('worker-1');
    expect(nativeWorkerSummary).toContain('/repo');
    expect(nativeWorkerSummary).toContain('primary-1');

    const pluginNativePoolSummary = spec.approvalPresentation?.summary?.({
      workspace,
      selection: {
        kind: 'native',
        source: { kind: 'pluginNative', adapter: { pluginId: 'acme.tasks', localId: 'runner' }, file: 'tasks.yml', target: 'verify' },
      },
      choice: { kind: 'workers', destination: { kind: 'pool', poolId: '00000000-0000-4000-8000-000000000001', selection: 'automatic' } },
    });
    expect(pluginNativePoolSummary).toContain('acme.tasks:runner');
    expect(pluginNativePoolSummary).toContain('"verify"');
    expect(pluginNativePoolSummary).toContain('tasks.yml');
    expect(pluginNativePoolSummary).toContain('00000000-0000-4000-8000-000000000001');
    expect(pluginNativePoolSummary).toContain('/repo');
  });
});
