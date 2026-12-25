import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { activate, PLUGIN_MANIFEST } from '@happier-dev/plugins-claude';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createTempDirSync, removeTempDirSync } from '@/testkit/fs/tempDir';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { projectAgentCliAuthCatalogEntry } from './agentCatalogEntryHooks';
import { createNativeAgentCliAuthSpec } from './agentCliMetadata';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { detectNativeAgentCliAuthStatus } from '@/capabilities/cliAuth/detectNativeAgentCliAuthStatus';

afterEach(() => vi.unstubAllEnvs());

describe('Agent CLI auth command environment custody', () => {
  it('runs implicit auth status commands in each invoking Session environment and directory', async () => {
    const dir = createTempDirSync('happier-session-auth-command-');
    try {
      vi.stubEnv('HAPPIER_CLI_SNAPSHOT_LOGIN_STATUS_PROBE_TIMEOUT_MS', '1');
      const script = join(dir, 'auth.cjs');
      writeFileSync(script, "process.stdout.write(process.env.AUTH_SESSION_MARKER && process.cwd() === process.env.AUTH_SESSION_DIRECTORY ? 'logged_in' : 'logged_out');");
      const tool = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'auth-fixture.cmd' : 'auth-fixture',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${script.replace(/'/g, `'\\''`)}' "$@"\n`,
      });
      const projected = projectAgentCliAuthCatalogEntry({
        agentId: 'codex', pluginId: 'acme.auth', isCurrent: () => true,
        cli: {
          executable: { binaryName: 'auth-fixture', sourcePreference: 'system-first' },
          install: { managed: null, manual: { kind: 'none' } },
          auth: { support: 'status_only', nonInteractiveStatusProbe: true, loginLaunches: [] },
        },
        systemTools: [{ id: 'auth-fixture', title: 'Auth fixture', executableNames: [tool] }],
        hostAccess: { required: [{ id: 'auth-fixture-process', capability: 'process', reason: 'Read native auth status.',
          scope: { executables: [{ kind: 'systemTool', id: 'auth-fixture' }] } }], optional: [] },
        cliAuth: { detectAuthStatus: async (context) => {
          const output = await context.runDeclaredSystemToolCommand({ toolId: 'auth-fixture', args: [] });
          expect(output.ok).toBe(true);
          return { state: output.stdout === 'logged_in' ? 'logged_in' : 'logged_out' };
        } },
      });
      const spec = await projected.getCliAuthSpec?.();
      const results = await Promise.all(['session-a', 'session-b'].map((marker) => {
        const cwd = join(dir, marker);
        mkdirSync(cwd);
        return runAddedHostedSession({
          environment: { ...process.env, AUTH_SESSION_MARKER: marker, AUTH_SESSION_DIRECTORY: cwd },
          workingDirectory: cwd, end() {},
        }, async () => {
          await Promise.resolve();
          return spec?.detectAuthStatus?.({ resolvedPath: tool });
        });
      }));
      const explicitCwd = join(dir, 'explicit');
      mkdirSync(explicitCwd);
      const explicit = await detectNativeAgentCliAuthStatus({
        agentId: 'codex', resolvedPath: tool, authSpec: spec,
        cwd: explicitCwd,
        processEnv: { ...process.env, AUTH_SESSION_MARKER: 'explicit', AUTH_SESSION_DIRECTORY: explicitCwd,
          HAPPIER_CLI_SNAPSHOT_LOGIN_STATUS_PROBE_TIMEOUT_MS: '5000' },
      });
      expect({ scoped: results, explicit: explicit?.state }).toEqual({
        scoped: [{ state: 'logged_in' }, { state: 'logged_in' }], explicit: 'logged_in',
      });
    } finally {
      removeTempDirSync(dir);
    }
  });

  it('admits Claude isolated connected-account credentials without borrowing native-home credentials', async () => {
    const dir = createTempDirSync('happier-claude-auth-home-');
    let activation: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    try {
      activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
      const selectedHome = join(dir, 'selected');
      const nativeHome = join(dir, 'native');
      mkdirSync(selectedHome);
      mkdirSync(join(nativeHome, '.claude'), { recursive: true });
      writeFileSync(join(selectedHome, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'fixture' } }));
      // The external Claude executable is the boundary. Its status output observes
      // CLAUDE_CONFIG_DIR, as Claude Code 2.1.292 does, without printing credentials.
      const script = join(dir, 'status.cjs');
      writeFileSync(script, `const fs = require('node:fs'); const path = require('node:path');
const root = process.env.CLAUDE_CONFIG_DIR || path.join(process.env.HOME, '.claude');
const loggedIn = fs.existsSync(path.join(root, '.credentials.json'));
process.stdout.write(JSON.stringify({ loggedIn })); process.exitCode = loggedIn ? 0 : 1;`);
      const runtime = `'${process.execPath.replace(/'/g, `'\\''`)}'`;
      const tool = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'claude-fixture.cmd' : 'claude-fixture',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec ${runtime} '${script.replace(/'/g, `'\\''`)}' "$@"\n`,
      });
      const manifest = normalizePluginManifestV2(PLUGIN_MANIFEST);
      const cli = manifest.contributes.agents?.[0]?.cli;
      if (!cli) throw new Error('Claude CLI metadata is required');
      const cliAuth = activation.registration('agents', 'claude')?.cliAuth;
      const spec = cliAuth
        ? await projectAgentCliAuthCatalogEntry({
          agentId: 'claude', pluginId: PLUGIN_MANIFEST.id, cli, cliAuth, isCurrent: () => true,
          systemTools: [{ id: 'claude-cli', title: 'Claude fixture', executableNames: [tool] }],
          hostAccess: manifest.hostAccess,
        }).getCliAuthSpec?.()
        : createNativeAgentCliAuthSpec(cli);
      const processEnv = { ...process.env, HOME: nativeHome, USERPROFILE: nativeHome,
        CLAUDE_CONFIG_DIR: selectedHome, ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined,
        CLAUDE_CODE_OAUTH_TOKEN: undefined };
      await expect(spec?.detectAuthStatus?.({ resolvedPath: tool, processEnv }))
        .resolves.toMatchObject({ state: 'logged_in' });
      writeFileSync(join(nativeHome, '.claude', '.credentials.json'), JSON.stringify({ token: 'ambient-fixture' }));
      await expect(spec?.detectAuthStatus?.({ resolvedPath: tool, processEnv: {
        ...processEnv, CLAUDE_CONFIG_DIR: join(dir, 'empty'),
      } })).resolves.toMatchObject({ state: 'logged_out' });
      writeFileSync(script, "process.stdout.write('incomplete status');");
      await expect(spec?.detectAuthStatus?.({ resolvedPath: tool, processEnv }))
        .resolves.toMatchObject({ state: 'unknown', reason: 'probe_failed' });
    } finally {
      await activation?.dispose();
      removeTempDirSync(dir);
    }
  });

  it('reads the Kilo Cloud payer through the shipped manifest and leaves Local auth untouched', async () => {
    const { activate: activateKilo, PLUGIN_MANIFEST: kiloManifest } = await import('@happier-dev/plugins-kilo');
    const dir = createTempDirSync('happier-kilo-cloud-payer-');
    let activation: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    try {
      activation = await createPluginTestkit({ manifest: kiloManifest, module: { activate: activateKilo } });
      // Only the external binary is substituted. Any command other than the two
      // read-only native Kilo status commands fails at the process boundary.
      const script = join(dir, 'status.cjs');
      const commandLog = join(dir, 'commands.jsonl');
      writeFileSync(script, `
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        fs.appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify(args) + '\\n');
        switch (args.join(' ')) {
          case '--pure profile --json':
            process.stdout.write(JSON.stringify({ organizationId: null, email: 'private-fixture@example.test' }));
            break;
          case '--pure cloud start --help':
            process.stdout.write('--repo --branch --prompt-stdin --stream');
            break;
          default:
            process.exitCode = 9;
        }
      `);
      const tool = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'kilo-fixture.cmd' : 'kilo-fixture',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${script.replace(/'/g, `'\\''`)}' "$@"\n`,
      });
      const manifest = normalizePluginManifestV2(kiloManifest);
      const cli = manifest.contributes.agents?.find(agent => agent.id === 'kilo')?.cli;
      const cliAuth = activation.registration('agents', 'kilo')?.cliAuth;
      if (!cli || !cliAuth) throw new Error('Expected the shipped Kilo CLI authorization hook');
      const authSpec = await projectAgentCliAuthCatalogEntry({
        agentId: 'kilo', pluginId: manifest.id, cli, cliAuth, isCurrent: () => true,
        systemTools: [{ id: 'kilo-cli', title: 'Kilo fixture', executableNames: [tool] }],
        hostAccess: manifest.hostAccess,
      }).getCliAuthSpec?.();
      const request = { agentId: 'kilo', resolvedPath: tool, authSpec, cwd: dir };
      await detectNativeAgentCliAuthStatus(request);
      expect(existsSync(commandLog)).toBe(false);

      const status = await detectNativeAgentCliAuthStatus({ ...request, sessionSource: 'cloud' });
      expect(status).toMatchObject({ state: 'logged_in', cloudSupport: 'supported', cloudPayerScope: 'personal' });
      expect(JSON.stringify(status)).not.toContain('private-fixture@example.test');
      const commands = readFileSync(commandLog, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[]);
      expect(commands).toHaveLength(2);
      expect(commands).toEqual(expect.arrayContaining([
        ['--pure', 'profile', '--json'],
        ['--pure', 'cloud', 'start', '--help'],
      ]));
    } finally {
      await activation?.dispose();
      removeTempDirSync(dir);
    }
  });

  it.each([
    { version: 'opencode v2.6.7', state: 'logged_in', ran: [['--version'], ['auth', 'list', '--standalone']] },
    { version: '1.19.6', state: 'logged_in', ran: [['--version'], ['auth', 'list']] },
    { version: 'custom build', state: 'unknown', ran: [['--version']] },
  ])('checks the OpenCode sign-in of $version without starting its background service', async ({ version, state, ran }) => {
    const { activate: activateOpenCode, PLUGIN_MANIFEST: openCodeManifest } = await import('@happier-dev/plugins-opencode');
    const dir = createTempDirSync('happier-opencode-sign-in-check-');
    let activation: Awaited<ReturnType<typeof createPluginTestkit>> | undefined;
    try {
      activation = await createPluginTestkit({ manifest: openCodeManifest, module: { activate: activateOpenCode } });
      // Only the external binary is substituted. As the real one does, version 2 starts its background
      // service (which interrupts running conversations) unless told not to, and version 1 refuses the flag.
      const script = join(dir, 'opencode.cjs');
      const commandLog = join(dir, 'commands.jsonl');
      const service = join(dir, 'background-service');
      writeFileSync(script, `
        const fs = require('node:fs');
        const args = process.argv.slice(2);
        fs.appendFileSync(${JSON.stringify(commandLog)}, JSON.stringify(args) + '\\n');
        const version = ${JSON.stringify(version)};
        const standalone = args.includes('--standalone');
        if (args[0] === '--version') process.stdout.write(version);
        else if (version.startsWith('1.') && standalone) process.exitCode = 1;
        else {
          if (!version.startsWith('1.') && !standalone) fs.writeFileSync(${JSON.stringify(service)}, '');
          process.stdout.write('OpenAI alice@example.test oauth');
        }
      `);
      const tool = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'opencode-fixture.cmd' : 'opencode-fixture',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
          : `#!/bin/sh\nexec '${process.execPath.replace(/'/g, `'\\''`)}' '${script.replace(/'/g, `'\\''`)}' "$@"\n`,
      });
      const manifest = normalizePluginManifestV2(openCodeManifest);
      const cli = manifest.contributes.agents?.find(agent => agent.id === 'opencode')?.cli;
      const cliAuth = activation.registration('agents', 'opencode')?.cliAuth;
      if (!cli || !cliAuth) throw new Error('Expected the shipped OpenCode CLI authorization hook');
      const authSpec = await projectAgentCliAuthCatalogEntry({
        agentId: 'opencode', pluginId: manifest.id, cli, cliAuth, isCurrent: () => true,
        systemTools: [{ id: 'opencode-cli', title: 'OpenCode fixture', executableNames: [tool] }],
        hostAccess: manifest.hostAccess,
      }).getCliAuthSpec?.();

      const status = await detectNativeAgentCliAuthStatus({ agentId: 'opencode', resolvedPath: tool, authSpec, cwd: dir });

      expect(existsSync(service)).toBe(false);
      expect(status).toMatchObject({ state });
      expect(readFileSync(commandLog, 'utf8').trim().split('\n').map(line => JSON.parse(line) as string[])).toEqual(ran);
    } finally {
      await activation?.dispose();
      removeTempDirSync(dir);
    }
  });

  it('runs an admitted declared tool in the final launch environment without disclosing that environment', async () => {
    const dir = createTempDirSync('happier-auth-command-env-');
    try {
      const runtime = `'${process.execPath.replace(/'/g, `'\\''`)}'`;
      const tool = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'auth-fixture.cmd' : 'auth-fixture',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" %*\r\n`
          : `#!/bin/sh\nexec ${runtime} "$@"\n`,
      });
      vi.stubEnv('HAPPIER_AUTH_COMMAND_AMBIENT', 'ambient-key');
      vi.stubEnv('HAPPIER_AUTH_COMMAND_SELECTED', '');
      const projected = projectAgentCliAuthCatalogEntry({
        agentId: 'codex', pluginId: 'acme.auth', isCurrent: () => true,
        cli: {
          executable: { binaryName: 'auth-fixture', sourcePreference: 'system-first' },
          install: { managed: null, manual: { kind: 'none' } },
          auth: { support: 'status_only', nonInteractiveStatusProbe: true, loginLaunches: [] },
        },
        systemTools: [{ id: 'auth-fixture', title: 'Auth fixture', executableNames: [tool] }],
        hostAccess: { required: [{
          id: 'auth-fixture-process', capability: 'process', reason: 'Read native auth status.',
          scope: { executables: [{ kind: 'systemTool', id: 'auth-fixture' }] },
        }], optional: [] },
        cliAuth: { detectAuthStatus: async (context) => {
          expect(Object.keys(context)).toEqual(['runDeclaredSystemToolCommand', 'withDeclaredJsonRpcClient']);
          const output = await context.runDeclaredSystemToolCommand({
            toolId: 'auth-fixture', args: ['-e',
              "process.stdout.write(process.env.HAPPIER_AUTH_COMMAND_SELECTED && !process.env.HAPPIER_AUTH_COMMAND_AMBIENT ? 'logged_in' : 'logged_out')"],
            timeoutMs: 5_000,
          });
          expect(output.ok).toBe(true);
          return { state: output.stdout === 'logged_in' ? 'logged_in' : 'logged_out' };
        } },
      });
      const spec = await projected.getCliAuthSpec?.();
      const args = { resolvedPath: tool, processEnv: {
        ...process.env, HAPPIER_AUTH_COMMAND_AMBIENT: undefined,
        HAPPIER_AUTH_COMMAND_SELECTED: 'selected-key',
      } };
      await expect(spec?.detectAuthStatus?.(args)).resolves.toEqual({ state: 'logged_in' });
      await expect(spec?.detectAuthStatus?.({ ...args, processEnv: {
        ...args.processEnv, HAPPIER_AUTH_COMMAND_SELECTED: undefined,
      } })).resolves.toEqual({ state: 'logged_out' });
      expect(process.env.HAPPIER_AUTH_COMMAND_AMBIENT).toBe('ambient-key');
    } finally {
      removeTempDirSync(dir);
    }
  });
});
