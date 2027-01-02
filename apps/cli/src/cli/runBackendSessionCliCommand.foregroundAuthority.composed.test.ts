import { resolveMergedContributionRegistry } from '@/plugins/projection/registry/merged';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { setStdioTtyForTest } from '@/testkit/process/stdio';
import { artifactListResponse } from '@/testkit/http/artifactHome';
import { absentAccountPluginAvailabilityHttpResponse } from '@/testkit/http/accountPluginAvailability';
import { handleConfiguredAcpCatalogCliCommand } from '@/agent/acp/catalog/configured/handleCatalogCliCommand';
import { dispatchCli } from './dispatch';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import fs from 'fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, FeaturesResponseSchema } from '@happier-dev/protocol';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { BUILT_IN_REGISTRY_SOURCES_V1 } from '@happier-dev/protocol/registries';
import { mapAcpRegistryAgentToDefinitionV1 } from '@happier-dev/protocol/acp/catalog/registry/mapAcpRegistryAgentV1';
import { AcpCatalogRecordV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';

import { ApiClient } from '@/api/api';
import { configuration, reloadConfiguration } from '@/configuration';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { acquireAuthoritativePluginRuntimeRegistryLease } from '@/plugins/runtime/reload/runtimeLease';
import { createAccountEncryptionCurrentnessFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createAdmittedPluginRuntimeFixture, createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { readStoredCredentials, sameStoredCredentials, writeCredentialsTokenOnly, writeDaemonState } from '@/persistence';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { projectPath } from '@/projectPath';
import { resolveComparableCliVersion } from '@/daemon/resolveComparableCliVersion';
import { prepareForegroundAgentRuntimeBootstrapForLease } from '@/daemon/spawn/prepareAgentRuntimeSessionBridge';
import { HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY } from '@/agent/runtime/session/process/agentRuntimeRunnerProtocol';
import { HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY } from '@/daemon/agentRuntime/sessionBridgeAuthorization';
import { readRunnerAgentSessionBootstrap } from '@/agent/runtime/session/process/runnerAgentSessionBootstrap';
import { FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH, FOREGROUND_AGENT_RUNTIME_RELEASE_PATH, FOREGROUND_AGENT_RUNTIME_SESSION_OPTIONS_PATH,
  ForegroundAgentRuntimeSessionOptionsRequestV1Schema, ForegroundAgentRuntimeAdmissionRequestV1Schema, ForegroundAgentRuntimeAdmissionResponseV1Schema } from '@/daemon/agentRuntime/foregroundAdmissionContract';
import { runBackendSessionCliCommand } from './runBackendSessionCliCommand';
import { SessionSpawnLaunchErrorV1Schema } from '@happier-dev/protocol/spawnSession';
import { AGENT_CLI_MISSING_PREVIEW } from '@/packagedRuntime/managedTools/agentCliNotFoundError';
import { runAddedHostedSession } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { projectAgentCliSessionCommandCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { PI_PLUGIN } from '@happier-dev/plugins-pi/manifest';
import { OH_MY_PI_PLUGIN } from '@happier-dev/plugins-ohmypi/manifest';
import { resolveSessionFileStoreDirsSync } from '@happier-dev/plugin-sdk/sessions/file-stores';
import { PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from '../../../../packages/plugins/pi/src/agent/sessionFileStoreDescriptor';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { bindProcessLogger, Logger } from '@/ui/logger';
import { CliApiTokenChildContinuationError } from '@/auth/cliApiToken';
import { attemptNativeForkOpen } from '@/session/actions/lifecycle/fork/attemptNativeForkOpen';
import { buildHappySessionControlArgs } from '@/daemon/sessionSpawnArgs';
import { createForegroundAgentRuntimeAdmissionOwner } from '@/daemon/agentRuntime/foregroundAdmission';
import { installForegroundAgentCliFixture } from '@/daemon/agentRuntime/foregroundAdmission.testkit';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { prepareForegroundAgentRuntimeAdmission } from '@/daemon/agentRuntime/prepareForegroundAdmission';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { resolveConnectedServiceAuthForSpawn } from '@/daemon/connectedServices/resolveConnectedServiceAuthForSpawn';
import { projectCurrentAgentSessionView } from '@happier-dev/agents';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SessionSpawnNewInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { readSessionCreationTargetPreparationResultV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationTargetPreparationV1';
import type { RpcHandler } from '@/api/rpc/types';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerMachineTerminalRpcHandlers } from '@/api/machine/rpcHandlers.terminal';
import { registerSessionCreationDirectoryPreflightRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import { createTerminalPtySessionManager } from '@/terminal/pty/sessions';
import { readDaemonTerminalPtyConfig } from '@/terminal/pty/config';
import type { PtySpawnParams } from '@/terminal/pty/provider';
import { resolveDefaultDirectoryForMachine } from '../../../ui/sources/utils/sessions/machineDefaultDirectory';

afterEach(() => { vi.restoreAllMocks(); reloadConfiguration(); });

type ForegroundAuthorityCase = Readonly<{
  prior: string | undefined; definitionId: string | undefined; missingCli: boolean; profileRouting?: boolean;
  disabled?: boolean; explicitProfile?: boolean; fileStoreAgent?: 'pi' | 'ohmypi'; hostedScope?: string;
  providerConnectionId?: string;
  policyHandoff?: boolean | 'approval' | 'attach' | 'missing-cli' | 'fresh-directory' | 'member-terminal' | 'member-attach';
  admittedPermission?: boolean;
  presetModel?: boolean;
  legacyDeepSeek?: 'favorite' | 'explicit' | 'hidden';
  unavailablePluginHome?: Readonly<{
    agent: 'claude' | 'codex' | 'opencode';
    options: readonly string[];
    state?: 'old-version' | 'disabled' | 'organization-block' | 'redirected-policy' | 'new-sign-in' | 'ordinary-discovery' | 'native-auth';
  }>;
  /** The admitted Session belongs to somebody else than this computer's owner. */
  anotherPersons?: boolean;
  nativeForkPolicy?: 'directly' | 'sandbox';
  /** What the person typed after the Agent's name. */
  typed?: 'text' | 'unknown-option';
  configuredLiteral?: 'direct' | 'preset';
  releasedGoose?: boolean;
  rootPrompt?: readonly string[];
  modelSelection?: 'native' | 'provider';
  diagnosticDebug?: Readonly<{ host: string | undefined; session: string | undefined }>;
}>;

describe('foreground CLI runner authority scope', () => {
  const cases: ForegroundAuthorityCase[] = [
    // First: a terminal that only attaches has no plugin runtime of its own, and the cases below publish one in this process.
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'attach' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'member-attach' },
    { prior: undefined, definitionId: undefined, missingCli: false, nativeForkPolicy: 'directly' },
    { prior: undefined, definitionId: undefined, missingCli: false, nativeForkPolicy: 'sandbox' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: true },
    { prior: undefined, definitionId: undefined, missingCli: false, typed: 'text' },
    { prior: undefined, definitionId: undefined, missingCli: false, typed: 'unknown-option' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'approval' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'missing-cli' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'fresh-directory' },
    { prior: undefined, definitionId: undefined, missingCli: false, policyHandoff: 'member-terminal' },
    { prior: undefined, definitionId: undefined, missingCli: false, admittedPermission: true },
    { prior: undefined, definitionId: undefined, missingCli: false, unavailablePluginHome: { agent: 'claude', options: [] } },
    ...([
      { agent: 'claude', options: ['--permission-mode', 'default'] },
      { agent: 'claude', options: ['--auto'] },
      { agent: 'claude', options: ['--model', 'sonnet'] },
      { agent: 'claude', options: ['--yolo'] },
      { agent: 'claude', options: ['--auth', 'native'], state: 'native-auth' },
      { agent: 'claude', options: ['--auth=native'], state: 'native-auth' },
      { agent: 'opencode', options: ['--agent-mode', 'build'] },
      { agent: 'codex', options: ['--permission-mode=default'] },
      { agent: 'opencode', options: ['--permission-mode', 'default'] },
      { agent: 'claude', options: ['--permission-mode', 'default'], state: 'old-version' },
      { agent: 'claude', options: [], state: 'disabled' },
      { agent: 'claude', options: ['--permission-mode', 'default'], state: 'disabled' },
      { agent: 'claude', options: ['--permission-mode', 'default'], state: 'organization-block' },
      { agent: 'claude', options: ['--permission-mode', 'default'], state: 'redirected-policy' },
      { agent: 'claude', options: ['--permission-mode', 'default'], state: 'new-sign-in' },
      ...[
        ['--json'], ['--print', 'hello'], ['--prompt=hello'], ['--tmux'],
        ['--existing-session', 'existing'], ['--resume', 'existing'], ['auth'],
        ['--auth', 'default'], ['--auth=cs:fixture'], ['--auth=unknown'], ['--auth'], ['--connected-services', 'native'],
        ['--auth-json', '{}'], ['--auth', 'native', '--auth=native'],
        ['--profile', 'some-preset'], ['--project', 'some-project'], ['--account', 'another'],
        ['--server-url', 'TEST_HOME'], ['--unknown-native-option'], ['--permission-mode'], ['--permission-mode=unknown'], ['--', 'auth'],
      ].map(options => ({ agent: 'claude' as const, options, state: 'ordinary-discovery' as const })),
    ] satisfies NonNullable<ForegroundAuthorityCase['unavailablePluginHome']>[]).map(unavailablePluginHome => ({
      prior: undefined, definitionId: undefined, missingCli: false, unavailablePluginHome,
    })),
    ...(['favorite', 'explicit', 'hidden'] as const).map(legacyDeepSeek => ({
      prior: undefined, definitionId: undefined, missingCli: false, legacyDeepSeek,
    })),
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: true, presetModel: true },
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: false },
    { prior: '', definitionId: undefined, missingCli: false },
    { prior: 'previous-invocation', definitionId: undefined, missingCli: false },
    { prior: undefined, definitionId: 'definition-a', missingCli: false },
    { prior: undefined, definitionId: 'definition-b', missingCli: false },
    { prior: undefined, definitionId: undefined, missingCli: false, modelSelection: 'native' },
    { prior: undefined, definitionId: undefined, missingCli: false, modelSelection: 'provider', providerConnectionId: 'fixture-connection' },
    { prior: undefined, definitionId: undefined, missingCli: true },
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: true },
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: true, anotherPersons: true },
    { prior: undefined, definitionId: 'profile-choice', missingCli: false, profileRouting: true },
    { prior: undefined, definitionId: 'literal-preset', missingCli: false, typed: 'text', profileRouting: true, rootPrompt: ['--prompt', 'say hello'] },
    { prior: undefined, definitionId: 'literal-preset', missingCli: false, typed: 'text', profileRouting: true, rootPrompt: ['--started-by=terminal', '--prompt=say', '--', '--help', '--resume', 'literal'] },
    { prior: undefined, definitionId: undefined, missingCli: true, releasedGoose: true },
    { prior: undefined, definitionId: 'literal-direct', missingCli: false, typed: 'text', configuredLiteral: 'direct' },
    { prior: undefined, definitionId: 'literal-preset', missingCli: false, typed: 'text', profileRouting: true, configuredLiteral: 'preset' },
    { prior: undefined, definitionId: 'profile-disabled', missingCli: false, profileRouting: true, disabled: true },
    { prior: undefined, definitionId: 'profile-explicit', missingCli: false, profileRouting: true, explicitProfile: true },
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: true,
      diagnosticDebug: { host: undefined, session: '1' } },
    { prior: undefined, definitionId: undefined, missingCli: false, profileRouting: true,
      diagnosticDebug: { host: '1', session: undefined } },
    ...(['pi', 'ohmypi'] as const).flatMap(fileStoreAgent => ['first', 'second'].map(hostedScope => ({
      prior: undefined, definitionId: undefined, missingCli: false, fileStoreAgent, hostedScope,
    }))),
  ];
  it.each(cases.map(testCase => ({ ...testCase, scenario: testCase.unavailablePluginHome ? `plugin Home unavailable ${testCase.unavailablePluginHome.agent} ${testCase.unavailablePluginHome.options.join(' ')} (${testCase.unavailablePluginHome.state ?? 'new Session'})` : testCase.releasedGoose ? 'released Goose command' : testCase.presetModel ? 'Preset supplies model'
    : testCase.modelSelection ? 'CLI supplies model' : JSON.stringify(testCase) })))('exposes foreground admission through the CLI sink ($scenario)', async ({ prior, definitionId, missingCli, profileRouting, disabled, explicitProfile, fileStoreAgent, hostedScope, providerConnectionId, modelSelection, diagnosticDebug, policyHandoff, nativeForkPolicy, admittedPermission, anotherPersons, presetModel, typed, configuredLiteral, releasedGoose, legacyDeepSeek, rootPrompt, unavailablePluginHome }) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-foreground-cli-authority-'));
    const fileStorePlugin = fileStoreAgent === 'pi' ? PI_PLUGIN : OH_MY_PI_PLUGIN;
    const fileStoreTestkit = fileStoreAgent ? await createPluginTestkit({
      manifest: fileStorePlugin.manifest, module: fileStorePlugin,
    }) : null;
    const implicitLocalTui = profileRouting && definitionId === undefined && !diagnosticDebug;
    // An unnamed profile launch is a person at a terminal; the root refuses it from a pipe.
    const restoreTty = (profileRouting && !explicitProfile && !rootPrompt) || legacyDeepSeek || releasedGoose || unavailablePluginHome ? setStdioTtyForTest({ stdin: true, stdout: true }) : () => {};
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL',
      'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SESSION_AUTOSTART_DAEMON',
      HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY, HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY,
      'DEBUG', 'HAPPIER_LOG_LEVEL', 'TERMINAL_ONLY_EXPORT', 'DEEPSEEK_AUTH_TOKEN']);
    const previous = { [HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]: prior && `${prior}.bootstrap`,
      [HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]: prior && `${prior}.authority` };
    env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: 'foreground-fixture', TERMINAL_ONLY_EXPORT: 'terminal-exported-value',
      HAPPIER_SESSION_AUTOSTART_DAEMON: implicitLocalTui ? undefined : '0', ...previous,
      ...(diagnosticDebug ? { DEBUG: diagnosticDebug.host, HAPPIER_LOG_LEVEL: 'debug' } : {}) });
    if (legacyDeepSeek) env.patch({ DEEPSEEK_AUTH_TOKEN: 'shell-only-fixture-token' });
    const diagnosticLogPath = join(home, 'command-diagnostics.log');
    const diagnosticLogger = diagnosticDebug ? new Logger({ logFilePath: diagnosticLogPath,
      pruneCurrentProcessLogs: false, allowDangerousRemoteLogging: false }) : null;
    const restoreLogger = diagnosticLogger ? bindProcessLogger(diagnosticLogger) : null;
    const attachHandoff = policyHandoff === 'attach' || policyHandoff === 'member-attach';
    let agentId: string = unavailablePluginHome?.agent ?? (legacyDeepSeek ? 'claude' : attachHandoff ? 'codex' : 'acme.foreground/fixture');
    const gooseDefinition = (() => {
      if (!releasedGoose) return undefined;
      const source = BUILT_IN_REGISTRY_SOURCES_V1.find(entry => entry.format === 'acp-registry')!;
      const version = '1.63.0';
      const mapped = mapAcpRegistryAgentToDefinitionV1({
        agent: { id: 'goose', name: 'Goose', version, description: 'Goose Agent',
          distributions: { binary: { 'linux-x64': { archiveUrl: 'https://example.test/goose.tar.gz',
            command: 'goose', args: ['acp'], env: {} } } } },
        provenance: { sourceId: source.id, sourceUrl: source.url, format: 'acp-registry', itemId: 'goose',
          ref: { kind: 'version', version }, importedAt: 1 },
        nowMs: 1,
      });
      if (!mapped.ok) throw new Error('Goose fixture could not be mapped');
      return mapped.definition;
    })();
    const configuredDefinitionId = gooseDefinition?.id ?? definitionId;
    const agentTarget = configuredDefinitionId === undefined ? undefined : {
      kind: 'agent' as const, identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: configuredDefinitionId,
    };
    const configuredCatalog = agentTarget ? AcpCatalogRecordV1Schema.parse({ v: 1, definitions: [gooseDefinition ?? {
      id: agentTarget.definitionId, name: agentTarget.definitionId, title: agentTarget.definitionId,
      launch: { kind: 'command', command: 'unreachable-before-home-refusal', args: [] }, env: {}, capabilities: {}, createdAt: 1, updatedAt: 1,
    }] }) : undefined;
    let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    const authorizations: NonNullable<Awaited<ReturnType<typeof prepareForegroundAgentRuntimeBootstrapForLease>>>[] = [];
    let releaseObserved = false;
    let admittedProfileId: unknown = null;
    let admittedModelSelection: unknown = null;
    let foregroundBirthRequested = false;
    let optionsEnvironment: Readonly<Record<string, string | undefined>> | null = null;
    let fileStoreEnvironment: unknown;
    const directory = join(home, hostedScope ?? 'workspace');
    const requests: string[] = [];
    const boundaryErrors: unknown[] = [];
    let policySpawnInput: unknown;
    let policySpawnTarget: unknown;
    const sentMessages: unknown[] = [];
    const freshDirectory = policyHandoff === 'fresh-directory';
    const memberTerminal = policyHandoff === 'member-terminal' || policyHandoff === 'member-attach';
    const nativeHome = join(home, 'agent-home');
    const nativeRpc = new RpcHandlerManager({ scopePrefix: 'policy-machine', encryptionMode: 'plain', logger() {} });
    if (freshDirectory) registerSessionCreationDirectoryPreflightRpc({ rpcHandlerManager: nativeRpc });
    const preflight = async (path: string) => readSessionCreationTargetPreparationResultV1(
      await runAddedHostedSession({ environment: { ...process.env, HOME: nativeHome, USERPROFILE: nativeHome },
        workingDirectory: nativeHome, end() {} }, () => nativeRpc.invokeLocal(
        RPC_METHODS.DAEMON_SESSION_CREATION_DIRECTORY_PREFLIGHT, { directory: { kind: 'path', path } })),
    );
    // This is the daemon/Home HTTP boundary. CLI parsing, credentials, engine
    // resolution, physical Agent admission and Session construction stay real.
    const profile = { v: SESSION_PRESET_BODY_VERSION, id: 'profile-default', name: 'Profile Default',
      preferredAgentTargetKey: explicitProfile ? 'agent:happier.agent.codex/codex' : agentTarget ? buildBackendTargetKeyV2(agentTarget) : 'agent:acme.foreground/fixture',
      ...(explicitProfile ? { preferredModelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: null, modelId: 'different-agent-model' } } } : {}),
      ...(presetModel ? { preferredModelSelection: { v: 1, updatedAt: 1, ref: { agentTargetKey: 'agent:acme.foreground/fixture',
        providerConnectionId: null, modelId: 'foreground-preset-model' } } } : {}),
      extraEnvironmentVariables: [{ name: 'TEAM_FLAG', value: 'profile' }],
      defaultPermissionModeByTargetKey: { [agentTarget ? buildBackendTargetKeyV2(agentTarget) : 'agent:acme.foreground/fixture']: 'read-only' },
      createdAt: 1, updatedAt: 1 };
    const transferControl = { status: 'present', revision: 1, content: { t: 'plain', v: {
      v: 1, phase: 'active', sourceSettingsVersion: 1, migratedLogicalRevision: 1, inventory: [] } } };
    let restoreAgentCli: (() => void) | undefined;
    let legacyAdmission: Awaited<ReturnType<ReturnType<typeof createForegroundAgentRuntimeAdmissionOwner>['admit']>> | undefined;
    const discoveryState = unavailablePluginHome?.state;
    const pluginId = `happier.agent.${agentId}`;
    const organizationPolicy = parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 4, organization: 'Fixture', plugins: { blocked: [pluginId] },
    }));
    const previousPolicy = configuration.organizationPolicy;
    const previousStderrTty = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
    if (unavailablePluginHome) {
      Object.defineProperty(process.stderr, 'isTTY', {
        configurable: true, value: discoveryState !== 'redirected-policy',
      });
    }
    let serviceCredentials: Awaited<ReturnType<typeof readStoredCredentials>> = null;
    const signInToken = (signIn: string) => `e30.${Buffer.from(JSON.stringify({
      sub: 'fixture-account', session: signIn, tokenEpoch: 1,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    })).toString('base64url')}.fixture`;
    let serviceRuntime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
    let accountPluginDisabled = false;
    let serviceContributions: Awaited<ReturnType<typeof resolveMergedContributionRegistry>> | undefined;
    const nativePurpose = discoveryState === 'native-auth' ? createForegroundPurposeOwnerFixture({
      consumer: { pluginId: 'happier.agent.claude', localId: 'claude' },
      service: { pluginId: 'happier.agent.claude', localId: 'claude-subscription' },
      purpose: 'model_upstream',
      materializeAccount: async () => { throw new Error('Native authentication must not materialize a Connected Account'); },
    }) : undefined;
    const legacyAdmissionOwner = legacyDeepSeek || unavailablePluginHome ? createForegroundAgentRuntimeAdmissionOwner({
      prepare: async (request, signal) => {
        const credentials = serviceCredentials;
        const admitted = await prepareForegroundAgentRuntimeAdmission(request, {
          signal,
          ...(nativePurpose && credentials ? {
            activateSessionPurposeBindings: nativePurpose.owner.activateSessionPurposeBindings,
            resolveConnectedServiceAuthForSpawn: async input => await resolveConnectedServiceAuthForSpawn({
              ...input, credentials, api: await ApiClient.create(credentials),
              activeServerDir: configuration.activeServerDir, baseDir: home,
            }),
            resolveDaemonSpawnHooks: async agentId => {
              const entry = await fixture?.registry.acquireAgentCatalogEntry?.(agentId);
              return await entry?.getDaemonSpawnHooks?.() ?? null;
            },
          } : {}),
          ...(discoveryState === 'new-sign-in' ? {
            isSessionAccountCurrent: async () => serviceCredentials !== null && sameStoredCredentials(serviceCredentials, await readStoredCredentials()),
          } : {}),
        });
        if (!admitted.ok) return admitted;
        // The Agent's terminal attachment is the external boundary of this command test.
        return { ok: true, prepared: { ...admitted.prepared, sessionCreation: {
          sessionId: 'foreground-fixture-session', attachFilePath: join(directory, 'missing-attach.json'),
        } } };
      },
    }) : undefined;
    let disconnectPluginHome = false;
    const priorExitCode = process.exitCode;
    const server = createServer(async (request, response) => {
      const respond = (status: number, value: unknown) => {
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(value));
      };
      const path = request.url ?? '';
      requests.push(path);
      try {
        let text = '';
        for await (const chunk of request) text += String(chunk);
        const pluginAvailability = absentAccountPluginAvailabilityHttpResponse(
          `${origin}${path}`, text ? JSON.parse(text) : undefined,
        );
        if (pluginAvailability) {
          if (disconnectPluginHome) {
            request.socket.destroy();
            return;
          }
          const data = pluginAvailability.data;
          if (accountPluginDisabled && 'intentReads' in data) {
            return respond(pluginAvailability.status, {
              ...data,
              intentReads: data.intentReads.map(read => read.pluginId !== pluginId ? read : ({
                ...read,
                response: { ...read.response, intent: {
                  pluginId, desiredVersion: null, enabled: false, offlineUiHosting: 'disabled',
                  writableCollections: [], revision: '1',
                } },
              })),
            });
          }
          return respond(pluginAvailability.status, data);
        }
        if (path === '/v1/machines' && request.method === 'POST') return respond(200, { machine: {
          ...JSON.parse(text), daemonState: null, metadataVersion: 1, daemonStateVersion: 0 } });
        if (path.startsWith('/v1/artifacts')) return respond(200, artifactListResponse(path, []));
        if (path === '/v1/account/entity-rows/acp' && configuredCatalog) return respond(200, {
          status: 'present', revision: 1, content: { t: 'plain', v: configuredCatalog },
        });
        if ((legacyDeepSeek || unavailablePluginHome) && path === PROVIDER_CONNECTIONS_ROWS_ROUTE_V1) return respond(200, {
          status: 'present', revision: 1, content: { t: 'plain', v: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 },
        });
        if ((legacyDeepSeek || unavailablePluginHome) && path === '/v1/account/entity-rows/connected-accounts/purposes') return respond(200, {
          status: 'present', revision: 1, content: { t: 'plain', v: { key: 'purposes', value: { v: 1, bindings: [] } } },
        });
        if ((legacyDeepSeek || unavailablePluginHome) && path === '/v2/account/settings') return respond(200, { version: 1, content: { t: 'plain', v: {
          ...(legacyDeepSeek === 'favorite' ? { favoriteProfiles: ['deepseek'] } : {}),
          ...(legacyDeepSeek === 'hidden' ? { profileEnabledById: { deepseek: false } } : {}),
        } } });
        if (path === '/v2/account/settings') return respond(200, { version: 1, content: { t: 'plain', v: { backendEnabledByTargetKey: {
          'agent:happier.agent.claude/claude': false,
          ...(disabled && agentTarget ? { [buildBackendTargetKeyV2(agentTarget)]: false } : {}),
        } } } });
        if (path === '/v1/account/entity-rows/profiles') return respond(200, { status: 'listed', complete: true,
          nextCursor: null, diagnostics: [], referenceGuardRevision: 1, transferControl, rows: [{ id: profile.id, revision: 1,
            content: { t: 'plain', v: { v: 1, id: profile.id, enabled: true, promptStack: [], secretBindings: {},
              definition: { kind: 'inline', profile } } } }] });
        if (path === '/v1/account/entity-rows/profiles/reference-guard') return respond(200, { status: 'ready', revision: 1 });
        if (path === '/v1/account/entity-rows/profiles/transfer') return respond(200, transferControl);
        if (path === '/v1/account/authoring-memory/lastUsedProfile') return respond(200, { status: 'present', revision: 1, content: { t: 'plain', v: null } });
        if (path === '/ping') return respond(200, { status: 'ok' });
        if (path === '/actions/root/execute') {
          const root = JSON.parse(text);
          if (root.actionId !== 'session.spawn_new') throw new Error('Expected canonical Session spawn');
          policySpawnInput = root.input;
          policySpawnTarget = root.target;
          if (policyHandoff === 'approval') return respond(200, { ok: true, result: {
            kind: 'approval_request_created', artifactId: 'foreground-spawn-approval', actionId: 'session.spawn_new',
          } });
          if (freshDirectory) {
            const spawn = SessionSpawnNewInputV2Schema.parse(root.input);
            if (spawn.directory.kind !== 'path') throw new Error('Expected an ordinary Session directory');
            const prepared = await preflight(spawn.directory.path);
            if (!prepared.ok) return respond(200, { ok: true, result: prepared.result });
            expect(prepared.preparedTarget.directory).toBe(nativeHome);
          }
          if (attachHandoff || freshDirectory) return respond(200, { ok: true, result: {
            type: 'success', disposition: 'created', sessionId: 'cforegroundpolicysession01',
            executionTarget: { serverId: 'foreground-fixture', machineId: memberTerminal ? 'signed-pty-machine' : 'policy-machine' },
            organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
          } });
          if (policyHandoff === 'missing-cli') return respond(200, { ok: true, result: {
            type: 'error', code: 'agent_cli_missing', agentId: 'codex', retryable: false,
          } });
          return respond(200, { ok: false, errorCode: 'target_unavailable', error: 'policy-fixture-refusal' });
        }
        if (path === FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH) {
          const admission = ForegroundAgentRuntimeAdmissionRequestV1Schema.parse(JSON.parse(text));
          if (discoveryState === 'native-auth') {
            expect(admission.connectedServices).toMatchObject({ v: 2, bindingsByServiceId: {
              'happier.agent.claude/anthropic': { source: 'native' },
              'happier.agent.claude/claude-subscription': { source: 'native' },
            } });
            expect(Object.values(admission.connectedServices?.bindingsByServiceId ?? {})
              .filter(binding => binding.source !== 'native')).toEqual([]);
          }
          if (legacyAdmissionOwner) {
            if (serviceContributions && !serviceRuntime) {
              // The standalone terminal starts with local declarations. Only the daemon sees its active registry.
              if (discoveryState === 'organization-block') {
                Object.defineProperty(configuration, 'organizationPolicy', { value: organizationPolicy });
              }
              serviceRuntime = await createAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
                runtimeOptions: { pluginIds: [pluginId], contributes: serviceContributions } });
            }
            admittedProfileId = admission.profileId;
            legacyAdmission = await legacyAdmissionOwner.admit({ ...admission, machineId: 'policy-machine' });
            return respond(200, legacyAdmission);
          }
          if (configuredLiteral) expect(admission.runtimeDescriptorV1?.agent?.definitionId).toBe(definitionId);
          if (releasedGoose) expect(admission).toMatchObject({
            agentTarget, runtimeDescriptorV1: { agent: { definitionId: gooseDefinition?.id } }, sessionBirth: {},
          });
          if (admittedPermission) expect(admission).toMatchObject({ permissionMode: 'read-only', permissionModeUpdatedAt: 1 });
          if (nativeForkPolicy) expect(admission.nativeFork).toBe(true);
          if (nativeForkPolicy === 'sandbox') return respond(200, await prepareForegroundAgentRuntimeAdmission({ ...admission, machineId: 'policy-machine' }, {
            readMachineMetadataSnapshot: () => ({ status: 'ready', metadataVersion: 1, metadata: { isolationPolicyV1: {
              configuredSandboxes: { local: { provisioner: { pluginId: 'acme.sandbox', localId: 'sandbox' }, presetId: 'preset' } },
              workKinds: { sessions: { kind: 'sandbox', configuredSandboxId: 'local', lifecycle: 'fresh' },
                botsChannels: { kind: 'directly' }, automationsWorkflows: { kind: 'directly' } },
            } } }),
          }));
          admittedProfileId = admission.profileId;
          admittedModelSelection = admission.selection;
          foregroundBirthRequested = admission.sessionBirth !== undefined;
          if (policyHandoff) return respond(200, { ok: false,
            error: { kind: 'launch_error', code: 'target_unavailable', message: 'Canonical spawn required' },
            sessionSpawnRequired: { machineId: 'policy-machine' } });
          if (missingCli) return respond(200, { ok: false, error: SessionSpawnLaunchErrorV1Schema.parse({
            kind: 'launch_error', code: 'agent_cli_missing', message: AGENT_CLI_MISSING_PREVIEW,
          }) });
          if (!fixture) throw new Error('Physical Agent fixture unavailable');
          const bootstrap = await prepareForegroundAgentRuntimeBootstrapForLease({ target: admission.backendTarget, lease: fixture.lease,
            ...(admission.runtimeDescriptorV1 ? { launch: { runtimeDescriptorV1: admission.runtimeDescriptorV1 } } : {}) });
          if (!bootstrap) throw new Error('Physical Agent bootstrap unavailable');
          expect((await readRunnerAgentSessionBootstrap(bootstrap.authorization.bootstrapFilePath)).descriptor.agentId).toBe(agentId);
          authorizations.push(bootstrap);
          return respond(200, ForegroundAgentRuntimeAdmissionResponseV1Schema.parse({
            ok: true,
            ...(admission.sessionBirth ? { sessionCreation: {
              sessionId: 'foreground-fixture-session',
              // End this fixture at the attach boundary without opening the Agent.
              attachFilePath: join(directory, 'missing-attach.json'),
            } } : {}),
            capability: {
            attemptId: admission.attemptId, admissionFilePath: bootstrap.authorization.foregroundAdmissionFilePath,
            bootstrapFilePath: bootstrap.authorization.bootstrapFilePath, authorityFilePath: bootstrap.authorization.authorityFilePath,
            descriptor: bootstrap.authorization.descriptor,
          }, launchPolicy: { reservedEnvironmentVariableNames: [], profileSecretRequirementNamesMissingBinding: [],
            ...(admittedPermission ? { permissionMode: 'read-only', permissionModeUpdatedAt: 37 } : {}),
            ...(anotherPersons ? { withholdsHostEnvironment: true } : {}),
          } }));
        }
        if (path === FOREGROUND_AGENT_RUNTIME_SESSION_OPTIONS_PATH) {
          const optionsRequest = ForegroundAgentRuntimeSessionOptionsRequestV1Schema.parse(JSON.parse(text));
          optionsEnvironment = optionsRequest.input.environment;
          if (fileStoreAgent) {
            const projected = projectAgentCliSessionCommandCatalogEntry({
              agentId,
              cliSessionCommand: fileStoreTestkit?.registration('agents', fileStoreAgent)?.cliSessionCommand,
              resolvePluginSettings: async () => ({ account: {
                [fileStoreAgent === 'pi' ? 'piAgentDir' : 'ohMyPiAgentDir']: 'agent-data',
              } }),
            });
            const options = await projected.resolveSessionRuntimePreferences!(optionsRequest.input);
            fileStoreEnvironment = options.environmentVariables;
            return respond(200, { ok: true, options });
          }
          return respond(200, { ok: true, options: {} });
        }
        if (path === FOREGROUND_AGENT_RUNTIME_RELEASE_PATH) {
          releaseObserved = true;
          if (legacyAdmissionOwner) {
            const { attemptId, sessionId } = JSON.parse(text);
            await legacyAdmissionOwner.release(attemptId, sessionId);
          }
          return respond(200, { ok: true });
        }
        if (path === '/v1/features') return respond(200, FeaturesResponseSchema.parse({ features: {},
          capabilities: { encryption: { storagePolicy: 'optional', allowAccountOptOut: true, defaultAccountMode: 'plain' } } }));
        if (path === '/v1/account/encryption') return respond(200, { mode: 'plain', updatedAt: 1 });
        if (path === '/v1/account/encryption/currentness') {
          return respond(200, createAccountEncryptionCurrentnessFixture());
        }
        if (attachHandoff && path === '/session-agent-terminal') {
          const { sessionId, op, request } = JSON.parse(text);
          expect(sessionId).toBe('cforegroundpolicysession01');
          if (op === 'open') return respond(200, { ok: true, terminalId: 'agent-terminal', byteOffset: 0 });
          expect(request.terminalId).toBe('agent-terminal');
          if (op === 'read') {
            const output = Buffer.from('Agent terminal ready\n');
            return respond(200, { ok: true, terminalId: 'agent-terminal', frames: [{
              t: 'bytes', terminalId: 'agent-terminal', seq: 0, byteOffset: 0,
              byteLength: output.length, encoding: 'base64', data: output.toString('base64'),
            }], nextByteOffset: output.length, done: true });
          }
          expect(['input', 'detach']).toContain(op);
          return respond(200, { ok: true });
        }
        if (typed && path === '/v2/sessions/foreground-fixture-session') return respond(200, { session: createSessionRecordFixture({
          id: 'foreground-fixture-session', encryptionMode: 'plain',
          metadata: JSON.stringify({ path: directory, startedBy: 'terminal' }) }) });
        if (typed && path === '/v2/sessions/foreground-fixture-session/pending' && request.method === 'POST') {
          sentMessages.push(JSON.parse(text));
          return respond(500, { error: 'end-of-fixture' });
        }
        if (attachHandoff && path.startsWith('/v2/sessions/cforegroundpolicysession01')) {
          return respond(200, { session: createSessionRecordFixture({
            id: 'cforegroundpolicysession01', active: true, encryptionMode: 'plain',
            metadata: JSON.stringify({ flavor: 'codex', startedBy: 'daemon', path: nativeHome,
              runtimeDescriptorV1: { v: 1, agentId: 'codex', agent: { backendMode: 'appServer',
                providerSessionId: 'foreground-native-thread', appServerEndpoint: 'unix:///tmp/agent-private/app-server.sock' } } }),
          }) });
        }
        if (freshDirectory && path.startsWith('/v2/sessions/cforegroundpolicysession01')) {
          return respond(503, { error: 'attach-fixture-unavailable' });
        }
        if (path === '/v1/sessions') {
          throw new Error('Foreground runners must not issue Session creation requests');
        }
        return respond(404, { error: 'unexpected-fixture-request' });
      } catch (error) { boundaryErrors.push(error); respond(500, { error: 'fixture-boundary-failure' }); }
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('HTTP fixture did not bind');
    const origin = `http://127.0.0.1:${address.port}`;
    env.patch({ HAPPIER_SERVER_URL: origin, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: origin });
    reloadConfiguration();
    try {
      await writeCredentialsTokenOnly({ token: discoveryState === 'new-sign-in' ? signInToken('service') : 'foreground-fixture-token' });
      serviceCredentials = await readStoredCredentials();
      if (attachHandoff) await expect(acquireAuthoritativePluginRuntimeRegistryLease()).rejects.toMatchObject({
        code: 'PLUGIN_DAEMON_RUNTIME_UNAVAILABLE',
      });
      else if (legacyDeepSeek || unavailablePluginHome) {
        fixture = await createAdmittedPluginRuntimeFixture({ happyHomeDir: home, controller: pluginReloadController,
          runtimeOptions: { pluginIds: [pluginId] } });
        if (nativePurpose) {
          const command = await writeExecutableShim({
            dir: home,
            fileName: process.platform === 'win32' ? 'claude-auth.cmd' : 'claude-auth',
            contents: process.platform === 'win32'
              ? '@echo off\r\nif "%1"=="--version" (echo 2.1.292 & exit /b 0)\r\necho {"loggedIn":true}\r\nexit /b 0\r\n'
              : '#!/bin/sh\nif [ "$1" = "--version" ]; then echo 2.1.292; exit 0; fi\nprintf \'%s\\n\' \'{"loggedIn":true}\'\nexit 0\n',
          });
          const key = resolveAgentCliOverrideEnvKey('claude');
          const agentEnv = createEnvKeyScope([key]);
          agentEnv.patch({ [key]: command });
          restoreAgentCli = () => agentEnv.restore();
        } else {
          restoreAgentCli = await installForegroundAgentCliFixture(fixture.registry, home);
        }
        accountPluginDisabled = discoveryState === 'disabled';
        if (accountPluginDisabled || discoveryState === 'organization-block') {
          if (discoveryState === 'organization-block') {
            Object.defineProperty(configuration, 'organizationPolicy', { value: organizationPolicy });
          }
          try {
            serviceContributions = await resolveMergedContributionRegistry({ happyHomeDir: home });
          } finally {
            Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
          }
        }
      }
      else fixture = agentTarget ? await createAdmittedPluginRuntimeFixture({ happyHomeDir: home,
        controller: pluginReloadController,
        runtimeOptions: { pluginIds: [agentTarget.identity.pluginId] } }) : await createAuthoredAdmittedPluginRuntimeFixture({ happyHomeDir: home,
 controller: pluginReloadController,
 plugins: [{
        manifest: createPluginManifestV2Fixture({ id: 'acme.foreground', contributes: { agents: [{
          id: 'fixture', title: 'Foreground CLI fixture',
          ...(implicitLocalTui ? { cli: { executable: { binaryName: 'unreachable-before-Home-refusal', sourcePreference: 'system-first' },
            install: { managed: null, manual: { kind: 'command' } }, auth: { support: 'status_only', loginLaunches: [] },
            commandPolicy: { daemonAutostartDefault: 'preferLocalTui' } } } : {}),
          runtime: { kind: 'custom' }, primary: 'sessions',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        }] } }), files: {
          'runtime.mjs': 'export function createRuntime() { throw new Error("Home refusal must precede Agent effects"); }',
          'daemon.mjs': 'import { createRuntime } from "./runtime.mjs"; export function activate(api) { api.agents.register("fixture", createRuntime, { sessionRunnerFactory: { module: "./runtime.mjs", export: "createRuntime", runtimeApiVersion: 1 } }); }',
        },
      }] });
      if (agentTarget && fixture) {
        const contribution = [...fixture.registry.contributes.agentDefinitionsById.values()]
          .find(value => value.identity?.pluginId === agentTarget.identity.pluginId
            && value.identity.localId === agentTarget.identity.localId);
        if (!contribution) throw new Error('Actual configured Agent contribution missing');
        agentId = contribution.id;
        const credentials = await readStoredCredentials();
        if (!credentials) throw new Error('Installed fixture credentials missing');
        setActiveAccountSettingsSnapshot({ source: 'network', settings: accountSettingsParse(profileRouting ? { backendEnabledByTargetKey: {
          'agent:happier.agent.claude/claude': false, ...(disabled ? { [buildBackendTargetKeyV2(agentTarget)]: false } : {}),
        } } : {}), rawSettings: {},
          settingsVersion: 1, loadedAtMs: 1, settingsSecretsReadKeys: [], scopeKey: resolveAccountSettingsScopeKey(credentials),
          acpCatalog: { status: 'ready', revision: 1, record: configuredCatalog! } });
      }
      writeDaemonState({ pid: process.pid, httpPort: address.port, controlToken: 'fixture-control-token', startedAt: Date.now(),
        startedWithCliVersion: discoveryState === 'old-version' ? 'different-cli-version' : resolveComparableCliVersion({ fallbackVersion: configuration.currentCliVersion,
          projectRootPath: projectPath(), readFileSyncImpl: readFileSync }) });
      if (discoveryState === 'new-sign-in') {
        await writeCredentialsTokenOnly({ token: signInToken('terminal') });
      }
      if (discoveryState === 'redirected-policy') {
        Object.defineProperty(configuration, 'organizationPolicy', { value: organizationPolicy });
      }
      disconnectPluginHome = Boolean(unavailablePluginHome);
      const requestsAfterDaemonAdmission = requests.length;
      vi.spyOn(console, 'error').mockImplementation(() => {});
      const presentation = vi.spyOn(console, 'log').mockImplementation(() => {});
      let nativeForkArgs: string[] = [];
      if (nativeForkPolicy) {
        const runtimeDescriptor = { v: 1 as const, agentId, agent: { providerSessionId: 'native-parent' } };
        await attemptNativeForkOpen({ credentials: { token: 'foreground-fixture-token', encryption: null },
          parentSessionId: 'native-parent-session', parentMetadata: projectCurrentAgentSessionView({ runtimeDescriptorV1: runtimeDescriptor }, {
            agentId, runtimeDescriptor, nativeResumeIdentity: { v: 1, vendorResumeId: 'native-parent' },
          }), directory, forkPoint: { type: 'latest' }, targetSeqInclusive: 1, effectiveCutoffSeqInclusive: 1,
          spawnNonce: 'native-fork-foreground', forkBackendResolution: { ok: true, catalogAgentId: agentId,
            agentHintAgentId: agentId, backendTargetV2: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' },
            backendTarget: { kind: 'builtInAgent', agentId }, replayFlavor: agentId, metadataOverlay: {} },
          inheritedForkOverrides: { spawn: {}, metadata: {} },
          spawnSession: async options => {
            nativeForkArgs = buildHappySessionControlArgs({ nativeForkSource: options.nativeForkSource });
            return { type: 'error', errorCode: 'INVALID_REQUEST', errorMessage: 'Captured native process launch' };
          }, stopSession: async () => true,
        });
        expect(nativeForkArgs).not.toEqual([]);
      }
      const processExit = vi.spyOn(process, 'exit').mockImplementation((() => {
        expect(process.env[HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]).toBe(previous[HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]);
        expect(process.env[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]).toBe(previous[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]);
        throw new Error('foreground-command-exit');
      }) as never);
      if (freshDirectory) {
        await Promise.all([mkdir(directory), mkdir(nativeHome)]);
        const access = fs.access.bind(fs);
        // The worker runs as the admitted Agent. Substitute only the native OS
        // traversal failure on the custodian's home.
        vi.spyOn(fs, 'access').mockImplementation(async (path, mode) => {
          if (path === directory) throw Object.assign(new Error('Permission denied'), { code: 'EACCES' });
          return access(path, mode);
        });
        const machineId = 'policy-machine';
        const appDefault = resolveDefaultDirectoryForMachine({ machineId, machines: [], recentPaths: [],
          ownStatus: { protection: 'setup_pending', status: { kind: 'member_not_prepared' } } });
        expect(await preflight(appDefault)).toMatchObject({ ok: true, preparedTarget: { directory: nativeHome } });

        const handlers = new Map<string, RpcHandler>();
        let launch: PtySpawnParams | undefined;
        const shellEnv = { ...process.env, HOME: directory, USERPROFILE: directory };
        const terminal = registerMachineTerminalRpcHandlers({
          rpcHandlerManager: { registerHandler(method, handler) { handlers.set(method, handler); } },
          deps: { env: shellEnv, resolveHostHomeServerIdentityId: async () => 'foreground-fixture', serverId: 'foreground-fixture',
            sessionManager: createTerminalPtySessionManager({ env: shellEnv, config: readDaemonTerminalPtyConfig(shellEnv).sessionManager,
              ptyProvider: { spawn(params) {
                launch = params;
                return { pid: 0, write() {}, resize() {}, kill() {},
                  onData: () => ({ dispose() {} }), onExit: () => ({ dispose() {} }) };
              } } }),
          },
        });
        try {
          for (const cwd of [undefined, directory]) {
            await expect(handlers.get(RPC_METHODS.DAEMON_TERMINAL_ENSURE)!({
              terminalKey: cwd === undefined ? 'fresh-default' : 'explicit-folder',
              ...(cwd === undefined ? {} : { cwd }), launch: { kind: 'happier_cli', args: ['codex'] }, cols: 100, rows: 30,
            }, { signal: new AbortController().signal, callerAuthority: 'present_user',
              machineAdmission: { actorAccountId: 'owner', custodianAccountId: 'owner', machineId,
                installationId: 'installation', role: 'manage', encryptionMode: 'plain' },
              verifyMachineAdmissionCurrent: async () => true,
            })).resolves.toMatchObject({ ok: true, reused: false });
            expect(launch?.options.cwd).toBe(directory);
            if (!launch?.options.env) throw new Error('Expected the owner terminal process environment');
            await runAddedHostedSession({ environment: { ...launch.options.env }, workingDirectory: directory, end() {} },
              () => runBackendSessionCliCommand({ resolveSessionRuntimePreferences: null,
                context: { args: [], rawArgv: [], terminalRuntime: null }, backendIdForSessionRuntime: agentId,
                runtimeAuthorityAgentId: agentId }));
            expect(boundaryErrors).toEqual([]);
            if (cwd === undefined) {
              expect(requests.some(path => path.startsWith('/v2/sessions/cforegroundpolicysession01')),
                JSON.stringify(vi.mocked(console.error).mock.calls)).toBe(true);
              requests.length = 0;
            } else {
              expect(policySpawnInput).toMatchObject({ directory: { kind: 'path', path: directory } });
              expect(requests).toContain('/actions/root/execute');
              expect(requests.some(path => path.startsWith('/v2/sessions/cforegroundpolicysession01'))).toBe(false);
            }
          }
        } finally { terminal.dispose(); }
        return;
      }
      const literalPrompt = '--help --backend other';
      const unavailableArgs = unavailablePluginHome?.options.map(option => option === 'TEST_HOME' ? origin : option) ?? [];
      const invoke = () => releasedGoose ? dispatchCli({
        args: ['goose'], rawArgv: ['happier', 'goose'], terminalRuntime: null,
      }) : unavailablePluginHome ? dispatchCli({
        args: [agentId, ...unavailableArgs],
        rawArgv: ['happier', agentId, ...unavailableArgs], terminalRuntime: null,
      }) : legacyDeepSeek ? dispatchCli({
        args: ['claude', '--profile', 'deepseek'], rawArgv: [], terminalRuntime: null,
      }) : rootPrompt ? dispatchCli({
        args: ['--profile', profile.id, ...rootPrompt], rawArgv: [], terminalRuntime: null,
      }) : configuredLiteral ? dispatchCli({
        args: [
          ...(configuredLiteral === 'direct' ? ['acp-catalog', '--backend', definitionId!] : ['--profile', profile.id, '--started-by', 'terminal']),
          '--', ...literalPrompt.split(' '),
        ],
        rawArgv: [], terminalRuntime: null,
      }) : explicitProfile ? handleConfiguredAcpCatalogCliCommand({ args: ['acp-catalog', '--backend', definitionId!, '--profile', 'ignored-profile', '--profile', profile.id], rawArgv: [], terminalRuntime: null }) : profileRouting ? dispatchCli({ args: ['--profile', 'ignored-profile', '--profile', profile.id], rawArgv: diagnosticDebug ? ['happier', '--api-token', 'foreground-fixture-token', 'session-diagnostic-fixture'] : [], terminalRuntime: null }) : runBackendSessionCliCommand({ resolveSessionRuntimePreferences: null, context: { args: nativeForkPolicy ? nativeForkArgs : typed ? [...(typed === 'text' ? [] : ['--native-flag']), 'say', 'hello'] : policyHandoff ? ['say hello'] : admittedPermission ? ['--permission-mode', 'read-only', '--permission-mode-updated-at', '1'] : agentTarget || modelSelection ? ['--model', 'fixture-native-model', ...(providerConnectionId ? ['--provider-connection', providerConnectionId] : [])] : [], rawArgv: [], terminalRuntime: null },
        backendIdForSessionRuntime: agentId, runtimeAuthorityAgentId: agentId,
        ...(fileStoreAgent ? { agentIdForAccountSettings: agentId } : {}),
        ...(agentTarget || admittedPermission ? { resolveExtraOptions: () => ({
          ...(agentTarget ? { agentTarget, runtimeDescriptorV1: {
            v: 1 as const, agentId, agent: { definitionId: agentTarget.definitionId },
          } } : {}),
          ...(admittedPermission ? { permissionMode: 'yolo', permissionModeUpdatedAt: 100 } : {}),
        }) } : {}),
      });
      const endCodes: number[] = [];
      let hostedDiagnosticLogPath: string | undefined;
      const hosted = Boolean(fileStoreAgent || diagnosticDebug || memberTerminal);
      const run = hosted ? runAddedHostedSession({ environment: { ...process.env, NODE_ENV: 'test',
        ...(memberTerminal ? {
          HAPPIER_TERMINAL_SESSION_EXECUTION_TARGET: JSON.stringify({ serverId: 'foreground-fixture', machineId: 'signed-pty-machine' }),
        } : {}),
        ...(diagnosticDebug ? { DEBUG: diagnosticDebug.session } : {}) },
        workingDirectory: directory, end: code => { endCodes.push(code); } }, async () => {
        try {
          return await invoke();
        } finally {
          if (diagnosticLogger) {
            hostedDiagnosticLogPath = diagnosticLogger.getLogPath();
            diagnosticLogger.flushSync();
          }
        }
      }) : invoke();
      if (unavailablePluginHome) {
        await run.catch(error => { expect(error).toEqual(new Error('foreground-command-exit')); });
        expect(boundaryErrors).toEqual([]);
        const startedRequests = requests.slice(requestsAfterDaemonAdmission);
        const pluginDiscovery = startedRequests.filter(path => path.startsWith('/v1/plugins/availability/'));
        const stderr = vi.mocked(console.error).mock.calls.flat().join('\n');
        if (discoveryState === 'old-version' || discoveryState === 'ordinary-discovery' || discoveryState === 'redirected-policy') {
          expect(startedRequests).not.toContain(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH);
          if (discoveryState === 'redirected-policy') {
            expect(stderr).toMatch(/organization blocks/i);
          } else {
            expect(pluginDiscovery).toContain('/v1/plugins/availability/intents/list');
          }
          return;
        }
        expect(pluginDiscovery, JSON.stringify({ startedRequests, legacyAdmission, stderr })).toEqual([]);
        if (discoveryState === 'new-sign-in') {
          expect(legacyAdmission).toMatchObject({ ok: false, error: { code: 'provider_authorization_changed' } });
        } else if (discoveryState === 'disabled' || discoveryState === 'organization-block') {
          expect(legacyAdmission).toMatchObject({ ok: false, error: {
            failureCause: { errorCode: discoveryState === 'disabled' ? 'plugin_disabled' : 'organization_policy_plugin_blocked' },
          } });
          expect(stderr).toMatch(discoveryState === 'disabled' ? /agent plugin is disabled/i : /organization blocks/i);
        } else {
          expect(legacyAdmission, JSON.stringify([requests, vi.mocked(console.error).mock.calls]))
            .toMatchObject({ ok: true, sessionCreation: { sessionId: 'foreground-fixture-session' } });
        }
        return;
      }
      if (configuredLiteral) await run.catch(error => {
        expect(error).toEqual(new Error('foreground-command-exit'));
      });
      else if (attachHandoff || hosted || policyHandoff === 'approval') await run;
      else await expect(run).rejects.toThrow('foreground-command-exit');
      expect(boundaryErrors).toEqual([]);
      if (legacyDeepSeek) {
        expect(admittedProfileId, JSON.stringify([requests, vi.mocked(console.error).mock.calls])).toBe('deepseek');
        expect(legacyAdmission).toMatchObject({ ok: true });
        expect(optionsEnvironment).toMatchObject({
          ANTHROPIC_BASE_URL: '${DEEPSEEK_BASE_URL:-https://api.deepseek.com/anthropic}',
          ANTHROPIC_AUTH_TOKEN: '${DEEPSEEK_AUTH_TOKEN}',
          DEEPSEEK_AUTH_TOKEN: 'shell-only-fixture-token',
        });
        expect(releaseObserved).toBe(true);
        return;
      }
      if (attachHandoff) {
        expect(processExit).not.toHaveBeenCalled();
        expect(policySpawnInput).toMatchObject({ executionTarget: { machineId: memberTerminal ? 'signed-pty-machine' : 'policy-machine' },
          directory: { kind: 'path' }, initialInput: { text: 'say hello' } });
        expect(requests.filter(path => path === '/actions/root/execute')).toHaveLength(1);
        expect(requests).toContain('/session-agent-terminal');
        expect(requests).not.toContain('/v1/sessions');
        return;
      }
      if (memberTerminal) {
        expect(policySpawnInput).toMatchObject({ executionTarget: { serverId: 'foreground-fixture', machineId: 'signed-pty-machine' },
          directory: { kind: 'path', path: directory }, initialInput: { text: 'say hello' } });
        expect(policySpawnTarget).toEqual({ kind: 'machine', machineId: 'signed-pty-machine' });
        expect(requests).not.toContain(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH);
        expect(requests).not.toContain('/v1/sessions');
        expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('policy-fixture-refusal');
        return;
      }
      if (typed === 'unknown-option') {
        expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('--native-flag');
        expect(requests).not.toContain(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH);
        return;
      }
      if (typed) {
        expect(sentMessages, JSON.stringify([requests, vi.mocked(console.error).mock.calls])).toHaveLength(1);
        const firstMessage = configuredLiteral ? literalPrompt
          : rootPrompt?.includes('--') ? 'say --help --resume literal' : 'say hello';
        expect(JSON.stringify(sentMessages[0])).toContain(JSON.stringify(firstMessage));
        // This terminal starts the Session; the computer's daemon must not be asked to.
        expect(sentMessages[0]).toMatchObject({ requestedAction: { kind: 'enqueue' } });
        expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('Your message was not sent');
        return;
      }
      if (nativeForkPolicy === 'sandbox') {
        expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('target_unavailable');
        expect(requests).not.toContain('/actions/root/execute');
        expect(requests).not.toContain('/v1/sessions');
        expect(authorizations).toHaveLength(0);
        return;
      }
      if (policyHandoff) {
        expect(policySpawnInput, JSON.stringify(vi.mocked(console.error).mock.calls)).toMatchObject({ executionTarget: { machineId: 'policy-machine' },
          directory: { kind: 'path' }, initialInput: { text: 'say hello' } });
        expect(requests).not.toContain('/v1/sessions');
        expect(authorizations).toHaveLength(0);
        if (policyHandoff === 'missing-cli') {
          expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain(AGENT_CLI_MISSING_PREVIEW);
        }
        if (policyHandoff === 'approval') {
          expect(presentation.mock.calls.flat().join(' ')).toContain('foreground-spawn-approval');
          expect(processExit).not.toHaveBeenCalled();
        } else expect(processExit).toHaveBeenCalledWith(1);
        return;
      }
      if (diagnosticDebug) {
        const hasRawStack = vi.mocked(console.error).mock.calls.some(call =>
          call.some(value => typeof value === 'string' && /\n\s+at /.test(value)));
        expect.soft(hasRawStack).toBe(Boolean(diagnosticDebug.session));
        expect(hostedDiagnosticLogPath).toBeDefined();
        expect(hostedDiagnosticLogPath).not.toBe(diagnosticLogPath);
        const diagnosticLog = existsSync(hostedDiagnosticLogPath!) ? readFileSync(hostedDiagnosticLogPath!, 'utf8') : '';
        const processLog = existsSync(diagnosticLogPath) ? readFileSync(diagnosticLogPath, 'utf8') : '';
        expect(processLog).not.toContain('Starting happy CLI:');
        expect.soft(diagnosticLog.includes('Starting happy CLI:')).toBe(Boolean(diagnosticDebug.session));
        expect(diagnosticLog).not.toContain('session-diagnostic-fixture');
        expect(diagnosticLog).not.toContain('foreground-fixture-token');
        vi.mocked(console.error).mockClear();
        const credential = formatAccountApiTokenCredentialV1({
          bearer: `hap_v1_22222222-2222-4222-a222-222222222222_${encodeBase64(new Uint8Array(32).fill(11), 'base64url')}`,
          wrappingSecret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'),
          serverIdentityId: 'srv_foreground_diagnostics', accountId: 'foreground-diagnostics',
          contentPublicKey: encodeBase64(new Uint8Array(32).fill(9)),
        });
        // The real credential owner refuses continuation before tmux can spawn.
        await expect(runAddedHostedSession({ environment: { ...process.env, NODE_ENV: 'test', DEBUG: diagnosticDebug.session },
          workingDirectory: directory, end: () => {} }, () => dispatchCli({
          args: ['--api-token', credential, 'claude', '--tmux'],
          rawArgv: ['happier', '--api-token', credential, 'claude', '--tmux'], terminalRuntime: null,
        }))).rejects.toThrow('foreground-command-exit');
        expect.soft(vi.mocked(console.error).mock.calls.some(call =>
          call.some(value => value instanceof CliApiTokenChildContinuationError))).toBe(Boolean(diagnosticDebug.session));
      }
      if (disabled) {
        expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('disabled');
        expect(requests).not.toContain(FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH);
        expect(requests).not.toContain('/v1/sessions');
        return;
      }
      if (missingCli) {
        const presentation = vi.mocked(console.error).mock.calls.flat().join('\n');
        expect(presentation).toContain('agent_cli_missing');
        expect(presentation).toContain(AGENT_CLI_MISSING_PREVIEW);
        expect(requests.filter(path => path === FOREGROUND_AGENT_RUNTIME_ADMISSION_PATH)).toHaveLength(1);
        expect(requests).not.toContain('/v1/sessions');
        expect(authorizations).toHaveLength(0);
        expect(processExit).toHaveBeenCalledWith(1);
        return;
      }
      expect(requests).not.toContain('/v1/sessions');
      expect(foregroundBirthRequested).toBe(true);
      expect(authorizations).toHaveLength(1);
      if (hosted) expect(endCodes).toEqual([1]);
      if (fileStoreAgent) {
        expect(fileStoreEnvironment).toMatchObject({ PI_CODING_AGENT_DIR: join(directory, 'agent-data') });
        expect(resolveSessionFileStoreDirsSync({ product: PI_SESSION_FILE_STORE_DESCRIPTOR_V1,
          env: { PI_CODING_AGENT_DIR: 'agent-data' } }).agentDir).toBe(join(process.cwd(), 'agent-data'));
      }
      if (implicitLocalTui) {
        expect(process.env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('0');
        expect(optionsEnvironment).toMatchObject({ TEAM_FLAG: 'profile', PATH: process.env.PATH });
        expect(optionsEnvironment?.TERMINAL_ONLY_EXPORT).toBe(anotherPersons ? undefined : 'terminal-exported-value');
        expect(process.env.TERMINAL_ONLY_EXPORT).toBe('terminal-exported-value');
      }
      if (profileRouting) {
        expect(admittedProfileId).toBe(profile.id);
      }
      if (presetModel) expect(admittedModelSelection).toBeUndefined();
      if (modelSelection) {
        const expectedRef = { agentTargetKey: buildBackendTargetKeyV2({ kind: 'backend', backendId: agentId, sourceKind: 'built_in' }),
          providerConnectionId: providerConnectionId ?? null, modelId: 'fixture-native-model' };
        expect(admittedModelSelection).toMatchObject({
          ref: expectedRef,
        });
      }
      if (agentTarget && !profileRouting) {
        expect(admittedModelSelection).toMatchObject({ ref: {
          agentTargetKey: buildBackendTargetKeyV2(agentTarget), modelId: 'fixture-native-model',
        } });
        expect(authorizations[0]!.authorization.descriptor.backendId).toBe(agentId);
      }
      expect(releaseObserved).toBe(true);
      if (!hosted) expect(processExit).toHaveBeenCalledWith(1);
      expect(process.env[HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]).toBe(previous[HAPPIER_AGENT_RUNTIME_RUNNER_BOOTSTRAP_FILE_ENV_KEY]);
      expect(process.env[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]).toBe(previous[HAPPIER_AGENT_RUNTIME_DAEMON_SERVICE_AUTHORITY_FILE_ENV_KEY]);
    } finally {
      restoreLogger?.();
      resetActiveAccountSettingsSnapshotForTests();
      for (const authorization of authorizations) await authorization.cleanupBootstrapFiles();
      await legacyAdmissionOwner?.dispose();
      restoreAgentCli?.();
      await serviceRuntime?.dispose();
      await fixture?.dispose();
      await fileStoreTestkit?.dispose();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      if (unavailablePluginHome) {
        if (previousStderrTty) {
          Object.defineProperty(process.stderr, 'isTTY', previousStderrTty);
        } else {
          Reflect.deleteProperty(process.stderr, 'isTTY');
        }
        process.exitCode = priorExitCode;
        Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
      }
      restoreTty(); env.restore(); reloadConfiguration(); await rm(home, { recursive: true, force: true });
    }
  }, 120_000);
});
