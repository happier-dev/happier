import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { readFile, symlink } from 'node:fs/promises';
import { createServer } from 'node:http';
import { delimiter, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { resolveExecutableCommand } from '@happier-dev/cli-common/process';
import { describe, expect, it } from 'vitest';
import { probeAgentModelsBestEffort } from '@/capabilities/probes/agentModelsProbe';
import { probeAgentModesBestEffort } from '@/capabilities/probes/agentModesProbe';
import { preflightCatalogEntryFixture } from '@/capabilities/probes/preflightSessionControlsProbeAdapter.testkit';
import { createHappierLinuxScopeName, formatProcessOwnerTag } from '@/processes/ownerTag';
import { withTempDir } from '@/testkit/fs/tempDir';
import { readTestProcessPid, spawnTestProcess, waitForProcessExit } from '@/testkit/process/spawn';
import { createManagedPreflightFixture as fixture } from './agentCatalogEntryHooks.managedPreflight.testkit';

function expectChildClosed(pid: number | undefined) {
  expect(pid).toBeTypeOf('number');
  expect(() => process.kill(pid!, 0)).toThrow();
}

/** These cases need a systemd user manager, which a container often has not. */
function userScopeTools(context: Readonly<{ skip(): never }>): Readonly<{ systemdRun: string; systemctl: string }> {
  const systemdRun = resolveExecutableCommand('systemd-run', { env: {} });
  const systemctl = resolveExecutableCommand('systemctl', { env: {} });
  if (!systemdRun || !systemctl) return context.skip();
  try {
    execFileSync(systemctl, ['--user', 'show', '-p', 'Version'], { stdio: 'ignore' });
  } catch {
    return context.skip();
  }
  return { systemdRun, systemctl };
}

describe('scoped managed preflight service', () => {
  it.skipIf(process.platform !== 'linux').for([
    ['Session host', { kind: 'happier' }],
    ['Session runner', { kind: 'session', sessionId: 'running-session' }],
  ] as const)('keeps the server of a %s when the daemon dies and ends it when that process dies', { timeout: 70_000 }, async ([, owner], context) => {
    const { systemdRun, systemctl } = userScopeTools(context);

    await withTempDir('happier-service-runner-death-', async directory => {
      await symlink(systemdRun, join(directory, 'systemd-run'));
      await symlink(systemctl, join(directory, 'systemctl'));
      const tagOf = (value: Parameters<typeof formatProcessOwnerTag>[0]['owner']) =>
        formatProcessOwnerTag({ happierHomeDir: directory, owner: value });
      const daemonTag = tagOf({ kind: 'happier' });
      const runnerTag = tagOf(owner);
      const fixtureModule = pathToFileURL(join(process.cwd(), 'src/plugins/projection/registry/agentCatalogEntryHooks.managedPreflight.testkit.ts')).href;
      const sourceRuntime = pathToFileURL(join(process.cwd(), '../../packages/cli-common/registerSourceRuntime.mjs')).href;
      const runnerPidFile = join(directory, 'runner-pid');
      const scoped = (unit: string, args: readonly string[]) => ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--', process.execPath, ...args];
      const runnerSource = `
        import { writeFile } from 'node:fs/promises';
        import { createManagedPreflightFixture } from ${JSON.stringify(fixtureModule)};
        const fixture = await createManagedPreflightFixture(undefined, 'probeModes', 'running-session', { runnerOwned: true });
        const probe = fixture.adapter.probeModesRaw({
          cwd: fixture.root, timeoutMs: 120_000, accountSettings: { wait: true },
        }).then(() => { throw new Error('The request ended before its runner'); });
        await Promise.race([probe, fixture.inventory]);
        await writeFile(${JSON.stringify(runnerPidFile)}, String(process.pid));
        console.log(fixture.pid());
        await probe;
      `;
      // The daemon starts the runner detached in a scope of its own, like the real launch owner.
      const daemonSource = `
        const { spawn } = require('node:child_process');
        spawn(${JSON.stringify(systemdRun)}, ${JSON.stringify(scoped(createHappierLinuxScopeName(runnerTag)!, [
          '--conditions=happier-source', '--import', sourceRuntime, '--input-type=module', '-e', runnerSource]))}, {
          detached: true, stdio: ['ignore', 'inherit', 'inherit'],
          env: { ...process.env, HAPPIER_PROCESS_OWNER: ${JSON.stringify(runnerTag)} },
        });
        setInterval(() => {}, 60_000);
      `;
      const daemon = spawnTestProcess(systemdRun, scoped(createHappierLinuxScopeName(daemonTag)!, ['-e', daemonSource]), {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env, PATH: [directory, process.env.PATH].filter(Boolean).join(delimiter),
          HAPPIER_HOME_DIR: directory, TMPDIR: directory, HAPPIER_PROCESS_OWNER: daemonTag,
        },
      });
      const exited = once(daemon, 'exit');
      const birthOf = async (pid: number) => (await readFile(`/proc/${pid}/stat`, 'utf8'))
        .split(') ').at(-1)?.split(' ')[19];
      const started: { pid: number; birth: string }[] = [];
      const record = async (pid: number) => {
        const birth = await birthOf(pid);
        if (!birth) throw new Error('Missing fixture process start identity');
        started.push({ pid, birth });
        return birth;
      };
      try {
        const service = await readTestProcessPid(daemon, { timeoutMs: 45_000 });
        const runner = Number(await readFile(runnerPidFile, 'utf8'));
        const serviceBirth = await record(service);
        await record(runner);
        expect(await readFile(`/proc/${service}/cgroup`, 'utf8')).toContain(`happier-service-${daemonTag.split('.')[1]}`);

        daemon.kill('SIGKILL');
        expect(await exited).toEqual([null, 'SIGKILL']);
        // A server bound to the daemon's scope is gone well within this wait, as the next case shows.
        expect(await waitForProcessExit(service, { timeoutMs: 2_000 })).toBe(false);
        expect(await birthOf(service)).toBe(serviceBirth);

        process.kill(runner, 'SIGKILL');
        expect(await waitForProcessExit(service, { timeoutMs: 5_000 })).toBe(true);
      } finally {
        daemon.kill('SIGKILL');
        await exited;
        for (const child of started) {
          if (await birthOf(child.pid).catch(() => undefined) !== child.birth) continue;
          try { process.kill(child.pid, 'SIGKILL'); } catch { /* The exact child may have just exited. */ }
          await waitForProcessExit(child.pid);
        }
      }
    });
  });

  it.skipIf(process.platform !== 'linux').for([
    ['a Happier scope', true],
    ['another user unit', false],
  ] as const)('ends an active preflight server and the server of a Run when the daemon in %s dies', { timeout: 70_000 }, async ([, happierScope], context) => {
    const { systemdRun, systemctl } = userScopeTools(context);

    await withTempDir('happier-preflight-daemon-death-', async directory => {
      await symlink(systemdRun, join(directory, 'systemd-run'));
      await symlink(systemctl, join(directory, 'systemctl'));
      const ownerTag = formatProcessOwnerTag({ happierHomeDir: directory, owner: { kind: 'happier' } });
      const unit = happierScope ? createHappierLinuxScopeName(ownerTag)! : `run-fixture-${randomUUID()}.scope`;
      const fixtureModule = pathToFileURL(join(process.cwd(), 'src/plugins/projection/registry/agentCatalogEntryHooks.managedPreflight.testkit.ts')).href;
      const sourceRuntime = pathToFileURL(join(process.cwd(), '../../packages/cli-common/registerSourceRuntime.mjs')).href;
      const runPidFile = join(directory, 'run-pid');
      const daemonSource = `
        import { writeFile } from 'node:fs/promises';
        import { createManagedPreflightFixture } from ${JSON.stringify(fixtureModule)};
        const fixture = await createManagedPreflightFixture(undefined, 'probeModes');
        // The daemon itself holds the server of a Run, under the Session of that Run.
        const run = await createManagedPreflightFixture(undefined, 'probeModes', 'running-session');
        process.on('SIGTERM', () => { void Promise.allSettled([fixture.stop(), run.stop()]); });
        const start = target => target.adapter.probeModesRaw({
          cwd: target.root, timeoutMs: 120_000, accountSettings: { wait: true },
        }).catch(() => undefined);
        try {
          const probes = [start(fixture), start(run)];
          await Promise.all([fixture.inventory, run.inventory]);
          await writeFile(${JSON.stringify(runPidFile)}, String(run.pid()));
          console.log(fixture.pid());
          await Promise.all(probes);
        } finally { await Promise.all([fixture.dispose(), run.dispose()]); }
      `;
      const daemon = spawnTestProcess(systemdRun, ['--user', '--scope', '--quiet', '--collect', `--unit=${unit}`, '--',
        process.execPath, '--conditions=happier-source', '--import', sourceRuntime, '--input-type=module', '-e', daemonSource], {
        stdio: ['ignore', 'pipe', 'inherit'],
        env: {
          ...process.env, PATH: [directory, process.env.PATH].filter(Boolean).join(delimiter),
          HAPPIER_HOME_DIR: directory, TMPDIR: directory, HAPPIER_PROCESS_OWNER: ownerTag,
        },
      });
      const exited = once(daemon, 'exit');
      const services: { pid: number; birth: string }[] = [];
      const birthOf = async (pid: number) => (await readFile(`/proc/${pid}/stat`, 'utf8'))
        .split(') ').at(-1)?.split(' ')[19];
      const record = async (pid: number) => {
        const birth = await birthOf(pid);
        if (!birth) throw new Error('Missing fixture process start identity');
        services.push({ pid, birth });
        expect(await readFile(`/proc/${pid}/cgroup`, 'utf8')).toContain(`happier-service-${ownerTag.split('.')[1]}`);
        return birth;
      };
      try {
        const pid = await readTestProcessPid(daemon, { timeoutMs: 45_000 });
        const runPid = Number(await readFile(runPidFile, 'utf8'));
        await Promise.all([record(pid), record(runPid)]);
        daemon.kill('SIGKILL');
        expect(await exited).toEqual([null, 'SIGKILL']);
        expect(await waitForProcessExit(pid, { timeoutMs: 5_000 })).toBe(true);
        expect(await waitForProcessExit(runPid, { timeoutMs: 5_000 })).toBe(true);
      } finally {
        daemon.kill('SIGTERM');
        await exited;
        for (const service of services) {
          if (await birthOf(service.pid).catch(() => undefined) !== service.birth) continue;
          try { process.kill(service.pid, 'SIGKILL'); } catch { /* The exact child may have just exited. */ }
          await waitForProcessExit(service.pid);
        }
      }
    });
  });

  it('leaves zero live children after three catalog probes and daemon-owner disposal', async () => {
    const f = await fixture();
    const pids: number[] = [];
    try {
      for (let index = 0; index < 3; index++) {
        await f.adapter?.probeCatalogsRaw?.({ cwd: f.root, timeoutMs: 30_000 });
        expectChildClosed(f.pid());
        pids.push(f.pid()!);
      }
      await f.stop();
      expect(pids.filter(pid => { try { process.kill(pid, 0); return true; } catch { return false; } })).toHaveLength(0);
    } finally { await f.dispose(); }
  }, 60_000);

  it('stops an active preflight server when the daemon managed-service owner stops', async () => {
    const f = await fixture(undefined, 'probeModes');
    let probe: Promise<unknown> | undefined;
    try {
      probe = f.adapter?.probeModesRaw?.({ cwd: f.root, timeoutMs: 30_000, accountSettings: { wait: true } });
      void probe?.catch(() => undefined);
      await f.inventory;
      await expect.poll(() => readFile(f.pendingMarker, 'utf8')).toBe('pending');
      await f.stop();
      expectChildClosed(f.pid());
      await Promise.allSettled([probe]);
    } finally { await f.dispose(); }
  }, 60_000);

  it('ends an external mode callback whose healthy native service never answers inventory, then closes its process', async () => {
    const f = await fixture(undefined, 'probeModes');
    try {
      if (!f.adapter?.probeModesRaw) throw new Error('Missing real projected mode adapter');
      let outcome: unknown = 'pending';
      const discovery = f.adapter.probeModesRaw({ cwd: f.root, timeoutMs: 2_000, accountSettings: { wait: true } });
      void discovery.then(value => { outcome = value; }, error => { outcome = error; });
      await f.inventory;
      await expect.poll(() => readFile(f.pendingMarker, 'utf8')).toBe('pending');
      // The native budget initiates cancellation; the existing process owner
      // still completes its normal child-disposal lifetime before settlement.
      await expect.poll(() => outcome, { timeout: 10_000 }).toMatchObject({ name: 'AgentPreflightDeadlineError' });
      expectChildClosed(f.pid());
    } finally { await f.dispose(); }
  }, 60_000);

  it('keeps a delayed native inventory success inside the authored mode budget and disposes its child', async () => {
    const f = await fixture(undefined, 'probeModes');
    try {
      await expect(f.adapter?.probeModesRaw?.({ cwd: f.root, timeoutMs: 30_000 })).resolves.toEqual([
        { name: 'build', description: 'Native build mode' },
        { name: 'custom-review', description: 'Project mode' },
      ]);
      expectChildClosed(f.pid());
    } finally { await f.dispose(); }
  }, 60_000);

  it.each([true, false])('probes the native OpenCode mode inventory through the normal host owner (hook bound: %s)', async (bindProbe) => {
    const f = await fixture({ bindProbe });
    try {
      if (!f.adapter) throw new Error('Missing real projected preflight adapter');
      const observation = await probeAgentModesBestEffort({ agentId: 'opencode', cwd: f.root,
        accountSettings: { opencodeCliGeneration: 'stable' },
        catalogEntry: preflightCatalogEntryFixture('opencode', f.adapter) });
      expect(observation.availableModes).toEqual(bindProbe ? [
        { id: 'build', name: 'build', description: 'Native build mode' },
        { id: 'custom-review', name: 'custom-review', description: 'Project mode' },
      ] : []);
      expect(observation.source === 'dynamic').toBe(bindProbe);
    } finally { await f.dispose(); }
  }, 60_000);

  it('reads models and modes from the retained OpenCode server through the preflight host', async () => {
    const f = await fixture({ bindProbe: true });
    const server = createServer((request, response) => {
      const path = request.url?.split('?')[0];
      const body = path === '/global/health' ? { healthy: true }
        : path === '/agent' ? [{ name: 'remote-only', mode: 'primary' }]
        : path === '/provider' ? { all: [{ id: 'remote', models: {
          'remote-only': { id: 'remote-only', name: 'Remote model' },
        } }], connected: ['remote'] } : null;
      response.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture address');
      if (!f.adapter?.probeModesRaw || !f.adapter.probeModelsRaw) throw new Error('Missing OpenCode preflight adapter');
      const params = {
        cwd: f.root, timeoutMs: 30_000,
        acquireEnvironment: async () => { throw new Error('Attached preflight must not acquire a local launch environment'); },
        runtimeDescriptorV1: { v: 1 as const, agentId: 'opencode', agent: {
          backendMode: 'server', serverBaseUrlExplicit: true, serverBaseUrl: `http://127.0.0.1:${address.port}`,
        } },
      };
      await expect(f.adapter.probeModesRaw(params)).resolves.toMatchObject([{ id: 'remote-only' }]);
      await expect(f.adapter.probeModelsRaw(params)).resolves.toMatchObject([{ id: 'remote/remote-only' }]);
    } finally {
      if (server.listening) await new Promise<void>(resolve => server.close(() => resolve()));
      await f.dispose();
    }
  }, 60_000);

  it('reads the native OpenCode model catalog with the selected tool and native data directory', async () => {
    const f = await fixture({ bindProbe: true, requireDataHome: true, version: '2.6.7' });
    try {
      if (!f.adapter?.probeModelsRaw) throw new Error('Missing real projected model adapter');
      const params = {
        cwd: f.root,
        accountSettings: { opencodeCliGeneration: 'v2' },
        env: { PATH: f.root, HOME: f.root, USERPROFILE: f.root, XDG_DATA_HOME: f.root, HAPPIER_HOME_DIR: f.root },
      };
      // The scoped tool can start the native service without an OpenCode binary on ambient PATH.
      await expect(f.adapter.probeModelsRaw({ ...params, timeoutMs: 30_000 })).resolves.toEqual([
        expect.objectContaining({ id: 'native-source/native-model' }),
      ]);
      await expect(probeAgentModelsBestEffort({
        ...params,
        agentId: 'opencode',
        catalogEntry: preflightCatalogEntryFixture('opencode', f.adapter),
      })).resolves.toMatchObject({
        source: 'dynamic',
        availableModels: expect.arrayContaining([expect.objectContaining({ id: 'native-source/native-model' })]),
      });
    } finally { await f.dispose(); }
  }, 60_000);

  it('uses the real managed service owner with the selected environment and cwd, then closes its process', async () => {
    const f = await fixture();
    try {
      await expect(f.adapter?.probeCatalogsRaw?.({ cwd: f.root, timeoutMs: 30_000, env: { SELECTED_NATIVE: 'project-selection' } })).resolves.toMatchObject({ commands: [{ name: 'project-command' }], skills: [], cwd: f.root, selected: 'project-selection', authenticated: true });
      expectChildClosed(f.pid());
    } finally { await f.dispose(); }
  }, 60_000);

  it('cancels a pending native read and closes the managed process on the containing probe deadline', async () => {
    const f = await fixture();
    try {
      await expect(f.adapter?.probeCatalogsRaw?.({ cwd: f.root, timeoutMs: 2_000, accountSettings: { wait: true } })).rejects.toThrow();
      expectChildClosed(f.pid());
    } finally { await f.dispose(); }
  }, 60_000);

  it.each(['cancel', 'deadline', 'retire'] as const)('closes concurrent OpenCode model, mode and catalog servers still starting on %s', async (event) => {
    const f = await fixture({ bindProbe: true }, 'probeCatalogs', undefined, { holdHealth: true });
    const caller = new AbortController();
    const deadline = new AbortController();
    const params = {
      cwd: f.root, timeoutMs: 30_000, signal: caller.signal, deadlineSignal: deadline.signal,
      accountSettings: { opencodeCliGeneration: 'stable' },
    };
    try {
      if (!f.adapter?.probeModelsRaw || !f.adapter.probeModesRaw || !f.adapter.probeCatalogsRaw) {
        throw new Error('Missing projected OpenCode probes');
      }
      const probes = Promise.allSettled([
        f.adapter.probeModelsRaw(params),
        f.adapter.probeModesRaw(params),
        f.adapter.probeCatalogsRaw(params),
      ]);
      const readPids = async () => (await readFile(f.startingMarker, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
      await expect.poll(readPids).toHaveLength(3);
      const pids = await readPids();
      if (event === 'cancel') caller.abort();
      else if (event === 'deadline') deadline.abort();
      else await f.retire();
      expect((await probes).map(({ status }) => status)).toEqual(['rejected', 'rejected', 'rejected']);
      await expect.poll(async () => await Promise.all(pids.map(pid => waitForProcessExit(pid, { timeoutMs: 1_000 }))), {
        timeout: 8_000,
      }).toEqual([true, true, true]);
    } finally { caller.abort(); await f.dispose(); }
  }, 30_000);
});
