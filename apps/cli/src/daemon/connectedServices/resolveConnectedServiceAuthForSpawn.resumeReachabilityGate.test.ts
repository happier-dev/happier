import axios from 'axios';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { mkdtemp, mkdir, rm, writeFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { resolveAgentCliOverrideEnvKey } from '@happier-dev/cli-common/agents/resolution';
import { OPENAI_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import {
  buildConnectedServiceCredentialRecord,
  QualifiedConnectedAccountGroupV4Schema,
  QualifiedConnectedAccountListResponseV4Schema,
  sealAccountScopedBlobCiphertext,
} from '@happier-dev/protocol';
import type { Credentials } from '@/persistence';
import type { ApiClient } from '@/api/api';
import { formatPiSessionDirectoryForCwd } from '@happier-dev/plugins-pi/agent/sessionFiles';
import { bindSpawnPurposeSelections, resolveQualifiedPurposeBindingSnapshotForAgentSpawn } from './requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createClaudeForegroundConnectedAccountFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.codexConnectedServices.testkit';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { validateSpawnAgentCliLaunch } from '@/daemon/spawn/resolveSpawnChildEnvironment';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { writeExecutableShim } from '@/testkit/fs/executableShim';

import {
  ConnectedServiceSpawnResumeUnreachableError,
  resolveConnectedServiceAuthForSpawn,
} from './resolveConnectedServiceAuthForSpawn';

/**
 * §2 spawn-time resume-reachability re-verify gate (K1 §2).
 *
 * The gate runs AFTER `materializeConnectedServicesForSpawn` against the REAL materialized env the
 * vendor will read, and BEFORE the spawn returns the env. It proves the TARGET (per §2 — not "hope
 * the import lands"): a genuinely-missing resumed session fails closed with a structured continuity
 * error instead of letting the spawned vendor crash resuming a missing file. A native file present
 * on disk (imported into the materialized target) is proven reachable (D8). Fresh / isolated spawns
 * are never gated.
 *
 * These exercise the real PI materializer + real filesystem. Only Account API boundaries are
 * substituted: qualified profile metadata and the sealed token credential.
 */

const PI_NATIVE_SESSION_ID = '019e461b-0000-7000-8000-000000000000';
const PI_NATIVE_SESSION_FILE = `2026-05-20T15-57-24-578Z_${PI_NATIVE_SESSION_ID}.jsonl`;
const PI_NATIVE_SESSION_CONTENT = `{"id":"${PI_NATIVE_SESSION_ID}"}\n`;

const tempDirs: string[] = [];
const materializationCleanups: Array<() => Promise<void>> = [];
let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({
    controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.pi', 'happier.agent.opencode', 'happier.voice.openai', 'happier.agent.claude'] },
  });
});
afterAll(async () => { await runtime?.dispose(); });

afterEach(async () => {
  await Promise.all(materializationCleanups.splice(0).map(cleanup => cleanup()));
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildOpenAiTokenCredentialApiAndCredentials(): Readonly<{
  api: ApiClient;
  credentials: Credentials;
  qualifiedConnectedAccountApi: NonNullable<Parameters<typeof resolveConnectedServiceAuthForSpawn>[0]['qualifiedConnectedAccountApi']>;
}> {
  const record = buildConnectedServiceCredentialRecord({
    now: 10,
    serviceId: 'openai',
    profileId: 'work',
    kind: 'token',
    token: {
      token: 'sk-openai-test',
      providerAccountId: null,
      providerEmail: null,
    },
  });

  const credentials: Credentials = {
    token: 'happy-token',
    encryption: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
  };
  if (credentials.encryption.type !== 'legacy') {
    throw new Error('test fixture expected legacy encryption');
  }

  const ciphertext = sealAccountScopedBlobCiphertext({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind: 'connected_service_credential',
    material: { type: 'legacy', secret: credentials.encryption.secret },
    payload: record,
    randomBytes: (length) => randomBytes(length),
  });

  const api = {
    getAccountEncryptionMode: async () => 'e2ee' as const,
    getConnectedServiceCredentialSealed: async (params: { serviceId: string; profileId: string }) => {
      if (params.serviceId !== 'openai' || params.profileId !== 'work') return null;
      return {
        sealed: { format: 'account_scoped_v1', ciphertext },
        metadata: { kind: 'token', providerEmail: null, providerAccountId: null, expiresAt: null },
        revisionSemantics: 'revisioned' as const,
        credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa' as const,
      };
    },
  } as unknown as ApiClient;

  const service = OPENAI_CONNECTED_ACCOUNT_SERVICE;
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service,
    accounts: [{
      ref: { service, accountId: record.profileId },
      status: 'connected', authenticationModeId: 'api-key',
      revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
      configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, scopes: [],
    }],
  });
  return { api, credentials, qualifiedConnectedAccountApi: {
    listAccounts: async ({ service: requestedService }) => {
      expect(requestedService).toEqual(service);
      return accounts;
    },
    readGroup: async () => { throw new Error('Profile-bound resume must not read an Account group'); },
  } };
}

