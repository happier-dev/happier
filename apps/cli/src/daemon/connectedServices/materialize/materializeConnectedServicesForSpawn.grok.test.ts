import { lstat, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';

import { afterAll, beforeAll, expect, it } from 'vitest';
import { parse, stringify } from 'smol-toml';
import type { ConnectedAccountRuntimeConfiguration } from '@happier-dev/plugin-sdk/connected-accounts';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { applyProjectedCredentialKindRestrictions, isConnectedServiceProfileOptionSelectable } from '@happier-dev/agents';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';

import type { ApiClient } from '@/api/api';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { loadEnabledBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectBuiltInContributionInputs } from '@/plugins/projection/registry/builtIn/project';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { createActionSettingsProvider } from '@/settings/actionsSettingsProvider';
import { selectGrokAuthentication } from '../../../../../../packages/plugins/grok/src/agent/acp/auth';
import { buildGrokAcpRuntimeDefinition } from '../../../../../../packages/plugins/grok/src/agent/acp/definition';
import { readGrokHostSummary, withGrokHostIndex } from '../../../../../../packages/plugins/grok/src/agent/externalSessions/agentHostStore';
import nativeGrok from '../../../../../../packages/plugins/grok/src/agent/externalSessions/__fixtures__/grok-build-2.0.15.json';
import { GROK_PREFLIGHT_SESSION_CONTROLS } from '../../../../../../packages/plugins/grok/src/agent/preflight/models';
import { serializeGrokSelectedAuth } from '../../../../../../packages/plugins/grok/src/connectedAccounts/nativeAuth';
import { buildScopedProcessEnv } from '@/utils/processEnv/buildScopedProcessEnv';
import { createConnectedAccountPurposeBindingOwner } from '../purposeBindings/ConnectedAccountPurposeBindingOwner';
import {
  resolveQualifiedPurposeBindingSnapshotForAgentSpawn,
  resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn,
} from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { materializeConnectedServicesForSpawn } from './materializeConnectedServicesForSpawn';
import { verifyResumeReachableThroughCatalog } from '../catalogHooks';
import { resolveConnectedServiceAuthForSpawn } from '../resolveConnectedServiceAuthForSpawn';
import { resolveAgentSpawnPurposeDeclarations } from '../requestAuth/agentPurposeDeclarations';
import { writeExecutableShim } from '@/testkit/fs/executableShim';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withAgentPreflightCatalog } from '@/capabilities/probes/withAgentPreflightCatalog';
import { probeAgentModelsBestEffort, resetAgentModelsProbeCacheForTests } from '@/capabilities/probes/agentModelsProbe';

let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let runtimeHome: string;
const grokAgentId = 'grok';
beforeAll(async () => {
  runtimeHome = await mkdtemp(join(tmpdir(), 'happier-grok-admission-'));
  const bundled = loadEnabledBundledPluginLocatorResult({ pluginIds: ['happier.agent.grok'] });
  const contributes = createResolvedContributionRegistry(projectBuiltInContributionInputs(projectLoadedPluginContributes({
    loadResult: { loadedPlugins: bundled.loadedPlugins, diagnosticsByPluginId: {} },
    provenance: 'first_party', admittedGraph: bundled.admittedGraph,
  }), { agentIdentity: { pluginId: 'happier.agent.grok', localId: 'grok' } }));
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController, happyHomeDir: runtimeHome,
    runtimeOptions: { pluginIds: ['happier.agent.grok'], contributes,
      scopedActionRuntime: { credentials: null, actionsSettingsProvider: createActionSettingsProvider() } } });
});

