import { createHash } from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import { createServer, type ServerResponse, type IncomingMessage } from 'node:http';
import type { RequestOptions } from 'node:https';
import { mkdtemp, readdir, rm, access, readFile, writeFile, mkdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { managedJavaScriptRuntimeInstallDir, resolveAgentCliManagedCommandPathForRuntime, resolvePypiWheelAssetHostCompatibility, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { execFileWithDeadline, isPidPresent, ExecFileTerminationError } from '@happier-dev/cli-common/process';
import { create as createTar } from 'tar';
import type { AgentInstallJobOutcome } from '@happier-dev/protocol';
import type { AgentInstallJobUpdate } from '@happier-dev/protocol/daemon/agent-install-jobs';
import { PluginAgentContributionV2Schema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { projectAgentCliRuntimeSpec } from '@happier-dev/agents/cli/runtime';
import { PLUGIN_MANIFEST as devinManifest } from '@happier-dev/plugins-devin/manifest';
import cliTestConfig from '../../../vitest.config';
import { terminateProcessTree } from '@/processes/terminate/terminateProcessTree';
import type { ResolvedInstallableContribution } from '@/plugins/projection/registry/types';
import { createAgentInstallJobOwner as createProductionAgentInstallJobOwner, type AgentInstallJobOwner } from './agentInstallJobOwner';
import { createDaemonAdmissionDrain } from '@/daemon/lifecycle/admissionDrain';
import { fetchGitHubLatestRelease, GitHubReleaseRateLimitError } from '@happier-dev/release-runtime/github';
import { DaemonAgentInstallReadRequestSchema, DaemonAgentInstallReadResponseSchema, DaemonAgentInstallStartRequestSchema } from '@happier-dev/protocol/daemon/agent-install-jobs';

const fixtureWaitTimeout = cliTestConfig.test?.testTimeout;
if (typeof fixtureWaitTimeout !== 'number') throw new Error('CLI unit test timeout must be configured');

function createAgentInstallJobOwner(options: Parameters<typeof createProductionAgentInstallJobOwner>[0]) {
  // These fixtures own no live sessions; destructive operations require an observed runner set.
  return createProductionAgentInstallJobOwner({ readTrackedSessions: () => [], ...options });
}

test.skipIf(process.platform === 'win32')('keeps a slow follower at the current download instead of replaying every chunk', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-slow-follower-'));
  const binary = Buffer.concat([Buffer.from('#!/bin/sh\nprintf "fixture-slow 1.2.3\\n"\nexit 0\n'), Buffer.alloc(64 * 1024, 10)]);
  const server = createServer(async (_request, response) => {
    response.writeHead(200, { 'content-length': binary.length });
    for (let offset = 0; offset < binary.length; offset += 1024) {
      response.write(binary.subarray(offset, offset + 1024));
      await new Promise(resolve => setImmediate(resolve));
    }
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const spec: AgentCliRuntimeDescriptor = { id: 'fixture-slow', title: 'Fixture slow', binaryName: 'fixture-slow',
      sourcePreferenceDefault: 'managed-first', manualInstallKind: 'none', manualInstallRecipes: {}, acceptsJavaScriptFileOverride: false,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/slow', binaryName: 'fixture-slow' } };
    const owner = createAgentInstallJobOwner({ env: { NODE_ENV: process.env.NODE_ENV, HAPPIER_HOME_DIR: root, HOME: root, PATH: '' },
      readRegistry: () => registryWith(spec), installerDeps: { fetchGitHubLatestRelease: async () => ({ assets: [{
        name: `fixture-slow-${process.platform}-${process.arch}`, browser_download_url: `http://127.0.0.1:${address.port}/binary`,
        digest: `sha256:${createHash('sha256').update(binary).digest('hex')}`,
      }] }) } });
    const started = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(started.ok).toBe(true); if (!started.ok) return;
    const updates: AgentInstallJobUpdate[] = [];
    // The first update's round trip outlasts the whole install.
    const finished = outcome(owner, started.jobId);
    const read = await owner.read({ jobId: started.jobId, cursor: 0 }, undefined, { signal: new AbortController().signal,
      send: async update => { updates.push(update); if (updates.length === 1) await finished; } });
    expect(read).toMatchObject({ ok: true, done: true, outcome: { kind: 'succeeded' } });
    expect(updates).toHaveLength(2);
    expect(updates[1]!.events.filter(event => event.t === 'progress').map(event => event.bytesDone)).toEqual([binary.length]);
    expect(updates[1]!.nextCursor).toBe(read.ok ? read.nextCursor : -1);
  } finally {
    server.closeAllConnections(); server.close();
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('ordinary install refuses replacing existing managed bytes for a live Agent but permits its first acquisition', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-live-agent-repair-'));
  const binary = Buffer.from('#!/bin/sh\nprintf "fixture-live 1.2.3\\n"\n');
  const server = createServer((_request, response) => { response.writeHead(200, { 'content-length': binary.length }); response.end(binary); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const address = server.address(); if (!address || typeof address === 'string') throw new Error('Missing fixture address');
    const spec: AgentCliRuntimeDescriptor = { id: 'fixture-live', title: 'Fixture live', binaryName: 'fixture-live',
      sourcePreferenceDefault: 'managed-first', manualInstallKind: 'none', manualInstallRecipes: {}, acceptsJavaScriptFileOverride: false,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/live', binaryName: 'fixture-live' } };
    const env = { NODE_ENV: process.env.NODE_ENV, HAPPIER_HOME_DIR: root, HOME: root, PATH: '' };
    owner = createAgentInstallJobOwner({ env, readRegistry: () => registryWith(spec), readTrackedSessions: () => [{
      trackingKey: legacyPidSessionTrackingKey(process.pid), pid: process.pid, startedBy: 'daemon', spawnOptions: { directory: root,
        runtimeDescriptorV1: { v: 1, agentId: spec.id, agent: {} } },
    }], installerDeps: { fetchGitHubLatestRelease: async () => ({ assets: [{
      name: `fixture-live-${process.platform}-${process.arch}`, browser_download_url: `http://127.0.0.1:${address.port}/binary`,
      digest: `sha256:${createHash('sha256').update(binary).digest('hex')}`,
    }] }) } });
    const first = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(first.ok).toBe(true); if (!first.ok) return;
    expect(await outcome(owner, first.jobId)).toEqual({ kind: 'succeeded', version: '1.2.3' });
    await chmod(resolveAgentCliManagedCommandPathForRuntime(spec, { processEnv: env }), 0o644);
    const repair = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(repair.ok).toBe(true); if (!repair.ok) return;
    expect(await outcome(owner, repair.jobId)).toMatchObject({ kind: 'failed', code: 'in_use' });
  } finally {
    await owner?.shutdown(); server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

async function stopFixture(owner: AgentInstallJobOwner | undefined, allowTerminationFailure = false): Promise<void> {
  try {
    await owner?.shutdown();
  } catch (error) {
    if (!allowTerminationFailure || !(error instanceof ExecFileTerminationError)) throw error;
  }
}

const httpsFixture = vi.hoisted(() => ({ origin: '' }));
const releaseFixture = vi.hoisted(() => {
  const state: { release: unknown } = { release: null };
  const network = globalThis.fetch;
  // The release adapter keeps the fetch it finds when it loads. Only this repository's answer is substituted.
  globalThis.fetch = async (input, init) => String(input) === 'https://api.github.com/repos/fixture/companion/releases/latest'
    ? Response.json(state.release) : network(input, init);
  return state;
});
vi.mock('node:https', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:https')>();
  const http = await import('node:http');
  return { ...actual, request: (url: URL, options: RequestOptions, callback: (response: IncomingMessage) => void) => {
    // Only the external HTTPS transport is substituted; schema, download,
    // digest verification, extraction and promotion remain real.
    if (url.hostname !== 'agent-job-fixture.invalid') return actual.request(url, options, callback);
    if (!httpsFixture.origin) throw new Error('Missing isolated HTTPS fixture transport');
    return http.request(new URL(url.pathname, httpsFixture.origin), options, callback);
  } };
});

async function outcome(owner: AgentInstallJobOwner, jobId: string): Promise<AgentInstallJobOutcome | null> {
  let result: AgentInstallJobOutcome | null = null;
  await vi.waitFor(() => {
    const read = owner.read({ jobId, cursor: 0 });
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.done).toBe(true);
    result = read.outcome;
  }, { timeout: fixtureWaitTimeout });
  return result;
}

function registryWith(runtimeSpec: AgentCliRuntimeDescriptor) {
  // Declarative contributed manifest data, projected through the same runtime
  // descriptor owner as an installed plugin. No installer or job logic is mocked.
  return { agents: [{ id: runtimeSpec.id, runtimeSpec, pluginId: 'fixture.plugin' }], managedDependencies: [] };
}

/** An Agent a plugin declares with its own ACP command. */
const acpAgentDeclaration = {
  id: 'fixture-acp', title: 'Fixture ACP', primary: 'sessions',
  runtime: { kind: 'acp', transport: { kind: 'stdio' }, definition: { mcp: { policy: 'pass_through' } } },
  capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
} as const;

test('admits the documented lowercase Oh My Pi name using its canonical runtime identity', async () => {
  const spec: AgentCliRuntimeDescriptor = { id: 'ohMyPi', title: 'Oh My Pi', binaryName: 'omp',
    sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: {},
    acceptsJavaScriptFileOverride: false, managedInstall: null };
  const owner = createAgentInstallJobOwner({ env: { PATH: '' }, readRegistry: () => registryWith(spec) });
  try {
    const started = owner.start({ agentId: 'ohmypi', intent: 'install', consent: { vendorRecipe: false } });
    expect(started).toMatchObject({ ok: true });
    if (!started.ok) return;
    expect(owner.list()).toMatchObject({ ok: true, jobs: [expect.objectContaining({ agentId: 'ohMyPi' })] });
  } finally { await owner.shutdown(); }
});

const resetHeader = '1792364400';
const resetIso = '2026-10-18T23:00:00.000Z';
const wrongResetIso = '2026-10-19T23:00:00.000Z';

async function expectGitHubRateLimitOutcome(intent: 'install' | 'update', header: string, privateDiagnostic?: string) {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-ratelimit-'));
  const spec: AgentCliRuntimeDescriptor = {
    id: 'fixture-limit', title: 'Fixture limit', binaryName: 'fixture-limit',
    sourcePreferenceDefault: 'managed-first', acceptsJavaScriptFileOverride: false,
    manualInstallKind: 'none', manualInstallRecipes: null,
    managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/limit', binaryName: 'fixture-limit' },
  };
  const env = { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' };
  const owner = createAgentInstallJobOwner({
    env, readRegistry: () => registryWith(spec),
    installerDeps: { fetchGitHubLatestRelease: async (params) => {
      try {
        return await fetchGitHubLatestRelease({ ...params,
          fetchImpl: async () => new Response('', { status: 403, headers: {
            'x-ratelimit-remaining': '0', 'x-ratelimit-reset': header,
          } }),
        });
      } catch (error) {
        // Make the transport diagnostic disagree with its typed header result.
        if (privateDiagnostic && error instanceof GitHubReleaseRateLimitError) error.message = privateDiagnostic;
        throw error;
      }
    } },
  });
  try {
    if (intent === 'update') {
      const installedPath = resolveAgentCliManagedCommandPathForRuntime(spec, { processEnv: env });
      await mkdir(dirname(installedPath), { recursive: true });
      await writeFile(installedPath, '#!/bin/sh\nprintf "fixture-limit 1.0.0\\n"\n', { mode: 0o755 });
    }
    const started = owner.start({ agentId: spec.id, intent, consent: { vendorRecipe: false } });
    if (!started.ok) throw new Error('Expected install admission');
    const settled = await outcome(owner, started.jobId);
    expect(settled).toMatchObject({ kind: 'failed', code: 'rate_limited' });
    if (settled.kind !== 'failed') throw new Error('Expected rate limit failure');
    const read = owner.read({ jobId: started.jobId, cursor: 0 });
    expect(DaemonAgentInstallReadResponseSchema.safeParse(read).success).toBe(true);
    expect(JSON.stringify(read)).not.toContain(wrongResetIso);
    expect(JSON.stringify(read)).not.toContain('private-rate-limit-clue');
    if (header === resetHeader) expect(settled.message).toContain(resetIso);
    else expect(settled.message).not.toContain(resetIso);
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
}

test('an exhausted GitHub REST install retains a typed rate-limit outcome and reset time', async () => {
  await expectGitHubRateLimitOutcome('install', resetHeader);
});

test('an invalid GitHub rate-limit reset header cannot be replaced by diagnostic text', async () => {
  await expectGitHubRateLimitOutcome('install', 'invalid', `GitHub's API rate limit has been reached. Try again after ${wrongResetIso}.`);
});

test.skipIf(process.platform === 'win32')('a GitHub rate-limited update uses the typed reset instead of private diagnostic text', async () => {
  await expectGitHubRateLimitOutcome('update', resetHeader, 'private-rate-limit-clue');
});

test.skipIf(process.platform === 'win32')('archive total limit survives the update job boundary and preserves the previous runtime', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-archive-limit-'));
  let owner: AgentInstallJobOwner | undefined;
  const binaryName = 'fixture-archive-limit';
  const previousBinary = '#!/bin/sh\nprintf "fixture-archive-limit 1.0.0\\n"\n';
  const nextBinary = Buffer.from(previousBinary.replace('1.0.0', '2.0.0'));
  const unusedResource = Buffer.alloc(nextBinary.length, 0x78);
  const assetName = `${binaryName}-${process.platform}-${process.arch}.tar.gz`;
  const payloadDir = join(root, 'payload');
  await mkdir(payloadDir);
  await writeFile(join(payloadDir, binaryName), nextBinary, { mode: 0o755 });
  await writeFile(join(payloadDir, 'unused-resource'), unusedResource);
  const archivePath = join(root, assetName);
  await createTar({ cwd: payloadDir, gzip: true, portable: true, file: archivePath }, [binaryName, 'unused-resource']);
  const archive = await readFile(archivePath);
  let origin = '';
  const server = createServer((request, response) => {
    if (request.url === '/archive') {
      response.writeHead(200, { 'content-length': archive.length });
      response.end(archive);
      return;
    }
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ assets: [{
      name: assetName, browser_download_url: `${origin}/archive`,
      digest: `sha256:${createHash('sha256').update(archive).digest('hex')}`,
    }] }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    origin = `http://127.0.0.1:${address.port}`;
    const spec: AgentCliRuntimeDescriptor = {
      id: binaryName, title: 'Fixture archive limit', binaryName,
      sourcePreferenceDefault: 'managed-first', manualInstallKind: 'none', manualInstallRecipes: null,
      acceptsJavaScriptFileOverride: false,
      managedInstall: {
        kind: 'github_release_binary', githubRepo: 'fixture/archive-limit', binaryName,
        archiveEntriesByPlatform: {
          darwin: [{ archivePath: binaryName, destinationPath: `bin/${binaryName}` }],
          linux: [{ archivePath: binaryName, destinationPath: `bin/${binaryName}` }],
          win32: [{ archivePath: binaryName, destinationPath: `bin/${binaryName}.exe` }],
        },
        // Each file fits; only their combined size exceeds the total budget.
        // The unselected resource still counts toward that same archive budget.
        archiveExtractionLimits: { maxFileBytes: nextBinary.length, maxExpandedBytes: nextBinary.length + unusedResource.length - 1 },
      },
    };
    const env = { NODE_ENV: process.env.NODE_ENV, HOME: root, HAPPIER_HOME_DIR: root, PATH: '' };
    const installedPath = resolveAgentCliManagedCommandPathForRuntime(spec, { processEnv: env });
    await mkdir(dirname(installedPath), { recursive: true });
    await writeFile(installedPath, previousBinary, { mode: 0o755 });
    owner = createAgentInstallJobOwner({ env, readRegistry: () => registryWith(spec), installerDeps: {
      // Redirect only GitHub HTTP; release parsing, hashing, extraction, install
      // classification, invoke translation and job settlement remain real.
      fetchGitHubLatestRelease: (params) => fetchGitHubLatestRelease({ ...params,
        fetchImpl: (url, init) => fetch(`${origin}${new URL(String(url)).pathname}`, init),
      }),
    } });
    const started = owner.start({ agentId: spec.id, intent: 'update', consent: { vendorRecipe: false } });
    if (!started.ok) throw new Error('Expected update admission');
    const completed = await outcome(owner, started.jobId);
    expect(completed, JSON.stringify(completed)).toMatchObject({
      kind: 'failed', code: 'archive_expanded_byte_limit', stepId: `cli.${spec.id}`,
    });
    expect(DaemonAgentInstallReadResponseSchema.parse(owner.read({ jobId: started.jobId, cursor: 0 }))).toMatchObject({
      ok: true, done: true, outcome: { kind: 'failed', code: 'archive_expanded_byte_limit' },
    });
    const logDir = join(root, 'logs', 'agent-installs');
    const [logFile] = await readdir(logDir);
    expect(await readFile(join(logDir, logFile), 'utf8')).toContain('[release-runtime] archive exceeds expanded-byte limit');
    expect(await readFile(installedPath, 'utf8')).toBe(previousBinary);
  } finally {
    await stopFixture(owner);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('plugin agent job streams bytes, rejects fresh closed-drain starts and preserves accepted installation custody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-'));
  let owner: AgentInstallJobOwner | undefined;
  const binary = Buffer.from('#!/bin/sh\nprintf "fixture-agent 1.2.3\\n"\n');
  const transport: { response: ServerResponse | null } = { response: null };
  const admissionDrain = createDaemonAdmissionDrain();
  let releaseRequests = 0;
  const server = createServer((_req, res) => { transport.response = res; res.writeHead(200, { 'content-length': binary.length }); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const runtimeSpec: AgentCliRuntimeDescriptor = {
      id: 'fixture-plugin-agent', title: 'Fixture Plugin Agent', binaryName: 'fixture-agent',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null,
      acceptsJavaScriptFileOverride: false,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/plugin', binaryName: 'fixture-agent' },
    };
    owner = createAgentInstallJobOwner({
      admissionDrain,
      readRegistry: () => ({
        agents: [{ ...registryWith(runtimeSpec).agents[0], hostAccess: {
          required: [{ id: 'optional-mode-process', capability: 'process', reason: 'Permit a different runtime mode', scope: {
            executables: [{ kind: 'managedDependency', id: 'optional-mode-adapter' }],
          } }], optional: [],
        } }],
        managedDependencies: [{ provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.plugin',
          definition: { id: 'optional-mode-adapter', title: 'Optional runtime mode', executable: 'optional-adapter',
            sources: [{ kind: 'vendorRecipe', recipeId: 'optional-adapter' }] },
        }],
      }),
      env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: join(root, 'empty-path') },
      installerDeps: {
        // The release-service transport is the only substituted system boundary.
        fetchGitHubLatestRelease: async () => { releaseRequests += 1; return { assets: [{
          name: `fixture-agent-${process.platform}-${process.arch}`,
          browser_download_url: `http://127.0.0.1:${address.port}/binary`,
          digest: `sha256:${createHash('sha256').update(binary).digest('hex')}`,
        }] }; },
      },
    });
    admissionDrain.beginUnusedStopDrain();
    expect(owner.start({ agentId: runtimeSpec.id, intent: 'install', consent: { vendorRecipe: false } }))
      .toMatchObject({ ok: false, errorCode: 'install_unavailable' });
    expect(owner.list()).toEqual({ ok: true, jobs: [] });
    expect(releaseRequests).toBe(0);
    admissionDrain.resumeUnusedStop();
    const started = owner.start({ agentId: runtimeSpec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    admissionDrain.beginUnusedStopDrain();
    expect(owner.start({ agentId: runtimeSpec.id, intent: 'update', consent: { vendorRecipe: false } })).toEqual(started);
    await vi.waitFor(() => {
      const read = owner!.read({ jobId: started.jobId, cursor: 0 });
      expect(transport.response !== null || (read.ok && read.done)).toBe(true);
    }, { timeout: fixtureWaitTimeout });
    if (!transport.response) expect(await outcome(owner, started.jobId)).toEqual({ kind: 'succeeded', version: '1.2.3' });
    transport.response?.end(binary);
    expect(await outcome(owner, started.jobId)).toEqual({ kind: 'succeeded', version: '1.2.3' });
    const read = owner.read({ jobId: started.jobId, cursor: 0 });
    expect(read).toMatchObject({ ok: true, done: true,
      steps: expect.arrayContaining([{ stepId: 'verify', label: 'Check it runs', state: 'done' }]),
      progress: [{ stepId: `cli.${runtimeSpec.id}`, bytesDone: binary.length, bytesTotal: binary.length }],
      events: expect.arrayContaining([
      { t: 'progress', stepId: `cli.${runtimeSpec.id}`, bytesDone: binary.length, bytesTotal: binary.length },
      { t: 'step', stepId: 'verify', label: 'Check it runs', state: 'done' },
    ]) });
    if (read.ok) expect(owner.read({ jobId: started.jobId, cursor: read.nextCursor })).toMatchObject({ events: [], done: true });
    expect(owner.list()).toMatchObject({ jobs: [expect.objectContaining({ jobId: started.jobId, done: true })] });
    expect(owner.start({ agentId: runtimeSpec.id, intent: 'update', consent: { vendorRecipe: false } }))
      .toMatchObject({ ok: false, errorCode: 'install_unavailable' });
  } finally {
    await stopFixture(owner);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('consented Devin install resolves the CLI from the vendor bin directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-devin-install-'));
  const declaration = PluginManifestV2Schema.parse(devinManifest).contributes.agents.find((agent) => agent.id === 'devin');
  const spec = projectAgentCliRuntimeSpec('devin', declaration?.cli);
  if (!spec) throw new Error('Missing Devin CLI declaration');
  const binary = join(root, '.local', 'bin', 'devin');
  const owner = createAgentInstallJobOwner({
    readRegistry: () => registryWith(spec),
    env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '/bin' },
    installerDeps: {
      execFileWithDeadline: async (command, args, options) => {
        // The vendor shell process is the external boundary. Verify the resulting CLI for real.
        if (command === binary) return execFileWithDeadline(command, args, options);
        if (command !== 'bash' || !args.some((arg) => arg.includes('https://cli.devin.ai/install.sh'))) {
          throw new Error('Unexpected Devin installer command');
        }
        await mkdir(dirname(binary), { recursive: true });
        await writeFile(binary, '#!/bin/sh\nprintf "devin 1.2.3\\n"\n', { mode: 0o755 });
        return { stdout: '', stderr: '' };
      },
    },
  });
  try {
    const started = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: true } });
    if (!started.ok) throw new Error('Expected install admission');
    expect(await outcome(owner, started.jobId)).toEqual({ kind: 'succeeded', version: '1.2.3' });
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test('manual-only agent job exposes install_not_available with its guide', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-manual-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-manual', title: 'Fixture Manual', binaryName: 'fixture-manual',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'command', manualInstallRecipes: null,
      managedInstall: null, acceptsJavaScriptFileOverride: false, installGuideUrl: 'https://example.com/guide',
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' } });
    const activityEdges: unknown[] = [];
    const currentOwner = owner;
    const unsubscribe = owner.activity.subscribe(() => activityEdges.push(currentOwner.activity.read()));
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(start.ok).toBe(true);
    if (start.ok) {
      expect(owner.activity.read()).toEqual({ coverage: 'complete', items: [{ category: 'setup',
        ownerRef: start.jobId, attribution: { kind: 'unknown' }, state: 'active' }] });
      expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'install_not_available', guideUrl: spec.installGuideUrl });
      expect(owner.activity.read()).toMatchObject({ items: [{ ownerRef: start.jobId, state: 'settled' }] });
      expect(activityEdges).toContainEqual(expect.objectContaining({ items: [expect.objectContaining({ state: 'settled' })] }));
    }
    unsubscribe();
    const retry = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(retry.ok).toBe(true);
    if (retry.ok && start.ok) {
      expect(retry.jobId).not.toBe(start.jobId);
      // A new running attempt does not remove the previous reconnection result.
      expect(owner.read({ jobId: start.jobId, cursor: 0 })).toMatchObject({ ok: true, done: true });
      await outcome(owner, retry.jobId);
      expect(owner.list()).toMatchObject({ jobs: [expect.objectContaining({ jobId: retry.jobId })] });
      expect(owner.read({ jobId: start.jobId, cursor: 0 })).toMatchObject({ ok: false, errorCode: 'job_not_found' });
    }
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test('unknown agents and agents without runtime metadata are rejected without admitting jobs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-unknown-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    owner = createAgentInstallJobOwner({ readRegistry: () => ({ agents: [{ id: 'no-cli' }] }), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' } });
    for (const agentId of ['unknown', 'no-cli']) {
      expect(owner.start({ agentId, intent: 'install', consent: { vendorRecipe: true } })).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
    }
    expect(owner.list()).toEqual({ ok: true, jobs: [] });
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('vendor recipe consent fails at the installer owner before executing a command', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-consent-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const marker = join(root, 'executed');
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-recipe', title: 'Fixture Recipe', binaryName: 'fixture-recipe',
      sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: { linux: [{ cmd: '/bin/sh', args: ['-c', `touch '${marker}'`] }], darwin: [{ cmd: '/bin/sh', args: ['-c', `touch '${marker}'`] }] },
      acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' } });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'consent_required', stepId: `cli.${spec.id}` });
    await expect(access(marker)).rejects.toThrow();
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32').each([
  { networkCode: 'ENOTFOUND', intent: 'install' }, { networkCode: 'ETIMEDOUT', intent: 'install' },
  { networkCode: 'ENOTFOUND', intent: 'update' }, { networkCode: 'ETIMEDOUT', intent: 'update' },
] as const)('release transport failures retain their network cause ($intent $networkCode)', async ({ networkCode, intent }) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-download-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const privateDiagnostic = `Fixture release transport unavailable: ${join(root, 'private-connect-fixture')}`;
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-download', title: 'Fixture Download', binaryName: 'fixture-download',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/download', binaryName: 'fixture-download' },
      acceptsJavaScriptFileOverride: false,
    };
    const env = { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' };
    if (intent === 'update') {
      const command = resolveAgentCliManagedCommandPathForRuntime(spec, { processEnv: env });
      await mkdir(join(command, '..'), { recursive: true });
      await writeFile(command, '#!/bin/sh\nprintf "fixture-download 1.0.0\\n"\n', { mode: 0o755 });
    }
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env, installerDeps: {
      fetchGitHubLatestRelease: async () => { throw Object.assign(new Error(privateDiagnostic), { code: networkCode }); },
    } });
    const start = owner.start({ agentId: spec.id, intent, consent: { vendorRecipe: false } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'download_failed', stepId: `cli.${spec.id}`,
      failureCause: { phase: 'agent.install.download', errorCode: networkCode } });
    const terminal = DaemonAgentInstallReadResponseSchema.parse(owner.read({ jobId: start.jobId, cursor: 0 }));
    expect(terminal).toMatchObject({ events: expect.arrayContaining([
      { t: 'step', stepId: `cli.${spec.id}`, label: spec.title, state: 'failed' },
    ]) });
    const logDir = join(root, 'logs', 'agent-installs');
    const [logFile] = await readdir(logDir);
    expect(await readFile(join(logDir, logFile), 'utf8')).toContain(privateDiagnostic);
    if (!terminal.ok) throw new Error('Expected retained install job');
    expect(JSON.stringify(terminal.events)).not.toContain(privateDiagnostic);
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('cancel waits for download cleanup before releasing the agent job', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-cancel-'));
  let owner: AgentInstallJobOwner | undefined;
  let response: ServerResponse | null = null;
  const server = createServer((_req, res) => { response = res; res.writeHead(200); res.write('partial'); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-cancel', title: 'Fixture Cancel', binaryName: 'fixture-cancel',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/cancel', binaryName: 'fixture-cancel' },
      acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' }, installerDeps: {
      fetchGitHubLatestRelease: async () => ({ assets: [{ name: `fixture-cancel-${process.platform}-${process.arch}`, browser_download_url: `http://127.0.0.1:${address.port}`, digest: `sha256:${'0'.repeat(64)}` }] }),
    } });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    await vi.waitFor(() => expect(response).not.toBeNull(), { timeout: fixtureWaitTimeout });
    await expect(owner.cancel({ jobId: start.jobId })).resolves.toEqual({ ok: true });
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'cancelled' });
    const scratch = await readdir(join(root, 'tools', 'providers', spec.id));
    expect(scratch.filter((name) => name.startsWith('.install') || name === 'current')).toEqual([]);
  } finally {
    await stopFixture(owner);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('vendor cancellation waits until its descendant process is gone', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-tree-'));
  let owner: AgentInstallJobOwner | undefined;
  let descendantPid: number | null = null;
  try {
    const pidFile = join(root, 'child-pid');
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-tree', title: 'Fixture Tree', binaryName: 'fixture-tree',
      sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: {
        linux: [{ cmd: '/bin/sh', args: ['-c', `/bin/sleep 100 & printf '%s' "$!" > '${pidFile}'; wait`] }],
        darwin: [{ cmd: '/bin/sh', args: ['-c', `/bin/sleep 100 & printf '%s' "$!" > '${pidFile}'; wait`] }],
      },
      acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' } });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: true } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    await vi.waitFor(async () => {
      descendantPid = Number(await readFile(pidFile, 'utf8'));
      expect(isPidPresent(descendantPid)).toBe(true);
    }, { timeout: fixtureWaitTimeout });
    const cancellation = owner.cancel({ jobId: start.jobId });
    expect(owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: true } })).toEqual(start);
    await cancellation;
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'cancelled' });
    expect(descendantPid && isPidPresent(descendantPid)).toBe(false);
  } finally {
    await stopFixture(owner);
    if (descendantPid && isPidPresent(descendantPid)) {
      try { process.kill(descendantPid, 'SIGKILL'); } catch { /* Fixture process may have just exited. */ }
    }
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32').each(['fresh', 'outdated', 'refused', 'failed', 'forced'] as const)(
  'first Session readiness installs or updates the chosen Agent on a %s guest', async state => {
    const root = await mkdtemp(join(tmpdir(), 'agent-job-first-session-'));
    let owner: AgentInstallJobOwner | undefined;
    try {
      const bin = join(root, '.local', 'bin');
      await mkdir(bin, { recursive: true });
      const executable = join(bin, 'fixture-ready');
      const versionFile = join(root, 'version');
      const script = `#!/bin/sh\nif [ "$1" = update ]; then printf '2.0.0' > '${versionFile}'; else printf 'fixture-ready '; /bin/cat '${versionFile}'; fi\n`;
      if (state === 'outdated' || state === 'refused' || state === 'forced') {
        await writeFile(executable, script, { mode: 0o755 });
        await writeFile(versionFile, '1.0.0');
      }
      const spec: AgentCliRuntimeDescriptor = {
        id: 'fixture-ready', title: 'Fixture ready', binaryName: 'fixture-ready',
        sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
        manualInstallRecipes: { [process.platform]: [{ cmd: '/bin/sh', args: ['-c',
          state === 'failed' || state === 'forced' ? 'exit 7'
            : `/bin/cat > '${executable}' <<'AGENT'\n${script}\nAGENT\n/bin/chmod +x '${executable}'; printf '2.0.0' > '${versionFile}'; exit 7`] }] },
        nativeUpdate: { args: ['update'], installPaths: ['.local/bin/fixture-ready'] }, acceptsJavaScriptFileOverride: false,
      };
      owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec),
        env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: bin } });
      const request = DaemonAgentInstallStartRequestSchema.safeParse({ agentId: spec.id,
        intent: state === 'outdated' || state === 'refused' ? 'update' : 'install',
        force: state === 'forced', consent: { vendorRecipe: state !== 'refused' } });
      expect(request.success).toBe(true);
      if (!request.success) return;
      const started = owner.start(request.data);
      expect(started).toMatchObject({ ok: true });
      if (!started.ok) return;
      const read = await owner.read(DaemonAgentInstallReadRequestSchema.parse({ jobId: started.jobId, cursor: 0, waitForTerminal: true }));
      expect(read).toMatchObject({ ok: true, done: true });
      if (!read.ok) return;
      expect(read.outcome).toMatchObject(state === 'refused'
        ? { kind: 'failed', code: 'consent_required' } : state === 'failed' || state === 'forced'
          ? { kind: 'failed', code: 'install_failed' } : { kind: 'succeeded', version: '2.0.0' });
      if (state === 'failed') await expect(access(versionFile)).rejects.toMatchObject({ code: 'ENOENT' });
      else expect(await readFile(versionFile, 'utf8')).toBe(state === 'refused' || state === 'forced' ? '1.0.0' : '2.0.0');
    } finally {
      await stopFixture(owner);
      await rm(root, { recursive: true, force: true });
    }
  },
);

