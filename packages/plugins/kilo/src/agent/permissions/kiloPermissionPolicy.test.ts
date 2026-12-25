import { describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { listHappierToolAutoApprovedNamesV1 } from '@happier-dev/protocol/tools/happierToolAutoApprovalV1';

import {
  buildKiloOpenCodePermissionEnv,
} from './kiloPermissionPolicy.js';

describe('Kilo OpenCode permission policy', () => {
  it('spawns with the default composed environment and preserves native safe-tool approval beside MCP policy', () => {
    const env = buildKiloOpenCodePermissionEnv({ permissionIntent: 'default', mcpToolPolicy: {
      docs: { unlisted: 'ask', tools: { mutate: 'off', inspect: 'allow' } },
    } });
    const child = spawnSync(process.execPath, ['-e', 'process.stdout.write(process.env.KILO_PERMISSION)'], { env, encoding: 'utf8' });
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(0);
    const policy = JSON.parse(child.stdout);
    for (const name of listHappierToolAutoApprovedNamesV1()) expect(policy[`happier_${name}`], name).toBe('allow');
    expect(policy.docs_mutate).toBe('deny');
    expect(policy.docs_inspect).toBe('ask');
    expect(policy.mcp__happier__action_execute).toBeUndefined();
  });
  it('preserves caller-owned native policy without injecting mode grants when adding MCP rules', () => {
    const env = buildKiloOpenCodePermissionEnv({
      permissionIntent: 'yolo', env: { KILO_PERMISSION: '{"*":"deny"}' },
      mcpToolPolicy: { docs: { unlisted: 'ask', tools: { mutate: 'ask' } } },
    });
    expect(JSON.parse(env.KILO_PERMISSION)).toEqual({ '*': 'deny', 'docs_*': 'ask', docs_mutate: 'ask' });
  });
  it('denies native aliases shared by distinct MCP tool names', () => {
    const env = buildKiloOpenCodePermissionEnv({ permissionIntent: 'yolo', mcpToolPolicy: {
      docs: { unlisted: 'ask', tools: { 'file.read': 'off', 'file/read': 'allow' } },
    } });
    expect(JSON.parse(env.KILO_PERMISSION).docs_file_read).toBe('deny');
  });
  it('merges MCP rules through the canonical env writer after caller permissions', () => {
    const env = buildKiloOpenCodePermissionEnv({
      permissionIntent: 'yolo',
      env: { KILO_PERMISSION: '{"docs_delete":"allow","docs_*":"allow","custom":"ask"}' },
      mcpToolPolicy: { docs: { unlisted: 'allow', tools: { search: 'allow', delete: 'off' } } },
    });
    expect(JSON.parse(env.KILO_PERMISSION)).toMatchObject({
      custom: 'ask',
      'docs_*': 'ask', docs_search: 'ask', docs_delete: 'deny',
    });
    const keys = Object.keys(JSON.parse(env.KILO_PERMISSION));
    expect(keys.indexOf('docs_*')).toBeLessThan(keys.indexOf('docs_delete'));
  });
  it('delivers read-only permissions through the Kilo permission environment key', () => {
    const env = buildKiloOpenCodePermissionEnv({ permissionIntent: 'read-only' });

    expect(env).toHaveProperty('KILO_PERMISSION');
    expect(JSON.parse(env.KILO_PERMISSION)).toMatchObject({
      '*': 'deny',
      read: 'allow',
      edit: 'deny',
      write: 'deny',
      bash: 'deny',
    });
  });

  it.each([
    { mode: 'default', wildcard: 'ask', read: 'allow', edit: 'ask', bash: 'ask', external: 'ask' },
    { mode: 'read-only', wildcard: 'deny', read: 'allow', edit: 'deny', bash: 'deny', external: 'deny' },
    { mode: 'plan', wildcard: 'deny', read: 'allow', edit: 'deny', bash: 'deny', external: 'deny' },
    { mode: 'safe-yolo', wildcard: 'ask', read: 'allow', edit: 'allow', bash: 'ask', external: 'ask' },
    { mode: 'yolo', wildcard: 'allow', read: 'allow', edit: 'allow', bash: 'allow', external: 'allow' },
  ] as const)('maps permissionIntent="$mode" to the source-equivalent KILO_PERMISSION policy', ({
    mode,
    wildcard,
    read,
    edit,
    bash,
    external,
  }) => {
    const parsed = JSON.parse(buildKiloOpenCodePermissionEnv({ permissionIntent: mode }).KILO_PERMISSION!);
    expect(parsed['*']).toBe(wildcard);
    expect(parsed.read).toBe(read);
    expect(parsed.edit).toBe(edit);
    expect(parsed.bash).toBe(bash);
    expect(parsed.external_directory).toBe(external);
    expect(parsed.happier_change_title).toBe('allow');
  });

  it('names every tool, because an own rule of the person could otherwise stand after the catch-all', () => {
    expect(JSON.parse(buildKiloOpenCodePermissionEnv({ permissionIntent: 'read-only' }).KILO_PERMISSION!)).toMatchObject({ webfetch: 'deny', apply_patch: 'deny' });
    expect(JSON.parse(buildKiloOpenCodePermissionEnv({ permissionIntent: 'default' }).KILO_PERMISSION!)).toMatchObject({ webfetch: 'ask', read: 'allow' });
  });

  it('does not overwrite caller-provided KILO_PERMISSION', () => {
    expect(buildKiloOpenCodePermissionEnv({
      env: { KILO_PERMISSION: '{"custom":"allow"}' },
      permissionIntent: 'read-only',
    })).toEqual({});
  });

  describe('a launch that may use only the listed tools', () => {
    const rules = (allowedTools: readonly string[], more: Partial<Parameters<typeof buildKiloOpenCodePermissionEnv>[0]> = {}) => JSON.parse(
      buildKiloOpenCodePermissionEnv({ permissionIntent: 'default', toolPolicy: { allowedTools, unlistedTools: 'deny' }, ...more }).KILO_PERMISSION!);

    it('denies every other tool by its own name, after the catch-all', () => {
      const policy = rules(['Read']);
      expect(Object.entries(policy)[0]).toEqual(['*', 'deny']);
      expect(policy).toMatchObject({ read: 'allow', bash: 'deny', edit: 'deny', task: 'deny', webfetch: 'deny' });
      expect(rules(['Bash'])).toMatchObject({ bash: 'ask', read: 'deny' });
    });

    it('replaces permissions the launch inherits, which could open an unlisted tool', () => {
      expect(rules(['Read'], { env: { KILO_PERMISSION: '{"*":"allow","read":"ask","bash":"allow"}' } }))
        .toMatchObject({ '*': 'deny', read: 'ask', bash: 'deny' });
    });

    it('keeps the enabled tools of a server under their own rule and denies the rest of it', () => {
      const policy = rules(['Read'], {
        mcpServers: { docs: { command: 'docs', args: [], env: {}, enabledTools: ['search', 'delete'] } } as never,
        mcpToolPolicy: { docs: { unlisted: 'allow', tools: { delete: 'off' } } },
      });
      expect(policy).toMatchObject({ 'docs_*': 'deny', docs_search: 'ask', docs_delete: 'deny' });
      expect(Object.keys(policy).indexOf('docs_*')).toBeLessThan(Object.keys(policy).indexOf('docs_search'));
    });

    it('denies every tool when none is listed', () => {
      expect(rules([], { permissionIntent: 'yolo' })).toMatchObject({ '*': 'deny', read: 'deny', bash: 'deny', edit: 'deny', webfetch: 'deny' });
    });
  });

  it('uses the richer shared OpenCode-style policy vocabulary', () => {
    expect(JSON.parse(buildKiloOpenCodePermissionEnv({ permissionIntent: 'read-only' }).KILO_PERMISSION!)).toMatchObject({
      '*': 'deny',
      read: 'allow',
      glob: 'allow',
      grep: 'allow',
      ls: 'allow',
      edit: 'deny',
      write: 'deny',
      task: 'deny',
      external_directory: 'deny',
      doom_loop: 'deny',
      happier_change_title: 'allow',
      happier_session_title_set: 'allow',
      happier_action_execute: 'allow',
    });
  });
});