it('lists native selected-account model rows through the registered preflight', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-grok-account-catalog-'));
  const script = join(root, 'grok.cjs');
  const executableName = process.platform === 'win32' ? 'grok.cmd' : 'grok';
  const environment = createEnvKeyScope(['PATH']);
  try {
    // The native executable is the OS boundary; admission, Agent callback,
    // observation normalization and cache remain real. The native models command
    // serves selected Accounts too (61906d2de9b); ACP auth is covered by the launch controls below.
    await writeFile(script, `
      if (process.argv.includes('models')) {
        process.stdout.write('Available models:\\n  * bundled-grok (default)\\n');
      } else {
        process.exitCode = 1;
      }
    `);
    await writeExecutableShim({ dir: root, fileName: executableName, contents: process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\nexit /b %errorlevel%\r\n`
      : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n` });
    const env = { PATH: `${root}${delimiter}${process.env.PATH ?? ''}`, GROK_HOME: root };
    // The shared missing-CLI admission reads the host PATH before the scoped probe.
    environment.patch({ PATH: env.PATH });
    const probe = (materializedEnv?: Record<string, string>) => withAgentPreflightCatalog({ agentId: grokAgentId }, async context =>
      probeAgentModelsBestEffort({ agentId: grokAgentId, cwd: root, env, materializedEnv, bypassCache: true,
        catalogEntry: context.catalogEntry, registrySnapshot: context.registrySnapshot, runtimeCacheKey: context.runtimeCacheKey }));
    const nativeModels = await probe();
    if (!nativeModels.availableModels.some(model => model.id === 'bundled-grok')) {
      throw new Error(`Fake Grok native catalog unavailable: ${JSON.stringify(nativeModels)}`);
    }
    for (const mode of ['subscription', 'api-key'] as const) {
      const selected = await probe({ ...env, GROK_CONNECTED_ACCOUNT_MODE: mode,
        ...(mode === 'subscription' ? { GROK_OAUTH2_ISSUER: 'https://auth.x.ai' } : {}) });
      expect(selected).toMatchObject({ source: 'dynamic', availableModels: nativeModels.availableModels });
    }
  } finally { environment.restore(); resetAgentModelsProbeCacheForTests(); await rm(root, { recursive: true, force: true }); }
});
afterAll(async () => {
  try { await runtime?.dispose(); }
  finally { if (runtimeHome) await rm(runtimeHome, { recursive: true, force: true }); }
});

it('keeps unknown and both supported credential kinds selectable through the real Grok declaration', () => {
  const declaration = resolveAgentSpawnPurposeDeclarations({ agentId: grokAgentId, contributions: runtime.registry.contributes });
  if (!declaration) throw new Error(`Grok purpose declaration unavailable: ${JSON.stringify(runtime.registry.pluginDiagnosticsByPluginId)}`);
  const connectedAccounts = declaration.declarations.map(purpose => ({
    service: typeof purpose.service === 'string' ? { pluginId: declaration.consumer.pluginId, localId: purpose.service } : purpose.service,
    credentialKinds: purpose.credentialKinds,
  }));
  const key = buildQualifiedPluginContributionKey(connectedAccounts[0].service);
  const rows = [null, 'oauth', 'token'] as const;
  const projected = applyProjectedCredentialKindRestrictions({ connectedAccounts,
    optionsByServiceId: { [key]: rows.map((kind, index) => ({ profileId: `fake-${index}`, status: 'connected', kind })) } });
  expect(projected[key].map(option => ({ kind: option.kind, selectable: isConnectedServiceProfileOptionSelectable(option) })))
    .toEqual(rows.map(kind => ({ kind, selectable: true })));
});

it('keeps Grok native session state reachable through the registered resume hook and requires its summary', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-grok-native-resume-'));
  const id = 'fake-session-b';
  const directory = join(root, 'sessions', 'cwd-group', id);
  try {
    await mkdir(directory, { recursive: true });
    const history = join(directory, 'chat_history.jsonl');
    const summary = join(directory, 'summary.json');
    await writeFile(history, JSON.stringify({ type: 'user', content: 'fake native message' }) + '\n');
    await writeFile(summary, JSON.stringify({ info: { id, cwd: '/workspace' } }));
    const verify = () => verifyResumeReachableThroughCatalog(grokAgentId, { targetMaterializedRoot: root, vendorResumeId: id });
    await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: history,
      requiredPaths: [history, summary, directory] });
    await rm(summary);
    await expect(verify()).resolves.toMatchObject({ ok: false, reason: 'grok_session_state_not_found' });
  } finally { await rm(root, { recursive: true, force: true }); }
});

