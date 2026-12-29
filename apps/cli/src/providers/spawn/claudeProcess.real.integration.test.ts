import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { spawn } from 'node:child_process';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { ProviderCredentialTransportV1Schema } from '@happier-dev/protocol/providers/credentials/v1';
import { AgentProviderBindingMaterializationV1Schema, type AgentProviderBindingMaterializationV1 } from '@happier-dev/protocol/providers/materialization/v1';
import { createProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { AGENT_STATE_SHARING_DESCRIPTOR, CLAUDE_PROVIDER_BINDING_ADAPTER_V1 } from '@happier-dev/plugins-claude/agent';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import { projectNativeProviderReplacementEnvironment } from '@/agent/runtime/registry/engineRegistry/nativeProviderReplacementEnvironment';
import { HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY } from '@/daemon/connectedServices/connectedServiceChildEnvironment';
import {
  buildSessionRunnerRespawnDescriptorV1FromSpawnOptions,
  buildSpawnSessionOptionsFromRespawnDescriptorV1,
  buildTrackedSessionRespawnEnvironmentVariables,
  replaceSessionRunnerRespawnModelBinding,
  SessionRunnerRespawnDescriptorV1Schema,
  writeSessionRunnerRespawnDescriptorForPersistence,
} from '@/daemon/processSupervision/sessionRunnerRespawnDescriptor';
import { buildInactiveSessionResumeSpawnOptions } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import type { SpawnSessionOptions } from '@/session/shared/spawnSessionContract';
import { buildSpawnChildProcessEnv } from '@/daemon/spawn/buildSpawnChildProcessEnv';
import { omitNativeSignInStandIns, resolveOrdinaryNativeHome } from '@/agent/runtime/resolveAgentNativeHomeLaunchEnvironment';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { resolveSpawnChildEnvironment } from '@/daemon/spawn/resolveSpawnChildEnvironment';

import { createProviderSpawnAuthorizationAttempt } from './authorize';
import { createProviderRedactionLease } from './redaction';
import type { ProviderSpawnAuthorization } from './resolve';

const connectionId = ProviderConnectionIdSchema.parse('pc_real_claude_fixture');
const bearerTransport = ProviderCredentialTransportV1Schema.parse({
  id: 'anthropic-bearer',
  protocols: ['anthropic'],
  uses: ['runtime'],
  destination: { kind: 'httpHeader', name: 'authorization', format: 'bearer' },
});

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function authorization(): Extract<
  ProviderSpawnAuthorization,
  { deployment: { kind: 'external' } }
> {
  return {
    deployment: { kind: 'external' },
    ticket: {
      connectionId,
      connectionRevision: 1,
      machineId: 'machine-real-fixture',
      connectionSecurityFingerprint: 'connection-security:v1:fixture',
      bindingSecurityFingerprint: 'binding-security:v1:fixture',
      grantFingerprint: 'account-grant:v1:fixture',
      selectedSecretBindingId: 'secret-real-fixture',
      selectedSecretRecordFingerprint: 'saved-secret-record:v1:fixture',
    },
    bindingSecurityFingerprint: 'binding-security:v1:fixture',
    observationAuthorizationFingerprint: 'observation-authorization:v1:fixture',
    binding: {
      v: 1,
      agentTargetKey: 'agent:happier.agent.claude/claude',
      selection: {
        connectionId,
        model: { id: 'fixture-sonnet', name: 'Fixture Sonnet' },
      },
      contributionKey: 'plugin:happier.provider.fixture:anthropic-gateway',
      endpoint: {
        endpointTemplateId: 'anthropic-messages',
        normalizedUrl: 'https://gateway.example.test/anthropic',
        protocol: 'anthropic',
        publicHeaders: { 'x-happier-fixture': 'public-fixture-header' },
      },
      runtimeCredentialTransport: bearerTransport,
      compatibilityFingerprint: 'compatibility:v1:fixture',
    },
    prepared: CLAUDE_PROVIDER_BINDING_ADAPTER_V1.prepare(),
    support: {
      acceptsProtocols: ['anthropic'],
      required: { streaming: true, toolRoundTrips: true },
      credentialSupport: {
        supportsNoAuth: true,
        apiKeyTransports: [{
          protocol: 'anthropic',
          destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] },
        }],
      },
      authIsolation: {
        suppressConnectedServiceIds: ['claude-subscription', 'anthropic'],
        ownedEnvKeys: [
          'ANTHROPIC_BASE_URL', 'ANTHROPIC_CUSTOM_HEADERS', 'ANTHROPIC_API_KEY',
          'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
          'CLAUDE_CODE_OAUTH_REFRESH_TOKEN', 'CLAUDE_CODE_OAUTH_SCOPES', 'CLAUDE_CODE_SETUP_TOKEN',
        ],
      },
      materialization: 'spawnEnv',
      applyPolicy: 'live',
      supportsFreeformModelIds: true,
    },
    adapterVersion: CLAUDE_PROVIDER_BINDING_ADAPTER_V1.adapterVersion,
    credentialReference: {
      kind: 'apiKey',
      secretId: 'secret-real-fixture',
      secretRecordFingerprint: 'saved-secret-record:v1:fixture',
    },
    sessionBindingMetadata: {
      v: 1,
      connectionId,
      contributionKey: 'plugin:happier.provider.fixture:anthropic-gateway',
      connectionRevision: 1,
      model: { id: 'fixture-sonnet', name: 'Fixture Sonnet' },
      protocol: 'anthropic',
      materialization: 'spawnEnv',
      compatibilityFingerprint: 'compatibility:v1:fixture',
      bindingSecurityFingerprint: 'binding-security:v1:fixture',
      displaySnapshot: {
        providerName: 'Fixture Anthropic gateway',
        connectionName: 'Fixture Anthropic gateway',
        connectionRole: 'named',
        connectionDisplayNameMode: 'custom',
      },
    },
  };
}

