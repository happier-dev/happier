import { SessionProviderBindingMetadataV1Schema } from '@happier-dev/protocol/providers/sessions/bindingMetadataV1';
import { AgentProviderBindingMaterializationV1Schema } from '@happier-dev/protocol/providers/materialization/v1';
import { logger } from '@/ui/logger';
import type { AgentProviderBindingAdapter } from '@happier-dev/plugin-sdk/agents/runtime';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, win32 } from 'node:path';
import { Readable, Writable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';
import { rmSync, closeSync, writeFileSync } from 'node:fs';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';

// Removal is the OS boundary; composition and its validation remain real.
vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return { ...actual, rmSync: vi.fn(actual.rmSync), closeSync: vi.fn(actual.closeSync), writeFileSync: vi.fn(actual.writeFileSync) };
});
import { FX_STATE_SHARING } from '../../../../../packages/plugins/fx/src/agent/auth/connectedAccount';
import { AGENT_STATE_SHARING_DESCRIPTOR as PI_STATE_SHARING } from '../../../../../packages/plugins/pi/src/agent/definition';
import { AGENT_STATE_SHARING_DESCRIPTOR as OH_MY_PI_STATE_SHARING } from '../../../../../packages/plugins/ohmypi/src/agent/definition';
import { AGENT_STATE_SHARING_DESCRIPTOR as CODEX_STATE_SHARING } from '../../../../../packages/plugins/codex/src/agent/definition';
import { resolveCodexRuntimeStore } from '../../../../../packages/plugins/codex/src/agent/auth/services/state/sharing/files';
import { AGENT_STATE_SHARING_DESCRIPTOR as CLAUDE_STATE_SHARING } from '../../../../../packages/plugins/claude/src/agent/definition';
import { geminiConnectedServiceStateSharingDescriptor as GEMINI_STATE_SHARING } from '../../../../../packages/plugins/gemini/src/agent/connectedServices/descriptor';
import { KIMI_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../packages/plugins/kimi/src/agent/connectedAccount';
import { createKimiWireSource } from '../../../../../packages/plugins/kimi/src/agent/acp/wireSource';
import { GROK_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../packages/plugins/grok/src/agent/connectedAccount';
import { GROK_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/grok/src/agent/providerBinding';
import { PI_PROVIDER_BINDING_ADAPTER } from '../../../../../packages/plugins/pi/src/agent/providerBinding';
import { OH_MY_PI_PROVIDER_BINDING_ADAPTER } from '../../../../../packages/plugins/ohmypi/src/agent/providerBinding';
import { KIMI_PROVIDER_BINDING_ADAPTER_V1 } from '../../../../../packages/plugins/kimi/src/agent/providerBinding';
import { getResolvedContributionRegistryForPlugin } from '@/plugins/projection/registry/builtIn/snapshot';
import { createAcpProviderJournalFollower } from '@/plugins/runtime/context/transcripts/acpProviderJournal';
import { projectNativeProviderReplacementEnvironment } from '@/agent/runtime/registry/engineRegistry/nativeProviderReplacementEnvironment';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { executeAgentLaunchPayload, publishAgentLaunchMaterials } from '@/daemon/agentIsolation/agentLaunchShim';
import { projectMemberProviderNativeHome } from '@/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn';

import {
  composeProviderBindingMaterialization,
  createProviderBindingLaunchMaterializationCleanup,
  resolveProviderMaterializationParentPath,
} from './compose';

describe('provider binding host materialization', () => {
  it.each([
    ['Pi', { providerId: 'pi', ...PI_STATE_SHARING }],
    ['Oh My Pi', { providerId: 'ohmypi', ...OH_MY_PI_STATE_SHARING }],
    ['Kimi', { providerId: 'kimi', ...KIMI_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor }],
  ])('gives a running %s its ordinary home again when it leaves the Provider', async (_name, descriptor) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-provider-leave-'));
    try {
      const key = descriptor.nativeHome.environmentKey;
      const ordinary = join(root, 'ordinary');
      await mkdir(ordinary);
      const composed = await composeProviderBindingMaterialization({
        materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [{ name: 'PROVIDER_KEY', value: 'key', source: 'provider' }],
          files: [{ relativePath: 'models.json', utf8: '{}' }] },
        materializationBaseDir: join(root, 'materialized'), sessionId: 'running-session',
        nativeHome: { descriptor, sourceEnvironment: { [key]: ordinary }, homeDir: root },
      });
      const running = Object.fromEntries(composed.providerEnvironmentOverlay.map(entry => [entry.name, entry.value ?? '']));
      expect(running[key]).not.toBe(ordinary);
      const pluginId = `happier.agent.${descriptor.providerId}`;
      const agent = getResolvedContributionRegistryForPlugin(pluginId).agents.find(entry => entry.pluginId === pluginId);
      if (!agent) throw new Error(`Missing Agent contribution from ${pluginId}`);
      const sessionBindingMetadata = SessionProviderBindingMetadataV1Schema.parse({
        v: 1, connectionId: 'pc_fixture', contributionKey: null, connectionRevision: 1,
        protocol: 'openai-responses', materialization: 'configFile',
        compatibilityFingerprint: 'fixture', bindingSecurityFingerprint: 'fixture',
        displaySnapshot: { providerName: 'Fixture', connectionName: 'Fixture', connectionRole: 'default', connectionDisplayNameMode: 'automatic' },
      });
      const handoff = { v: 1 as const, materialization: composed.launchMaterialization, sessionBindingMetadata };
      const bootstrap = { source: 'daemon' as const, environmentVariables: running };
      const left = projectNativeProviderReplacementEnvironment(bootstrap, handoff, agent, []);
      expect(left.environmentVariables?.[key]).toBe(ordinary);
      const other = projectNativeProviderReplacementEnvironment(bootstrap, handoff, agent,
        [{ name: key, value: '/another/provider', source: 'provider' }]);
      expect(other.environmentVariables?.[key]).toBe('/another/provider');
      composed.cleanup?.();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retains the Grok unified Session store across Provider binding Stop and resume', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-grok-provider-resume-'));
    const sourceHome = join(root, 'native-grok');
    const databasePath = join('agent-host', 'sessions', 'native-session', 'session.sqlite');
    const launch = () => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: 'config.toml', utf8: '[auth]\npreferred_method = "api_key"\n' }] },
      materializationBaseDir: join(root, 'materialized'), sessionId: 'retained-session',
      nativeHome: { descriptor: { providerId: 'grok', ...GROK_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor },
        sourceEnvironment: { HAPPIER_GROK_NATIVE_HOME: sourceHome }, homeDir: root },
    });
    try {
      await mkdir(join(sourceHome, 'agent-host', 'sessions', 'native-session'), { recursive: true });
      await writeFile(join(sourceHome, databasePath), 'older native state');
      const started = await launch();
      if (started.launchMaterialization.kind !== 'configFile') throw new Error('Expected Grok config files');
      const firstHome = started.providerEnvironmentOverlay.find(entry => entry.name === 'GROK_HOME')?.value;
      if (!firstHome) throw new Error('Expected selected Grok home');
      // The vendor owns the database bytes. Here its write is the filesystem boundary.
      await mkdir(join(firstHome, 'agent-host', 'sessions', 'native-session'), { recursive: true });
      await writeFile(join(firstHome, databasePath), 'retained native state');
      started.cleanup?.();
      await expect(readFile(join(firstHome, databasePath), 'utf8')).resolves.toBe('retained native state');
      await expect(stat(join(firstHome, 'config.toml'))).rejects.toMatchObject({ code: 'ENOENT' });

      const resumed = await launch();
      try {
        const resumedHome = resumed.providerEnvironmentOverlay.find(entry => entry.name === 'GROK_HOME')?.value;
        if (!resumedHome) throw new Error('Expected selected Grok home on resume');
        await expect(readFile(join(resumedHome, databasePath), 'utf8')).resolves.toBe('retained native state');
        await expect(readFile(join(sourceHome, databasePath), 'utf8')).resolves.toBe('older native state');
      } finally { resumed.cleanup?.(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('uses the broker-selected Grok config without applying Connected Account auth to it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-grok-team-provider-home-'));
    const nativeHome = join(root, 'native-grok');
    const endpointUrl = 'http://127.0.0.1:41800/v1';
    const agentTargetKey = 'agent:happier.agent.grok/grok';
    const model = 'muse-spark-1.3-contributor';
    const bindingKey = 'team_resource:resource-1:revision:3:route:brokered';
    const transport = { id: 'team-provider-broker-local-capability-v1', protocols: ['openai-chat'], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    try {
      await mkdir(nativeHome);
      await writeFile(join(nativeHome, 'config.toml'), '[auth]\npreferred_method = "oidc"\n');
      await writeFile(join(nativeHome, 'AGENTS.md'), 'Fixture instructions');
      const materialization = await GROK_PROVIDER_BINDING_ADAPTER_V1.materialize({ v: 1,
        prepared: GROK_PROVIDER_BINDING_ADAPTER_V1.prepare(),
        binding: { v: 1, agentTargetKey, selection: { bindingKey, model: { id: model, name: model } }, contributionKey: null,
          endpoint: { endpointTemplateId: 'openai-chat', normalizedUrl: endpointUrl, protocol: 'openai-chat', publicHeaders: {} },
          runtimeCredentialTransport: transport, compatibilityFingerprint: 'fixture' },
        credential: { kind: 'apiKey', transport, value: 'fixture-broker-capability' },
      });
      const result = await composeProviderBindingMaterialization({ materialization,
        materializationBaseDir: join(root, 'materialized'), sessionId: 'session',
        nativeHome: { descriptor: { providerId: 'grok', ...GROK_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor },
          sourceEnvironment: { HAPPIER_GROK_NATIVE_HOME: nativeHome }, homeDir: root },
      });
      try {
        if (result.launchMaterialization.kind !== 'configFile') throw new Error('Expected Grok config files');
        const selectedHome = result.launchMaterialization.rootPath;
        const config = await readFile(join(selectedHome, 'config.toml'), 'utf8');
        expect(config).toContain(`default = "${model}"`);
        expect(config).toContain(`base_url = "${endpointUrl}"`);
        expect(config).toContain('preferred_method = "api_key"');
        expect(config).not.toContain('oidc');
        expect(await readFile(join(selectedHome, 'AGENTS.md'), 'utf8')).toBe('Fixture instructions');
        expect(await readFile(join(nativeHome, 'config.toml'), 'utf8')).toContain('preferred_method = "oidc"');
      } finally { result.cleanup?.(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    { name: 'pi', adapter: PI_PROVIDER_BINDING_ADAPTER, descriptor: PI_STATE_SHARING, protocol: 'openai-responses',
      userFile: 'models.json', providerFile: 'models.json',
      user: JSON.stringify({ providers: { 'happier-provider': { baseUrl: 'http://127.0.0.1:18702/v1', apiKey: 'user-dummy-key' } } }) },
    { name: 'ohMyPi', adapter: OH_MY_PI_PROVIDER_BINDING_ADAPTER, descriptor: OH_MY_PI_STATE_SHARING, protocol: 'openai-responses',
      userFile: 'models.yml', providerFile: 'provider.mjs',
      user: JSON.stringify({ providers: { 'happier-provider': { baseUrl: 'http://127.0.0.1:18702/v1', apiKey: 'user-dummy-key' } } }) },
    { name: 'kimi', adapter: KIMI_PROVIDER_BINDING_ADAPTER_V1, descriptor: KIMI_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor, protocol: 'openai-chat',
      userFile: 'config.toml', providerFile: 'config.toml',
      user: 'default_model = "user"\n[providers.user]\ntype = "openai"\nbase_url = "http://127.0.0.1:18702/v1"\napi_key = "user-dummy-key"\n' },
  ] as const)('keeps the selected $name home on the admitted origin and key when the user home names another', async fixture => {
    const root = await mkdtemp(join(tmpdir(), 'happier-provider-precedence-'));
    const source = join(root, 'native');
    const admittedUrl = 'http://127.0.0.1:18701/v1';
    const transport = { id: 'runtime-bearer', protocols: [fixture.protocol], uses: ['runtime'],
      destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' } } as const;
    try {
      await mkdir(source);
      await writeFile(join(source, fixture.userFile), fixture.user);
      const adapter: AgentProviderBindingAdapter = fixture.adapter;
      const model = { id: 'admitted-model', name: 'Admitted' };
      const materialization = await adapter.materialize({ v: 1,
        prepared: adapter.prepare({ v: 1, agentTargetKey: `agent:${fixture.name}`, bindingKey: 'binding', model }),
        binding: { v: 1, agentTargetKey: `agent:${fixture.name}`, selection: { bindingKey: 'binding', model },
          contributionKey: null, endpoint: { endpointTemplateId: 'custom', normalizedUrl: admittedUrl, protocol: fixture.protocol, publicHeaders: {} },
          runtimeCredentialTransport: transport, compatibilityFingerprint: 'fixture' },
        credential: { kind: 'apiKey', transport, value: 'admitted-dummy-key' } });
      const composed = await composeProviderBindingMaterialization({
        materialization: AgentProviderBindingMaterializationV1Schema.parse(materialization), materializationBaseDir: join(root, 'materialized'),
        sessionId: 'session', nativeHome: { descriptor: { providerId: fixture.name, ...fixture.descriptor },
          sourceEnvironment: { [fixture.descriptor.nativeHome.environmentKey]: source }, homeDir: root } });
      try {
        if (composed.launchMaterialization.kind !== 'configFile') throw new Error('Expected a config-file launch');
        const selected = composed.launchMaterialization.rootPath;
        expect(await readFile(join(selected, fixture.providerFile), 'utf8')).toContain('18701');
        const files = (await readdir(selected, { recursive: true, withFileTypes: true })).filter(entry => entry.isFile());
        for (const file of files) {
          const text = await readFile(join(file.parentPath, file.name), 'utf8');
          expect(text, file.name).not.toMatch(/18702|user-dummy-key|admitted-dummy-key/u);
        }
        expect(composed.providerEnvironmentOverlay).toContainEqual(expect.objectContaining({ value: 'admitted-dummy-key' }));
        expect(await readFile(join(source, fixture.userFile), 'utf8')).toBe(fixture.user);
      } finally { composed.cleanup?.(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform !== 'linux').each([
    { agentId: 'fx', descriptor: FX_STATE_SHARING, environmentKey: 'FX_HOME', config: '.fx/settings.json', profile: '.fx' },
    { agentId: 'kimi', descriptor: KIMI_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor,
      environmentKey: 'KIMI_CODE_HOME', config: 'config.toml', profile: '.' },
  ])('publishes the $agentId configuration beside the isolated Session history on resume', async fixture => {
    const root = await mkdtemp(join(tmpdir(), 'happier-member-provider-home-'));
    const memberHome = join(root, 'member');
    const runtimeHome = join(memberHome, 'session');
    const foreignHome = join(root, 'foreign');
    const descriptor = { providerId: fixture.agentId, ...fixture.descriptor };
    const config = fixture.agentId === 'fx' ? '{"model":"admitted"}' : 'admitted Provider config';
    await mkdir(memberHome);
    await mkdir(foreignHome);
    if (fixture.agentId === 'fx') {
      await mkdir(join(foreignHome, '.fx'));
      await writeFile(join(foreignHome, fixture.config), '{"hostCredential":"foreign"}');
    }
    const admit = async () => {
      const composed = await composeProviderBindingMaterialization({ materializationBaseDir: join(root, 'materialized'),
        materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [], files: [{ relativePath: fixture.config, utf8: config,
          ...(fixture.agentId === 'fx' ? { merge: 'jsonObject' as const } : {}) }] },
        nativeHome: { descriptor, sourceEnvironment: {}, homeDir: foreignHome }, sessionId: 'session' });
      try {
        if (fixture.agentId === 'fx') {
          if (composed.launchMaterialization.kind !== 'configFile') throw new Error('Expected FX config files');
          const hostConfig = await readFile(join(composed.launchMaterialization.rootPath, fixture.config), 'utf8');
          expect(JSON.parse(hostConfig)).toMatchObject({ model: 'admitted', hostCredential: 'foreign' });
        }
        return projectMemberProviderNativeHome({ descriptor, material: { runtimeHome, environment: {}, selectedMaterials: [] },
          memberNativeConfig: composed.memberNativeConfig });
      } finally { composed.cleanup?.(); }
    };
    const launch = async (material: Awaited<ReturnType<typeof admit>>, phase: 'status' | 'acp' | 'resume') => {
      const observed: Buffer[] = [];
      const result = await executeAgentLaunchPayload({ v: 1, executable: process.execPath, cwd: memberHome, ...material,
        args: ['-e', `
          const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
          const { basename, join } = require('node:path');
          const [key, config, phase] = process.argv.slice(1);
          const home = process.env[key];
          const settings = readFileSync(join(home, basename(config)), 'utf8');
          const history = join(home, 'sessions', 'history.jsonl');
          if (phase === 'acp') {
            mkdirSync(join(home, 'sessions'), { recursive: true });
            writeFileSync(history, 'native history');
          }
          process.stdout.write(phase === 'resume' ? settings + '\\n' + readFileSync(history, 'utf8') : settings);
        `, fixture.environmentKey, fixture.config, phase],
      }, { agentHome: memberHome, input: Readable.from([]),
        stdout: new Writable({ write(chunk, _encoding, done) { observed.push(Buffer.from(chunk)); done(); } }),
        stderr: new Writable({ write(_chunk, _encoding, done) { done(); } }),
      });
      expect(result.code).toBe(0);
      return Buffer.concat(observed).toString('utf8');
    };
    try {
      const material = await admit();
      const vendorHome = join(runtimeHome, 'native-home', fixture.profile);
      expect(material.environment[fixture.environmentKey]).toBe(vendorHome);
      await expect(publishAgentLaunchMaterials({ v: 1, executable: process.execPath,
        args: [], cwd: memberHome, ...material }, foreignHome)).rejects.toMatchObject({ code: 'agent_launch_material_invalid' });
      expect(await launch(material, 'status')).toBe(config);
      expect(await launch(material, 'acp')).toBe(config);
      await expect(stat(join(runtimeHome, 'native-home', fixture.config))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await launch(await admit(), 'resume')).toBe(`${config}\nnative history`);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps what Oh My Pi learned about a model for the next Session', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-omp-model-memory-'));
    const compose = async (sessionId: string) => {
      const composed = await composeProviderBindingMaterialization({
        materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [], files: [{ relativePath: 'provider.mjs', utf8: '' }] },
        nativeHome: { descriptor: { providerId: 'ohMyPi', ...OH_MY_PI_STATE_SHARING }, sourceEnvironment: {}, homeDir: base },
        materializationBaseDir: join(base, 'materialized'), sessionId });
      if (composed.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
      return { memory: join(composed.launchMaterialization.rootPath, 'models.db'), cleanup: () => composed.cleanup?.() };
    };
    try {
      const first = await compose('first');
      // Oh My Pi asks an unknown model seven test questions and stores the result in this file.
      await writeFile(first.memory, 'learned');
      first.cleanup();
      const second = await compose('second');
      try { expect(await readFile(second.memory, 'utf8')).toBe('learned'); }
      finally { second.cleanup(); }
    } finally { await rm(base, { recursive: true, force: true }); }
  });

  it('uses each concurrent Session native home and directory while preserving explicit source environments', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-session-scope-'));
    const envScope = createEnvKeyScope(['HOME', 'USERPROFILE', 'CODEX_HOME', 'CODEX_SQLITE_HOME']);
    const cases = ['session', 'explicit', 'config', 'config-over-environment', 'config-with-home-expansion'].map(id => ({
      id, source: join(base, id, '.codex'), cwd: join(base, id, 'project'),
    }));
    try {
      const hostHome = join(base, 'host');
      const hostSource = join(hostHome, '.codex');
      await mkdir(hostSource, { recursive: true });
      envScope.patch({ HOME: hostHome, USERPROFILE: hostHome, CODEX_HOME: hostSource, CODEX_SQLITE_HOME: 'host-state' });
      for (const entry of cases) {
        await mkdir(entry.source, { recursive: true });
        await mkdir(entry.cwd);
        const sqliteConfig = entry.id === 'config' ? `sqlite_home = ${JSON.stringify(join(base, entry.id, 'store'))}\n`
          : entry.id === 'config-over-environment' ? 'sqlite_home = "../store"\n'
          : entry.id === 'config-with-home-expansion' ? 'sqlite_home = "~/store"\n' : '';
        await writeFile(join(entry.source, 'config.toml'), `model = "${entry.id}"\n${sqliteConfig}`);
      }
      const values = await Promise.all(cases.map(entry => runAddedHostedSession({
        environment: { NODE_ENV: 'test', HOME: join(base, entry.id), USERPROFILE: join(base, entry.id),
          CODEX_HOME: undefined, CODEX_SQLITE_HOME: entry.id === 'config' ? undefined : 'session-state' },
        workingDirectory: entry.cwd, end() {},
      }, async () => {
        await Promise.resolve();
        const result = await composeProviderBindingMaterialization({
          materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
            files: [{ relativePath: 'provider.json', utf8: '{}' }] },
          nativeHome: { descriptor: { providerId: 'codex', ...CODEX_STATE_SHARING },
            ...(entry.id === 'explicit' ? { sourceEnvironment: { CODEX_HOME: entry.source }, homeDir: base } : {}) },
          materializationBaseDir: join(base, entry.id, 'materialized'),
        });
        try {
          if (result.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
          const environment = Object.fromEntries(result.providerEnvironmentOverlay.map(({ name, value }) => [name, value ?? undefined]));
          const launched = await resolveCodexRuntimeStore({ env: environment, cwd: entry.cwd });
          return {
            config: await readFile(join(result.launchMaterialization.rootPath, 'config.toml'), 'utf8'),
            stateRoot: environment.CODEX_SQLITE_HOME,
            launchedRoot: launched.sqliteHome,
          };
        } finally { result.cleanup?.(); }
      })));
      expect(values).toEqual(cases.map(entry => {
        const expected = entry.id === 'explicit' ? entry.source
          : entry.id === 'session' ? join(entry.cwd, 'session-state') : join(base, entry.id, 'store');
        return { config: expect.stringContaining(`model = "${entry.id}"`), stateRoot: expected, launchedRoot: expected };
      }));
    } finally {
      envScope.restore();
      await rm(base, { recursive: true, force: true });
    }
  });

  it('reattaches the retained Kimi journal after Stop removes the indexed launch home', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-kimi-provider-resume-'));
    const compose = () => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: 'config.toml', utf8: '' }] },
      nativeHome: { descriptor: { providerId: 'kimi', ...KIMI_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor },
        sourceEnvironment: { KIMI_CODE_HOME: join(base, 'native') }, homeDir: base },
      materializationBaseDir: join(base, 'materialized'), sessionId: 'kimi-session',
    });
    try {
      const initial = await compose();
      if (initial.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
      const index = 'session_index.jsonl';
      const sessionId = 'native-session';
      const sessionDir = join(initial.launchMaterialization.rootPath, 'sessions', 'wd_fixture', sessionId);
      await mkdir(join(sessionDir, 'agents', 'main'), { recursive: true });
      await writeFile(join(sessionDir, 'agents', 'main', 'wire.jsonl'),
        JSON.stringify({ type: 'metadata', protocol_version: '1.5' }) + '\n');
      // Kimi writes the launch-home alias on create and does not rewrite it on load.
      const indexed = JSON.stringify({ sessionId, sessionDir, workDir: base }) + '\n';
      await writeFile(join(initial.launchMaterialization.rootPath, index), indexed);
      initial.cleanup?.();
      await expect(stat(sessionDir)).rejects.toMatchObject({ code: 'ENOENT' });
      const resumed = await compose();
      try {
        if (resumed.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
        const home = resumed.launchMaterialization.rootPath;
        expect(await readFile(join(home, index), 'utf8')).toBe(indexed);
        const lifetime = new AbortController();
        const follow = createAcpProviderJournalFollower({ pluginId: 'fixture', runtimeId: 'runtime',
          scope: { kind: 'session', sessionId: 'public' } });
        const open = () => createKimiWireSource()({
          sessionId, cwd: base, env: { KIMI_CODE_HOME: home }, signal: lifetime.signal,
          followJournal: input => follow({ providerSessionId: sessionId, signal: lifetime.signal }, input),
          registerContinuation: () => false, beginContinuation: () => null, releaseToolCalls() {},
          async releaseClaimedUpdates() { throw new Error('Kimi does not claim live updates'); },
          fail(error) { throw error; },
        });
        const source = await open();
        try { await source.catchUp({ foregroundActive: false }); }
        finally { await source.dispose(); }
        // A retained index must never disguise genuinely missing native state.
        await rm(join(home, 'sessions', 'wd_fixture', sessionId), { recursive: true });
        await expect(open()).rejects.toMatchObject({
          code: 'provider_session_state_unavailable_for_resume',
        });
        lifetime.abort();
      } finally { resumed.cleanup?.(); }
    } finally { await rm(base, { recursive: true, force: true }); }
  });
  it('retains FX v2 journals across disposed Provider launches without retaining Provider configuration', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-fx-provider-resume-'));
    const source = join(base, 'native');
    const materializationBaseDir = join(base, 'materialized');
    const compose = () => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: '.fx/settings.json', utf8: '{"provider":"happier"}', merge: 'jsonObject' }] },
      nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING },
        sourceEnvironment: { HOME: source }, homeDir: source },
      sessionId: 'fx-provider-session', materializationBaseDir,
    });
    const results: Awaited<ReturnType<typeof compose>>[] = [];
    try {
      const initial = await compose(); results.push(initial);
      const home = initial.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value;
      if (!home || initial.launchMaterialization.kind !== 'configFile') throw new Error('Expected native Provider home');
      const journal = join(home, '.fx/sessions/v2/0ZXj6QS3ceqa');
      await mkdir(join(journal, 'blobs'), { recursive: true });
      await writeFile(join(journal, 'log.jsonl'), 'journal retained after upstream HTTP 400');
      await writeFile(join(journal, 'blobs/native-snapshot'), 'native blob');
      const released = initial.takeCleanupOwnership();
      // The child reconstructs cleanup from the handed-off launch descriptor.
      createProviderBindingLaunchMaterializationCleanup({ materialization: initial.launchMaterialization,
        materializationBaseDir })?.();
      released?.();
      expect(await readFile(join(journal, 'log.jsonl'), 'utf8')).toBe('journal retained after upstream HTTP 400');
      await expect(stat(join(home, '.fx/settings.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(stat(initial.launchMaterialization.rootPath)).rejects.toMatchObject({ code: 'ENOENT' });
      const resumed = await compose(); results.push(resumed);
      expect(resumed.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value).toBe(home);
      expect(await readFile(join(journal, 'blobs/native-snapshot'), 'utf8')).toBe('native blob');
      expect(await realpath(join(home, '.fx/sessions'))).toBe(join(home, '.fx/sessions'));
      await expect(stat(join(source, '.fx/sessions/v2/0ZXj6QS3ceqa'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { for (const result of results) result.takeCleanupOwnership()?.(); await rm(base, { recursive: true, force: true }); }
  });
  it('keeps replacement FX configuration when the preceding Provider launch releases cleanup', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-fx-provider-replacement-'));
    const compose = (model: string) => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: '.fx/settings.json', utf8: JSON.stringify({ model }), merge: 'jsonObject' }] },
      nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING },
        sourceEnvironment: { HOME: join(base, 'native') }, homeDir: base },
      sessionId: 'fx-provider-session', materializationBaseDir: join(base, 'materialized'),
    });
    try {
      const sourceJournal = join(base, 'native/.fx/sessions/v2/native-session');
      await mkdir(sourceJournal, { recursive: true });
      await writeFile(join(sourceJournal, 'log.jsonl'), 'older native source journal');
      const old = await compose('first');
      const oldHome = old.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value;
      if (!oldHome) throw new Error('Expected native Provider home');
      await mkdir(join(oldHome, '.fx/sessions/v2/native-session/blobs'), { recursive: true });
      await writeFile(join(oldHome, '.fx/sessions/v2/native-session/log.jsonl'), 'first journal');
      await writeFile(join(oldHome, '.fx/provider-versions'), 'native provider metadata');
      const next = await compose('second');
      try {
        const home = next.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value;
        if (!home) throw new Error('Expected native Provider home');
        if (old.launchMaterialization.kind !== 'configFile') throw new Error('Expected Provider configuration');
        createProviderBindingLaunchMaterializationCleanup({ materialization: old.launchMaterialization,
          materializationBaseDir: join(base, 'materialized') })?.();
        old.takeCleanupOwnership()?.();
        expect(JSON.parse(await readFile(join(home, '.fx/settings.json'), 'utf8'))).toMatchObject({ model: 'second' });
        expect(await readFile(join(home, '.fx/sessions/v2/native-session/log.jsonl'), 'utf8')).toBe('first journal');
        expect(await readFile(join(home, '.fx/provider-versions'), 'utf8')).toBe('native provider metadata');
        expect(await readFile(join(sourceJournal, 'log.jsonl'), 'utf8')).toBe('older native source journal');
      } finally { next.takeCleanupOwnership()?.(); }
    } finally { await rm(base, { recursive: true, force: true }); }
  });

  it('removes obsolete Provider credential files when the same Session replaces its config paths', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-config-paths-'));
    const materializationBaseDir = join(base, 'materialized');
    const compose = (relativePath: string) => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath, utf8: 'private Provider credential fixture' }] },
      nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING },
        sourceEnvironment: { HOME: join(base, 'native') }, homeDir: base },
      sessionId: 'same-session', materializationBaseDir,
    });
    try {
      const old = await compose('previous-provider.json');
      const home = old.providerEnvironmentOverlay.find(entry => entry.name === 'HOME')?.value;
      if (!home) throw new Error('Expected native Provider home');
      const next = await compose('replacement-provider.json');
      try {
        await expect(stat(join(home, 'previous-provider.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        old.takeCleanupOwnership()?.();
        expect(await readFile(join(home, 'replacement-provider.json'), 'utf8')).toBe('private Provider credential fixture');
      } finally { next.takeCleanupOwnership()?.(); }
      await expect(stat(join(home, 'replacement-provider.json'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(base, { recursive: true, force: true }); }
  });

  it.each([
    { agentId: 'pi', descriptor: PI_STATE_SHARING, entryPath: 'sessions' },
    { agentId: 'ohMyPi', descriptor: OH_MY_PI_STATE_SHARING, entryPath: 'sessions' },
    { agentId: 'codex', descriptor: CODEX_STATE_SHARING, entryPath: 'sessions' },
    { agentId: 'codex', descriptor: CODEX_STATE_SHARING, entryPath: 'archived_sessions' },
    { agentId: 'claude', descriptor: CLAUDE_STATE_SHARING, entryPath: 'projects' },
    { agentId: 'gemini', descriptor: GEMINI_STATE_SHARING, entryPath: '.gemini/tmp' },
    { agentId: 'fx', descriptor: FX_STATE_SHARING, entryPath: '.fx/session-files', realDirectory: true },
  ])('retains the first $agentId $entryPath session files after disposing its launch home', async ({ agentId, descriptor, entryPath, realDirectory }) => {
    const base = await mkdtemp(join(tmpdir(), 'happier-agent-cold-home-'));
    const source = join(base, 'native');
    const compose = () => composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: 'models.json', utf8: '{}' }] },
      nativeHome: { descriptor: { providerId: agentId, ...descriptor },
        sourceEnvironment: { [descriptor.nativeHome.environmentKey]: source }, homeDir: base },
      materializationBaseDir: join(base, 'materialized'),
      sessionId: 'first-session',
    });
    try {
      const initial = await compose();
      if (initial.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
      const sessions = join(initial.launchMaterialization.rootPath, entryPath);
      // The real child creates its workspace session directory on its first turn.
      await mkdir(join(sessions, 'workspace'), { recursive: true });
      await writeFile(join(sessions, 'workspace', 'native-id.jsonl'), 'native-session');
      initial.cleanup?.();
      const resumed = await compose();
      try {
        if (resumed.launchMaterialization.kind !== 'configFile') throw new Error('Expected native home');
        expect(await readFile(join(resumed.launchMaterialization.rootPath,
          entryPath, 'workspace/native-id.jsonl'), 'utf8')).toBe('native-session');
        expect(await realpath(join(resumed.launchMaterialization.rootPath, entryPath)))
          .toBe(await realpath(join(realDirectory ? resumed.launchMaterialization.rootPath : source, entryPath)));
      } finally { resumed.cleanup?.(); }
    } finally { await rm(base, { recursive: true, force: true }); }
  });
  it('projects the declared native home, preserves native preferences and shared Sessions, and retains cleanup ownership', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-native-home-'));
    const source = join(base, 'native');
    await mkdir(join(source, '.fx/sessions/existing'), { recursive: true });
    await writeFile(join(source, '.fx/sessions/existing/events.jsonl'), 'native-event');
    await writeFile(join(source, '.fx/mcp.json'), '{"servers":{}}');
    await writeFile(join(source, '.fx/settings.json'), '{"theme":"dark","models":{"gateway":"old"}}');
    const result = await composeProviderBindingMaterialization({
      materialization: {
        v: 1, kind: 'configFile', nativeHome: true, env: [],
        files: [{ relativePath: '.fx/settings.json', utf8: '{"models":{"happier":"selected"}}', merge: 'jsonObject' }],
      },
      nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING }, sourceEnvironment: { HOME: source }, homeDir: source },
      materializationBaseDir: join(base, 'materialized'),
    });
    if (result.launchMaterialization.kind !== 'configFile') throw new Error('Expected file materialization');
    const root = result.launchMaterialization.rootPath;
    expect(result.providerEnvironmentOverlay).toContainEqual({ name: 'HOME', value: root, source: 'provider' });
    expect(JSON.parse(await readFile(join(root, '.fx/settings.json'), 'utf8'))).toEqual({ theme: 'dark', models: { happier: 'selected' } });
    expect(await readFile(join(root, '.fx/mcp.json'), 'utf8')).toBe('{"servers":{}}');
    // FX requires a real Sessions directory; canonical materialization copies its retained history.
    expect(await realpath(join(root, '.fx/sessions'))).not.toBe(await realpath(join(source, '.fx/sessions')));
    const retainedCleanup = result.takeCleanupOwnership();
    result.cleanup?.();
    expect(await readFile(join(root, '.fx/sessions/existing/events.jsonl'), 'utf8')).toBe('native-event');
    retainedCleanup?.();
    expect(await readFile(join(source, '.fx/settings.json'), 'utf8')).toBe('{"theme":"dark","models":{"gateway":"old"}}');
    expect(await readFile(join(source, '.fx/sessions/existing/events.jsonl'), 'utf8')).toBe('native-event');
    await expect(stat(root)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('resolves Windows config-file parents with the platform path implementation', () => {
    expect(resolveProviderMaterializationParentPath(
      String.raw`C:\Users\alice\.happier\provider-binding\config\provider.json`,
      { dirname: win32.dirname },
    )).toBe(String.raw`C:\Users\alice\.happier\provider-binding\config`);
  });

  it('keeps engine config transient while returning the provider env overlay', async () => {
    const result = await composeProviderBindingMaterialization({
      materialization: {
        v: 1,
        kind: 'engineConfig',
        env: [{ name: 'PROVIDER_KEY', value: 'secret', source: 'provider' }],
        engineConfig: { model_provider: 'gateway' },
      },
      materializationBaseDir: '/unused',
      sessionId: 'session-a',
    });

    expect(result).toMatchObject({
      providerEnvironmentOverlay: [{ name: 'PROVIDER_KEY', value: 'secret', source: 'provider' }],
      launchMaterialization: {
        v: 1,
        kind: 'engineConfig',
        engineConfig: { model_provider: 'gateway' },
      },
    });
    expect(result.cleanup).toBeNull();
  });

  it('writes config files below a host-owned private root and cleans exactly that root', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-compose-'));
    const result = await composeProviderBindingMaterialization({
      materialization: {
        v: 1,
        kind: 'configFile',
        env: [{ name: 'PROVIDER_KEY', value: null, source: 'provider' }],
        files: [{ relativePath: 'config/provider.json', utf8: '{"key":"env:PROVIDER_KEY"}' }],
      },
      materializationBaseDir: base,
      sessionId: 'session-a',
    });
    if (result.launchMaterialization.kind !== 'configFile') throw new Error('Expected file materialization');

    expect(await readFile(join(result.launchMaterialization.rootPath, 'config/provider.json'), 'utf8'))
      .toBe('{"key":"env:PROVIDER_KEY"}');
    if (process.platform !== 'win32') {
      expect((await stat(result.launchMaterialization.rootPath)).mode & 0o777).toBe(0o700);
      expect((await stat(join(result.launchMaterialization.rootPath, 'config/provider.json'))).mode & 0o777).toBe(0o600);
    }

    await result.cleanup?.();
    await result.cleanup?.();
    await expect(stat(result.launchMaterialization.rootPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('transfers config-file cleanup to the retained Session owner without generation cleanup deleting it', async () => {
    const base = await mkdtemp(join(tmpdir(), 'happier-provider-compose-transfer-'));
    const result = await composeProviderBindingMaterialization({
      materialization: {
        v: 1,
        kind: 'configFile',
        env: [],
        files: [{ relativePath: 'config/provider.json', utf8: '{}' }],
      },
      materializationBaseDir: base,
      sessionId: 'session-retained',
    });
    if (result.launchMaterialization.kind !== 'configFile') throw new Error('Expected file materialization');

    const retainedCleanup = result.takeCleanupOwnership();
    result.cleanup?.();
    expect(await readFile(join(result.launchMaterialization.rootPath, 'config/provider.json'), 'utf8'))
      .toBe('{}');

    retainedCleanup?.();
    retainedCleanup?.();
    await expect(stat(result.launchMaterialization.rootPath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a retained cleanup descriptor outside the canonical materialization root', () => {
    expect(createProviderBindingLaunchMaterializationCleanup({
      materializationBaseDir: '/private/providers/materialized',
      materialization: {
        v: 1,
        kind: 'configFile',
        rootPath: '/private/providers/materialized-sibling/provider-binding-escape',
        relativePaths: ['provider.json'],
      },
    })).toBeNull();
  });

  it('refuses to stage native home configuration when isolation custody is unavailable', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-provider-withheld-home-'));
    const materializationBaseDir = join(root, 'materialized');
    try {
      await mkdir(join(root, 'native'));
      await expect(composeProviderBindingMaterialization({
        materialization: { v: 1, kind: 'configFile', nativeHome: true, env: [],
          files: [{ relativePath: '.fx/settings.json', utf8: '{}' }] },
        materializationBaseDir,
        nativeHome: { descriptor: { providerId: 'fx', ...FX_STATE_SHARING },
          sourceEnvironment: { HOME: join(root, 'native') }, homeDir: root },
        isolatedNativeHomeSourceRoot: null,
      })).rejects.toMatchObject({ code: 'provider_switch_unsupported' });
      await expect(stat(materializationBaseDir)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});


it.each(['launch metadata', 'file write', 'logging failure'] as const)('retains the primary %s failure when private-root cleanup also fails', async phase => {
  const base = await mkdtemp(join(tmpdir(), 'happier-provider-double-fault-'));
  const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const cleanupError = Object.assign(new Error('private cleanup fixture'), { code: 'EBUSY' });
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {
    if (phase === 'logging failure') throw new Error('private log sink failure');
  });
  vi.mocked(rmSync).mockImplementation((path, options) => {
    if (options?.recursive) throw cleanupError;
    return actualFs.rmSync(path, options);
  });
  try {
    const failure = await composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', env: [], files: phase !== 'launch metadata'
        ? [{ relativePath: 'conflict', utf8: '{}' }, { relativePath: 'conflict/nested.json', utf8: '{}' }]
        : [{ relativePath: 'config.json', utf8: '{}' }] },
      // The filesystem accepts a control character; the real launch schema rejects it.
      materializationBaseDir: phase === 'launch metadata' ? `${base}/unsafe\nmaterialized` : join(base, 'materialized'),
    }).then(() => undefined, (error: unknown) => error);
    if (phase !== 'launch metadata') expect(failure).toMatchObject({ code: 'EEXIST' });
    else expect(failure).toMatchObject({ issues: expect.arrayContaining([expect.objectContaining({ path: ['rootPath'] })]) });
    expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
      operation: 'launch', failureCause: expect.objectContaining({ errorClass: 'Error', errorCode: 'EBUSY' }),
    }));
    expect(JSON.stringify(diagnostic.mock.calls)).not.toContain('private cleanup fixture');
  } finally {
    vi.mocked(rmSync).mockImplementation(actualFs.rmSync);
    diagnostic.mockRestore();
    await rm(base, { recursive: true, force: true });
  }
});