const sharedGrokStateSettings = {
  v: 1,
  defaults: { configMode: 'isolated', stateMode: 'shared' },
  byAgentId: {},
  acknowledgedRisksByAgentId: { grok: { sharedStatePrivacy: true } },
} as const;

function grokConnectedAccountFixture(accountId: string) {
  const declaration = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
    agentId: grokAgentId, contributions: runtime.registry.contributes,
  });
  const scope = declaration?.fileMaterializationPurposes[0];
  const service = scope?.serviceRefs[0];
  if (!declaration || !scope || !service) throw new Error('Grok Account declaration unavailable');
  const auth = serializeGrokSelectedAuth({ mode: 'api-key', accessToken: `fixture-${accountId}` }, { nowMs: 0 });
  const fixture = createForegroundPurposeOwnerFixture({
    consumer: scope.purpose.consumer, purpose: scope.purpose.purpose, service, accountId,
    materializeAccount: async ({ request }) => {
      if (request.kind === 'environment') return { kind: 'environment', env: { GROK_CONNECTED_ACCOUNT_MODE: 'api-key' } };
      if (request.kind === 'files') return { kind: 'files', files: { 'auth.json': Buffer.from(auth) } };
      throw new Error('Unexpected Grok Account materialization request');
    },
  });
  return { ...fixture, declaration, service };
}

async function writeGrokUnifiedSession(home: string, id: string, journal: string) {
  const directory = join(home, 'agent-host', 'sessions', id);
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, 'session.sqlite'), journal);
  await writeFile(join(directory, 'meta.json'), JSON.stringify({
    schemaVersion: 1, sessionId: id, latestRootBlobIdHex: 'a'.repeat(64),
    createdAtMs: 1, updatedAtMs: 1, workspacePaths: [],
  }));
  return directory;
}