const sharedPiAccountSettings = {
  connectedServicesProviderStateSharingSettingsV1: {
    v: 1,
    defaults: { configMode: 'linked', stateMode: 'isolated' },
    byAgentId: { pi: { stateMode: 'shared' } },
    acknowledgedRisksByAgentId: {},
  },
} as const;

const openAiBindings = {
  v: 1,
  bindingsByServiceId: {
    openai: { source: 'connected', profileId: 'work' },
  },
} as const;

async function writeNativePiSessionFile(params: Readonly<{
  piAgentDir: string;
  cwd: string;
}>): Promise<string> {
  const encodedCwdDir = formatPiSessionDirectoryForCwd(params.cwd);
  const nativeSessionsDir = join(params.piAgentDir, 'sessions', encodedCwdDir);
  await mkdir(nativeSessionsDir, { recursive: true });
  const path = join(nativeSessionsDir, PI_NATIVE_SESSION_FILE);
  await writeFile(path, PI_NATIVE_SESSION_CONTENT);
  return path;
}

async function callSpawn(params: Readonly<{
  cwd: string;
  piAgentDir?: string | null;
  vendorResumeId?: string | null;
  resumeReachabilityRequired?: boolean;
  candidatePersistedSessionFile?: string | null;
}>) {
  const baseDir = await makeTempDir('happier-pi-gate-base-');
  const activeServerDir = await makeTempDir('happier-pi-gate-server-');
  const { api, credentials, qualifiedConnectedAccountApi } = buildOpenAiTokenCredentialApiAndCredentials();
  const { owner } = createForegroundPurposeOwnerFixture({
    consumer: { pluginId: 'happier.agent.pi', localId: 'pi' },
    service: { pluginId: 'happier.voice.openai', localId: 'openai' },
    accountId: 'work',
    // Account materialization is the boundary; native-home relocation and continuity remain real.
    materializeAccount: async ({ request }) => {
      if (request.kind !== 'environment') throw new Error('Unexpected PI Account materialization kind');
      return { kind: 'environment', env: { OPENAI_API_KEY: 'sk-openai-test' } };
    },
  });

  const result = await resolveConnectedServiceAuthForSpawn({
    agentId: 'pi',
    connectedServicesBindingsRaw: openAiBindings,
    materializationKey: 'pi-gate-session',
    activeServerDir,
    baseDir,
    sessionDirectory: params.cwd,
    credentials,
    api,
    qualifiedConnectedAccountApi,
    connectedAccountsOwner: owner,
    activateQualifiedPurposeBindings: snapshot => owner.activateSessionPurposeBindings({
      sessionId: 'pi-gate-session', purposes: snapshot.purposes, bindings: snapshot.bindings,
    }),
    accountSettings: sharedPiAccountSettings,
    processEnv: {
      ...process.env,
      ...(params.piAgentDir ? { PI_CODING_AGENT_DIR: params.piAgentDir } : { PI_CODING_AGENT_DIR: '' }),
    },
    vendorResumeId: params.vendorResumeId ?? null,
    resumeReachabilityRequired: params.resumeReachabilityRequired ?? false,
    candidatePersistedSessionFile: params.candidatePersistedSessionFile ?? null,
    resolveQualifiedPurposeBindingSnapshot: (bindings) =>
      resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
        agentId: 'pi',
        bindings,
        contributions: runtime.registry.contributes,
      }),
  });
  if (result) materializationCleanups.push(async () => {
    await result.materializationPurposeLease?.dispose();
    await result.cleanupOnExit?.();
  });
  return result;
}