it('retains the primary file write failure when descriptor close also fails', async () => {
  const base = await mkdtemp(join(tmpdir(), 'happier-provider-write-close-'));
  const actualFs = await vi.importActual<typeof import('node:fs')>('node:fs');
  const writeError = Object.assign(new Error('private file write fixture'), { code: 'ENOSPC' });
  const closeError = Object.assign(new Error('private descriptor close fixture'), { code: 'EBUSY' });
  const diagnostic = vi.spyOn(logger, 'warnLocalFile').mockImplementation(() => {});
  vi.mocked(writeFileSync).mockImplementation(() => { throw writeError; });
  vi.mocked(closeSync).mockImplementation(fd => { actualFs.closeSync(fd); throw closeError; });
  try {
    const failure = await composeProviderBindingMaterialization({
      materialization: { v: 1, kind: 'configFile', env: [], files: [{ relativePath: 'config.json', utf8: '{}' }] },
      materializationBaseDir: base,
    }).then(() => undefined, (error: unknown) => error);
    expect(failure).toBe(writeError);
    expect(projectActionFailureCauseV1(failure)).toMatchObject({ errorClass: 'Error', errorCode: 'ENOSPC' });
    expect(diagnostic).toHaveBeenCalledWith('[PROVIDER] Unexpected failure', expect.objectContaining({
      failureCause: expect.objectContaining({ errorClass: 'Error', errorCode: 'EBUSY' }),
    }));
  } finally {
    vi.mocked(writeFileSync).mockImplementation(actualFs.writeFileSync);
    vi.mocked(closeSync).mockImplementation(actualFs.closeSync);
    diagnostic.mockRestore();
    await rm(base, { recursive: true, force: true });
  }
});