it('admits a unified Grok Connected Account Resume only for the selected vendor Session', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-grok-unified-resume-'));
  const cleanups: Array<() => void | Promise<void>> = [];
  try {
    const native = join(root, 'machine');
    const id = 'selected-session';
    await writeGrokUnifiedSession(native, id, 'selected state');
    await writeGrokUnifiedSession(native, 'another-session', 'other state');
    const { service, owner } = grokConnectedAccountFixture('selected-account');
    const account = { service, accountId: 'selected-account' };
    const credentials = { token: 'fixture-token', encryption: { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } };
    const api = { getAccountEncryptionMode: async () => 'e2ee' } as unknown as ApiClient;
    const callSpawn = async (vendorResumeId: string) => {
      const result = await resolveConnectedServiceAuthForSpawn({
        agentId: grokAgentId,
        connectedServicesBindingsRaw: { v: 2, bindingsByServiceId: {
          [buildQualifiedPluginContributionKey(service)]: { source: 'connected', selection: 'profile', profileId: account.accountId },
        } },
        activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'),
        materializationKey: vendorResumeId, sessionDirectory: root, credentials, api,
        connectedAccountsOwner: owner,
        activateQualifiedPurposeBindings: snapshot => owner.activateSessionPurposeBindings({
          sessionId: vendorResumeId, purposes: snapshot.purposes, bindings: snapshot.bindings,
        }),
        resolveQualifiedPurposeBindingSnapshot: bindings => resolveQualifiedPurposeBindingSnapshotForAgentSpawn({
          agentId: grokAgentId, bindings, contributions: runtime.registry.contributes,
        }),
        qualifiedConnectedAccountApi: { listAccounts: async () => QualifiedConnectedAccountListResponseV4Schema.parse({
          service, accounts: [{ ref: account, status: 'connected', authenticationModeId: 'api-key',
            revisionSemantics: 'revisioned', credentialRevision: 'csr_aaaaaaaaaaaaaaaaaaaaaa',
            configurationReady: true, configurationRevision: null, kind: 'token', expiresAt: null, scopes: [], }],
        }), readGroup: async () => { throw new Error('Profile launch must not read a group'); } },
        accountSettings: { connectedServicesProviderStateSharingSettingsV1: sharedGrokStateSettings },
        processEnv: { GROK_HOME: native }, vendorResumeId, resumeReachabilityRequired: true,
      });
      if (!result?.env.GROK_HOME) throw new Error('Selected Grok home unavailable');
      cleanups.push(async () => {
        await result.materializationPurposeLease?.dispose();
        await result.cleanupOnExit?.();
      });
      return result.env.GROK_HOME;
    };
    const spawn = callSpawn(id);
    await expect(spawn).resolves.toEqual(expect.any(String));
    const home = await spawn;
    const directory = join(home, 'agent-host', 'sessions', id);
    const database = join(directory, 'session.sqlite');
    const meta = join(directory, 'meta.json');
    expect(await readFile(database, 'utf8')).toBe('selected state');
    await expect(verifyResumeReachableThroughCatalog(grokAgentId, { targetMaterializedRoot: home, vendorResumeId: id }))
      .resolves.toEqual({ ok: true, resolvedPath: database, requiredPaths: [database, meta], sqliteSnapshotPaths: [database] });
    await expect(callSpawn('absent-session')).rejects.toMatchObject({
      name: 'ConnectedServiceSpawnResumeUnreachableError', reason: 'grok_session_state_not_found', conversationGone: true,
    });
    await rm(meta);
    await expect(verifyResumeReachableThroughCatalog(grokAgentId, { targetMaterializedRoot: home, vendorResumeId: id }))
      .resolves.toEqual({ ok: false, reason: 'grok_session_state_not_found' });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

it('detaches only the admitted unified Grok Session and isolates another requester from the Machine store', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-grok-detach-unified-'));
  const leaseCleanups: Array<() => void> = [];
  const processCleanups: Array<() => Promise<void>> = [];
  let writer: ReturnType<typeof openSqliteDatabaseSync> | undefined;
  try {
    const id = 'retained-session';
    const machine = join(root, 'machine');
    const retained = join(machine, 'agent-host', 'sessions', id);
    await mkdir(retained, { recursive: true });
    const database = join(retained, 'session.sqlite');
    writer = openSqliteDatabaseSync(database);
    writer.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value BLOB)');
    writer.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const { meta, rootHex, messages } = nativeGrok.first;
    const insert = writer.prepare('INSERT INTO cursorDiskKV (key, value) VALUES (?, ?)');
    writer.exec('BEGIN');
    for (const [hash, content] of Object.entries(messages)) insert.run(`agentKv:blob:${hash}`, Buffer.from(content));
    insert.run(`agentKv:blob:${meta.latestRootBlobIdHex}`, Buffer.from(rootHex, 'hex'));
    writer.exec('COMMIT');
    await writeFile(join(retained, 'meta.json'), JSON.stringify({ ...meta, sessionId: id }));
    await writeGrokUnifiedSession(machine, 'machine-only', 'other Machine Account state');
    await writeFile(join(retained, 'unrelated-side-file'), 'not part of the proof');
    const prepare = async (accountId: string, nativeAccess: boolean, stateMode: 'shared' | 'isolated', vendorResumeId?: string) => {
      const { declaration, owner, binding } = grokConnectedAccountFixture(accountId);
      const bindingLease = owner.activateSessionPurposeBindings({ sessionId: accountId, purposes: declaration.purposes, bindings: [binding] });
      leaseCleanups.push(() => bindingLease.dispose());
      const result = await materializeConnectedServicesForSpawn({
        agentId: grokAgentId, materializationKey: accountId, purposeBindingSessionId: accountId, vendorResumeId,
        activeServerDir: join(root, accountId, 'server'), baseDir: join(root, accountId, 'materialized'),
        recordsByServiceId: new Map(), connectedAccountsOwner: owner,
        connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: [binding], requestAuthPurposeBindings: [] },
        qualifiedPurposeBindingSnapshot: { ...declaration, bindings: [binding] },
        allowNativeAccountState: nativeAccess, isAccountRuntimeCurrent: async () => true,
        processEnv: { GROK_HOME: machine }, accountSettings: { connectedServicesProviderStateSharingSettingsV1: {
          ...sharedGrokStateSettings, defaults: { configMode: 'isolated', stateMode },
        } },
      });
      if (!result?.env.GROK_HOME) throw new Error('Grok Account home unavailable');
      const { cleanupOnExit } = result;
      if (cleanupOnExit) processCleanups.push(async () => { await cleanupOnExit(); });
      return result.env.GROK_HOME;
    };
    const first = await prepare('installed-account', true, 'shared');
    const sharedStore = join(first, 'agent-host', 'sessions');
    expect((await lstat(sharedStore)).isSymbolicLink()).toBe(false);
    await processCleanups.pop()?.();
    // A retained borrowed store is the on-disk input to the real detach owner.
    await rm(sharedStore, { recursive: true });
    await symlink(join(machine, 'agent-host', 'sessions'), sharedStore, process.platform === 'win32' ? 'junction' : 'dir');
    const detached = await prepare('installed-account', true, 'isolated', id);
    const exact = join(sharedStore, id);
    expect(detached).toBe(first);
    const session = { id, dir: exact };
    const summary = await readGrokHostSummary(session);
    await expect(withGrokHostIndex(session, summary, (ids, readMessage) =>
      ids.flatMap((_, index) => readMessage(index).textParts.map(part => part.text))))
      .resolves.toContain('EXTERNAL_READER_REPLY_FIRST');
    expect((await lstat(sharedStore)).isSymbolicLink()).toBe(false);
    expect(JSON.parse(await readFile(join(exact, 'meta.json'), 'utf8')).sessionId).toBe(id);
    await expect(lstat(join(sharedStore, 'machine-only'))).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(lstat(join(exact, 'unrelated-side-file'))).rejects.toMatchObject({ code: 'ENOENT' });

    const requester = await prepare('other-requester', false, 'shared');
    expect(requester).not.toBe(detached);
    const requesterStore = join(requester, 'agent-host', 'sessions');
    await expect(lstat(join(requesterStore, id))).rejects.toMatchObject({ code: 'ENOENT' });
    const requesterSession = await writeGrokUnifiedSession(requester, id, 'retained requester Account');
    const reopened = await prepare('other-requester', false, 'shared', id);
    expect(reopened).toBe(requester);
    expect(await readFile(join(requesterSession, 'session.sqlite'), 'utf8')).toBe('retained requester Account');
    await expect(lstat(join(requesterStore, 'machine-only'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(writer.prepare('SELECT count(*) AS count FROM cursorDiskKV').get()).toMatchObject({ count: Object.keys(messages).length + 1 });
  } finally {
    writer?.close();
    for (const cleanup of processCleanups.reverse()) await cleanup();
    for (const cleanup of leaseCleanups.reverse()) cleanup();
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['subscription', 'api-key'] as const)('launches selected Grok %s B over cached A and ambient paid key C through the admitted runtime', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'happier-selected-grok-'));
  const native = join(root, 'native');
  const leases: Array<{ dispose(): void }> = [];
  const cleanups: Array<() => void | Promise<void>> = [];
  try {
    const agentId = grokAgentId;
    const declaration = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({ agentId, contributions: runtime.registry.contributes });
    if (!declaration) throw new Error(`Grok purpose declaration unavailable: ${JSON.stringify(runtime.registry.pluginDiagnosticsByPluginId)}`);
    const scope = declaration.fileMaterializationPurposes[0];
    const service = scope?.serviceRefs[0];
    if (!scope || !service) throw new Error('Grok native materialization declaration unavailable');
    const account = { service, accountId: 'fake-selected-b' };
    const binding = { purpose: scope.purpose, target: { kind: 'account' as const, account } };
    const unavailableInventory = async (): Promise<never> => { throw new Error('Unexpected account inventory I/O'); };
    const credential = { mode, accessToken: 'fake-selected-b', refreshToken: 'fake-daemon-only-refresh',
      subject: 'fake-user-b', email: 'b@example.test' };
    const owner = createConnectedAccountPurposeBindingOwner({
      store: { read: unavailableInventory, update: unavailableInventory, subscribe: () => ({ dispose() {} }) },
      selectTarget: unavailableInventory, resolveTarget: async () => ({ displayName: 'B', account }),
      projectTargetAccounts: unavailableInventory, assertTargetAccountMaterializable: unavailableInventory,
      // Sealed credential persistence is the boundary. Admission, materialization and home custody remain real.
      materializeAccount: async input => {
        const accountRuntime = await runtime.registry.resolveConnectedAccountRuntime!(input.account.service);
        if (!accountRuntime) throw new Error(`Admitted Grok account runtime unavailable: ${JSON.stringify(runtime.registry.pluginDiagnosticsByPluginId)}`);
        const configuration: ConnectedAccountRuntimeConfiguration = {
          target: { kind: 'account', account: input.account, modeId: mode === 'subscription' ? 'device' : 'api-key' },
          revision: 'fake-configuration', values: {}, getSecret: async () => null,
        };
        return runtime.registry.connectedAccountRuntimeInvoker!.invokeEstablished({
          target: { account: input.account, expectedCredentialRevision: 'fake-credential', expectedRuntimeConfigurationRevision: configuration.revision },
          operation: { kind: 'materialize', request: input.request },
          context: { account: input.account, configuration, credentials: { get: async key => key === 'xaiCredential' ? JSON.stringify(credential) : null } },
          isConfigurationCurrent: async candidate => candidate === configuration && accountRuntime.isCurrent(),
          isCredentialRevisionCurrent: async () => accountRuntime.isCurrent(), signal: input.signal,
        });
      },
    });
    await mkdir(join(native, 'sessions', 'cwd-group', 'fake-session'), { recursive: true });
    await writeFile(join(native, 'sessions', 'cwd-group', 'fake-session', 'chat_history.jsonl'), 'native-history');
    const nativeAuth = JSON.stringify({ 'cached-account-a': { key: 'fake-cached-a' } });
    await writeFile(join(native, 'auth.json'), nativeAuth);
    const config = stringify({ theme: 'dark', trust: { workspace: 'trusted' },
      auth: { preferred_method: 'api_key', auth_provider_command: 'fake-external-a' },
      grok_com_config: { preferred_method: 'api_key', auth_provider_command: 'fake-external-a', oauth2: { issuer: 'https://enterprise.example.test', client_id: 'external' } },
      model: { first: { api_key: 'fake-paid-c', env_key: 'FAKE_PAID_KEY', max_tokens: 123 } } });
    await writeFile(join(native, 'config.toml'), config);
    const inherited = { GROK_HOME: native, GROK_AUTH_PATH: join(native, 'auth.json'), XAI_API_KEY: 'fake-paid-c', GROK_AUTH: 'fake-cached-a',
      GROK_AUTH_PROVIDER_COMMAND: 'fake-external-a', GROK_OAUTH2_ISSUER: 'https://enterprise.example.test', GROK_OAUTH2_CLIENT_ID: 'fake-ambient-client' };
    const launch = async (key: string) => {
      const bindings = [binding];
      leases.push(owner.activateSessionPurposeBindings({ sessionId: key, purposes: declaration.purposes, bindings }));
      const result = await materializeConnectedServicesForSpawn({
        agentId, materializationKey: key, purposeBindingSessionId: key,
        processEnv: inherited,
        activeServerDir: join(root, 'server'), baseDir: join(root, 'materialized'), recordsByServiceId: new Map(), connectedAccountsOwner: owner,
        connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: bindings, requestAuthPurposeBindings: [] },
        qualifiedPurposeBindingSnapshot: { ...declaration, bindings },
        accountSettings: { connectedServicesProviderStateSharingSettingsV1: {
          v: 1, defaults: { configMode: 'copied', stateMode: 'shared' }, byAgentId: {}, acknowledgedRisksByAgentId: {},
        } },
      });
      if (result?.cleanupOnExit) cleanups.push(result.cleanupOnExit);
      return result;
    };
    const selected = await launch('selected');
    if (!selected?.targetMaterializedRoot) throw new Error('Selected Grok home unavailable');
    expect(selected.targetMaterializedRoot).not.toBe(native);
    const child = buildScopedProcessEnv({ baseEnv: inherited, explicitEnv: selected.env, unsetEnvKeys: selected.unsetEnvKeys });
    expect(child).not.toHaveProperty('XAI_API_KEY');
    expect(child).not.toHaveProperty('GROK_AUTH_PATH');
    expect(child).not.toHaveProperty('GROK_AUTH');
    const auth = JSON.parse(await readFile(join(child.GROK_HOME, 'auth.json'), 'utf8'));
    expect(Object.values(auth)).toEqual([expect.objectContaining({ key: 'fake-selected-b', auth_mode: mode === 'subscription' ? 'oidc' : 'api_key' })]);
    expect(JSON.stringify(auth)).not.toContain('fake-daemon-only-refresh');
    expect(parse(await readFile(join(child.GROK_HOME, 'config.toml'), 'utf8'))).toEqual({ theme: 'dark', trust: { workspace: 'trusted' },
      auth: { preferred_method: mode === 'subscription' ? 'oidc' : 'api_key' },
      grok_com_config: { preferred_method: mode === 'subscription' ? 'oidc' : 'api_key' }, model: { first: { max_tokens: 123 } } });
    expect(await realpath(join(child.GROK_HOME, 'sessions'))).toBe(await realpath(join(native, 'sessions')));
    const context = { advertisedMethodIds: ['cached_token', 'xai.api_key'], initializeMetadata: { defaultAuthMethodId: 'xai.api_key' } };
    const acpAuth = buildGrokAcpRuntimeDefinition(child).auth;
    expect(acpAuth && 'selectMethod' in acpAuth ? acpAuth.selectMethod?.(context) : undefined).toEqual({ methodId: mode === 'subscription' ? 'cached_token' : 'xai.api_key', metadata: { headless: true } });
    expect(GROK_PREFLIGHT_SESSION_CONTROLS.catalogs.selectAuthentication({
      initializeResult: { authMethods: context.advertisedMethodIds.map(id => ({ id })), _meta: context.initializeMetadata },
      probe: { accountSettings: null, environment: Object.fromEntries(Object.keys(child).map(key => [key, true])),
        nonblankEnvironment: Object.fromEntries(Object.entries(child).map(([key, value]) => [key, value.trim().length > 0])) },
    })).toEqual({ methodId: mode === 'subscription' ? 'cached_token' : 'xai.api_key', metadata: { headless: true } });
    if (mode === 'api-key') {
      expect(child).not.toHaveProperty('GROK_OAUTH2_ISSUER');
      expect(child).not.toHaveProperty('GROK_AUTH_PROVIDER_COMMAND');
      expect(await readFile(join(child.GROK_HOME!, 'happier-auth-provider.json'), 'utf8')).toBe('');
    } else {
      expect(child.GROK_OAUTH2_ISSUER).toBe('https://auth.x.ai');
      // Grok 2.x runs this through the platform shell, as here, and no longer reads an xAI entry in auth.json.
      const [shell, flag] = process.platform === 'win32' ? ['cmd', '/C'] : ['sh', '-c'];
      const printed = execFileSync(shell, [flag, child.GROK_AUTH_PROVIDER_COMMAND],
        { env: { PATH: process.env.PATH, GROK_HOME: child.GROK_HOME }, encoding: 'utf8' });
      expect(JSON.parse(printed)).toEqual({ access_token: 'fake-selected-b', issuer: 'https://auth.x.ai' });
    }
    expect(selectGrokAuthentication(context, inherited)).toMatchObject({ methodId: 'xai.api_key' });
    expect(await readFile(join(native, 'auth.json'), 'utf8')).toBe(nativeAuth);
    expect(await readFile(join(native, 'config.toml'), 'utf8')).toBe(config);
  } finally {
    for (const cleanup of cleanups) await cleanup();
    for (const lease of leases) lease.dispose();
    await rm(root, { recursive: true, force: true });
  }
});