async function runFakeClaude(input: Readonly<{
  env: NodeJS.ProcessEnv;
  logPath: string;
}>): Promise<Readonly<{ stdout: string; stderr: string }>> {
  const fixturePath = resolve(
    import.meta.dirname,
    '../../../../../packages/tests/src/fixtures/fake-claude-code-cli.js',
  );
  return await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [
      fixturePath,
      '--output-format', 'stream-json',
      '--input-format', 'stream-json',
    ], {
      cwd: import.meta.dirname,
      env: {
        ...input.env,
        HAPPIER_E2E_FAKE_CLAUDE_LOG: input.logPath,
        HAPPIER_E2E_FAKE_CLAUDE_CAPTURE_ENV_KEYS: [
          'ANTHROPIC_BASE_URL',
          'ANTHROPIC_CUSTOM_HEADERS',
          'ANTHROPIC_API_KEY',
          'ANTHROPIC_AUTH_TOKEN',
          'CLAUDE_CODE_OAUTH_TOKEN',
        ].join(','),
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code, signal) => {
      if (code !== 0) {
        reject(new Error(`fake Claude exited code=${String(code)} signal=${String(signal)} stderr=${stderr}`));
        return;
      }
      resolvePromise({ stdout, stderr });
    });
    child.stdin.end();
  });
}

function readInvocation(raw: string): Record<string, unknown> {
  const entries = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
  const invocation = entries.find((entry) => entry.type === 'invocation');
  if (!invocation) throw new Error('Missing fake Claude invocation');
  return invocation;
}

