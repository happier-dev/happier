import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, readdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
  EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1,
  ExternalActionRequestEnvelopeV1Schema,
  ExternalActionRequestEnvelopeV2Schema,
  ExternalActionResponseEnvelopeV1Schema,
  FeaturesResponseSchema,
} from '@happier-dev/protocol';
import {
  ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1,
  APPROVAL_REQUEST_GET_ACTION_ID_V1,
  SESSION_SPAWN_NEW_ACTION_ID_V1,
  SESSION_STATUS_GET_ACTION_ID_V1,
} from '@happier-dev/protocol/actions/actionIds';
import { ActionApprovalRequestCreatedResultSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { ApprovalRequestGetResultV1Schema } from '@happier-dev/protocol/approvals/approvalRequestPublicRead';
import { readUnexpectedActionErrorDiagnosticV1, type ActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionFailureCauseV1';
import { ExternalActionHttpErrorCodeSchema, ExternalActionHttpErrorSchema } from '@happier-dev/protocol/actions/externalActionHttpError';
import {
  AccountApiTokensCreateActionOutputV1Schema,
  AccountApiTokensServerErrorV1Schema,
  formatAccountApiTokenCredentialV1,
  type AccountApiTokensCreateHttpInputV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1, AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { MachineAccessRefusalCodeV1Schema, MachineAvailabilityDiagnosticV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { SessionSpawnNewActionResultV1Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';
import { SpawnSessionErrorCodeSchema } from '@happier-dev/protocol/sessions/creation/spawnSessionErrorCode';
import { SessionInputAdmissionRejectionCodeV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmissionRejectionV1';
import { buildSessionMessagesPath } from '@happier-dev/protocol/sessions/messages/sessionMessagesPageV1';
import { afterEach, describe, expect, it } from 'vitest';

import { readOwnAccountXWingPublicKey } from '../../../../apps/cli/src/api/encryption/resourceDataKey';
import { prepareCliPrivateLabel } from '../../../../apps/cli/src/api/privateLabels';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { packLocalPlugin } from '../../../../apps/cli/src/plugins/packaging/pack';
import { exportPackSandboxTarball } from '../../../../apps/stack/scripts/pack.mjs';
import type { HappierSessionSpawnInput } from '../../../../packages/sdk/src/index.public';
import { readEncryptedAccountWritePolicy, upsertEncryptedAccountSettingsV2 } from '../../src/testkit/accountSettings';
import { createPqEnrolledTestAccount, createTestAccountRecoveryAuth, createTestAuth, createTestTerminalAuth, type TestAuth } from '../../src/testkit/auth';
import { buildTestAccountCliAuthCredentials, seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { daemonControlPostJson } from '../../src/testkit/daemon/controlServerClient';
import { startTestDaemon, type StartedDaemon } from '../../src/testkit/daemon/daemon';
import {
  createLocalExtensionPackageManifest,
  createPluginActionContribution,
  writeLocalExtensionPackageFixture,
} from '../../src/testkit/extensions/localPackageFixture';
import { buildPreAttestedExternalSessionLiveEnv } from '../../src/testkit/externalSessionLiveLifecycleFixture';
import { createIsolatedFakeClaudeControlShim, fakeClaudeFixturePath, waitForFakeClaudeUserText } from '../../src/testkit/fakeClaude';
import { fetchJson } from '../../src/testkit/http';
import { startHttpRequestRecordingProxy, type HttpRequestRecordingProxy, type RecordedHttpProxyRequest } from '../../src/testkit/httpRequestRecordingProxy';
import { repoRootDir } from '../../src/testkit/paths';
import {
  resolveCliTestLaunchSpec,
  type CliTestLaunchSpec,
} from '../../src/testkit/process/cliLaunchSpec';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import {
  runLoggedCommand,
  spawnLoggedProcess,
  type SpawnedProcess,
} from '../../src/testkit/process/spawnProcess';
import { pairRecoveryMachineFixture } from '../../src/testkit/recoveryMachinePairing';
import { createRunDirs } from '../../src/testkit/runDir';
import { fetchSessionV2, fetchSessionsV2 } from '../../src/testkit/sessions';
import { sleep, waitFor } from '../../src/testkit/timing';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'core' });
const sourceRetryFixture = process.env.HAPPIER_E2E_SOURCE_SESSION_RETRY_ONLY;
const sourceRetryMode = sourceRetryFixture === '1' ? 'plain'
  : sourceRetryFixture === 'e2ee' || sourceRetryFixture === 'e2ee-opt-in' ? sourceRetryFixture : undefined;
const sourceRetryOnly = sourceRetryMode !== undefined;
const sourceRetryTestTitle = {
  plain: 'rejoins one committed Session through the source SDK after a pending HTTP reply',
  e2ee: 'refuses a bare encrypted SDK initial message before creating a Home Session',
  'e2ee-opt-in': 'rejoins one E2EE Session through the opted-in source SDK after losing its sealed reply',
} satisfies Record<NonNullable<typeof sourceRetryMode>, string>;

const PACKED_SDK_SESSION_TIMEOUT_SECONDS = 300;
const PACKED_SDK_SESSION_WAITS_PER_FLOW = 3;
const PACKED_SDK_SESSION_FLOW_DRIVER_HEADROOM_MS = 30_000;
const PACKED_SDK_SESSION_FLOW_DRIVER_TIMEOUT_MS = (
  PACKED_SDK_SESSION_TIMEOUT_SECONDS * PACKED_SDK_SESSION_WAITS_PER_FLOW * 1_000
) + PACKED_SDK_SESSION_FLOW_DRIVER_HEADROOM_MS;
const LIVE_SESSION_FLOW_COUNT = 4;
const DUAL_ORIGIN_E2E_NON_SESSION_HEADROOM_MS = 300_000;
const DUAL_ORIGIN_E2E_TIMEOUT_MS = (
  PACKED_SDK_SESSION_FLOW_DRIVER_TIMEOUT_MS * LIVE_SESSION_FLOW_COUNT
) + DUAL_ORIGIN_E2E_NON_SESSION_HEADROOM_MS;

const EXTERNAL_PLUGIN_ID = 'acme.external-action-live';
const EXTERNAL_ACTION_LOCAL_ID = 'inspect';
const EXTERNAL_ACTION_ID = `${EXTERNAL_PLUGIN_ID}/actions/${EXTERNAL_ACTION_LOCAL_ID}`;

type ExternalSdkDriverRequest =
  | Readonly<{
    endpoint: string;
    machineId: string;
    operation: 'invoke';
    input?: unknown;
  }>
  | Readonly<{
    endpoint: string;
    machineId: string;
    operation: 'search';
    query: string;
  }>
  | Readonly<{
    endpoint: string;
    machineId?: string;
    operation: 'sessionFlow';
    fakeClaudeInvocationId: string;
    fakeClaudeLogPath: string;
    fakeClaudePath: string;
    fakeClaudeSessionId: string;
    followUpMessage: string;
    initialMessage: string;
    runMessage: string;
    workspaceDir: string;
  }>
  | Readonly<{
    endpoint: string;
    machineId: string;
    operation: 'sessionStatus';
    sessionId: string;
  }>;

type ExternalSdkDriverResult = Readonly<{
  ok: boolean;
  code?: string;
  status?: number;
  step?: string;
  result?: unknown;
}>;

type PackedSdkConsumer = Readonly<{
  consumerDir: string;
  driverPath: string;
  logPaths: string[];
  sdkCandidateTarballPath: string | null;
}>;

type FakeClaudeSessionTurnSentinel = Readonly<{
  fakeClaudeInvocationId: string;
  fakeClaudeSessionId: string;
  followUpMessage: string;
  initialMessage: string;
}>;

type FirstClassCliSessionFlowResult = Readonly<{
  logPaths: readonly string[];
  sessionId: string;
  transcript: unknown;
}>;

function asRecord(value: unknown): Readonly<Record<string, unknown>> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : null;
}

function requireNonEmptyString(value: unknown, context: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new Error(`Expected non-empty ${context}`);
  }
  return value.trim();
}

function parseJsonRecords(raw: string): Readonly<Record<string, unknown>>[] {
  return raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap((line) => {
      try {
        return [JSON.parse(line) as unknown];
      } catch {
        return [];
      }
    })
    .map(asRecord)
    .filter((value): value is Readonly<Record<string, unknown>> => value !== null);
}

function parseSingleJsonRecord(raw: string, context: string): Readonly<Record<string, unknown>> {
  const text = raw.trim();
  if (!text) throw new Error(`${context} did not emit a JSON object`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${context} did not emit exactly one JSON object`);
  }
  const record = asRecord(parsed);
  if (!record) throw new Error(`${context} did not emit a JSON object`);
  return record;
}

function parseExternalSdkDriverResult(raw: string): ExternalSdkDriverResult {
  const parsed = parseSingleJsonRecord(raw, 'Packed SDK driver');
  if (typeof parsed.ok !== 'boolean') throw new Error('Packed SDK driver did not emit a valid result');
  return {
    ok: parsed.ok,
    ...(typeof parsed.code === 'string' ? { code: parsed.code } : {}),
    ...(typeof parsed.step === 'string' ? { step: parsed.step } : {}),
    ...(typeof parsed.status === 'number' && Number.isInteger(parsed.status)
      ? { status: parsed.status }
      : {}),
    ...(Object.hasOwn(parsed, 'result') ? { result: parsed.result } : {}),
  };
}

function resolveReleaseValidationSdkTarball(): string | null {
  const tarballPath = process.env.HAPPIER_RELEASE_VALIDATION_SDK_TARBALL?.trim() ?? '';
  if (!tarballPath) return null;
  if (!isAbsolute(tarballPath) || !tarballPath.endsWith('.tgz')) {
    throw new Error('HAPPIER_RELEASE_VALIDATION_SDK_TARBALL must be an absolute .tgz path');
  }
  return resolve(tarballPath);
}

function externalConsumerEnv(params: Readonly<{
  endpoint: string;
  token: string;
  machineId?: string;
  workspaceDir?: string;
}>): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HAPPIER_API_ENDPOINT: params.endpoint,
    HAPPIER_TOKEN: params.token,
  };
  // The consumer has no daemon configuration. The server-origin flow must
  // discover its target through the public Account endpoint instead.
  delete env.HAPPIER_HOME_DIR;
  delete env.HAPPIER_SERVER_URL;
  delete env.HAPPIER_WEBAPP_URL;
  delete env.HAPPIER_MACHINE_ID;
  delete env.HAPPIER_API_TOKEN;
  delete env.HAPPIER_AGENT_ID;
  delete env.HAPPIER_AGENT_PLUGIN_ID;
  delete env.HAPPIER_AGENT_LOCAL_ID;
  delete env.HAPPIER_CLAUDE_PATH;
  delete env.HAPPIER_E2E_FAKE_CLAUDE_LOG;
  delete env.HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID;
  delete env.HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID;
  delete env.HAPPY_CLAUDE_PATH;
  delete env.HAPPY_E2E_FAKE_CLAUDE_LOG;
  delete env.HAPPY_E2E_FAKE_CLAUDE_INVOCATION_ID;
  delete env.HAPPY_E2E_FAKE_CLAUDE_SESSION_ID;
  if (params.machineId) env.HAPPIER_MACHINE_ID = params.machineId;
  if (params.workspaceDir) {
    env.HAPPIER_WORKSPACE_PATH = params.workspaceDir;
    env.HAPPIER_AGENT_ID = 'claude';
  }
  return env;
}

async function writePackedSdkDriver(params: Readonly<{ consumerDir: string }>): Promise<string> {
  const driverPath = resolve(join(params.consumerDir, 'external-sdk-driver.mjs'));
  await writeFile(driverPath, [
    'import { connect, isHappierActionApprovalRequestCreated } from "@happier-dev/sdk";',
    '',
    'const request = JSON.parse(process.env.HAPPIER_E2E_SDK_DRIVER_REQUEST ?? "{}");',
    'const token = process.env.HAPPIER_TOKEN;',
    'if (typeof request.endpoint !== "string" || typeof token !== "string") {',
    '  throw new Error("invalid_sdk_driver_environment");',
    '}',
    'const account = connect({ endpoint: request.endpoint, token });',
    'let step;',
    'try {',
    '  const requireMachineId = () => {',
    '    if (typeof request.machineId !== "string" || request.machineId.trim().length === 0) {',
    '      throw new Error("missing_sdk_driver_machine_id");',
    '    }',
    '    return request.machineId;',
    '  };',
    '  const discoverMachineId = async () => {',
    '    if (typeof request.machineId === "string" && request.machineId.trim().length > 0) {',
    '      return request.machineId;',
    '    }',
    '    const machines = await account.machines.list();',
    '    const selected = machines.find((machine) => (',
    '      machine.active && machine.revokedAt === null && machine.replacedByMachineId === null',
    '    ));',
    '    if (!selected) throw new Error("no_active_machine_available");',
    '    return selected.id;',
    '  };',
    '  let result;',
    '  if (request.operation === "invoke") {',
    `    result = await account.machine(requireMachineId()).actions.invoke({ pluginId: ${JSON.stringify(EXTERNAL_PLUGIN_ID)}, localId: ${JSON.stringify(EXTERNAL_ACTION_LOCAL_ID)} }, request.input ?? {});`,
    '  } else if (request.operation === "search") {',
    '    result = await account.machine(requireMachineId()).actions.search({ query: request.query, limit: 10 });',
    '  } else if (request.operation === "sessionStatus") {',
    `    result = await account.machine(requireMachineId()).actions.execute(${JSON.stringify(SESSION_STATUS_GET_ACTION_ID_V1)}, { sessionId: request.sessionId, live: false });`,
    '  } else if (request.operation === "sessionFlow") {',
    '    const requiredValues = [',
    '      request.workspaceDir,',
    '      request.initialMessage,',
    '      request.followUpMessage,',
    '      request.runMessage,',
    '      request.fakeClaudePath,',
    '      request.fakeClaudeLogPath,',
    '      request.fakeClaudeInvocationId,',
    '      request.fakeClaudeSessionId,',
    '    ];',
    '    if (!requiredValues.every((value) => typeof value === "string" && value.trim().length > 0)) {',
    '      throw new Error("invalid_sdk_driver_session_flow");',
    '    }',
    '    step = "discover Machine";',
    '    const machine = account.machine(await discoverMachineId());',
    '    step = "read Agent inventory";',
    '    const inventory = await machine.actions.agents.backends.list({ includeDisabled: true });',
    '    if (!inventory.items.some((agent) => agent.agentId === "claude")) {',
    '      throw new Error("packed_sdk_agent_inventory_missing_claude");',
    '    }',
    '    step = "spawn Session";',
    '    const session = await machine.sessions.spawn({',
    '      directory: { kind: "path", path: request.workspaceDir },',
    '      agent: "claude",',
    '      initialMessage: request.initialMessage,',
    '      environmentVariables: {',
    '        // Test controls cross the public spawn boundary; the daemon has none.',
    '        HAPPIER_CLAUDE_PATH: request.fakeClaudePath,',
    '        HAPPIER_E2E_FAKE_CLAUDE_LOG: request.fakeClaudeLogPath,',
    '        HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: request.fakeClaudeInvocationId,',
    '        HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: request.fakeClaudeSessionId,',
    '      },',
    '    });',
    '    try {',
    '      step = "wait for initial Session turn";',
    `      await session.waitForIdle({ timeoutSeconds: ${PACKED_SDK_SESSION_TIMEOUT_SECONDS} });`,
    '      step = "send Session follow-up";',
    '      await session.send(request.followUpMessage);',
    '      step = "wait for Session follow-up";',
    `      await session.waitForIdle({ timeoutSeconds: ${PACKED_SDK_SESSION_TIMEOUT_SECONDS} });`,
    '      step = "start Run";',
    '      const startedRun = await machine.actions.execute("execution.run.start", {',
    '        sessionId: session.id,',
    '        intent: "agent",',
    '        instructions: "Say hello, then wait for the next Run message.",',
    '        backendTarget: { kind: "backend", backendId: "claude", sourceKind: "built_in" },',
    '        permissionMode: "read_only",',
    '        retentionPolicy: "resumable",',
    '        runClass: "long_lived",',
    '        ioMode: "request_response",',
    '      });',
    '      if (isHappierActionApprovalRequestCreated(startedRun)) {',
    '        throw Object.assign(new Error("Run start requires approval"), { code: "packed_sdk_run_approval_required" });',
    '      }',
    '      const run = session.runs.get(startedRun.runId);',
    '      try {',
    '        step = "send Run message";',
    `        const reply = await run.sendAndWait(request.runMessage, { timeoutSeconds: ${PACKED_SDK_SESSION_TIMEOUT_SECONDS} });`,
    '        step = "read Session and Run history";',
    '        result = {',
    '          sessionId: session.id,',
    '          transcript: await session.history({ limit: 10 }),',
    '          runReply: reply,',
    '          runHistory: await run.history({ limit: 10 }),',
    '        };',
    '      } finally {',
    '        await run.stop();',
    '      }',
    '    } finally {',
    '      await session.stop();',
    '    }',
    '  } else {',
    '    throw new Error("unknown_sdk_driver_operation");',
    '  }',
    '  console.log(JSON.stringify({ ok: true, result }));',
    '} catch (error) {',
    '  const candidate = error && typeof error === "object" ? error : {};',
    '  console.log(JSON.stringify({',
    '    ok: false,',
    '    step,',
    '    ...(typeof candidate.code === "string" ? { code: candidate.code } : {}),',
    '    ...(typeof candidate.status === "number" ? { status: candidate.status } : {}),',
    '  }));',
    '} finally {',
    '  await account.close();',
    '}',
    '',
  ].join('\n'), 'utf8');
  return driverPath;
}

async function installPackedSdkConsumer(params: Readonly<{
  testDir: string;
  sdkCandidateTarballPath: string | null;
  signal: AbortSignal;
}>): Promise<PackedSdkConsumer> {
  const packageDir = resolve(join(params.testDir, 'packed-sdk'));
  const consumerDir = resolve(join(params.testDir, 'sdk-consumer'));
  await Promise.all([
    mkdir(packageDir, { recursive: true }),
    mkdir(consumerDir, { recursive: true }),
  ]);

  const tarballPath = params.sdkCandidateTarballPath ?? await (async () => {
    // The regular source test packs its own sandbox artifact. Candidate validation
    // instead consumes the exact tarball supplied by the release-validation owner.
    const packed = await exportPackSandboxTarball({
      monorepoRoot: repoRootDir(),
      packageRelDir: 'packages/sdk',
      destinationDir: packageDir,
    });
    expect(packed.package).toMatchObject({ name: '@happier-dev/sdk' });
    const tarballName = requireNonEmptyString(packed.tarball?.name, 'SDK tarball name');
    expect(tarballName).toMatch(/\.tgz$/u);
    return resolve(join(packageDir, tarballName));
  })();

  await writeFile(join(consumerDir, 'package.json'), JSON.stringify({
    name: 'external-packed-sdk-consumer',
    private: true,
    type: 'module',
  }, null, 2) + '\n', 'utf8');
  const npmInstallStdoutPath = join(consumerDir, 'npm-install.stdout.log');
  const npmInstallStderrPath = join(consumerDir, 'npm-install.stderr.log');
  await runLoggedCommand({
    command: 'npm',
    args: ['install', '--ignore-scripts', '--no-audit', '--no-fund', tarballPath],
    cwd: consumerDir,
    env: process.env,
    stdoutPath: npmInstallStdoutPath,
    stderrPath: npmInstallStderrPath,
    timeoutMs: null,
    abortSignal: params.signal,
  });

  const driverPath = await writePackedSdkDriver({ consumerDir });
  return {
    consumerDir,
    driverPath,
    logPaths: [npmInstallStdoutPath, npmInstallStderrPath],
    sdkCandidateTarballPath: params.sdkCandidateTarballPath,
  };
}

async function runPackedSdkBasicExample(params: Readonly<{
  consumer: PackedSdkConsumer;
  endpoint: string;
  token: string;
  machineId: string;
  workspaceDir: string;
  logPrefix: string;
}>): Promise<void> {
  const examplePath = resolve(
    params.consumer.consumerDir,
    'node_modules',
    '@happier-dev',
    'sdk',
    'examples',
    'basic',
    'index.ts',
  );
  const stdoutPath = join(params.consumer.consumerDir, `${params.logPrefix}.stdout.log`);
  const stderrPath = join(params.consumer.consumerDir, `${params.logPrefix}.stderr.log`);
  params.consumer.logPaths.push(stdoutPath, stderrPath);
  const tsxLoader = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
  await runLoggedCommand({
    command: process.execPath,
    args: ['--import', tsxLoader, examplePath],
    cwd: params.workspaceDir,
    env: {
      ...externalConsumerEnv({
        endpoint: params.endpoint,
        token: params.token,
        workspaceDir: params.workspaceDir,
      }),
      HAPPIER_AGENT_ID: 'claude',
      HAPPIER_MACHINE_ID: params.machineId,
    },
    stdoutPath,
    stderrPath,
    timeoutMs: PACKED_SDK_SESSION_FLOW_DRIVER_TIMEOUT_MS,
  });
  expect((await readFile(stdoutPath, 'utf8')).trim()).toMatch(/^FAKE_CLAUDE_OK_\d+$/u);
}

function createFakeClaudeSessionTurnSentinel(origin: 'server' | 'local' | 'cli'): FakeClaudeSessionTurnSentinel {
  const fakeClaudeSessionId = `external-sdk-${origin}-${randomUUID()}`;
  return {
    fakeClaudeInvocationId: `fake-claude-invocation-${fakeClaudeSessionId}`,
    fakeClaudeSessionId,
    initialMessage: `Say hello, then wait. [${fakeClaudeSessionId}:turn:1]`,
    followUpMessage: `Please confirm that you are finished. [${fakeClaudeSessionId}:turn:2]`,
  };
}

async function assertFakeClaudeSessionTurnSentinel(params: Readonly<{
  logPath: string;
  sentinel: FakeClaudeSessionTurnSentinel;
}>): Promise<void> {
  const events = parseJsonRecords(await readFile(params.logPath, 'utf8').catch(() => ''));
  expect(events).toContainEqual(expect.objectContaining({
    type: 'invocation',
    mode: 'sdk',
    invocationId: params.sentinel.fakeClaudeInvocationId,
  }));
  const userTexts = events
    .filter((event) => event.type === 'sdk_stdin' && event.invocationId === params.sentinel.fakeClaudeInvocationId)
    .flatMap((event) => typeof event.userText === 'string' ? [event.userText] : []);
  expect(userTexts.some(text => text.includes(params.sentinel.initialMessage)), 'Agent received the initial Session message').toBe(true);
  expect(userTexts.some(text => text.includes(params.sentinel.followUpMessage)), 'Agent received the follow-up Session message').toBe(true);
}

async function runPackedSdkSessionFlow(params: Readonly<{
  consumer: PackedSdkConsumer;
  endpoint: string;
  token: string;
  fakeClaudeLogPath: string;
  fakeClaudePath: string;
  fakeClaudeSentinel: FakeClaudeSessionTurnSentinel;
  workspaceDir: string;
  logPrefix: string;
  machineId?: string;
}>): Promise<Readonly<{
  sessionId: string;
  transcript: unknown;
}>> {
  const runMessage = `Run message for ${params.fakeClaudeSentinel.fakeClaudeInvocationId}`;
  const response = await runExternalSdkDriver({
    consumer: params.consumer,
    endpoint: params.endpoint,
    token: params.token,
    request: {
      endpoint: params.endpoint,
      operation: 'sessionFlow',
      workspaceDir: params.workspaceDir,
      ...(params.machineId ? { machineId: params.machineId } : {}),
      fakeClaudePath: params.fakeClaudePath,
      fakeClaudeLogPath: params.fakeClaudeLogPath,
      fakeClaudeInvocationId: params.fakeClaudeSentinel.fakeClaudeInvocationId,
      fakeClaudeSessionId: params.fakeClaudeSentinel.fakeClaudeSessionId,
      initialMessage: params.fakeClaudeSentinel.initialMessage,
      followUpMessage: params.fakeClaudeSentinel.followUpMessage,
      runMessage,
    },
    logPrefix: params.logPrefix,
    timeoutMs: PACKED_SDK_SESSION_FLOW_DRIVER_TIMEOUT_MS,
  });
  if (!response.ok) {
    throw new Error(`Packed SDK session flow failed at ${response.step ?? 'driver setup'} (${response.code ?? 'unknown'})`);
  }
  const result = asRecord(response.result);
  if (!result || !Object.hasOwn(result, 'transcript')
    || !Object.hasOwn(result, 'runReply') || !Object.hasOwn(result, 'runHistory')) {
    throw new Error('Packed SDK session flow did not return Session history, a Run reply, and Run history');
  }
  expect(result.runReply).toMatchObject({
    status: 'replied',
    outcome: { kind: 'answer', text: expect.stringContaining('FAKE_CLAUDE_OK_') },
  });
  const runHistory = JSON.stringify(result.runHistory);
  expect(runHistory).toContain(runMessage);
  expect(runHistory).toContain('FAKE_CLAUDE_OK_');
  expect(runHistory).not.toContain(params.fakeClaudeSentinel.followUpMessage);
  return {
    sessionId: requireNonEmptyString(result.sessionId, 'session-flow session id'),
    transcript: result.transcript,
  };
}

async function runFirstClassCliSessionFlow(params: Readonly<{
  terminal: TestAuth;
  cliLaunchSpec: CliTestLaunchSpec;
  env: NodeJS.ProcessEnv;
  fakeClaudeLogPath: string;
  fakeClaudePath: string;
  fakeClaudeSentinel: FakeClaudeSessionTurnSentinel;
  logDir: string;
  machineId: string;
  serverUrl: string;
  token: string;
  workspaceDir: string;
}>): Promise<FirstClassCliSessionFlowResult> {
  const logPaths: string[] = [];
  const cliEnv: NodeJS.ProcessEnv = {
    ...params.env,
    ...params.cliLaunchSpec.env,
    HAPPIER_TOKEN: params.token,
  };
  const invokeRaw = async (
    logPrefix: string,
    args: string[],
    timeoutMs = 120_000,
    options: Readonly<{ explicitApiToken?: string }> = {},
  ) => {
    const stdoutPath = join(params.logDir, `${logPrefix}.stdout.log`);
    const stderrPath = join(params.logDir, `${logPrefix}.stderr.log`);
    logPaths.push(stdoutPath, stderrPath);
    const invocationEnv = { ...cliEnv };
    if (options.explicitApiToken) delete invocationEnv.HAPPIER_TOKEN;
    await runLoggedCommand({
      command: params.cliLaunchSpec.command,
      args: [
        ...params.cliLaunchSpec.args,
        '--server-url',
        params.serverUrl,
        ...(options.explicitApiToken ? ['--api-token', options.explicitApiToken] : []),
        ...args,
      ],
      cwd: params.cliLaunchSpec.cwd ?? params.logDir,
      env: invocationEnv,
      stdoutPath,
      stderrPath,
      timeoutMs,
    });
    return await readFile(stdoutPath, 'utf8');
  };
  const invoke = async (
    logPrefix: string,
    args: string[],
    timeoutMs = 120_000,
    options: Readonly<{ explicitApiToken?: string }> = {},
  ) => {
    return parseSingleJsonRecord(
      await invokeRaw(logPrefix, args, timeoutMs, options),
      `First-class CLI ${logPrefix}`,
    );
  };

  const historyHelp = await invokeRaw('cli-first-class-history-help', ['history', '--help']);
  expect(historyHelp).toContain('happier history <session-id-or-prefix-or-tag>');
  expect(historyHelp).not.toContain('happier session');

  const spawned = await invoke('cli-first-class-spawn', [
    'spawn',
    '--path',
    params.workspaceDir,
    '--agent',
    'claude',
    '--machine-id',
    params.machineId,
    '--env',
    `HAPPIER_CLAUDE_PATH=${params.fakeClaudePath}`,
    '--env',
    `HAPPIER_E2E_FAKE_CLAUDE_LOG=${params.fakeClaudeLogPath}`,
    '--env',
    `HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID=${params.fakeClaudeSentinel.fakeClaudeInvocationId}`,
    '--env',
    `HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID=${params.fakeClaudeSentinel.fakeClaudeSessionId}`,
    params.fakeClaudeSentinel.initialMessage,
    '--json',
  ]);
  expect(spawned).toMatchObject({
    v: 1,
    ok: true,
    kind: 'session_create',
    data: { created: true },
  });
  const spawnedData = asRecord(spawned.data);
  const spawnedSession = asRecord(spawnedData?.session);
  const sessionId = requireNonEmptyString(spawnedSession?.id, 'first-class CLI spawned session id');
  const uniqueSessionPrefix = sessionId.slice(0, 12);
  if (uniqueSessionPrefix.length !== 12) {
    throw new Error('First-class CLI spawned session id is too short for a unique-prefix probe');
  }

  let followProcess: SpawnedProcess | null = null;
  let followHome: HttpRequestRecordingProxy | undefined;
  let flowFailed = false;
  try {
    const initialIdle = await invoke('cli-first-class-wait-initial', [
      'session',
      'wait',
      sessionId,
      '--timeout',
      String(PACKED_SDK_SESSION_TIMEOUT_SECONDS),
      '--json',
    ], PACKED_SDK_SESSION_TIMEOUT_SECONDS * 1_000 + 30_000);
    expect(initialIdle).toMatchObject({
      v: 1,
      ok: true,
      kind: 'session_wait',
      data: { sessionId, idle: true },
    });

    const followStdoutPath = join(params.logDir, 'cli-first-class-history-follow.stdout.log');
    const followStderrPath = join(params.logDir, 'cli-first-class-history-follow.stderr.log');
    logPaths.push(followStdoutPath, followStderrPath);
    const followProxy = await startHttpRequestRecordingProxy({ targetBaseUrl: params.serverUrl });
    followHome = followProxy;
    const followerHomeDir = join(params.logDir, 'cli-history-follower-home');
    await seedCliAuthForTestAccount({
      cliHome: followerHomeDir,
      serverUrl: followProxy.baseUrl,
      auth: params.terminal,
      mode: 'dataKey',
    });
    const followerEnv: NodeJS.ProcessEnv = {
      ...cliEnv,
      HAPPIER_HOME_DIR: followerHomeDir,
      HAPPIER_SERVER_URL: followProxy.baseUrl,
      HAPPIER_WEBAPP_URL: followProxy.baseUrl,
    };
    delete followerEnv.HAPPIER_TOKEN;
    followProcess = spawnLoggedProcess({
      command: params.cliLaunchSpec.command,
      args: [
        ...params.cliLaunchSpec.args,
        '--server-url',
        followProxy.baseUrl,
        'history',
        uniqueSessionPrefix,
        '--follow',
        '--jsonl',
      ],
      cwd: params.cliLaunchSpec.cwd ?? params.logDir,
      env: followerEnv,
      stdoutPath: followStdoutPath,
      stderrPath: followStderrPath,
    });
    // The follower reads the Home's current tail after its observation starts.
    // Send only after that read has completed, so the new input is after its cursor.
    const tailPath = buildSessionMessagesPath({ sessionId, scope: 'main', limit: 1 });
    await waitFor(() => {
      if (followProcess?.child.exitCode != null || followProcess?.child.signalCode != null) {
        throw new Error('First-class CLI history follower exited before reading the starting cursor');
      }
      return followProxy.entries().some((entry) =>
        entry.method === 'GET' && entry.path === tailPath
        && entry.statusCode === 200 && entry.endedAtMs !== null && entry.error === null
      );
    }, { timeoutMs: 120_000, intervalMs: 100, failFast: true, context: 'first-class history --follow tail' });

    const sent = await invoke('cli-first-class-send', [
      'send',
      uniqueSessionPrefix,
      params.fakeClaudeSentinel.followUpMessage,
      '--json',
    ]);
    expect(sent).toMatchObject({
      v: 1,
      ok: true,
      kind: 'session_send',
      data: { sessionId },
    });

    const followUpIdle = await invoke('cli-first-class-wait-follow-up', [
      'session',
      'wait',
      uniqueSessionPrefix,
      '--timeout',
      String(PACKED_SDK_SESSION_TIMEOUT_SECONDS),
      '--json',
    ], PACKED_SDK_SESSION_TIMEOUT_SECONDS * 1_000 + 30_000);
    expect(followUpIdle).toMatchObject({
      v: 1,
      ok: true,
      kind: 'session_wait',
      data: { sessionId, idle: true },
    });

    await waitFor(async () => {
      const output = await readFile(followStdoutPath, 'utf8');
      const records = parseJsonRecords(output);
      return records.length === output.split(/\r?\n/u).filter((line) => line.trim()).length
        && JSON.stringify(records).includes(params.fakeClaudeSentinel.followUpMessage);
    }, { timeoutMs: 45_000, intervalMs: 100, context: 'first-class history --follow input' });
    await followProcess.stop('SIGINT');
    followProcess = null;
    await followProxy.stop();
    followHome = undefined;

    const firstClassHistoryRaw = await invokeRaw('cli-first-class-history', [
      'history',
      uniqueSessionPrefix,
      '--tail',
      '10',
      '--json',
    ]);
    const history = parseSingleJsonRecord(firstClassHistoryRaw, 'First-class CLI cli-first-class-history');
    expect(history).toMatchObject({
      v: 1,
      ok: true,
      kind: 'session_history',
      data: { sessionId, messages: expect.any(Array) },
    });
    const historyData = asRecord(history.data);
    if (!historyData || !Array.isArray(historyData.messages)) {
      throw new Error('First-class CLI history did not return messages');
    }

    const nestedHistoryRaw = await invokeRaw('cli-nested-history', [
      'session',
      'history',
      uniqueSessionPrefix,
      '--tail',
      '10',
      '--json',
    ]);
    expect(nestedHistoryRaw).toBe(firstClassHistoryRaw);

    const compactHistory = await invokeRaw('cli-first-class-history-compact', [
      'history',
      uniqueSessionPrefix,
      '--tail',
      '10',
    ]);
    expect(compactHistory).toContain('agent: FAKE_CLAUDE_OK_2');
    expect(compactHistory).toContain('History fetched (');

    const delegated = await invoke('cli-first-class-delegate', [
      'delegate',
      uniqueSessionPrefix,
      'Confirm the current Agent can run a delegated task.',
      '--agent',
      'claude',
      '--permission-mode',
      'read_only',
      '--json',
    ], 120_000, { explicitApiToken: params.token });
    expect(delegated).toMatchObject({
      v: 1,
      ok: true,
      kind: 'session_delegate_start',
      data: {
        sessionId,
        results: expect.arrayContaining([
          expect.objectContaining({ key: expect.stringContaining('claude'), ok: true }),
        ]),
      },
    });

    return { sessionId, transcript: historyData.messages, logPaths };
  } catch (error) {
    flowFailed = true;
    throw error;
  } finally {
    const cleanup = await Promise.allSettled([
      (async () => {
        try {
          await followProcess?.stop('SIGINT');
        } finally {
          await followHome?.stop();
        }
      })(),
      (async () => {
        const stopped = await invoke('cli-first-class-stop', ['stop', uniqueSessionPrefix, '--json']);
        expect(stopped).toMatchObject({
          v: 1,
          ok: true,
          kind: 'session_stop',
          data: { sessionId },
        });
      })(),
    ]);
    const failures = cleanup.flatMap((result) => result.status === 'rejected' ? [result.reason] : []);
    if (failures.length > 0) {
      if (!flowFailed) throw new AggregateError(failures, 'CLI Session cleanup failed');
      console.warn(`CLI Session cleanup encountered ${failures.length} failure(s) after the journey failed`);
    }
  }
}

async function requestRawExternalAction(params: Readonly<{
  actionId: string;
  baseUrl: string;
  body: Readonly<Record<string, unknown>>;
  token: string;
}>) {
  return await fetchJson<unknown>(
    `${params.baseUrl}${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${encodeURIComponent(params.actionId)}`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${params.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(params.body),
      timeoutMs: 20_000,
    },
  );
}

function externalDriverEnv(params: Readonly<{
  endpoint: string;
  token: string;
  request: ExternalSdkDriverRequest;
}>): NodeJS.ProcessEnv {
  return {
    ...externalConsumerEnv({
      endpoint: params.endpoint,
      token: params.token,
      machineId: params.request.machineId,
    }),
    HAPPIER_E2E_SDK_DRIVER_REQUEST: JSON.stringify(params.request),
  };
}

async function runExternalSdkDriver(params: Readonly<{
  consumer: PackedSdkConsumer;
  endpoint: string;
  token: string;
  request: ExternalSdkDriverRequest;
  logPrefix: string;
  timeoutMs?: number;
}>): Promise<ExternalSdkDriverResult> {
  const stdoutPath = join(params.consumer.consumerDir, `${params.logPrefix}.stdout.log`);
  const stderrPath = join(params.consumer.consumerDir, `${params.logPrefix}.stderr.log`);
  params.consumer.logPaths.push(stdoutPath, stderrPath);
  await runLoggedCommand({
    command: process.execPath,
    args: [params.consumer.driverPath],
    cwd: params.consumer.consumerDir,
    env: externalDriverEnv(params),
    stdoutPath,
    stderrPath,
    timeoutMs: params.timeoutMs ?? 60_000,
  });
  return parseExternalSdkDriverResult(await readFile(stdoutPath, 'utf8'));
}

async function readMarkerLines(markerPath: string): Promise<string[]> {
  return (await readFile(markerPath, 'utf8').catch(() => ''))
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
}

type ApiTokenAuthor = Readonly<{ baseUrl: string; homeId: string; auth: TestAuth; accountMode: 'plain' | 'e2ee' }>;

async function prepareApiTokenCreate(author: ApiTokenAuthor, value: string): Promise<AccountApiTokensCreateHttpInputV1> {
  const accountId = readAccountIdFromToken(author.auth.token);
  if (!accountId) throw new Error('Expected the test Account ID');
  const tokenId = randomUUID();
  const label = await prepareCliPrivateLabel({
    endpoint: author.baseUrl,
    token: author.auth.token,
    accountId,
    accountMode: author.accountMode,
    homeId: author.homeId,
    recipientCensusPath: PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH,
    ...(author.accountMode === 'e2ee' ? { readXWingPublicKey: () => readOwnAccountXWingPublicKey({
      encryption: { type: 'legacy', secret: author.auth.accountSigningSeed },
    }) } : {}),
    binding: { entity: 'account_api_token', field: 'label', id: tokenId },
    value,
  });
  return { tokenId, label };
}

async function requestApiTokenCreate(params: Readonly<{
  baseUrl: string;
  token: string;
  input: AccountApiTokensCreateHttpInputV1;
}>) {
  return await fetchJson<unknown>(`${params.baseUrl}${ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(params.input),
    timeoutMs: 20_000,
  });
}

async function issueApiToken(author: ApiTokenAuthor, input: AccountApiTokensCreateHttpInputV1) {
  const response = await requestApiTokenCreate({ baseUrl: author.baseUrl, token: author.auth.token, input });
  const body = AccountApiTokensCreateActionOutputV1Schema.safeParse(response.data);
  if (response.status !== 200 || !body.success) {
    const refusal = AccountApiTokensServerErrorV1Schema.safeParse(response.data);
    throw new Error(`Present-user API token create failed (status=${response.status}, code=${refusal.success ? refusal.data.error : 'unrecognized_response'})`);
  }
  return body.data;
}

async function createApiToken(author: ApiTokenAuthor, label: string) {
  const issued = await issueApiToken(author, await prepareApiTokenCreate(author, label));
  return { token: issued.token, tokenId: issued.apiToken.tokenId };
}

async function createEncryptionCapableApiToken(author: ApiTokenAuthor, label: string) {
  const accountId = readAccountIdFromToken(author.auth.token);
  const credentials = buildTestAccountCliAuthCredentials({ auth: author.auth, mode: 'dataKey' });
  if (author.accountMode !== 'e2ee' || !accountId || !('encryption' in credentials)) {
    throw new Error('Encryption opt-in requires the enrolled test Account');
  }
  const accountRecipient = await readOwnAccountXWingPublicKey({
    encryption: { type: 'legacy', secret: author.auth.accountSigningSeed },
  });
  if (!accountRecipient) throw new Error('Enrolled test Account has no content recipient');
  const prepared = await prepareApiTokenCreate(author, label);
  const context = {
    serverIdentityId: author.homeId,
    accountId,
    tokenId: prepared.tokenId,
    contentPublicKey: credentials.encryption.publicKey,
    accountXWingPublicKey: encodeBase64(accountRecipient, 'base64url'),
  };
  const wrappingSecret = randomBytes(32);
  const contentRoot = deriveAccountContentRootV2(author.auth.accountSigningSeed);
  try {
    const access = await wrapApiTokenEncryptionAccessV2({
      context, wrappingSecret, contentRoot, contentPrivateKey: author.auth.accountMachineKey, randomBytes,
    });
    const issued = await issueApiToken(author, { ...prepared, encryption: { access } });
    expect(issued.apiToken.hasEncryptionAccess).toBe(true);
    expect(issued.apiToken.tokenId).toBe(context.tokenId);
    return {
      token: formatAccountApiTokenCredentialV1({
        bearer: issued.token, serverIdentityId: context.serverIdentityId, accountId,
        contentPublicKey: context.contentPublicKey, accountXWingPublicKey: context.accountXWingPublicKey,
        wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      }),
      tokenId: issued.apiToken.tokenId,
    };
  } finally {
    wrappingSecret.fill(0);
    contentRoot.fill(0);
  }
}

async function revokeApiToken(params: Readonly<{
  baseUrl: string;
  presentUserToken: string;
  tokenId: string;
}>): Promise<void> {
  const response = await fetchJson<unknown>(`${params.baseUrl}${ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.presentUserToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ tokenId: params.tokenId }),
    timeoutMs: 20_000,
  });
  expect(response.status).toBe(200);
  expect(asRecord(response.data)).toMatchObject({ revoked: true });
}

async function waitForMachineRegistration(params: Readonly<{
  baseUrl: string;
  token: string;
  machineId: string;
}>): Promise<void> {
  await waitFor(async () => {
    const response = await fetchJson<unknown>(`${params.baseUrl}/v1/machines`, {
      headers: {
        Authorization: `Bearer ${params.token}`,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(
          CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
        ),
      },
      timeoutMs: 10_000,
    });
    if (response.status !== 200) throw new Error(`Home Machine census returned HTTP ${response.status}`);
    if (!Array.isArray(response.data)) return false;
    return response.data.some((value) => asRecord(value)?.id === params.machineId);
  }, {
    timeoutMs: 60_000,
    intervalMs: 200,
    context: 'daemon machine registration',
  });
}

async function installReviewedPackedPlugin(params: Readonly<{
  testDir: string;
  daemonHomeDir: string;
  cliLaunchSpec: CliTestLaunchSpec;
  serverBaseUrl: string;
  markerPath: string;
}>): Promise<void> {
  const pluginRoot = resolve(join(params.testDir, 'external-action-plugin'));
  const archivePath = resolve(join(params.testDir, 'external-action-plugin.happier-plugin.tgz'));
  await mkdir(pluginRoot, { recursive: true });
  await writeFile(join(pluginRoot, 'package.json'), JSON.stringify({
    name: '@acme/external-action-live-fixture',
    version: '1.0.0',
    type: 'module',
    keywords: ['happier-plugin'],
    happier: { manifest: '.happier-plugin/plugin.json' },
    files: ['.happier-plugin', 'daemon.mjs'],
  }, null, 2) + '\n', 'utf8');
  await writeLocalExtensionPackageFixture({
    pluginRoot,
    manifest: createLocalExtensionPackageManifest({
      pluginId: EXTERNAL_PLUGIN_ID,
      displayName: 'External Action Live Fixture',
      description: 'Packed external Action fixture for the dual-origin SDK gate',
      contributes: {
        actions: [createPluginActionContribution({
          actionId: EXTERNAL_ACTION_LOCAL_ID,
          title: 'Inspect',
          description: 'Writes an exact-once marker when a reviewed Action is executed',
        })],
      },
    }),
    daemonModuleContents: [
      'import { appendFile } from "node:fs/promises";',
      '',
      'export async function activate(api) {',
      `  api.actions.register(${JSON.stringify(EXTERNAL_ACTION_LOCAL_ID)}, async (input) => {`,
      `    await appendFile(${JSON.stringify(params.markerPath)}, input.marker + "\\n", "utf8");`,
      '    return { input: input ?? null };',
      '  });',
      '}',
      '',
    ].join('\n'),
  });
  const packed = await packLocalPlugin({ locator: pluginRoot, outPath: archivePath });
  expect(packed.ok, packed.ok ? '' : packed.diagnostics.map((entry) => entry.message).join('\n')).toBe(true);
  if (!packed.ok) throw new Error('Packed plugin fixture was rejected');

  const installed = await runCliJson({
    testDir: params.testDir,
    cliHomeDir: params.daemonHomeDir,
    cliLaunchSpec: params.cliLaunchSpec,
    serverUrl: params.serverBaseUrl,
    webappUrl: params.serverBaseUrl,
    env: process.env,
    label: 'reviewed-plugin-install',
    acceptedExitCodes: [1],
    args: [
      'actions', 'invoke', 'plugins.install',
      '--kind', 'archive', '--path', packed.archivePath, '--integrity', packed.archiveIntegrity,
      '--yes', '--json',
    ],
  });
  expect(installed).toMatchObject({
    ok: true,
    data: {
      outcome: 'applied',
      change: {
        kind: 'committed',
        pluginId: EXTERNAL_PLUGIN_ID,
        desiredGeneration: expect.any(String),
        appliedGeneration: expect.any(String),
      },
    },
  });
}

async function assertTokensAbsentFromLogs(params: Readonly<{
  tokens: readonly string[];
  paths: readonly string[];
}>): Promise<void> {
  for (const path of params.paths) {
    const content = await readFile(path, 'utf8').catch(() => '');
    for (const token of params.tokens) {
      if (content.includes(token)) {
        throw new Error('API token leaked into a daemon or server process log');
      }
    }
  }
}

function readSpawnFixtureErrorCode(value: unknown): string | null {
  for (const schema of [ExternalActionHttpErrorCodeSchema, MachineAccessRefusalCodeV1Schema,
    SpawnSessionErrorCodeSchema, SessionInputAdmissionRejectionCodeV1Schema]) {
    const parsed = schema.safeParse(value);
    if (parsed.success) return parsed.data;
  }
  return ['invalid_parameters', 'unsupported_action', 'action_disabled', 'permission_denied', 'forbidden',
    'invalid_action_output', 'account_settings_content_invalid'].find(code => code === value)
    ?? readUnexpectedActionErrorDiagnosticV1({ code: value }).errorCode;
}

function describeSpawnFixtureCause(cause?: ActionFailureCauseV1) {
  if (!cause) return undefined;
  return {
    phase: ['dispatch', 'execution_authorization', 'rpc.admission.machine', 'external_action.envelope_admission',
      SESSION_SPAWN_NEW_ACTION_ID_V1].find(phase => phase === cause.phase) ?? null,
    errorClass: cause.errorClass,
    errorCode: readSpawnFixtureErrorCode(cause.errorCode),
    httpStatus: cause.httpStatus,
  };
}

function describeSpawnFixtureReply({ statusCode, responseBody }: RecordedHttpProxyRequest) {
  if (!responseBody?.complete || responseBody.truncated) return { statusCode, reply: 'unavailable' };
  let body: unknown;
  try { body = JSON.parse(responseBody.text); } catch { return { statusCode, reply: 'invalid_json' }; }
  const envelope = ExternalActionResponseEnvelopeV1Schema.safeParse(body);
  if (!envelope.success) {
    const httpRefusal = ExternalActionHttpErrorSchema.safeParse(body);
    if (!httpRefusal.success) return { statusCode, reply: 'unrecognized' };
    const refusal = httpRefusal.data;
    return {
      statusCode, reply: 'http_refusal', code: 'code' in refusal ? refusal.code : refusal.error,
      authorizationRefusal: 'authorizationRefusal' in refusal ? refusal.authorizationRefusal : undefined,
      cause: describeSpawnFixtureCause('failureCause' in refusal ? refusal.failureCause : undefined),
    };
  }
  const execution = envelope.data.execution;
  if (!execution.ok) {
    const spawn = SessionSpawnNewActionResultV1Schema.safeParse(execution.details);
    const refusal = spawn.success && spawn.data.type === 'error' && spawn.data.code === execution.errorCode
      ? spawn.data : undefined;
    const machine = MachineAvailabilityDiagnosticV1Schema.safeParse(execution.details);
    return {
      statusCode, reply: 'action_refused', code: refusal?.code ?? readSpawnFixtureErrorCode(execution.errorCode),
      effectAttempted: execution.effectAttempted,
      ...(refusal ? { sessionSpawn: { retryable: refusal.retryable,
        incompatibleTarget: 'incompatibleTarget' in refusal ? refusal.incompatibleTarget?.reason : undefined,
        launch: 'launchError' in refusal && refusal.launchError ? {
          code: readSpawnFixtureErrorCode(refusal.launchError.code),
          isolation: refusal.launchError.agentIsolationRefusal?.reason,
          currentness: refusal.launchError.currentnessFailure?.reason,
          childExitCode: refusal.launchError.childExit?.code,
        } : undefined,
        receiptIncludesSessionId: 'sessionId' in refusal && refusal.sessionId !== undefined,
      } } : {}),
      machine: machine.success ? machine.data.reason : undefined,
      cause: describeSpawnFixtureCause(execution.failureCause),
    };
  }
  const result = SessionSpawnNewActionResultV1Schema.safeParse(execution.result);
  if (!result.success) return { statusCode, reply: 'invalid_spawn_result' };
  if (result.data.type === 'error') return {
    statusCode, reply: 'spawn_error', code: result.data.code,
    cause: describeSpawnFixtureCause('failureCause' in result.data ? result.data.failureCause : undefined),
  };
  if (result.data.type === 'pending') return { statusCode, reply: 'pending', outcome: result.data.outcome };
  const initialInput = result.data.initialInput;
  return { statusCode, reply: result.data.disposition, initialInput: initialInput.status,
    ...(initialInput.status === 'rejected' ? { code: initialInput.code } : {}) };
}

// Recover fixed boundary markers before the test runner removes the daemon log.
async function readSpawnFixtureDaemonTail(path?: string): Promise<string[]> {
  if (!path) return [];
  try {
    const file = await open(path, 'r');
    try {
      const { size } = await file.stat();
      const tail = Buffer.alloc(Math.min(size, 64 * 1024));
      const { bytesRead } = await file.read(tail, 0, tail.length, size - tail.length);
      return tail.toString('utf8', 0, bytesRead).split('\n').slice(0, -1).reverse();
    } finally {
      await file.close();
    }
  } catch {
    // Diagnostic file failures must preserve the real refusal.
    return [];
  }
}

async function readSpawnFixtureDaemonStage(path?: string, requestId?: string): Promise<string | null> {
  if (!requestId) return null;
  const knownStages = [
    'daemon.admitted_envelope', 'encryption_resolution.begin', 'encryption_resolution.end',
    'target_resolution.begin', 'target_resolution.end', 'target_resolution.threw',
    'effect_root_currentness.begin', 'effect_root_currentness.end',
    'action_execution.begin', 'action_execution.phase', 'action_execution.end', 'action_execution.threw',
  ];
  for (const line of await readSpawnFixtureDaemonTail(path)) {
    const json = /^\[\d{2}:\d{2}:\d{2}\.\d{3}\] \[external-action-stage\] (\{.*\})\s*$/u.exec(line)?.[1];
    if (!json) continue;
    const entry = parseJsonRecords(json)[0];
    if (entry?.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || entry.rootRequestId !== requestId) continue;
    const stage = knownStages.find(candidate => candidate === entry.stage);
    if (stage) return stage;
  }
  return null;
}

async function readOptedInSpawnAdmission(path: string | undefined, sessionId: string) {
  let settledCreation: 'created' | 'rejoined' | undefined;
  let inputRefusal: { status: 'rejected' | 'outcomeUnknown'; code: string } | undefined;
  for (const line of await readSpawnFixtureDaemonTail(path)) {
    const match = /\] (\[Session launch\] Phase timing|\[WARN\] \[SESSION SPAWN\] Initial input admission (?:did not accept the message|failed)) (\{.*\})(?: \[session [^\]]+\])?\s*$/u.exec(line);
    if (!match) continue;
    const entry = parseJsonRecords(match[2])[0];
    if (entry?.sessionId !== sessionId) continue;
    if (match[1] === '[Session launch] Phase timing' && entry.phase === 'spawn_requester_session_settlement'
      && (entry.disposition === 'created' || entry.disposition === 'rejoined')) {
      settledCreation ??= entry.disposition;
    }
    if (match[1].startsWith('[WARN]') && (entry.status === 'rejected' || entry.status === 'outcomeUnknown')) {
      const code = SessionInputAdmissionRejectionCodeV1Schema.safeParse(entry.code);
      if (code.success) inputRefusal ??= { status: entry.status, code: code.data };
    }
  }
  return { settledCreation: settledCreation ?? null, inputRefusal: inputRefusal ?? null };
}

async function createPlainSourceRetryAccount(baseUrl: string) {
  const auth = await createTestAccountRecoveryAuth(baseUrl, await createTestAuth(baseUrl));
  const currentness = await fetchJson<unknown>(`${baseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`, {
    headers: { Authorization: `Bearer ${auth.token}` },
  });
  expect(currentness.status).toBe(200);
  expect(AccountEncryptionCurrentnessResponseSchema.parse(currentness.data).mode).toBe('plain');
  return { auth, terminal: await createTestTerminalAuth(baseUrl, auth) };
}

async function readOptedInRunnerProgress(params: Readonly<{
  daemon: StartedDaemon;
  baseUrl: string;
  presentUserToken: string;
}>, sessionId: string) {
  const { httpPort, controlToken } = params.daemon.state;
  const [runnerTracked, home, exitFiles, launch] = await Promise.all([
    daemonControlPostJson<{ children: { happySessionId: string }[] }>({ port: httpPort, controlToken, path: '/list' })
      .then(reply => reply.status === 200 ? reply.data.children.some(child => child.happySessionId === sessionId) : null)
      .catch(() => null),
    fetchSessionV2(params.baseUrl, params.presentUserToken, sessionId).then(session => ({
      active: session.active,
      pendingCount: session.pendingCount ?? null,
      latestTurnStatus: session.latestTurnStatus,
      issue: session.lastRuntimeIssue ? {
        code: session.lastRuntimeIssue.code,
        phase: session.lastRuntimeIssue.failureCause?.phase,
        reason: session.lastRuntimeIssue.failureCause?.failureReason,
      } : null,
    })).catch(() => null),
    readdir(join(params.daemon.happyHomeDir, 'logs', 'session-exit')).catch(() => []),
    readOptedInSpawnAdmission(params.daemon.state.daemonLogPath, sessionId),
  ]);
  return {
    runnerTracked, home, launch,
    boundRunnerExitObserved: exitFiles.some(name => name.startsWith(`session-${sessionId}-pid-`) && name.endsWith('.json')),
    unboundRunnerExitObserved: exitFiles.some(name => /^session-unknown-pid-\d+\.json$/u.test(name)),
  };
}

async function assertSourceSdkSessionCreation(params: Readonly<{
  baseUrl: string;
  mode: NonNullable<typeof sourceRetryMode>;
  presentUserToken: string;
  token: string;
  machineId: string;
  workspaceDir: string;
  fakeClaudePath: string;
  fakeClaudeLogPath: string;
  daemon: StartedDaemon;
}>): Promise<void> {
  const readHomeSessions = async () => {
    const [current, archived] = await Promise.all([
      fetchSessionsV2(params.baseUrl, params.presentUserToken),
      fetchSessionsV2(params.baseUrl, params.presentUserToken, { archivedOnly: true }),
    ]);
    expect(current.hasNext).toBe(false);
    expect(archived.hasNext).toBe(false);
    return [...current.sessions, ...archived.sessions];
  };
  expect((await readHomeSessions()).length, 'Home should start with zero Sessions').toBe(0);
  // The core slow runner resolves the source SDK's real Node HTTP exchange.
  const { connect, HappierActionError, HappierSessionInitialInputError, HappierSessionSpawnError, HappierTransportError } =
    await import('../../../../packages/sdk/src/index.public');
  const describeSdkFailure = (error: unknown) => {
    const { errorClass, errorCode, httpStatus } = readUnexpectedActionErrorDiagnosticV1(error);
    const initialInput = error instanceof HappierSessionInitialInputError ? error.result.initialInput : undefined;
    return {
      errorClass, errorCode, httpStatus,
      ...(error instanceof HappierSessionSpawnError ? { result: error.result.type } : {}),
      ...(initialInput ? {
        initialInput: initialInput.status,
        code: 'code' in initialInput ? readSpawnFixtureErrorCode(initialInput.code) : undefined,
      } : {}),
    };
  };
  const sentinel = createFakeClaudeSessionTurnSentinel('server');
  // Choose an executable with its own observation path so an opt-in launch can be
  // distinguished from the daemon's inherited fake Claude even if log settings are lost.
  const optedInClaude = params.mode === 'e2ee-opt-in' ? await createIsolatedFakeClaudeControlShim({
    testDir: join(dirname(params.fakeClaudeLogPath), 'opted-in-claude'),
    captureEnvironmentKeys: [],
    logFullStdin: true,
  }) : undefined;
  const fakeClaudeLogPath = optedInClaude?.logPath ?? params.fakeClaudeLogPath;
  // Claude's frame can include additional context. Count the complete authored message,
  // including repeats within one frame.
  const firstInputCount = (text: unknown) => typeof text === 'string'
    ? text.split(sentinel.initialMessage).length - 1
    : 0;
  const readFakeClaudeFirstInput = async (logPath = fakeClaudeLogPath) => {
    const raw = await readFile(logPath, 'utf8').catch((error: unknown) => {
      if (asRecord(error)?.code === 'ENOENT') return undefined;
      throw error;
    });
    const events = raw === undefined ? [] : parseJsonRecords(raw);
    const invocations = events.filter(event => event.type === 'invocation' && event.mode === 'sdk');
    const userInputs = events.filter(event => event.type === 'sdk_stdin' && event.hasUserText === true);
    const matchesInvocation = (event: Readonly<Record<string, unknown>>) =>
      event.invocationId === sentinel.fakeClaudeInvocationId;
    return {
      logReadable: raw !== undefined,
      sdkInvocations: invocations.length,
      expectedInvocations: invocations.filter(matchesInvocation).length,
      sdkUserInputs: userInputs.length,
      expectedInvocationUserInputs: userInputs.filter(matchesInvocation).length,
      exactFirstInputs: userInputs.reduce((total, event) => total + firstInputCount(event.userText), 0),
    };
  };
  const input = {
    directory: { kind: 'path', path: params.workspaceDir },
    agent: 'agent:happier.agent.claude/claude',
    initialMessage: sentinel.initialMessage,
    environmentVariables: {
      // The opt-in executable writes its own log. If launch instead uses the daemon's
      // inherited fake, that executable can report to the separate inherited log.
      ...(optedInClaude ? { HAPPIER_CLAUDE_PATH: optedInClaude.executablePath }
        : params.mode === 'plain' ? {
          HAPPIER_CLAUDE_PATH: params.fakeClaudePath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG: params.fakeClaudeLogPath,
          HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN: '1',
        } : {}),
      HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID: sentinel.fakeClaudeInvocationId,
      HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID: sentinel.fakeClaudeSessionId,
    },
  } satisfies HappierSessionSpawnInput;
  const spawnPath = `${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${encodeURIComponent(SESSION_SPAWN_NEW_ACTION_ID_V1)}`;
  const isSpawn = (request: Readonly<{ method: string; path: string }>) =>
    request.method === 'POST' && request.path === spawnPath;
  const first: { observation: string; requestId?: string; committed?: { sessionId: string; requestId: string } } = {
    observation: 'no_spawn_reply',
  };
  let droppedProtectedReply = false;
  const proxy: HttpRequestRecordingProxy = await startHttpRequestRecordingProxy({
    targetBaseUrl: params.baseUrl,
    captureRequestBody: params.mode === 'e2ee' ? false : isSpawn,
    captureResponseBody: params.mode === 'plain' ? isSpawn : false,
    beforeForwardResponse: request => {
      if (params.mode !== 'e2ee-opt-in' || droppedProtectedReply || !isSpawn(request) || request.statusCode !== 200) return;
      droppedProtectedReply = true;
      // Home sent its response headers. Close the downstream connection before forwarding any bytes.
      proxy.dropConnections();
    },
    rewriteResponseBody: params.mode !== 'plain' ? undefined : {
      when: request => first.observation === 'no_spawn_reply' && isSpawn(request),
      rewrite: (_request, upstreamBody) => {
        first.observation = 'invalid_json_reply';
        let body: unknown;
        try {
          body = JSON.parse(upstreamBody);
        } catch {
          return upstreamBody;
        }
        const envelope = ExternalActionResponseEnvelopeV1Schema.safeParse(body);
        first.observation = 'invalid_spawn_envelope';
        if (!envelope.success || envelope.data.actionId !== SESSION_SPAWN_NEW_ACTION_ID_V1 || !envelope.data.requestId) {
          return upstreamBody;
        }
        first.requestId = envelope.data.requestId;
        first.observation = 'action_refused';
        if (!envelope.data.execution.ok) return upstreamBody;
        const result = SessionSpawnNewActionResultV1Schema.safeParse(envelope.data.execution.result);
        first.observation = 'invalid_spawn_result';
        if (!result.success) return upstreamBody;
        first.observation = result.data.type === 'error' ? result.data.code : result.data.type;
        if (result.data.type !== 'success') return upstreamBody;
        first.observation = `${result.data.disposition}/${result.data.initialInput.status}`;
        if (result.data.disposition !== 'created') return upstreamBody;
        first.committed = { sessionId: result.data.sessionId, requestId: envelope.data.requestId };
        return JSON.stringify(ExternalActionResponseEnvelopeV1Schema.parse({ ...envelope.data, execution: {
          ok: true, result: { type: 'pending', retryWithSameCreationKey: true, outcome: 'unknown' },
        } }));
      },
    },
  });
  const upstreamReplies = () => proxy.entries().filter(isSpawn).slice(0, 2).map(describeSpawnFixtureReply);
  const spawnRequestIds = () => proxy.entries().filter(isSpawn).map(({ body }) => {
    if (!body?.complete || body.truncated) return undefined;
    try {
      const value: unknown = JSON.parse(body.text);
      if (params.mode === 'e2ee-opt-in') {
        const sealed = ExternalActionRequestEnvelopeV2Schema.safeParse(value);
        return sealed.success && !body.text.includes(sentinel.initialMessage) ? sealed.data.requestId : undefined;
      }
      const parsed = ExternalActionRequestEnvelopeV1Schema.safeParse(value);
      return parsed.success ? parsed.data.requestId : undefined;
    } catch {
      return undefined;
    }
  });
  let client: ReturnType<typeof connect> | undefined;
  try {
    client = connect({ endpoint: proxy.baseUrl, token: params.token });
    const sessions = client.machine(params.machineId).sessions;
    const pending = await sessions.spawn(input).catch((error: unknown) => error);
    if (params.mode === 'e2ee') {
      expect((await readHomeSessions()).length, 'Refused initial input left a Home Session').toBe(0);
      expect(proxy.count(isSpawn), 'The refused SDK call should reach Home once').toBe(1);
      const refusal = pending instanceof HappierActionError ? pending : undefined;
      // Project bounded facts before asserting, so a failed assertion omits caller input and raw error details.
      expect({
        clientRequired: refusal?.code === 'client_required',
        encryptionAccessRequired: asRecord(refusal?.details)?.requiredFact === 'api_token_encryption_access',
        noEffectAttempted: asRecord(refusal?.cause)?.effectAttempted === false,
      }).toEqual({ clientRequired: true, encryptionAccessRequired: true, noEffectAttempted: true });
      return;
    }
    let original: NonNullable<typeof first.committed>;
    let retryRequestId: string | undefined;
    if (params.mode === 'e2ee-opt-in') {
      const [sealedRequestId] = spawnRequestIds();
      const committed = await readHomeSessions();
      const [session] = committed;
      if (!droppedProtectedReply || !sealedRequestId || committed.length !== 1 || session?.encryptionMode !== 'e2ee'
        || !(pending instanceof HappierTransportError) || pending.status !== undefined) {
        throw new Error('Protected Session retry fixture did not lose a committed reply '
          + JSON.stringify({
            droppedProtectedReply,
            homeSessionCount: committed.length,
            upstreamReplies: upstreamReplies(),
            daemonStage: await readSpawnFixtureDaemonStage(params.daemon.state.daemonLogPath, sealedRequestId),
            sdkFailure: describeSdkFailure(pending),
          }));
      }
      original = { sessionId: session.id, requestId: sealedRequestId };
      retryRequestId = pending.requestId;
    } else {
      if (!first.committed || !(pending instanceof HappierSessionSpawnError) || pending.result.type !== 'pending') {
        const homeSessionCount = await readHomeSessions()
          .then(sessions => sessions.length, () => 'unavailable');
        throw new Error('SDK retry fixture did not deliver pending after a committed Session '
          + JSON.stringify({
            homeSessionCount,
            upstream: first.observation,
            upstreamReplies: upstreamReplies(),
            daemonStage: await readSpawnFixtureDaemonStage(params.daemon.state.daemonLogPath, first.requestId),
            sdkFailure: describeSdkFailure(pending),
          }));
      }
      original = first.committed;
      retryRequestId = pending.requestId;
    }

    // The original launch and first prompt must have succeeded before we retry.
    await waitForFakeClaudeUserText(fakeClaudeLogPath, text => firstInputCount(text) > 0, {
      invocationId: sentinel.fakeClaudeInvocationId,
    }).catch(async () => {
      const [daemonStage, fakeClaude, runner, inheritedFakeClaude] = await Promise.all([
        readSpawnFixtureDaemonStage(params.daemon.state.daemonLogPath, original.requestId),
        readFakeClaudeFirstInput(),
        optedInClaude ? readOptedInRunnerProgress(params, original.sessionId) : undefined,
        optedInClaude ? readFakeClaudeFirstInput(params.fakeClaudeLogPath) : undefined,
      ]);
      throw new Error('SDK retry fixture did not observe the original prompt at Claude stdin '
        + JSON.stringify({ upstreamReplies: upstreamReplies(), daemonStage, fakeClaude, runner, inheritedFakeClaude }));
    });
    const committed = await readHomeSessions();
    expect(committed.map(session => ({
      isOriginalSession: session.id === original.sessionId, encryptionMode: session.encryptionMode,
    }))).toEqual([{ isOriginalSession: true, encryptionMode: params.mode === 'plain' ? 'plain' : 'e2ee' }]);
    expect(retryRequestId === original.requestId, 'Interrupted Session creation lost the SDK request ID').toBe(true);
    const retried = await sessions.spawn(input, { requestId: retryRequestId }).catch((error: unknown) => {
      throw new Error('SDK retry failed ' + JSON.stringify({ upstreamReplies: upstreamReplies(), sdkFailure: describeSdkFailure(error) }));
    });
    expect(retried.id === original.sessionId, 'SDK retry should rejoin the committed Session').toBe(true);
    expect(spawnRequestIds().map(id => id === original.requestId)).toEqual([true, true]);
    await retried.waitForIdle({ timeoutSeconds: PACKED_SDK_SESSION_TIMEOUT_SECONDS }).catch((error: unknown) => {
      throw new Error('Retried Session did not become idle ' + JSON.stringify(describeSdkFailure(error)));
    });
    const after = await readHomeSessions();
    expect(after.map(session => session.id === original.sessionId)).toEqual([true]);
    const fakeClaude = await readFakeClaudeFirstInput();
    expect(fakeClaude.expectedInvocations, 'The Agent should launch once for the original request').toBe(1);
    expect(fakeClaude.expectedInvocationUserInputs).toBe(1);
    expect(fakeClaude.sdkInvocations).toBe(1);
    if (optedInClaude) {
      expect(await readFakeClaudeFirstInput(params.fakeClaudeLogPath)).toMatchObject({
        logReadable: true,
        sdkInvocations: 0,
      });
    }
    expect(fakeClaude.exactFirstInputs, 'The Agent should receive the original first message once').toBe(1);
  } finally {
    try { await client?.close(); } finally { await proxy.stop(); }
  }
}

describe('core e2e: packed SDK external Actions use one authenticated daemon executor through local and relay origins', () => {
  let server: StartedServer | null = null;
  let daemon: StartedDaemon | null = null;
  let pendingDaemonLaunchSpec: CliTestLaunchSpec | null = null;

  afterEach(async () => {
    await daemon?.stop().catch(() => {});
    daemon = null;
    await Promise.resolve()
      .then(() => pendingDaemonLaunchSpec?.cleanup?.())
      .catch(() => {});
    pendingDaemonLaunchSpec = null;
    await server?.stop().catch(() => {});
    server = null;
  });

  it(sourceRetryMode
    ? sourceRetryTestTitle[sourceRetryMode]
    : 'runs the packed external SDK over the server relay and local daemon, with reviewed plugin approval and bounded PAT validation', async ({ signal }) => {
    const testDir = run.testDir(`external-actions-dual-origin-${randomUUID()}`);
    const daemonHomeDir = resolve(join(testDir, 'daemon-home'));
    const daemonRuntimeDir = resolve(join(testDir, 'daemon-runtime'));
    const workspaceDir = resolve(join(testDir, 'workspace'));
    const actionMarkerPath = resolve(join(testDir, 'external-action-invocations.log'));
    await Promise.all([
      mkdir(daemonHomeDir, { recursive: true }),
      mkdir(workspaceDir, { recursive: true }),
    ]);

    const liveEnv = buildPreAttestedExternalSessionLiveEnv({
      NODE_ENV: 'test',
      ...(sourceRetryMode === 'plain' ? {
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
      } : {}),
    });
    const daemonLaunchSpec = await resolveCliTestLaunchSpec(
      {
        testDir: daemonRuntimeDir,
        env: {
          ...process.env,
          ...liveEnv,
          CI: '1',
          // Both public SDK origins use the real workspace daemon.
          HAPPIER_E2E_CLI_SNAPSHOT_NODE_MODULES_MODE: undefined,
          HAPPIER_VARIANT: 'dev',
          HAPPIER_DISABLE_CAFFEINATE: '1',
          HAPPIER_HOME_DIR: daemonHomeDir,
        },
      },
      {
        snapshotDir: resolve(join(daemonRuntimeDir, 'cli-source-snapshot')),
        preferSourceEntrypoint: true,
        skipDistIntegrityCheck: true,
      },
    );
    pendingDaemonLaunchSpec = daemonLaunchSpec;
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: liveEnv,
    });
    const features = await fetchJson<unknown>(`${server.baseUrl}/v1/features`);
    const homeId = FeaturesResponseSchema.parse(features.data).capabilities.serverIdentity.serverIdentityId;
    if (!homeId) throw new Error('Test Home did not publish its identity');
    const accountMode = sourceRetryMode === 'plain' ? 'plain' : 'e2ee';
    const { auth, terminal } = await (accountMode === 'plain'
      ? createPlainSourceRetryAccount(server.baseUrl)
      : createPqEnrolledTestAccount(server.baseUrl, homeId));
    const apiTokenAuthor = { baseUrl: server.baseUrl, homeId, auth, accountMode } satisfies ApiTokenAuthor;
    const homeUrl = server.baseUrl;
    const seeded = await (async () => {
      if (accountMode === 'plain') {
        return seedCliAuthForTestAccount({ cliHome: daemonHomeDir, serverUrl: homeUrl, auth: terminal, mode: 'tokenOnly' });
      }
      const accountId = readAccountIdFromToken(auth.token);
      if (!accountId) throw new Error('SDK recovery pairing requires an Account ID');
      return pairRecoveryMachineFixture({
        homeUrl,
        cliHome: daemonHomeDir,
        accountId,
        recoverySeed: auth.accountSigningSeed,
        login: async (args, stdin) => {
          const login = await runCliJson({
            testDir,
            cliHomeDir: daemonHomeDir,
            serverUrl: homeUrl,
            webappUrl: homeUrl,
            env: { ...process.env, ...liveEnv },
            label: 'recovery-pair',
            cliLaunchSpec: daemonLaunchSpec,
            acceptedExitCodes: [1],
            args: [...args, '--json'],
            stdin,
          });
          if (!login.ok) throw new Error('SDK recovery pairing refused');
          return login.data;
        },
      });
    })();
    const configureApiActionPolicy = async (disableSessionStatus: boolean) => upsertEncryptedAccountSettingsV2({
      baseUrl: homeUrl,
      token: auth.token,
      writePolicy: await readEncryptedAccountWritePolicy({ baseUrl: homeUrl, token: auth.token }),
      material: {
        type: 'dataKey',
        machineKey: auth.accountMachineKey,
        contentRoot: deriveAccountContentRootV2(auth.accountSigningSeed),
      },
      settings: {
        schemaVersion: 2,
        actionsSettingsV1: {
          v: 1,
          actions: {
            ...(disableSessionStatus ? {
              [SESSION_STATUS_GET_ACTION_ID_V1]: {
                enabled: true,
                disabledSurfaces: ['api'],
                disabledPlacements: [],
                approvalRequiredSurfaces: [],
              },
            } : {}),
            [EXTERNAL_ACTION_ID]: {
              enabled: true,
              disabledSurfaces: [],
              disabledPlacements: [],
              approvalRequiredSurfaces: ['api'],
            },
          },
        },
      },
    });
    if (accountMode === 'e2ee') await configureApiActionPolicy(false);
    // First-turn context can make the Agent's input longer than the fixture preview.
    const daemonDefaultClaude = !sourceRetryOnly || sourceRetryMode === 'e2ee-opt-in' ? await createIsolatedFakeClaudeControlShim({
      testDir,
      captureEnvironmentKeys: [],
      logFullStdin: !sourceRetryOnly,
    }) : undefined;
    const fakeClaudePath = daemonDefaultClaude?.executablePath ?? fakeClaudeFixturePath();
    const fakeClaudeLogPath = daemonDefaultClaude?.logPath ?? resolve(join(testDir, 'fake-claude.jsonl'));
    if (daemonDefaultClaude) await writeFile(fakeClaudeLogPath, '', { flag: 'wx', mode: 0o600 });
    const sdkCandidateTarballPath = sourceRetryOnly ? null : resolveReleaseValidationSdkTarball();
    const daemonEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ...liveEnv,
      CI: '1',
      HAPPIER_VARIANT: 'dev',
      HAPPIER_DISABLE_CAFFEINATE: '1',
      HAPPIER_HOME_DIR: daemonHomeDir,
      HAPPIER_SERVER_URL: server.baseUrl,
      HAPPIER_WEBAPP_URL: server.baseUrl,
    };
    delete daemonEnv.HAPPIER_CLAUDE_PATH;
    delete daemonEnv.HAPPIER_E2E_FAKE_CLAUDE_LOG;
    delete daemonEnv.HAPPIER_E2E_FAKE_CLAUDE_INVOCATION_ID;
    delete daemonEnv.HAPPIER_E2E_FAKE_CLAUDE_SESSION_ID;
    delete daemonEnv.HAPPY_CLAUDE_PATH;
    delete daemonEnv.HAPPY_E2E_FAKE_CLAUDE_LOG;
    delete daemonEnv.HAPPY_E2E_FAKE_CLAUDE_INVOCATION_ID;
    delete daemonEnv.HAPPY_E2E_FAKE_CLAUDE_SESSION_ID;
    // Configure the fake Agent before any external consumer can start it.
    // Configure the daemon's test fixture once so both public origins can run it, and so can a Run:
    // the environment a caller gives a Session at spawn does not reach the Runs in that Session.
    daemonEnv.HAPPIER_CLAUDE_PATH = fakeClaudePath;
    if (!daemonDefaultClaude) daemonEnv.HAPPIER_E2E_FAKE_CLAUDE_LOG = fakeClaudeLogPath;
    // startTestDaemon owns launch-spec cleanup from invocation onward, including startup failure.
    pendingDaemonLaunchSpec = null;
    daemon = await startTestDaemon({
      testDir: daemonRuntimeDir,
      happyHomeDir: daemonHomeDir,
      env: daemonEnv,
      cliLaunchSpec: daemonLaunchSpec,
      requireMachineControlReady: sourceRetryOnly,
    });
    await waitForMachineRegistration({
      baseUrl: server.baseUrl,
      token: auth.token,
      machineId: seeded.machineId,
    });
    const primaryPat = await (sourceRetryMode === 'e2ee-opt-in'
      ? createEncryptionCapableApiToken(apiTokenAuthor, 'dual-origin SDK encryption opt-in')
      : createApiToken(apiTokenAuthor, 'dual-origin SDK primary'));
    if (sourceRetryMode) {
      await assertSourceSdkSessionCreation({
        baseUrl: server.baseUrl, mode: sourceRetryMode, presentUserToken: auth.token, token: primaryPat.token,
        machineId: seeded.machineId, workspaceDir, fakeClaudePath, fakeClaudeLogPath,
        daemon,
      });
      return;
    }
    const sessionPat = await createEncryptionCapableApiToken(apiTokenAuthor, 'dual-origin SDK Session content');
    const consumer = await installPackedSdkConsumer({ testDir, sdkCandidateTarballPath, signal });

    // No daemon address or machine id is supplied here. The packed test-owned
    // consumer must discover the current machine through the Account server then relay.
    const serverFakeClaudeSentinel = createFakeClaudeSessionTurnSentinel('server');
    const serverSession = await runPackedSdkSessionFlow({
      consumer,
      endpoint: server.baseUrl,
      token: sessionPat.token,
      workspaceDir,
      fakeClaudePath,
      fakeClaudeLogPath,
      fakeClaudeSentinel: serverFakeClaudeSentinel,
      logPrefix: 'server-basic',
    });
    await assertFakeClaudeSessionTurnSentinel({
      logPath: fakeClaudeLogPath,
      sentinel: serverFakeClaudeSentinel,
    });
    expect(JSON.stringify(serverSession.transcript)).toContain('FAKE_CLAUDE_OK_2');

    const localEndpoint = `http://127.0.0.1:${daemon.state.httpPort}`;
    const localFakeClaudeSentinel = createFakeClaudeSessionTurnSentinel('local');
    const localSession = await runPackedSdkSessionFlow({
      consumer,
      endpoint: localEndpoint,
      token: sessionPat.token,
      workspaceDir,
      machineId: seeded.machineId,
      fakeClaudePath,
      fakeClaudeLogPath,
      fakeClaudeSentinel: localFakeClaudeSentinel,
      logPrefix: 'local-basic',
    });
    await assertFakeClaudeSessionTurnSentinel({
      logPath: fakeClaudeLogPath,
      sentinel: localFakeClaudeSentinel,
    });
    expect(localSession.sessionId).not.toBe(serverSession.sessionId);
    expect(JSON.stringify(localSession.transcript)).toContain('FAKE_CLAUDE_OK_2');

    if (consumer.sdkCandidateTarballPath) {
      await runPackedSdkBasicExample({
        consumer,
        endpoint: localEndpoint,
        token: sessionPat.token,
        machineId: seeded.machineId,
        workspaceDir,
        logPrefix: 'local-shipped-basic-example',
      });
    }

    // A bare HTTP token has no encrypted requester context. The packaged
    // SDK flow above reads Agent inventory with an encryption-capable token.
    const rawBackendsRequestId = `raw-backends-${randomUUID()}`;
    const serverRawBackends = await requestRawExternalAction({
      actionId: 'agents.backends.list',
      baseUrl: server.baseUrl,
      token: primaryPat.token,
      body: {
        v: 1,
        requestId: rawBackendsRequestId,
        target: { kind: 'machine', machineId: seeded.machineId },
        input: { includeDisabled: true },
      },
    });
    expect(serverRawBackends.status).toBe(200);
    expect(serverRawBackends.headers.get('cache-control')).toBe('no-store');
    expect(serverRawBackends.data).toMatchObject({
      v: 1,
      actionId: 'agents.backends.list',
      requestId: rawBackendsRequestId,
      execution: {
        ok: false,
        errorCode: 'client_required',
        details: { requiredFact: 'api_token_encryption_access' },
      },
    });
    const serverRawMalformed = await requestRawExternalAction({
      actionId: 'agents.backends.list',
      baseUrl: server.baseUrl,
      token: primaryPat.token,
      body: {
        v: 1,
        target: { kind: 'machine', machineId: seeded.machineId },
        input: { includeDisabled: true },
        authority: 'forged',
      },
    });
    expect(serverRawMalformed.status).toBe(400);
    expect(serverRawMalformed.headers.get('cache-control')).toBe('no-store');
    expect(serverRawMalformed.data).toEqual({ error: 'invalid_request', code: 'invalid_envelope' });

    const daemonRawBackends = await requestRawExternalAction({
      actionId: 'agents.backends.list',
      baseUrl: localEndpoint,
      token: primaryPat.token,
      body: {
        v: 1,
        requestId: rawBackendsRequestId,
        input: { includeDisabled: true },
      },
    });
    expect(daemonRawBackends.status).toBe(200);
    expect(daemonRawBackends.headers.get('cache-control')).toBe('no-store');
    expect(daemonRawBackends.data).toMatchObject({
      v: 1,
      actionId: 'agents.backends.list',
      requestId: rawBackendsRequestId,
      execution: {
        ok: false,
        errorCode: 'client_required',
        details: { requiredFact: 'api_token_encryption_access' },
      },
    });
    expect(daemonRawBackends.data).toEqual(serverRawBackends.data);
    const daemonRawMalformed = await requestRawExternalAction({
      actionId: 'agents.backends.list',
      baseUrl: localEndpoint,
      token: primaryPat.token,
      body: {
        v: 1,
        input: { includeDisabled: true },
        authority: 'forged',
      },
    });
    expect(daemonRawMalformed.status).toBe(400);
    expect(daemonRawMalformed.headers.get('cache-control')).toBe('no-store');
    expect(daemonRawMalformed.data).toEqual({ error: 'invalid_request', code: 'invalid_envelope' });
    expect(daemonRawMalformed.data).toEqual(serverRawMalformed.data);

    await installReviewedPackedPlugin({
      testDir,
      daemonHomeDir,
      cliLaunchSpec: daemonLaunchSpec,
      serverBaseUrl: server.baseUrl,
      markerPath: actionMarkerPath,
    });

    const localActionSearch = await runExternalSdkDriver({
      consumer,
      endpoint: localEndpoint,
      token: sessionPat.token,
      request: {
        endpoint: localEndpoint,
        machineId: seeded.machineId,
        operation: 'search',
        query: EXTERNAL_ACTION_ID,
      },
      logPrefix: 'local-contributed-action-search',
    });
    expect(localActionSearch).toMatchObject({
      ok: true,
      result: {
        actionSpecs: expect.arrayContaining([
          expect.objectContaining({ id: EXTERNAL_ACTION_ID }),
        ]),
      },
    });
    const relayActionSearch = await runExternalSdkDriver({
      consumer,
      endpoint: server.baseUrl,
      token: sessionPat.token,
      request: {
        endpoint: server.baseUrl,
        machineId: seeded.machineId,
        operation: 'search',
        query: EXTERNAL_ACTION_ID,
      },
      logPrefix: 'relay-contributed-action-search',
    });
    expect(relayActionSearch).toMatchObject({
      ok: true,
      result: {
        actionSpecs: expect.arrayContaining([
          expect.objectContaining({ id: EXTERNAL_ACTION_ID }),
        ]),
      },
    });

    const executedMarkers: string[] = [];
    for (const { endpoint, decision, logPrefix } of [
      { endpoint: localEndpoint, decision: 'approve', logPrefix: 'direct-approved-action' },
      { endpoint: homeUrl, decision: 'approve', logPrefix: 'relay-approved-action' },
      { endpoint: homeUrl, decision: 'reject', logPrefix: 'relay-rejected-action' },
    ] as const) {
      const marker = randomUUID();
      const invoked = await runExternalSdkDriver({
        consumer,
        endpoint,
        token: sessionPat.token,
        request: { endpoint, machineId: seeded.machineId, operation: 'invoke', input: { marker } },
        logPrefix,
      });
      expect(invoked, logPrefix).toMatchObject({
        ok: true,
        result: { kind: 'approval_request_created', actionId: ACTION_INVOKE_ACTION_ID_V1 },
      });
      const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(invoked.result);
      const reviewCli = {
        testDir,
        cliHomeDir: daemonHomeDir,
        cliLaunchSpec: daemonLaunchSpec,
        serverUrl: homeUrl,
        webappUrl: homeUrl,
        env: process.env,
        acceptedExitCodes: [1],
      };

      const read = await runCliJson({
        ...reviewCli,
        label: `${logPrefix}-read`,
        args: ['actions', 'invoke', APPROVAL_REQUEST_GET_ACTION_ID_V1, '--input-json', JSON.stringify({ artifactId }), '--json'],
      });
      expect(read).toMatchObject({ ok: true });
      expect(ApprovalRequestGetResultV1Schema.parse(read.data)).toMatchObject({
        artifactId,
        queryPlan: { kind: 'approval_artifact_id_lookup' },
        request: {
          kind: 'plugin_target_action',
          requestedSurface: 'api',
          qualifiedActionId: EXTERNAL_ACTION_ID,
          status: 'open',
          input: { marker },
          subjectFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/u),
        },
      });
      expect(await readMarkerLines(actionMarkerPath)).toEqual(executedMarkers);

      const decided = await runCliJson({
        ...reviewCli,
        label: `${logPrefix}-decide`,
        args: ['actions', 'invoke', APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, '--input-json', JSON.stringify({ artifactId, decision }), '--json'],
      });
      if (decision === 'approve') {
        expect(decided).toMatchObject({ ok: true, data: { status: 'executed', execution: { ok: true } } });
        executedMarkers.push(marker);
      } else {
        expect(decided).toMatchObject({ ok: true, data: { status: 'rejected' } });
      }
      expect(await readMarkerLines(actionMarkerPath)).toEqual(executedMarkers);
    }

    const cliFakeClaudeSentinel = createFakeClaudeSessionTurnSentinel('cli');
    const cliSession = await runFirstClassCliSessionFlow({
      terminal,
      cliLaunchSpec: daemonLaunchSpec,
      env: daemonEnv,
      fakeClaudeLogPath,
      fakeClaudePath,
      fakeClaudeSentinel: cliFakeClaudeSentinel,
      logDir: testDir,
      machineId: seeded.machineId,
      serverUrl: server.baseUrl,
      token: sessionPat.token,
      workspaceDir,
    });
    await assertFakeClaudeSessionTurnSentinel({
      logPath: fakeClaudeLogPath,
      sentinel: cliFakeClaudeSentinel,
    });
    expect(JSON.stringify(cliSession.transcript)).toContain('FAKE_CLAUDE_OK_2');

    // Transcript follow reads Session status during the happy-path example.
    await configureApiActionPolicy(true);
    const disabled = await runExternalSdkDriver({
      consumer,
      endpoint: localEndpoint,
      token: sessionPat.token,
      request: {
        endpoint: localEndpoint,
        machineId: seeded.machineId,
        operation: 'sessionStatus',
        sessionId: localSession.sessionId,
      },
      logPrefix: 'api-disabled',
    });
    expect(disabled).toMatchObject({ ok: false, code: 'action_disabled' });

    const patCannotManagePats = await requestApiTokenCreate({
      baseUrl: server.baseUrl,
      token: primaryPat.token,
      input: await prepareApiTokenCreate(apiTokenAuthor, 'must-not-mint-from-pat'),
    });
    expect(patCannotManagePats.status).toBe(403);
    const refusal = AccountApiTokensServerErrorV1Schema.safeParse(patCannotManagePats.data);
    expect(refusal.success ? refusal.data.error : null).toBe('present_user_required');

    const cachedPat = await createApiToken(apiTokenAuthor, 'dual-origin cache-expiry');
    const warmDirect = await runExternalSdkDriver({
      consumer,
      endpoint: localEndpoint,
      token: cachedPat.token,
      request: {
        endpoint: localEndpoint,
        machineId: seeded.machineId,
        operation: 'sessionStatus',
        sessionId: serverSession.sessionId,
      },
      logPrefix: 'cache-warm-direct',
    });
    // The bearer-only token reaches the encrypted-settings prerequisite.
    expect(warmDirect).toMatchObject({ ok: false, code: 'client_required' });
    await revokeApiToken({
      baseUrl: server.baseUrl,
      presentUserToken: auth.token,
      tokenId: cachedPat.tokenId,
    });
    const revokedAtServer = await runExternalSdkDriver({
      consumer,
      endpoint: server.baseUrl,
      token: cachedPat.token,
      request: {
        endpoint: server.baseUrl,
        machineId: seeded.machineId,
        operation: 'sessionStatus',
        sessionId: serverSession.sessionId,
      },
      logPrefix: 'cache-revoked-server',
    });
    expect(revokedAtServer).toMatchObject({ ok: false, code: 'invalid_token', status: 401 });
    const revokedAtDaemon = await runExternalSdkDriver({
      consumer,
      endpoint: localEndpoint,
      token: cachedPat.token,
      request: {
        endpoint: localEndpoint,
        machineId: seeded.machineId,
        operation: 'sessionStatus',
        sessionId: serverSession.sessionId,
      },
      logPrefix: 'cache-revoked-direct',
    });
    // Home also refuses fresh execution authorization for the direct request.
    expect(revokedAtDaemon).toMatchObject({ ok: false, code: 'invalid_token', status: 401 });

    const serverLogPaths = [server.proc.stdoutPath, server.proc.stderrPath];
    await server.stop();
    server = null;
    // This is the released cache contract (60 seconds), not a test-only TTL.
    await sleep(60_250);
    const expiredWithServerDown = await runExternalSdkDriver({
      consumer,
      endpoint: localEndpoint,
      token: cachedPat.token,
      request: {
        endpoint: localEndpoint,
        machineId: seeded.machineId,
        operation: 'sessionStatus',
        sessionId: serverSession.sessionId,
      },
      logPrefix: 'cache-expired-server-down',
    });
    expect(expiredWithServerDown).toMatchObject({ ok: false, code: 'auth_unavailable', status: 503 });
    await assertTokensAbsentFromLogs({
      tokens: [primaryPat.token, sessionPat.token, cachedPat.token],
      paths: [
        ...serverLogPaths,
        daemon.proc.stdoutPath,
        daemon.proc.stderrPath,
        ...consumer.logPaths,
        ...cliSession.logPaths,
      ],
    });
  }, DUAL_ORIGIN_E2E_TIMEOUT_MS);
});