test.skipIf(process.platform === 'win32').each([0, 137])('update runs and verifies the existing vendor executable through the canonical update owner (exit %i)', async exitCode => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-update-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const bin = join(root, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    const versionFile = join(root, 'version');
    await writeFile(versionFile, '1.0.0');
    const update = exitCode === 137 ? 'echo private-update-diagnostic >&2; exit 137' : `printf '2.0.0' > '${versionFile}'`;
    await writeFile(join(bin, 'fixture-update'), `#!/bin/sh\nif [ "$1" = update ]; then ${update}; else printf 'fixture-update '; /bin/cat '${versionFile}'; fi\n`, { mode: 0o755 });
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-update', title: 'Fixture Update', binaryName: 'fixture-update',
      sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: { linux: [{ cmd: '/bin/sh', args: ['-c', 'exit 0'] }], darwin: [{ cmd: '/bin/sh', args: ['-c', 'exit 0'] }] },
      nativeUpdate: { args: ['update'], installPaths: ['.local/bin/fixture-update'] },
      acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: bin } });
    const denied = owner.start({ agentId: spec.id, intent: 'update', consent: { vendorRecipe: false } });
    expect(denied.ok).toBe(true);
    if (!denied.ok) return;
    expect(await outcome(owner, denied.jobId)).toMatchObject({ kind: 'failed', code: 'consent_required' });
    expect(await readFile(versionFile, 'utf8')).toBe('1.0.0');
    const start = owner.start({ agentId: spec.id, intent: 'update', consent: { vendorRecipe: true } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(await outcome(owner, start.jobId)).toMatchObject(exitCode === 137
      ? { kind: 'failed', code: 'install_failed', message: expect.stringMatching(/memory.*swap/i),
        failureCause: { phase: 'agent.install.vendor', nativeErrorReason: 'killed' } }
      : { kind: 'succeeded', version: '2.0.0' });
    expect(await readFile(versionFile, 'utf8')).toBe(exitCode === 137 ? '1.0.0' : '2.0.0');
    const terminal = DaemonAgentInstallReadResponseSchema.parse(owner.read({ jobId: start.jobId, cursor: 0 }));
    expect(JSON.stringify(terminal)).not.toContain('private-update-diagnostic');
    expect(terminal).toMatchObject({ ok: true, events: expect.arrayContaining([expect.objectContaining({ t: 'log' })]) });
    expect(JSON.stringify(terminal)).not.toContain(bin);
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32').each([
  { referenceKind: 'local' },
  { referenceKind: 'qualified' },
  { referenceKind: 'cross-plugin' },
  { referenceKind: 'local', failure: 'archive_expanded_byte_limit' },
  { referenceKind: 'local', failure: 'verification_failed' },
] as const)('job handles the projected ACP plugin dependency ($referenceKind $failure)', async (scenario) => {
  const { referenceKind } = scenario;
  const failure = 'failure' in scenario ? scenario.failure : undefined;
  const root = await mkdtemp(join(tmpdir(), 'agent-job-dependency-'));
  let owner: AgentInstallJobOwner | undefined;
  const binary = Buffer.from('#!/bin/sh\nprintf "fixture-agent 1.2.3\\n"\n');
  const dependencyBytes = '#!/bin/sh\nprintf "fixture-companion 2.0.0\\n"\n';
  await writeFile(join(root, 'companion'), dependencyBytes);
  const archivePath = join(root, 'companion.tar.gz');
  await writeFile(join(root, 'payload'), 'x'.repeat(64));
  await createTar({ cwd: root, gzip: true, file: archivePath }, ['companion', 'payload']);
  const archive = await readFile(archivePath);
  const server = createServer((req, res) => {
    const bytes = req.url === '/companion.tar.gz' ? archive : binary;
    res.writeHead(200, { 'content-length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const origin = `http://127.0.0.1:${address.port}`;
    httpsFixture.origin = origin;
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-dependency', title: 'Fixture Dependency', binaryName: 'fixture-dependency',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/dependency', binaryName: 'fixture-dependency' },
      acceptsJavaScriptFileOverride: false,
    };
    const dependency = {
      provenance: 'external', source: { kind: 'path' }, pluginId: referenceKind === 'cross-plugin' ? 'fixture.tools' : 'fixture.plugin', manifestPath: join(root, 'plugin.json'),
      definition: {
        id: 'companion-local', title: 'Fixture companion', executable: 'companion', sources: [{
          kind: 'pinnedArchive', installId: 'dep.fixture.companion', version: '2.0.0',
          ...(failure === 'archive_expanded_byte_limit' ? {
            archiveExtractionLimits: { maxFileBytes: 80, maxExpandedBytes: 80 },
          } : {}),
          assetsByPlatform: { [`${process.platform}-${process.arch}`]: {
            archiveUrl: 'https://agent-job-fixture.invalid/companion.tar.gz', sha256: createHash('sha256').update(archive).digest('hex'),
            executableSubpath: failure === 'verification_failed' ? 'missing' : 'companion',
          } },
        }],
      },
    } satisfies ResolvedInstallableContribution;
    const declaration = acpAgentDeclaration;
    const rich = { provenance: 'external' as const, definition: declaration };
    owner = createAgentInstallJobOwner({
      readRegistry: () => ({
        agents: [{ ...registryWith(spec).agents[0], richDefinition: {
          ...rich, definition: PluginAgentContributionV2Schema.parse({ ...rich.definition, runtime: { ...rich.definition.runtime, transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: referenceKind === 'local' ? 'companion-local' : { pluginId: dependency.pluginId, localId: 'companion-local' } } } } }),
        }, hostAccess: { required: [{ id: 'companion-process', capability: 'process', reason: 'Run companion', scope: { executables: [{ kind: 'managedDependency', id: 'companion-local' }] } }], optional: [] } }],
        managedDependencies: [dependency],
      }),
      env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' },
      installerDeps: { fetchGitHubLatestRelease: async () => ({ assets: [{ name: `fixture-dependency-${process.platform}-${process.arch}`, browser_download_url: `${origin}/cli`, digest: `sha256:${createHash('sha256').update(binary).digest('hex')}` }] }) },
    });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    if (failure) {
      expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: failure });
      return;
    }
    expect(await outcome(owner, start.jobId)).toEqual({ kind: 'succeeded', version: '1.2.3' });
    expect(await readFile(join(root, 'tools', 'dep.fixture.companion', 'current', 'companion'), 'utf8')).toBe(dependencyBytes);
    const read = owner.read({ jobId: start.jobId, cursor: 0 });
    expect(read).toMatchObject({ events: expect.arrayContaining([
      { t: 'step', stepId: 'dep.fixture.companion', label: 'Fixture companion', state: 'done' },
      { t: 'progress', stepId: 'dep.fixture.companion', bytesDone: archive.length, bytesTotal: archive.length },
    ]) });
    if (read.ok) expect(read.events.filter((event) => event.t === 'step' && event.stepId === 'dep.fixture.companion' && event.state === 'running')).toHaveLength(1);
  } finally {
    await stopFixture(owner);
    httpsFixture.origin = '';
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('only the plugin that owns a shared install key installs it, for the Machine and for a member', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-shared-key-'));
  let owner: AgentInstallJobOwner | undefined;
  const requested: string[] = [];
  const archives = new Map<string, Buffer>();
  const companionBytes = (pluginId: string) => `#!/bin/sh\nprintf "${pluginId} 2.0.0\\n"\n`;
  // The losing plugin comes first, so the order of the list cannot decide.
  const pluginIds = ['fixture.second', 'fixture.first'] as const;
  for (const pluginId of pluginIds) {
    await mkdir(join(root, pluginId));
    await writeFile(join(root, pluginId, 'companion'), companionBytes(pluginId), { mode: 0o755 });
    await createTar({ cwd: join(root, pluginId), gzip: true, file: join(root, `${pluginId}.tar.gz`) }, ['companion']);
    archives.set(`/${pluginId}.tar.gz`, await readFile(join(root, `${pluginId}.tar.gz`)));
  }
  const binary = Buffer.from('#!/bin/sh\nprintf "fixture-shared 1.2.3\\n"\n');
  const server = createServer((req, res) => {
    requested.push(req.url ?? '');
    const bytes = archives.get(req.url ?? '') ?? binary;
    res.writeHead(200, { 'content-length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const origin = `http://127.0.0.1:${address.port}`;
    httpsFixture.origin = origin;
    const agents = pluginIds.map(pluginId => {
      const spec: AgentCliRuntimeDescriptor = { id: pluginId.replace('.', '-'), title: 'Fixture shared', binaryName: 'fixture-shared',
        sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
        managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/shared', binaryName: 'fixture-shared' } };
      return { id: spec.id, runtimeSpec: spec, pluginId, richDefinition: { provenance: 'external' as const,
        definition: PluginAgentContributionV2Schema.parse({ ...acpAgentDeclaration, runtime: { ...acpAgentDeclaration.runtime,
          transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'companion' } } } }) } };
    });
    const managedDependencies = pluginIds.map(pluginId => ({
      provenance: 'external', source: { kind: 'path' }, pluginId, manifestPath: join(root, pluginId, 'plugin.json'),
      definition: { id: 'companion', title: 'Fixture companion', executable: 'companion', sources: [{
        kind: 'pinnedArchive', installId: 'dep.fixture.shared', version: '2.0.0',
        assetsByPlatform: { [`${process.platform}-${process.arch}`]: {
          archiveUrl: `https://agent-job-fixture.invalid/${pluginId}.tar.gz`,
          sha256: createHash('sha256').update(archives.get(`/${pluginId}.tar.gz`)!).digest('hex'), executableSubpath: 'companion',
        } },
      }] },
    } satisfies ResolvedInstallableContribution));
    owner = createAgentInstallJobOwner({ readRegistry: () => ({ agents, managedDependencies }),
      env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' },
      installerDeps: { fetchGitHubLatestRelease: async () => ({ assets: [{ name: `fixture-shared-${process.platform}-${process.arch}`,
        browser_download_url: `${origin}/cli`, digest: `sha256:${createHash('sha256').update(binary).digest('hex')}` }] }) } });
    const install = async (pluginId: string, member?: Parameters<AgentInstallJobOwner['start']>[1]) => {
      const started = owner!.start({ agentId: pluginId.replace('.', '-'), intent: 'install', consent: { vendorRecipe: false } }, member);
      if (!started.ok) throw new Error('Expected install admission');
      if (!member) return outcome(owner!, started.jobId);
      await owner!.read({ jobId: started.jobId, cursor: 0, waitForTerminal: true }, member.accountId);
      return null;
    };
    expect(await install('fixture.second')).toMatchObject({ kind: 'failed', code: 'install_not_available' });
    expect(requested).toEqual([]);
    expect(await install('fixture.first')).toEqual({ kind: 'succeeded', version: '1.2.3' });
    expect(await readFile(join(root, 'tools', 'dep.fixture.shared', 'current', 'companion'), 'utf8')).toBe(companionBytes('fixture.first'));
    expect(requested).not.toContain('/fixture.second.tar.gz');

    // The member's own process gets only what this plugin may install.
    const handedOver: (string | undefined)[][] = [];
    const member = { accountId: 'member', executeMember: async (operation) => {
      handedOver.push((operation.registry.managedDependencies ?? []).map(dependency => dependency.pluginId));
      return { kind: 'succeeded', version: null };
    } } satisfies Parameters<AgentInstallJobOwner['start']>[1];
    await install('fixture.second', member);
    await install('fixture.first', member);
    expect(handedOver).toEqual([[], ['fixture.first']]);
  } finally {
    await stopFixture(owner);
    httpsFixture.origin = '';
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'linux').each([
  { library: 'libatomic.so.1', manager: 'apk', message: 'The computer is missing the system library libatomic.so.1. Run "sudo apk add libatomic" on it, then try again.' },
  { library: 'libatomic.so.1', manager: null, message: 'The computer is missing the system library libatomic.so.1. Install it there, then try again.' },
  { library: 'libstdc++.so.6', manager: 'apk', message: 'The computer is missing the system library libstdc++.so.6. Install it there, then try again.' },
])('an install stopped by missing $library names it to the person (package manager: $manager)', async ({ library, manager, message }) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-library-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
    const bin = join(root, 'path-bin');
    const env = { NODE_ENV: process.env.NODE_ENV, HOME: root, HAPPIER_HOME_DIR: root, PATH: bin, HAPPIER_PNPM_BIN: join(root, 'pnpm') };
    const runtime = join(managedJavaScriptRuntimeInstallDir(env), 'current');
    await mkdir(bin);
    await mkdir(join(runtime, 'bin'), { recursive: true });
    await mkdir(join(runtime, 'runtime', 'bin'), { recursive: true });
    if (manager) await writeFile(join(bin, manager), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(env.HAPPIER_PNPM_BIN, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    await writeFile(join(runtime, 'runtime', 'bin', 'node'), `#!/bin/sh
echo "$0: error while loading shared libraries: ${library}: cannot open shared object file: private-loader-clue" >&2
exit 127
`, { mode: 0o755 });
    await writeFile(join(runtime, 'bin', 'happier-js-runtime'), '#!/bin/sh\nexec "${0%/*}/../runtime/bin/node" "$@"\n', { mode: 0o755 });
    const spec: AgentCliRuntimeDescriptor = { id: 'fixture-library', title: 'Fixture library', binaryName: 'fixture-library',
      sourcePreferenceDefault: 'managed-first', manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
      managedInstall: { kind: 'managed_package', packageName: '@acme/library', binaryName: 'fixture-library' } };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    if (!start.ok) throw new Error('Expected install admission');
    expect(await outcome(owner, start.jobId)).toEqual({ kind: 'failed', code: 'install_failed', stepId: `cli.${spec.id}`, message,
      failureCause: { phase: 'agent.install.system_library', errorClass: 'Error', errorCode: null, httpStatus: null,
        nativeErrorCode: library.replaceAll('+', ':'), ...(manager && library === 'libatomic.so.1' ? { nativeErrorReason: manager } : {}) } });
    const read = JSON.stringify(DaemonAgentInstallReadResponseSchema.parse(owner.read({ jobId: start.jobId, cursor: 0 })));
    expect(read).not.toContain('private-loader-clue');
    expect(read).not.toContain(root);
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform !== 'linux').each(['managedJavaScriptPackage', 'githubReleaseBinary', 'excluded release target'] as const)('installs a required tool from a source the setup accepts: %s', async (kind) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-source-kind-'));
  let owner: AgentInstallJobOwner | undefined;
  const binary = Buffer.from('#!/bin/sh\nprintf "fixture-kinds 1.2.3\\n"\n');
  await writeFile(join(root, 'companion'), '#!/bin/sh\nprintf "companion 2.0.0\\n"\n', { mode: 0o755 });
  await createTar({ cwd: root, gzip: true, file: join(root, 'companion.tar.gz') }, ['companion']);
  const archive = await readFile(join(root, 'companion.tar.gz'));
  const requested: string[] = [];
  const server = createServer((req, res) => {
    requested.push(req.url ?? '');
    const bytes = req.url === '/companion.tar.gz' ? archive : binary;
    res.writeHead(200, { 'content-length': bytes.length });
    res.end(bytes);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const origin = `http://127.0.0.1:${address.port}`;
    httpsFixture.origin = origin;
    const libc = resolvePypiWheelAssetHostCompatibility().linuxLibc === 'glibc' ? ['gnu', 'musl'] : ['musl', 'gnu'];
    const target = `linux-${process.arch}-${libc[kind === 'excluded release target' ? 1 : 0]}`;
    releaseFixture.release = { tag_name: 'v2.0.0', assets: [{ name: `companion-2.0.0-${target}.tar.gz`,
      browser_download_url: 'https://agent-job-fixture.invalid/companion.tar.gz', digest: `sha256:${createHash('sha256').update(archive).digest('hex')}` }] };
    const pnpm = join(root, 'pnpm');
    // Only the package manager's process is substituted; it writes what pnpm would have installed.
    await writeFile(pnpm, `#!/bin/sh
package="$2/node_modules/@acme/companion"
/bin/mkdir -p "$package" "$2/node_modules/.bin"
printf '{"name":"@acme/companion","version":"2.0.0","bin":{"companion":"cli.js"}}' > "$package/package.json"
printf 'process.exit(0);' > "$package/cli.js"
printf '#!/bin/sh\\nexit 0\\n' > "$2/node_modules/.bin/companion"
/bin/chmod 755 "$2/node_modules/.bin/companion"
`, { mode: 0o755 });
    const spec: AgentCliRuntimeDescriptor = { id: 'fixture-kinds', title: 'Fixture kinds', binaryName: 'fixture-kinds',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/kinds', binaryName: 'fixture-kinds' } };
    owner = createAgentInstallJobOwner({
      readRegistry: () => ({
        agents: [{ ...registryWith(spec).agents[0], richDefinition: { provenance: 'external', definition: PluginAgentContributionV2Schema.parse({
          ...acpAgentDeclaration, runtime: { ...acpAgentDeclaration.runtime, transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'companion' } } },
        }) } }],
        managedDependencies: [{
          provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.plugin', manifestPath: join(root, 'plugin.json'),
          definition: { id: 'companion', title: 'Fixture companion', executable: 'companion', sources: [kind === 'managedJavaScriptPackage'
            ? { kind, installId: 'dep.fixture-kind', packageName: '@acme/companion', version: '2.0.0' }
            : { kind: 'githubReleaseBinary', installId: 'dep.fixture-kind', repo: 'fixture/companion', archiveLayout: 'single_executable',
              assetNamePrefix: 'companion', targetByPlatform: { [target]: target } }] },
        }],
      }),
      env: { NODE_ENV: process.env.NODE_ENV, HOME: root, HAPPIER_HOME_DIR: root, PATH: '', HAPPIER_PNPM_BIN: pnpm, HAPPIER_JS_RUNTIME_PATH: process.execPath },
      installerDeps: { fetchGitHubLatestRelease: async () => ({ assets: [{ name: `fixture-kinds-${process.platform}-${process.arch}`,
        browser_download_url: `${origin}/cli`, digest: `sha256:${createHash('sha256').update(binary).digest('hex')}` }] }) },
    });
    const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
    if (!start.ok) throw new Error('Expected install admission');
    const result = await outcome(owner, start.jobId);
    if (kind === 'excluded release target') {
      expect(result).toMatchObject({ kind: 'failed', code: 'install_not_available' });
      expect(requested).toEqual([]);
    } else {
      expect(result).toEqual({ kind: 'succeeded', version: '1.2.3' });
      expect(owner.read({ jobId: start.jobId, cursor: 0 })).toMatchObject({ steps: expect.arrayContaining([
        { stepId: 'dep.fixture-kind', label: 'Fixture companion', state: 'done' },
      ]) });
    }
  } finally {
    await stopFixture(owner);
    httpsFixture.origin = '';
    releaseFixture.release = null;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('a declared unsupported dependency fails before the agent CLI acquires anything', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-platform-'));
  let owner: AgentInstallJobOwner | undefined;
  try {
  const spec: AgentCliRuntimeDescriptor = {
    id: 'fixture-platform', title: 'Fixture Platform', binaryName: 'fixture-platform',
    sourcePreferenceDefault: 'system-first', managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/platform', binaryName: 'fixture-platform' },
    manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
  };
  const releaseBoundary = vi.fn(async () => { throw new Error('No acquisition was authorized'); });
  const declaration = acpAgentDeclaration;
  owner = createAgentInstallJobOwner({
    readRegistry: () => ({
      agents: [{ ...registryWith(spec).agents[0], richDefinition: { provenance: 'external', definition: PluginAgentContributionV2Schema.parse({
        ...declaration, runtime: { ...declaration.runtime, transport: { kind: 'stdio', executable: { kind: 'managedDependency', id: 'companion' } } },
      }) } }],
      managedDependencies: [{
        provenance: 'external', source: { kind: 'path' }, pluginId: 'fixture.plugin', manifestPath: '/fixture/plugin.json',
        definition: { id: 'companion', title: 'Fixture companion', executable: 'companion', sources: [{ kind: 'pinnedArchive', installId: 'dep.fixture.companion', version: '2.0.0', assetsByPlatform: { 'darwin-arm64': { archiveUrl: 'https://example.invalid/never-download.tar.gz', sha256: '0'.repeat(64), executableSubpath: 'companion' } } }] },
      }],
    }),
    platform: 'darwin', arch: 'x64', env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' }, installerDeps: { fetchGitHubLatestRelease: releaseBoundary },
  });
  const start = owner.start({ agentId: spec.id, intent: 'install', consent: { vendorRecipe: false } });
  expect(start.ok).toBe(true);
  if (start.ok) expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'unsupported_platform' });
  expect(releaseBoundary).not.toHaveBeenCalled();
  } finally {
    await stopFixture(owner);
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('daemon shutdown cancels downloads, awaits scratch cleanup and closes admission', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-shutdown-'));
  let owner: AgentInstallJobOwner | undefined;
  let response: ServerResponse | null = null;
  const server = createServer((_req, res) => { response = res; res.writeHead(200); res.write('partial'); });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP address');
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-shutdown', title: 'Fixture Shutdown', binaryName: 'fixture-shutdown',
      sourcePreferenceDefault: 'system-first', manualInstallKind: 'none', manualInstallRecipes: null,
      managedInstall: { kind: 'github_release_binary', githubRepo: 'fixture/shutdown', binaryName: 'fixture-shutdown' },
      acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' }, installerDeps: {
      fetchGitHubLatestRelease: async () => ({ assets: [{ name: `fixture-shutdown-${process.platform}-${process.arch}`, browser_download_url: `http://127.0.0.1:${address.port}`, digest: `sha256:${'0'.repeat(64)}` }] }),
    } });
    const input = { agentId: spec.id, intent: 'install' as const, consent: { vendorRecipe: false } };
    const start = owner.start(input);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    await vi.waitFor(() => expect(response).not.toBeNull(), { timeout: fixtureWaitTimeout });
    const shutdown = owner.shutdown();
    expect(owner.start(input)).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
    await shutdown;
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'cancelled' });
    expect((await readdir(join(root, 'tools', 'providers', spec.id))).filter((name) => name.startsWith('.install') || name === 'current')).toEqual([]);
  } finally {
    await stopFixture(owner);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32')('failed process termination is visible and excludes another install writer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-cleanup-failure-'));
  let owner: AgentInstallJobOwner | undefined;
  const processBoundary: { child: ChildProcess | null } = { child: null };
  try {
    const marker = join(root, 'running');
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-cleanup', title: 'Fixture Cleanup', binaryName: 'fixture-cleanup',
      sourcePreferenceDefault: 'system-first', managedInstall: null, manualInstallKind: 'vendor_recipe',
      manualInstallRecipes: {
        linux: [{ cmd: '/bin/sh', args: ['-c', `printf started > '${marker}'; exec /bin/sleep 100`] }],
        darwin: [{ cmd: '/bin/sh', args: ['-c', `printf started > '${marker}'; exec /bin/sleep 100`] }],
      }, acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({
      readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: '' },
      installerDeps: {
        // Simulate denial at the OS termination boundary while keeping the
        // actual command, executor and installer lifecycle real.
        execFileWithDeadline: (command, args, options) => execFileWithDeadline(command, args, { ...options, terminateOnAbort: async (process) => {
          processBoundary.child = process;
          throw new Error('Fixture process termination denied');
        } }),
      },
    });
    const input = { agentId: spec.id, intent: 'install' as const, consent: { vendorRecipe: true } };
    const start = owner.start(input);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    await vi.waitFor(() => access(marker), { timeout: fixtureWaitTimeout });
    expect(await owner.cancel({ jobId: start.jobId })).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
    expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'install_failed' });
    expect(owner.activity.read()).toEqual({ coverage: 'complete', items: [{ category: 'setup',
      ownerRef: start.jobId, attribution: { kind: 'unknown' }, state: 'unknown' }] });
    expect(owner.start(input)).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
    await expect(owner.shutdown()).rejects.toMatchObject({ name: 'ExecFileTerminationError' });
  } finally {
    await stopFixture(owner, true);
    const child = processBoundary.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>((resolve) => child.once('close', resolve));
      await terminateProcessTree(child);
      await closed;
    }
    await rm(root, { recursive: true, force: true });
  }
});