describe('resolveConnectedServiceAuthForSpawn §2 resume-reachability gate', () => {
  it('resumes a guest OpenCode Session through the same Machine-selected executable that opened it', async () => {
    const root = await makeTempDir('happier-opencode-guest-resume-');
    const cwd = join(root, 'project');
    const home = join(root, 'owner');
    const fallbackBin = join(root, 'fallback-bin');
    await Promise.all([mkdir(cwd), mkdir(home), mkdir(fallbackBin)]);
    const agentId = 'opencode';
    const vendorResumeId = 'ses_fixture_private_session';
    const script = writeAcpTestAgentScript({ dir: root, fileName: 'fixture.mjs', source: `
      import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
      import { join } from 'node:path';
      import { createInterface } from 'node:readline';
      const [dataHome, command] = process.argv.slice(2);
      const stateFile = join(dataHome, 'session.json');
      if (command === 'open-fixture') {
        mkdirSync(dataHome, { recursive: true });
        writeFileSync(stateFile, JSON.stringify({ sessionId: ${JSON.stringify(vendorResumeId)}, cwd: process.cwd() }));
        process.exit(0);
      }
      if (command !== 'acp' || process.env.OWNER_PRIVATE_FIXTURE) process.exit(1);
      for await (const line of createInterface({ input: process.stdin })) {
        const { id, method, params } = JSON.parse(line);
        if (id === undefined) continue;
        const state = existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, 'utf8')) : null;
        const response = method === 'initialize' ? { result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } }
          : method === 'session/load' && state?.sessionId === params.sessionId && state.cwd === params.cwd ? { result: {} }
          : { error: { code: -32000, message: 'Session missing from this native store' } };
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\\n');
      }
    ` });
    const writeWrapper = (dir: string, binary: string, dataHome: string) => writeExecutableShim({ dir,
      fileName: process.platform === 'win32' ? `${binary}.cmd` : binary,
      contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${script}" "${dataHome}" %*\r\nexit /b %errorlevel%\r\n`
        : `#!/bin/sh\nexec "${process.execPath}" "${script}" "${dataHome}" "$@"\n`,
    });
    const override = await writeWrapper(root, 'opencode-private', join(root, 'private-native-store'));
    await writeWrapper(fallbackBin, 'opencode', join(root, 'fallback-native-store'));
    const processEnv = { PATH: fallbackBin, HOME: home, USERPROFILE: home,
      [resolveAgentCliOverrideEnvKey(agentId)]: override, OWNER_PRIVATE_FIXTURE: 'machine-owner-only' };
    const admitted = await validateSpawnAgentCliLaunch({ agentId, options: { directory: cwd }, processEnv,
      allowNativeAccountCredentials: false, pluginRuntimeRegistry: runtime.registry });
    if (!admitted.ok || !admitted.launchSpec) throw new Error('Fixture OpenCode executable was not admitted');
    const { command, args, resolvedPath } = admitted.launchSpec;
    expect(resolvedPath).toBe(override);
    execFileSync(command, [...args, 'open-fixture'], { cwd, env: processEnv });

    const { api, credentials, qualifiedConnectedAccountApi } = buildOpenAiTokenCredentialApiAndCredentials();
    const { owner } = createForegroundPurposeOwnerFixture({
      consumer: { pluginId: 'happier.agent.opencode', localId: agentId }, service: OPENAI_CONNECTED_ACCOUNT_SERVICE,
      accountId: 'work', purpose: 'openai-api-key',
      materializeAccount: async () => ({ kind: 'environment', env: { OPENAI_API_KEY: 'synthetic-selected-key' } }),
    });
    const resume = async (id: string) => {
      const auth = await resolveConnectedServiceAuthForSpawn({
        agentId, connectedServicesBindingsRaw: openAiBindings, materializationKey: 'opencode-guest-session',
        activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), sessionDirectory: cwd,
        credentials, api, qualifiedConnectedAccountApi, connectedAccountsOwner: owner,
        activateQualifiedPurposeBindings: snapshot => owner.activateSessionPurposeBindings({
          sessionId: 'opencode-guest-session', purposes: snapshot.purposes, bindings: snapshot.bindings,
        }),
        processEnv, allowNativeAccountState: false, vendorResumeId: id, resumeReachabilityRequired: true,
        resolveQualifiedPurposeBindingSnapshot: bindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId, bindings, contributions: runtime.registry.contributes,
        }),
      });
      await auth?.materializationPurposeLease?.dispose();
      await auth?.cleanupOnExit?.();
      return auth?.targetMaterializedRoot;
    };

    await expect(resume(vendorResumeId)).resolves.toBeTruthy();
    await expect(resume('ses_fixture_missing_session')).rejects.toMatchObject({
      errorCode: 'provider_session_state_unavailable_for_resume',
      reason: 'opencode_resume_unreachable',
    });
  });

  it('surfaces the shared continuity error taxonomy on a genuine miss', async () => {
    const cwd = await makeTempDir('happier-pi-gate-project-taxonomy-');
    const piAgentDir = await makeTempDir('happier-pi-gate-native-empty-tax-');

    const error = await callSpawn({
      cwd,
      piAgentDir,
      vendorResumeId: PI_NATIVE_SESSION_ID,
      resumeReachabilityRequired: true,
    }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConnectedServiceSpawnResumeUnreachableError);
    const gateError = error as ConnectedServiceSpawnResumeUnreachableError;
    expect(gateError.errorCode).toBe('provider_session_state_unavailable_for_resume');
    expect(gateError.failurePhase).toBe('continuity');
    expect(gateError.agentId).toBe('pi');
    expect(gateError.vendorResumeId).toBe(PI_NATIVE_SESSION_ID);
    // PI searched its declared store and the conversation is not there.
    expect(gateError.conversationGone).toBe(true);
  });

  it('does not gate a spawn when shared-state continuity is not required (isolated)', async () => {
    const cwd = await makeTempDir('happier-pi-gate-project-isolated-');
    const piAgentDir = await makeTempDir('happier-pi-gate-native-isolated-');

    const result = await callSpawn({
      cwd,
      piAgentDir,
      vendorResumeId: PI_NATIVE_SESSION_ID,
      resumeReachabilityRequired: false,
    });
    expect(result).not.toBeNull();
  });

  it('does not gate a fresh (no vendor resume reference) spawn', async () => {
    const cwd = await makeTempDir('happier-pi-gate-project-fresh-');
    const piAgentDir = await makeTempDir('happier-pi-gate-native-fresh-');

    const result = await callSpawn({
      cwd,
      piAgentDir,
      vendorResumeId: null,
      resumeReachabilityRequired: true,
    });
    expect(result).not.toBeNull();
  });

  it('passes the gate when the native PI session file exists and is imported into the materialized target', async () => {
    const cwd = await makeTempDir('happier-pi-gate-project-native-hit-');
    const piAgentDir = await makeTempDir('happier-pi-gate-native-hit-src-');
    await writeNativePiSessionFile({ piAgentDir, cwd });

    const result = await callSpawn({
      cwd,
      piAgentDir,
      vendorResumeId: PI_NATIVE_SESSION_ID,
      resumeReachabilityRequired: true,
    });
    expect(result).not.toBeNull();
    // The native file must have been imported into the materialized target the vendor reads.
    const encodedCwdDir = formatPiSessionDirectoryForCwd(cwd);
    const importedPath = join(result!.env.PI_CODING_AGENT_DIR, 'sessions', encodedCwdDir, PI_NATIVE_SESSION_FILE);
    await expect(stat(importedPath).then((s) => s.isFile())).resolves.toBe(true);
  });

  it('degrades a stale absolute persisted-session-file hint to the native id+cwd search (D8), never hard-failing', async () => {
    const cwd = await makeTempDir('happier-pi-gate-project-d8-');
    const piAgentDir = await makeTempDir('happier-pi-gate-native-d8-src-');
    await writeNativePiSessionFile({ piAgentDir, cwd });

    // A persisted absolute path recorded on another machine that does not exist here. Per D8 this is
    // a fast-path hint only; its staleness must fall through to the native id+cwd search and still
    // prove reachable, not hard-fail.
    const stalePersistedPath = join(
      '/nonexistent-machine-root',
      'sessions',
      'whatever',
      PI_NATIVE_SESSION_FILE,
    );

    const result = await callSpawn({
      cwd,
      piAgentDir,
      vendorResumeId: PI_NATIVE_SESSION_ID,
      resumeReachabilityRequired: true,
      candidatePersistedSessionFile: stalePersistedPath,
    });
    expect(result).not.toBeNull();
  });

  it('checks declared Session state rather than failing on an obsolete cwd prerequisite', async () => {
    const piAgentDir = await makeTempDir('happier-pi-gate-native-nocwd-');

    const error = await callSpawn({
      cwd: '',
      piAgentDir,
      vendorResumeId: PI_NATIVE_SESSION_ID,
      resumeReachabilityRequired: true,
    }).then(
      () => null,
      (caught: unknown) => caught,
    );

    expect(error).toBeInstanceOf(ConnectedServiceSpawnResumeUnreachableError);
    const gateError = error as ConnectedServiceSpawnResumeUnreachableError;
    expect(gateError.errorCode).toBe('provider_session_state_unavailable_for_resume');
    expect(gateError.failurePhase).toBe('continuity');
    expect(gateError.reason).toBe('pi_session_file_not_found');
  });
});

