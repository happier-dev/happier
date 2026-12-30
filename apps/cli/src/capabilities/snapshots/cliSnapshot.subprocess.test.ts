import { describe, expect, it } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { delimiter, join } from 'node:path';
import { createProbeTempDir, writeExecutableScript } from '@/capabilities/probes/agentModelsProbe.testkit';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { waitForProcessExit } from '@/testkit/process/spawn';
import { resolveAgentCliRuntimeSpecForLookupId } from '@/packagedRuntime/managedTools/requireAgentCliCommand';
import { detectCliSnapshotOnDaemonPath, invalidateCliSnapshots, probeAgentCliForInstall } from './cliSnapshot';

describe('CLI inventory subprocess integration', () => {

  it.skipIf(process.platform === 'win32')('reaps a SIGTERM-ignoring version probe and lets an ordinary request retry', async () => {
    const fixture = await createProbeTempDir('pr936-deadline');
    const scope = createEnvKeyScope(['HAPPIER_CODEX_PATH', 'HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS']);
    const launcher = join(fixture.dir, 'codex.cjs');
    const pids = join(fixture.dir, 'pids');
    const release = join(fixture.dir, 'release');
    let pending: ReturnType<typeof detectCliSnapshotOnDaemonPath> | undefined;
    try {
      await writeExecutableScript(launcher, `
        const fs = require('node:fs');
        process.on('SIGTERM', () => {});
        fs.appendFileSync(${JSON.stringify(pids)}, String(process.pid) + '\\n');
        setInterval(() => { if (fs.existsSync(${JSON.stringify(release)})) process.exit(0); }, 10);
        // A broken owner still leaves only a finite fixture, and its late version
        // would fail the assertion rather than masquerade as a deadline result.
        setTimeout(() => { console.log('codex 9.9.9'); process.exit(0); }, 5000);
      `);
      scope.patch({ HAPPIER_CODEX_PATH: launcher, HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS: '1000' });
      invalidateCliSnapshots();
      const request = { requestedCliNames: ['codex'] as const, requestedTools: [] };
      pending = detectCliSnapshotOnDaemonPath(request);
      expect((await pending).clis.codex.version).toBeUndefined();
      const ownedPids = (await readFile(pids, 'utf8')).trim().split(/\s+/).map(Number);
      expect(ownedPids.length).toBeGreaterThan(0);
      for (const pid of ownedPids) expect(await waitForProcessExit(pid, { timeoutMs: 2_000 })).toBe(true);
      await writeFile(launcher, "console.log('codex 2.0.0');\n");
      // A distinct snapshot key reaches the same ordinary version-probe key,
      // proving the failed shared process did not retain an in-flight promise.
      expect((await detectCliSnapshotOnDaemonPath({ ...request, requestedTools: ['windowsTerminal'] })).clis.codex.version).toBe('2.0.0');
    } finally {
      await writeFile(release, 'exit');
      if (pending) await Promise.allSettled([pending]);
      scope.restore(); invalidateCliSnapshots(); await fixture.cleanup();
    }
  }, 60_000);
  it('observes a changed delegated program after an explicit refresh', async () => {
    const fixture = await createProbeTempDir('pr936-delegated');
    const scope = createEnvKeyScope(['HAPPIER_CODEX_PATH']);
    try {
      const target = join(fixture.dir, 'provider.cjs');
      const launcher = join(fixture.dir, 'codex.cjs');
      await writeExecutableScript(launcher, "require('./provider.cjs');\n");
      await writeFile(target, "console.log('codex 1.2.3');\n");
      scope.patch({ HAPPIER_CODEX_PATH: launcher });
      invalidateCliSnapshots();
      const request = { requestedCliNames: ['codex'] as const, requestedTools: [], bypassCache: true };
      expect((await detectCliSnapshotOnDaemonPath(request)).clis.codex.version).toBe('1.2.3');
      await writeFile(target, "console.log('codex 2.0.0');\n");
      expect((await detectCliSnapshotOnDaemonPath(request)).clis.codex.version).toBe('2.0.0');
    } finally { scope.restore(); invalidateCliSnapshots(); await fixture.cleanup(); }
  });

  it.each([false, true])('coalesces version reads (slow first start: %s) and recovers without refresh', async slowFirstStart => {
    const fixture = await createProbeTempDir('agent-version-recovery');
    const scope = createEnvKeyScope(['HAPPIER_CODEX_PATH', 'HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS', 'HAPPIER_TEST_PROBE_COUNTER']);
    try {
      const counter = join(fixture.dir, 'calls.txt');
      const launcher = join(fixture.dir, 'codex.cjs');
      await writeExecutableScript(launcher, `
        const fs = require('node:fs');
        const counter = process.env.HAPPIER_TEST_PROBE_COUNTER;
        const firstStart = !fs.existsSync(counter);
        fs.appendFileSync(counter, 'x');
        setTimeout(() => console.log('codex 1.2.3'), firstStart && ${slowFirstStart} ? 5000 : 100);
      `);
      scope.patch({ HAPPIER_CODEX_PATH: launcher, HAPPIER_CLI_SNAPSHOT_PROBE_TIMEOUT_MS: '3000', HAPPIER_TEST_PROBE_COUNTER: counter });
      invalidateCliSnapshots();
      const request = { requestedCliNames: ['codex'] as const, requestedTools: [] };
      const snapshots = await Promise.all([
        detectCliSnapshotOnDaemonPath(request),
        detectCliSnapshotOnDaemonPath({ ...request, requestedCliNames: ['codex', 'claude'] }),
      ]);
      for (const { clis: { codex } } of snapshots) {
        expect(codex).toMatchObject({ available: true, installed: true });
        expect(codex.version ?? null).toBe(slowFirstStart ? null : '1.2.3');
      }
      expect(await readFile(counter, 'utf8')).toBe('x');
      expect((await detectCliSnapshotOnDaemonPath(request)).clis.codex.version).toBe('1.2.3');
      expect(await readFile(counter, 'utf8')).toBe(slowFirstStart ? 'xx' : 'x');
    } finally { scope.restore(); invalidateCliSnapshots(); await fixture.cleanup(); }
  }, 30_000);
  it.each([
    'marked launcher', 'npx', 'uvx', 'bunx', 'npm exec', 'npm --silent exec',
    'pnpm dlx', 'yarn dlx', 'uv tool run', 'bun x', 'node npx-cli.js',
    ...(process.platform === 'win32' ? [] : ['exec env npx']),
  ])('never executes a %s during Agent detection', async kind => {
    const fixture = await createProbeTempDir('agent-install-on-launch');
    const windows = process.platform === 'win32';
    const launcher = join(fixture.dir, windows ? 'cursor-agent.cmd' : 'cursor-agent');
    const counter = join(fixture.dir, 'runs.txt');
    const nodeShim = kind === 'node npx-cli.js';
    const envWrapper = kind === 'exec env npx';
    const shimName = envWrapper ? 'npx' : kind === 'marked launcher' ? 'lazy-run' : nodeShim ? 'npx-cli.js' : kind.split(' ')[0];
    const shim = join(fixture.dir, windows && !nodeShim ? shimName + '.cmd' : shimName);
    const scope = createEnvKeyScope(['HAPPIER_CURSOR_PATH', 'HAPPIER_TEST_PROBE_COUNTER', 'PATH']);
    try {
      await writeExecutableScript(shim, nodeShim
        ? "require('node:fs').appendFileSync(process.env.HAPPIER_TEST_PROBE_COUNTER, 'x'); console.log('cursor 1.2.3');\n"
        : windows ? '@echo off\r\necho launched>>"%HAPPIER_TEST_PROBE_COUNTER%"\r\necho cursor 1.2.3\r\n'
        : '#!/bin/sh\nprintf x >> "$HAPPIER_TEST_PROBE_COUNTER"\necho "cursor 1.2.3"\n');
      const marker = kind === 'marked launcher' ? 'ascii-harness-shim' : 'package runner';
      const invocation = envWrapper ? 'env npx -y cursor-agent' : nodeShim ? `"${process.execPath}" "${shim}" -y cursor-agent`
        : `"${shim}" ${kind === 'marked launcher' ? 'cursor cursor-agent'
          : kind.includes(' ') ? `${kind.slice(shimName.length + 1)} cursor-agent` : '-y cursor-agent'}`;
      await writeExecutableScript(launcher, windows
        ? `@echo off\r\nrem ${marker}\r\n${invocation} %*\r\n`
        : `#!/bin/sh\n# ${marker}\nexec ${invocation} "$@"\n`);
      scope.patch({ HAPPIER_CURSOR_PATH: launcher, HAPPIER_TEST_PROBE_COUNTER: counter,
        ...(envWrapper ? { PATH: `${fixture.dir}${delimiter}${process.env.PATH ?? ''}` } : {}) });
      invalidateCliSnapshots();
      const request = { requestedCliNames: ['cursor'] as const, requestedTools: [] };
      const snapshots = await Promise.all([
        detectCliSnapshotOnDaemonPath({ ...request, includeVersion: false }),
        detectCliSnapshotOnDaemonPath({ ...request, includeLoginStatus: true, bypassCache: true }),
      ]);
      await expect(readFile(counter, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
      for (const snapshot of snapshots) {
        const cli = snapshot.clis.cursor;
        const isImageShim = kind === 'marked launcher';
        expect(cli).toMatchObject({
          available: !isImageShim, installed: !isImageShim, signIn: { status: 'unknown' },
          ...(isImageShim ? { install: { available: true } } : { resolvedPath: launcher }),
        });
        expect(cli.version ?? null).toBeNull();
        if (isImageShim) expect(cli).not.toHaveProperty('resolvedCommand');
        else expect(cli.resolvedCommand).toEqual(expect.any(String));
      }
      if (kind === 'marked launcher') {
        expect(await probeAgentCliForInstall({ runtimeSpec: resolveAgentCliRuntimeSpecForLookupId('cursor') }))
          .toMatchObject({ installed: true, version: '1.2.3' });
        expect((await readFile(counter, 'utf8')).trim()).toBe(windows ? 'launched' : 'x');
      }
    } finally { scope.restore(); invalidateCliSnapshots(); await fixture.cleanup(); }
  });
});