describe('real Claude fixture provider spawn environment isolation', () => {
  const roots: string[] = [];
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({ runtimeOptions: { pluginIds: ['happier.agent.claude'] } });
  });
  afterAll(() => runtime?.dispose());

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  });

  it.each([
    { name: 'custom with native sign-in', contributionKey: null, nativeSignIn: true, auth: 'native' },
    { name: 'guest custom with the computer owner signed in', contributionKey: null, nativeSignIn: true, auth: 'stand-in', privateHome: 'guest' },
    { name: 'restart after switching live from a connected account', contributionKey: null, nativeSignIn: true, auth: 'stand-in', privateHome: 'connected-account' },
    { name: 'Resume after switching live from a connected account', contributionKey: null, nativeSignIn: true, auth: 'stand-in', privateHome: 'connected-account', resume: true },
    { name: 'live custom switch from the ordinary home', contributionKey: null, nativeSignIn: true, auth: 'native', live: true },
    { name: 'custom in a Preset home', contributionKey: null, nativeSignIn: true, auth: 'stand-in', privateHome: 'preset' },
    { name: 'custom without native sign-in', contributionKey: null, nativeSignIn: false, auth: 'native' },
    { name: 'built-in Ollama with native sign-in', contributionKey: 'happier.provider.ollama/ollama', nativeSignIn: true, auth: 'stand-in' },
    { name: 'built-in LM Studio with native sign-in', contributionKey: 'happier.provider.lmstudio/lmstudio', nativeSignIn: true, auth: 'stand-in' },
    { name: 'custom with a selected key and native sign-in', contributionKey: null, nativeSignIn: true, auth: 'selected' },
  ] as const)('scopes launch credentials to the child for $name', async (scenario) => {
    const { contributionKey, nativeSignIn, auth } = scenario;
    const privateHome = 'privateHome' in scenario ? scenario.privateHome : undefined;
    const root = await mkdtemp(resolve(tmpdir(), 'happier-real-claude-provider-'));
    roots.push(root);
    const providerLog = resolve(root, 'provider.jsonl');
    const nativeLog = resolve(root, 'native.jsonl');
    const secret = 'odd key :: line-one line-two ?&=% ☃';
    if (nativeSignIn) {
      await writeFile(resolve(root, '.credentials.json'), JSON.stringify({
        claudeAiOauth: { accessToken: 'fixture-native-sign-in' },
      }));
    }
    const privateRoot = privateHome ? await mkdtemp(resolve(tmpdir(), 'happier-private-claude-provider-')) : undefined;
    if (privateRoot) roots.push(privateRoot);
    const previousAccountFile = JSON.stringify({ claudeAiOauth: { accessToken: 'fictional-connected-account' } });
    if (privateHome === 'connected-account' && privateRoot) {
      await writeFile(resolve(privateRoot, '.credentials.json'), previousAccountFile);
    }
    const daemonEnv = {
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: root,
      ANTHROPIC_BASE_URL: 'https://api.anthropic.com',
      ANTHROPIC_CUSTOM_HEADERS: 'x-native-fixture: inherited',
      ANTHROPIC_API_KEY: 'ambient-native-api-key',
      CLAUDE_CODE_OAUTH_TOKEN: 'ambient-native-oauth-token',
    };
    const daemonEnvBefore = { ...daemonEnv };
    let redactionClosed = 0;

    const base = authorization();
    const keyed = auth === 'selected';
    const createAttempt = () => createProviderSpawnAuthorizationAttempt({
      initial: {
        ...base,
        binding: {
          ...base.binding,
          contributionKey,
          endpoint: { ...base.binding.endpoint, publicHeaders: keyed ? base.binding.endpoint.publicHeaders : {} },
          runtimeCredentialTransport: keyed ? bearerTransport : null,
        },
        ticket: keyed ? base.ticket : { ...base.ticket, selectedSecretBindingId: null, selectedSecretRecordFingerprint: null },
        credentialReference: keyed ? base.credentialReference : { kind: 'none' },
        sessionBindingMetadata: { ...base.sessionBindingMetadata, contributionKey },
      },
      resolveCredential: () => ({
        ok: true,
        credential: keyed ? { kind: 'apiKey', value: secret } : { kind: 'none' },
      }),
      materialize: async ({ authorization: current, credential }): Promise<AgentProviderBindingMaterializationV1> =>
        AgentProviderBindingMaterializationV1Schema.parse(
          await CLAUDE_PROVIDER_BINDING_ADAPTER_V1.materialize({
            v: 1,
            binding: current.binding,
            prepared: current.prepared,
            credential,
          }),
        ),
      materializationBaseDir: resolve(root, 'materialized'),
      sessionId: 'session-real-fixture',
      createRedactionLease: ({ values }) => createProviderRedactionLease({
        values,
        onClose: () => { redactionClosed += 1; },
      }),
    });

    const attempt = createAttempt();
    const compose = (options: SpawnSessionOptions, currentAttempt: typeof attempt | null, materializedRoot?: string) =>
      resolveSpawnChildEnvironment({
        options,
        resolvedAgentId: 'claude',
        pluginRuntimeRegistry: runtime.registry,
        profileEnvironmentVariables: options.environmentVariables ?? {},
        daemonSpawnHooks: null,
        admittedAgentCliLaunch: { ok: true },
        processEnv: daemonEnv,
        logDebug: () => {},
        logInfo: () => {},
        logWarn: () => {},
        ...(privateHome === 'guest' ? { allowNativeAccountCredentials: false } : {}),
        connectedServiceAuth: materializedRoot ? {
          env: { CLAUDE_CONFIG_DIR: materializedRoot, [HAPPIER_CONNECTED_SERVICE_TARGET_MATERIALIZED_ROOT_ENV_KEY]: materializedRoot },
          targetMaterializedRoot: materializedRoot, cleanupOnFailure: null, cleanupOnExit: null,
        } : null,
        ...(currentAttempt ? { materializeProviderBindingAfterHooks: async (isolatedNativeHomeSourceRoot) => {
          const result = await currentAttempt.materializeAfterHooks(undefined, isolatedNativeHomeSourceRoot);
          if (!result.ok) {
            return { ok: false as const, errorCode: 'SPAWN_VALIDATION_FAILED' as const, errorMessage: result.error.code };
          }
          return {
            ok: true as const,
            providerEnvironmentOverlay: result.materialization.providerEnvironmentOverlay,
            providerBindingLaunchHandoff: {
              v: 1 as const,
              materialization: result.materialization.launchMaterialization,
              sessionBindingMetadata: currentAttempt.authorization.sessionBindingMetadata,
            },
          };
        } } : {}),
      });
    let launchAttempt = attempt;
    let options: SpawnSessionOptions = { directory: root,
      ...(privateHome === 'preset' && privateRoot ? { environmentVariables: { CLAUDE_CONFIG_DIR: privateRoot } } : {}) };
    let liveLaunch: { values: Readonly<Record<string, string>>; unset: readonly string[] } | undefined;
    const replacesLive = privateHome === 'connected-account' || 'live' in scenario;
    let liveEnvironment: ReturnType<typeof projectNativeProviderReplacementEnvironment> | undefined;
    if (replacesLive) {
      const initial = await compose(options, null, privateRoot);
      if (!initial.ok) throw new Error(initial.errorMessage);
      const replacement = await attempt.materializeAfterHooks();
      if (!replacement.ok) throw new Error(replacement.error.code);
      liveEnvironment = projectNativeProviderReplacementEnvironment(
        { environmentVariables: initial.extraEnvForChild },
        undefined,
        {} as ResolvedAgentContribution, // No previous Provider binding needs an Agent projection.
        replacement.materialization.providerEnvironmentOverlay,
      );
      const material = replacement.materialization.launchMaterialization;
      expect(material).toHaveProperty('nativeSignInStandInEnvKeys', ['ANTHROPIC_AUTH_TOKEN']);
      liveLaunch = omitNativeSignInStandIns({ values: liveEnvironment.environmentVariables ?? {},
        unset: liveEnvironment.unsetEnvironmentVariables ?? [] }, {
        nativeHome: AGENT_STATE_SHARING_DESCRIPTOR.nativeHome,
        ordinaryNativeHome: resolveOrdinaryNativeHome(AGENT_STATE_SHARING_DESCRIPTOR.nativeHome, daemonEnv),
        standInEnvKeys: material.kind === 'spawnEnv' ? material.nativeSignInStandInEnvKeys : undefined,
        baseEnvironment: daemonEnv,
      });
      if (privateRoot) expect(liveLaunch.values).toMatchObject({
        CLAUDE_CONFIG_DIR: privateRoot,
        ANTHROPIC_AUTH_TOKEN: 'no-key-required',
      });
      if (privateHome === 'connected-account') {
        const liveLog = resolve(root, 'live-provider.jsonl');
        await runFakeClaude({ env: buildSpawnChildProcessEnv({
          processEnv: daemonEnv, extraEnv: liveLaunch.values, unsetEnvKeys: liveLaunch.unset,
        }), logPath: liveLog });
        expect(readInvocation(await readFile(liveLog, 'utf8'))).toMatchObject({
          claudeConfigDir: privateRoot,
          environmentAttestation: {
            ANTHROPIC_BASE_URL: { present: true, sha256: sha256('https://gateway.example.test/anthropic') },
            ANTHROPIC_AUTH_TOKEN: { present: true, sha256: sha256('no-key-required') },
          },
        });
        const incumbentOptions = {
          directory: root, existingSessionId: 'session-real-fixture', resume: 'fixture-native-session',
          backendTarget: { kind: 'backend', backendId: 'claude', sourceKind: 'built_in' } as const,
          environmentVariables: buildTrackedSessionRespawnEnvironmentVariables({
            expandedEnvironmentVariables: {}, extraEnvForChild: initial.extraEnvForChild,
          }),
        };
        const incumbent = buildSessionRunnerRespawnDescriptorV1FromSpawnOptions(incumbentOptions);
        if (!incumbent) throw new Error('Missing incumbent respawn marker');
        const switched = replaceSessionRunnerRespawnModelBinding(incumbent, {
          ...incumbentOptions,
          modelSelection: { v: 1, updatedAt: 2, ref: {
            agentTargetKey: 'agent:happier.agent.claude/claude', providerConnectionId: connectionId, modelId: 'fixture-sonnet',
          } },
          providerBindingMetadataV1: replacement.sessionBindingMetadata,
        });
        if (!switched) throw new Error('Missing switched respawn marker');
        options = buildSpawnSessionOptionsFromRespawnDescriptorV1(SessionRunnerRespawnDescriptorV1Schema.parse(
          JSON.parse(JSON.stringify(writeSessionRunnerRespawnDescriptorForPersistence(switched))),
        ));
        if ('resume' in scenario) {
          const resumed = buildInactiveSessionResumeSpawnOptions({
            sessionId: 'session-real-fixture', rawSession: {}, incomingOptions: options,
            metadata: { flavor: 'claude', path: root, machineId: 'machine-real-fixture', claudeSessionId: 'fixture-native-session' },
          });
          if (!resumed) throw new Error('Missing Resume options');
          options = resumed;
        }
        expect(options.environmentVariables?.CLAUDE_CONFIG_DIR).toBe(privateRoot);
        expect(await readFile(resolve(privateRoot!, '.credentials.json'), 'utf8')).toBe(previousAccountFile);
        attempt.takeCleanupOnExit()?.();
        launchAttempt = createAttempt();
        liveEnvironment = undefined;
        liveLaunch = undefined;
      }
    }
    const composed = liveEnvironment ? null : await compose(options, launchAttempt, privateHome === 'guest' ? privateRoot : undefined);
    if (composed && !composed.ok) throw new Error(composed.errorMessage);
    const providerEnv = buildSpawnChildProcessEnv({
      processEnv: daemonEnv,
      extraEnv: liveLaunch?.values ?? composed?.extraEnvForChild ?? {},
      unsetEnvKeys: liveLaunch?.unset ?? composed?.unsetEnvKeys,
    });
    expect(await launchAttempt.revalidateBeforeCommit()).toEqual({ ok: true });
    const cleanupOnExit = launchAttempt.takeCleanupOnExit();

    const providerRun = await runFakeClaude({ env: providerEnv, logPath: providerLog });
    cleanupOnExit?.();
    cleanupOnExit?.();

    const providerRaw = await readFile(providerLog, 'utf8');
    const providerInvocation = readInvocation(providerRaw);
    const providerAttestation = providerInvocation.environmentAttestation as Record<string, { present: boolean; sha256?: string }>;
    expect(providerAttestation.ANTHROPIC_BASE_URL).toEqual({
      present: true,
      sha256: sha256('https://gateway.example.test/anthropic'),
      byteLength: Buffer.byteLength('https://gateway.example.test/anthropic', 'utf8'),
    });
    expect(providerAttestation.ANTHROPIC_CUSTOM_HEADERS).toMatchObject(keyed
      ? { present: true, sha256: sha256('x-happier-fixture: public-fixture-header') }
      : { present: false });
    expect(providerInvocation.claudeConfigDir).toBe(privateRoot ?? root);
    const expectedToken = auth === 'native' ? null : keyed ? secret : 'no-key-required';
    expect(providerAttestation.ANTHROPIC_AUTH_TOKEN).toMatchObject(expectedToken === null
      ? { present: false }
      : { present: true, sha256: sha256(expectedToken) });
    expect(providerAttestation.ANTHROPIC_API_KEY).toEqual({ present: false });
    expect(providerAttestation.CLAUDE_CODE_OAUTH_TOKEN).toEqual({ present: false });
    expect(`${providerRaw}\n${providerRun.stdout}\n${providerRun.stderr}`).not.toContain(secret);
    expect(redactionClosed).toBe(privateHome === 'connected-account' ? 2 : 1);

    expect(daemonEnv).toEqual(daemonEnvBefore);

    const nativeEnv = buildSpawnChildProcessEnv({
      processEnv: daemonEnv,
      extraEnv: {},
    });
    await runFakeClaude({ env: nativeEnv, logPath: nativeLog });
    const nativeRaw = await readFile(nativeLog, 'utf8');
    const nativeAttestation = readInvocation(nativeRaw)
      .environmentAttestation as Record<string, { present: boolean }>;
    expect(nativeAttestation.ANTHROPIC_BASE_URL).toMatchObject({
      present: true,
      sha256: sha256('https://api.anthropic.com'),
    });
    expect(nativeAttestation.ANTHROPIC_CUSTOM_HEADERS).toMatchObject({
      present: true,
      sha256: sha256('x-native-fixture: inherited'),
    });
    expect(nativeAttestation.ANTHROPIC_API_KEY).toMatchObject({
      present: true,
      sha256: sha256('ambient-native-api-key'),
    });
    expect(nativeAttestation.ANTHROPIC_AUTH_TOKEN).toEqual({ present: false });
    expect(nativeAttestation.CLAUDE_CODE_OAUTH_TOKEN).toMatchObject({
      present: true,
      sha256: sha256('ambient-native-oauth-token'),
    });
    expect(nativeRaw).not.toContain(secret);
    expect(daemonEnv).toEqual(daemonEnvBefore);
  });

  it('does not create a child or materialization when provider authorization is refused', async () => {
    const root = await mkdtemp(resolve(tmpdir(), 'happier-real-claude-refusal-'));
    roots.push(root);
    const logPath = resolve(root, 'refused.jsonl');
    let materializeCalls = 0;
    const refusal = createProviderErrorV1('provider_authorization_changed', {
      connectionId,
      machineId: 'machine-real-fixture',
    });
    const attempt = createProviderSpawnAuthorizationAttempt({
      initial: authorization(),
      resolveCredential: () => ({ ok: false as const, error: refusal }),
      materialize: async (): Promise<AgentProviderBindingMaterializationV1> => {
        materializeCalls += 1;
        return { v: 1, kind: 'spawnEnv', env: [] };
      },
      materializationBaseDir: resolve(root, 'materialized'),
      sessionId: 'session-refused-fixture',
    });

    await expect(attempt.materializeAfterHooks()).resolves.toEqual({ ok: false, error: refusal });
    expect(materializeCalls).toBe(0);
    await expect(stat(logPath)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(stat(resolve(root, 'materialized'))).rejects.toMatchObject({ code: 'ENOENT' });
    attempt.cleanupOnFailure();
  });
});