it.each(['profile', 'pool'] as const)('admits a Session open after Claude proves its conversation is gone and keeps strict reuse closed (%s)', async (selection) => {
  const account = await createClaudeForegroundConnectedAccountFixture();
  const cwd = await makeTempDir('happier-claude-gate-project-');
  const nativeHome = await makeTempDir('happier-claude-gate-native-');
  await account.dependenciesFor(runtime.registry, cwd);
  try {
    const group = selection === 'pool' ? QualifiedConnectedAccountGroupV4Schema.parse({
      v: 1, ref: { service: account.service, groupId: 'work-pool' }, incarnation: 'claude-pool',
      displayName: 'Work pool', policy: { strategy: 'manual', autoSwitch: false },
      activeConnectedAccountId: 'work', generation: 1, runtimeStateRevision: 0, state: {},
      createdAt: 1, updatedAt: 2,
      members: [{ v: 1, connectedAccountId: 'work', priority: 0, enabled: true, state: {}, createdAt: 1, updatedAt: 2 }],
    }) : null;
    const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
      service: account.service,
      accounts: [{
        ref: { service: account.service, accountId: 'work' }, status: 'connected', authenticationModeId: 'oauth',
        revisionSemantics: 'revisioned', credentialRevision: account.revision,
        configurationReady: true, configurationRevision: 'configuration-1', scopes: [],
      }],
    });
    const params = {
      agentId: 'claude',
      connectedServicesBindingsRaw: group ? {
        v: 2, bindingsByServiceId: {
          'happier.agent.claude/claude-subscription': { source: 'connected', selection: 'group', groupId: group.ref.groupId },
        },
      } : account.connectedServices,
      ...(group ? { qualifiedConnectedAccountApi: {
        readGroup: async () => group, listAccounts: async () => accounts,
      } } : {}),
      materializationKey: 'claude-gate-session',
      activeServerDir: await makeTempDir('happier-claude-gate-server-'),
      baseDir: await makeTempDir('happier-claude-gate-materialized-'),
      sessionDirectory: cwd,
      credentials: account.credentials,
      api: account.api,
      connectedAccountsOwner: account.owner,
      activateQualifiedPurposeBindings: (snapshot, selections) => account.owner.activateSessionPurposeBindings({
        sessionId: 'claude-gate-session', purposes: snapshot.purposes,
        bindings: bindSpawnPurposeSelections(snapshot.bindings, selections),
      }),
      accountSettings: {
        connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'linked', stateMode: 'shared' },
          byAgentId: {}, acknowledgedRisksByAgentId: {},
        },
      },
      processEnv: { HOME: nativeHome, USERPROFILE: nativeHome, CLAUDE_CONFIG_DIR: nativeHome },
      vendorResumeId: '019e461b-0000-7000-8000-000000000001',
      resumeReachabilityRequired: true,
      resolveQualifiedPurposeBindingSnapshot: (bindings) =>
        resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: 'claude', bindings, contributions: runtime.registry.contributes,
        }),
    } satisfies Parameters<typeof resolveConnectedServiceAuthForSpawn>[0];
    await expect(resolveConnectedServiceAuthForSpawn(params)).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnResumeUnreachableError',
      reason: 'codex_continuation_unreachable',
      conversationGone: true,
    });
    const sessionOpen = { ...params, resumeReachabilityContext: 'session_open' as const };
    const opened = await resolveConnectedServiceAuthForSpawn(sessionOpen);
    if (opened) materializationCleanups.push(async () => {
      try { await opened.cleanupOnExit?.(); }
      finally { await opened.materializationPurposeLease?.dispose(); }
    });
    expect(opened?.env.ANTHROPIC_OAUTH_TOKEN).toBe('work-access');
  } finally { vi.mocked(axios.get).mockRestore(); }
});