test.skipIf(process.platform === 'win32').each([false, true])('version verification cancellation preserves process containment failures: denied=%s', async (terminationDenied) => {
  const root = await mkdtemp(join(tmpdir(), 'agent-job-probe-cancel-'));
  let owner: AgentInstallJobOwner | undefined;
  let descendantPid: number | null = null;
  const processBoundary: { child: ChildProcess | null } = { child: null };
  try {
    const bin = join(root, '.local', 'bin');
    await mkdir(bin, { recursive: true });
    const pidFile = join(root, 'probe-child');
    await writeFile(join(bin, 'fixture-probe'), `#!/bin/sh\n/bin/sleep 100 & printf '%s' "$!" > '${pidFile}'; wait\n`, { mode: 0o755 });
    const spec: AgentCliRuntimeDescriptor = {
      id: 'fixture-probe', title: 'Fixture Probe', binaryName: 'fixture-probe', sourcePreferenceDefault: 'system-first',
      managedInstall: null, manualInstallKind: 'none', manualInstallRecipes: null, acceptsJavaScriptFileOverride: false,
    };
    owner = createAgentInstallJobOwner({ readRegistry: () => registryWith(spec), env: { HOME: root, HAPPIER_HOME_DIR: root, PATH: bin },
      ...(terminationDenied ? { installerDeps: { execFileWithDeadline: (command: string, args: readonly string[], options: Parameters<typeof execFileWithDeadline>[2]) =>
        execFileWithDeadline(command, args, { ...options, terminateOnAbort: async (child) => {
          processBoundary.child = child;
          throw new Error('Fixture version process termination denied');
        } }) } } : {}),
    });
    const input = { agentId: spec.id, intent: 'install' as const, consent: { vendorRecipe: false } };
    const start = owner.start(input);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    await vi.waitFor(async () => {
      descendantPid = Number(await readFile(pidFile, 'utf8'));
      expect(isPidPresent(descendantPid)).toBe(true);
    }, { timeout: fixtureWaitTimeout });
    const cancelled = await owner.cancel({ jobId: start.jobId });
    if (terminationDenied) {
      expect(cancelled).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
      expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'install_failed', stepId: 'verify' });
      expect(owner.start(input)).toMatchObject({ ok: false, errorCode: 'install_unavailable' });
      await expect(owner.shutdown()).rejects.toMatchObject({ name: 'ExecFileTerminationError' });
    } else {
      expect(cancelled).toEqual({ ok: true });
      expect(await outcome(owner, start.jobId)).toMatchObject({ kind: 'failed', code: 'cancelled', stepId: 'verify' });
      expect(descendantPid && isPidPresent(descendantPid)).toBe(false);
    }
  } finally {
    await stopFixture(owner, terminationDenied);
    const child = processBoundary.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      const closed = new Promise<void>((resolve) => child.once('close', resolve));
      await terminateProcessTree(child);
      await closed;
    }
    if (descendantPid && isPidPresent(descendantPid)) {
      try { process.kill(descendantPid, 'SIGKILL'); } catch { /* Fixture process may have just exited. */ }
    }
    await rm(root, { recursive: true, force: true });
  }
});
