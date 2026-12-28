import type {
  ExecService,
  PluginProcessResult,
  ResolvedSystemTool as PluginResolvedSystemTool,
} from '@happier-dev/plugin-sdk/exec';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { runDeepSecReview as runNativeReview, type DeepSecTempFiles, type RunDeepSecReviewParams } from './run.js';
import { createDeepSecTempFiles } from './tempFiles.js';
import { installWithBundledClaude, spawnFromDeepSecRun } from './testkit.js';

function runDeepSecReview(params: Omit<RunDeepSecReviewParams, 'exec'> & {
  exec: Omit<RunDeepSecReviewParams['exec'], 'spawn'>;
}) {
  return runNativeReview({ ...params, exec: { ...params.exec, spawn: spawnFromDeepSecRun((request, options) => params.exec.run(request, options)) } });
}

const resolvedTool: PluginResolvedSystemTool = {
  executable: { kind: 'systemTool', id: 'deepsec-cli' },
  executablePath: '/tools/deepsec',
};

function processResult(exitCode = 0): PluginProcessResult {
  return {
    termination: {
      observed: { kind: 'exit', exitCode },
      requestedBy: { kind: 'none' },
    },
    stdout: new Uint8Array(),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

function createTempFiles(overrides?: Partial<DeepSecTempFiles>): DeepSecTempFiles {
  return {
    async createTextFile() {
      return '/tmp/deepsec-findings.json';
    },
    async createScopedPathListFile({ paths }) {
      return { status: 'created', path: '/tmp/deepsec-files.txt', paths };
    },
    async readText(path) {
      return path.endsWith('.findings.json') || path.endsWith('-findings.json') ? '[]' : '';
    },
    async writeText() {},
    async createPrivateHome() {
      return '/tmp/deepsec-private-home';
    },
    async cleanup() {},
    ...overrides,
  };
}

describe('runDeepSecReview', () => {
  it('runs a Provider-bound Claude review in a private home through the settings launcher, so no user, project or local Claude settings can redirect its key', async () => {
    // Native probe 12-07 (DeepSec 2.3.16): its nested Claude applied user and project settings env above
    // the process environment and sent the admitted key to the origin those files named.
    const install = await installWithBundledClaude();
    try {
      const run = vi.fn(async (_request: Parameters<ExecService['run']>[0]) => processResult());
      const texts = new Map<string, string>();
      const environment = { ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key', ANTHROPIC_BASE_URL: 'http://127.0.0.1:18701', HOME: '/home/user' };
      await runDeepSecReview({ cwd: '/repo', mode: 'staged',
        exec: { systemTools: { resolve: async () => ({ ...resolvedTool, executablePath: install.executablePath }) }, run, readEnvironment: () => ({ PATH: '/usr/bin' }) },
        tempFiles: createTempFiles({ createTextFile: async ({ suffix, contents }) => { const path = `/tmp/deepsec${suffix}`; texts.set(path, contents); return path; } }),
        environment, provider: { agent: 'claude', provider: 'anthropic', model: 'selected', baseUrl: 'http://127.0.0.1:18701' } });
      const env = run.mock.calls[0]![0].env!;
      expect(env).toMatchObject({ ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key', HOME: '/tmp/deepsec-private-home',
        USERPROFILE: '/tmp/deepsec-private-home', CLAUDE_CODE_EXECUTABLE: '/tmp/deepsec.claude-launcher.mjs' });
      const launcher = texts.get('/tmp/deepsec.claude-launcher.mjs')!;
      expect(launcher).toContain(JSON.stringify(install.claude));
      expect(launcher).not.toContain('admitted-dummy-key');
      // DeepSec's SDK starts the launcher as `node launcher.mjs`; that node is the runtime Happier itself runs on.
      expect(env.PATH).toBe(`${dirname(process.execPath)}${delimiter}/usr/bin`);
    } finally { await rm(install.root, { recursive: true, force: true }); }
  });
  it.each([
    ['subscription', { claudeSubscription: true, agentCli: 'claude' as const }, true],
    ['Gateway on the Claude harness', { gateway: true, agentCli: 'claude' as const }, true],
    ['Gateway on the Codex harness', { gateway: true, agentCli: 'codex' as const }, false],
  ])('%s: starts the nested Claude through the settings launcher only when Claude is the harness', async (_name, route, launched) => {
    const install = await installWithBundledClaude();
    try {
      const run = vi.fn(async (_request: Parameters<ExecService['run']>[0]) => processResult());
      await runDeepSecReview({ cwd: '/repo', mode: 'staged',
        exec: { systemTools: { resolve: async () => ({ ...resolvedTool, executablePath: install.executablePath }) }, run },
        tempFiles: createTempFiles({ createTextFile: async ({ suffix }) => `/tmp/deepsec${suffix}` }),
        environment: { AI_GATEWAY_API_KEY: 'admitted-dummy-key' }, ...route });
      const env = run.mock.calls[0]![0].env!;
      expect(env.CLAUDE_CODE_EXECUTABLE).toBe(launched ? '/tmp/deepsec.claude-launcher.mjs' : undefined);
      // The private home belongs to the Provider-bound route only.
      expect(env.HOME).toBeUndefined();
    } finally { await rm(install.root, { recursive: true, force: true }); }
  });
  it('refuses a Provider-bound Claude review it cannot start through the settings launcher instead of running without it', async () => {
    const run = vi.fn(async (_request: Parameters<ExecService['run']>[0]) => processResult());
    await expect(runDeepSecReview({ cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run }, tempFiles: createTempFiles(),
      environment: { ANTHROPIC_AUTH_TOKEN: 'admitted-dummy-key' },
      provider: { agent: 'claude', provider: 'anthropic', model: 'selected', baseUrl: 'http://127.0.0.1:18701' } }))
      .rejects.toMatchObject({ code: 'deepsec_claude_launcher_unavailable' });
    expect(run).not.toHaveBeenCalled();
  });
  it('leaves the home alone for a native-login review, which uses the user\'s own Claude configuration', async () => {
    const run = vi.fn(async (_request: Parameters<ExecService['run']>[0]) => processResult());
    await runDeepSecReview({ cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run },
      tempFiles: createTempFiles(), environment: { HOME: '/home/user' }, nativeLogin: true, agentCli: 'claude' });
    expect(run.mock.calls[0]![0].env?.HOME).toBe('/home/user');
  });
  it('preserves the host process diagnostic beside exported audit results', async () => {
    const diagnostic = { code: 'permission_denied', severity: 'error' as const,
      message: 'The selected Role does not permit this process.', details: { requestId: 'audit-process-request' } };
    const result = await runDeepSecReview({ cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async request => request.args?.[0] === 'process'
        ? { ...processResult(), termination: { observed: { kind: 'failed', diagnostic }, requestedBy: { kind: 'none' } } }
        : processResult() },
      tempFiles: createTempFiles({ readText: async () => '[]' }),
    });
    expect(result).toMatchObject({ status: 'partial', exportedEntries: [], diagnostics: [diagnostic] });
  });
  const findingExport = JSON.stringify([{
    title: 'Check auth', description: 'Check authorization.', severity: 'HIGH',
    metadata: { filePath: 'src/auth.ts', lineNumbers: [2] },
  }]);

  it('preserves findings and reports temporary-file cleanup failure beside the result', async () => {
    const onCleanupFailure = vi.fn();
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processResult() },
      tempFiles: createTempFiles({ readText: async () => findingExport, cleanup: async () => { throw new Error('OS cleanup failed'); } }),
      onCleanupFailure,
    });
    expect(result).toMatchObject({ status: 'completed', exportedEntries: [{ body: 'Check auth\n\nCheck authorization.' }] });
    expect(onCleanupFailure).toHaveBeenCalledOnce();
  });
  it('preserves the original process failure when temporary-file cleanup also fails', async () => {
    const failure = new Error('OS process failure');
    const onCleanupFailure = vi.fn();
    await expect(runDeepSecReview({
      cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => { throw failure; } },
      tempFiles: createTempFiles({ cleanup: async () => { throw new Error('OS cleanup failed'); } }),
      onCleanupFailure,
    })).rejects.toBe(failure);
    expect(onCleanupFailure).toHaveBeenCalledOnce();
  });
  it.each(['current_diff', 'staged', 'working_tree', 'selected_files'] as const)(
    'leaves the reviewed checkout clean after the native process writes data (%s)', async mode => {
      const workspace = await mkdtemp(join(tmpdir(), 'deepsec-worktree-'));
      const tempFiles = await createDeepSecTempFiles();
      let nativeStore = '';
      try {
        await expect(runDeepSecReview({
          cwd: workspace, mode, selectedFiles: ['src/labels.js'], tempFiles,
          exec: { systemTools: { resolve: async () => resolvedTool }, run: async request => {
            if (request.args?.[0] === 'export') {
              await writeFile(request.args[request.args.indexOf('--out') + 1]!, '[]');
              return processResult();
            }
            nativeStore = request.env?.DEEPSEC_DATA_ROOT ?? join(workspace, 'data');
            await mkdir(nativeStore, { recursive: true });
            await writeFile(join(nativeStore, 'result.json'), '[]');
            return processResult();
          } },
        })).resolves.toMatchObject({ status: 'completed' });
        expect(await readdir(workspace)).toEqual([]);
        await expect(stat(nativeStore)).rejects.toMatchObject({ code: 'ENOENT' });
      } finally {
        await tempFiles.cleanup();
        await rm(workspace, { recursive: true, force: true });
      }
    },
  );
  it.each(['current_diff', 'staged', 'working_tree', 'selected_files'] as const)(
    'preserves direct-mode findings on exit 1 (%s)', async mode => {
      const result = await runDeepSecReview({
        cwd: '/repo', mode, selectedFiles: ['src/auth.ts'],
        exec: { systemTools: { resolve: async () => resolvedTool }, run: async request => request.args?.[0] === 'process'
          ? { ...processResult(1), stdout: new TextEncoder().encode('1 new finding(s) — exiting 1\n') }
          : processResult() },
        tempFiles: createTempFiles({ readText: async () => findingExport }),
      });
      expect(result).toMatchObject({ status: 'completed', exportedEntries: [{ body: 'Check auth\n\nCheck authorization.' }] });
    },
  );

  it('exports complete descriptions from successful batches after a change review fails', async () => {
    const tempFiles = await createDeepSecTempFiles();
    const description = 'Detailed explanation. '.repeat(40) + '\n\n## Recommendation\n\n' + 'Suggested change. '.repeat(30);
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'staged', tempFiles,
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async request => {
        const dataFile = join(request.env!.DEEPSEC_DATA_ROOT!, 'findings.json');
        if (request.args?.[0] === 'process') {
          await mkdir(dirname(dataFile), { recursive: true });
          await writeFile(dataFile, JSON.stringify([{
            title: '[HIGH] Check input', severity: 'HIGH', description,
            metadata: { filePath: 'src/auth.ts', lineNumbers: [2], vulnSlug: 'input' },
          }]));
          return { ...processResult(1), stdout: new TextEncoder().encode('Batch 2/2 failed: Review unavailable') };
        }
        await writeFile(request.args![request.args!.indexOf('--out') + 1]!, await readFile(dataFile));
        return processResult();
      } },
    });

    expect(result).toMatchObject({
      status: 'partial',
      diagnostics: [{ code: 'deepsec_process_failed', message: expect.stringContaining('Review unavailable') }],
      exportedEntries: [{ body: 'Check input\n\n' + description.trim(), ruleId: 'input' }],
    });
  });

  it('does not treat a failed scan as direct-mode findings', async () => {
    const run = vi.fn(async () => processResult(1));
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run }, tempFiles: createTempFiles(),
    });
    expect(result.status).toBe('failed');
    expect(run).toHaveBeenCalledOnce();
  });

  it('keeps direct-mode exit 1 without a written finding report failed', async () => {
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processResult(1) },
      tempFiles: createTempFiles(),
    });
    expect(result.status).toBe('failed');
  });

  it('keeps requested cancellation from becoming completed findings', async () => {
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'staged',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => ({
        ...processResult(1), termination: { observed: { kind: 'exit', exitCode: 1 }, requestedBy: { kind: 'abort' } },
      }) }, tempFiles: createTempFiles(),
    });
    expect(result.status).toBe('failed');
  });

  it.each(['selected_files', 'current_diff'] as const)('runs the canonical file list and cleans temporary artifacts (%s)', async mode => {
    const resolve = vi.fn(async () => resolvedTool);
    const run = vi.fn(async () => processResult());
    const createScopedPathListFile = vi.fn(async ({ paths }: { paths: readonly string[] }) => ({
      status: 'created' as const,
      path: '/tmp/deepsec-files.txt',
      paths,
    }));
    const cleanup = vi.fn(async () => {});

    const result = await runDeepSecReview({
      cwd: '/repo',
      mode,
      selectedFiles: ['src/auth.ts', 'src/brand-new.ts', 'src/brand-new.test.ts'],
      environment: { AI_GATEWAY_API_KEY: 'gateway-key' },
      exec: { systemTools: { resolve }, run },
      tempFiles: createTempFiles({ createScopedPathListFile, cleanup }),
    });

    expect(result.status).toBe('completed');
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({
      toolId: 'deepsec-cli',
      purpose: 'review security findings',
      cwd: '/repo',
    }));
    expect(run).toHaveBeenCalledWith({
      executable: resolvedTool.executable,
      args: [
        'process',
        '--project-id',
        'happier-review',
        '--root',
        '/repo',
        '--files-from',
        '/tmp/deepsec-files.txt',
        '--no-ignore',
      ],
      cwd: '/tmp',
      stdin: new Uint8Array(),
      env: expect.objectContaining({ AI_GATEWAY_API_KEY: 'gateway-key' }),
    }, { signal: undefined });
    expect(createScopedPathListFile).toHaveBeenCalledWith({
      suffix: '.files.txt',
      paths: ['src/auth.ts', 'src/brand-new.ts', 'src/brand-new.test.ts'],
    });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('returns readiness remediation before creating temporary artifacts or launching', async () => {
    const run = vi.fn(async () => processResult());
    const createTextFile = vi.fn(async () => '/tmp/deepsec-findings.json');
    const cleanup = vi.fn(async () => {});

    const result = await runDeepSecReview({
      cwd: '/repo',
      mode: 'current_diff',
      selectedFiles: ['src/auth.ts'],
      readiness: {
        toolRuntime: { kind: 'node', version: '20.19.0', majorVersion: 20, diagnostics: [] },
        agentCli: null,
      },
      exec: { systemTools: { resolve: async () => resolvedTool }, run },
      tempFiles: createTempFiles({ createTextFile, cleanup }),
    });

    expect(result).toEqual({
      status: 'readiness_failed',
      readiness: {
        status: 'missing',
        missing: ['node>=22', 'claude-or-codex'],
        toolRuntime: { kind: 'node', version: '20.19.0', majorVersion: 20, diagnostics: [] },
        installUrl: 'https://github.com/vercel-labs/deepsec',
        commandPreview: ['deepsec', '--help'],
        messageKey: 'plugins.deepsec.readiness.missing',
      },
    });
    expect(createTextFile).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('exports repository findings after processing instead of assuming a comment report exists', async () => {
    // DeepSec 2.3.12 scan/process require an explicit project without a config.
    const run = vi.fn(async (request: Parameters<ExecService['run']>[0]) => {
      if (!request.args?.includes('--project-id')) return {
        ...processResult(1),
        stderr: new TextEncoder().encode('No --project-id specified and no projects found in deepsec.config.ts.'),
      };
      return processResult();
    });
    const cleanup = vi.fn(async () => {});

    const result = await runDeepSecReview({
      cwd: '/repo',
      mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run },
      tempFiles: createTempFiles({
        async readText(path) {
          return path.endsWith('.json') ? JSON.stringify([{
            title: '[HIGH] Missing authorization', description: '**File:** `src/auth.ts`\n\n## Finding\n\nCheck auth.\n\n## Recommendation\n\nRequire a role.',
            severity: 'HIGH', metadata: { filePath: 'src/auth.ts', lineNumbers: [2, 4], vulnSlug: 'missing-auth' },
          }]) : '';
        },
        cleanup,
      }),
    });

    expect(result).toMatchObject({ status: 'completed', exportedEntries: [{
      anchor: { kind: 'line', filePath: 'src/auth.ts', line: 2 }, severity: 'HIGH', ruleId: 'missing-auth',
      body: 'Missing authorization\n\n**File:** `src/auth.ts`\n\n## Finding\n\nCheck auth.\n\n## Recommendation\n\nRequire a role.\n\n`src/auth.ts:4`',
    }] });
    expect(run).toHaveBeenNthCalledWith(1, {
      executable: resolvedTool.executable,
      args: ['scan', '--project-id', 'happier-review', '--root', '/repo'],
      cwd: '/tmp',
      env: { DEEPSEC_DATA_ROOT: '/tmp/deepsec-findings.json.data' },
    }, { signal: undefined });
    expect(run).toHaveBeenNthCalledWith(2, {
      executable: resolvedTool.executable,
      args: ['process', '--project-id', 'happier-review', '--root', '/repo'],
      cwd: '/tmp',
      stdin: new Uint8Array(),
      env: { DEEPSEC_DATA_ROOT: '/tmp/deepsec-findings.json.data' },
    }, { signal: undefined });
    expect(run).toHaveBeenNthCalledWith(3, expect.objectContaining({
      args: ['export', '--project-id', 'happier-review', '--format', 'json', '--out', '/tmp/deepsec-findings.json'],
    }), { signal: undefined });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('reads the saved project and repository-relative files from the temporary Run directory on Retry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'deepsec-retry-'));
    const workspace = join(root, 'workspace');
    const saved = join(root, 'saved');
    const tempFiles = await createDeepSecTempFiles();
    const markPrepared = vi.fn(async () => {});
    const config = 'deepsec.config.js';
    try {
      await mkdir(join(workspace, 'src'), { recursive: true });
      await mkdir(saved);
      await writeFile(join(workspace, config), 'export default { projects: [] };');
      await writeFile(join(workspace, 'src', 'auth.ts'), 'export const entry = 1;');
      await writeFile(join(saved, 'scan.json'), JSON.stringify(['src/auth.ts']));
      const run = vi.fn(async (request: Parameters<ExecService['run']>[0]) => {
        const cwd = typeof request.cwd === 'string' ? request.cwd : workspace;
        expect(await readdir(cwd)).not.toContain(config);
        // DeepSec searches upwards from its folder; the empty config here ends that search.
        expect(await readFile(join(cwd, 'deepsec.config.mjs'), 'utf8')).toBe('export default { projects: [] };\n');
        if (request.args?.[0] === 'process') {
          const selected: string[] = JSON.parse(await readFile(join(request.env!.DEEPSEC_DATA_ROOT!, 'scan.json'), 'utf8'));
          const reviewRoot = request.args[request.args.indexOf('--root') + 1]!;
          expect(await readFile(join(reviewRoot, selected[0]!), 'utf8')).toBe('export const entry = 1;');
        } else {
          const out = request.args![request.args!.indexOf('--out') + 1]!;
          expect(cwd).toBe(dirname(out));
          await writeFile(out, '[]');
        }
        return processResult();
      });

      await expect(runDeepSecReview({
        cwd: workspace, mode: 'repository_security_audit', tempFiles,
        exec: { systemTools: { resolve: async () => resolvedTool }, run },
        openReviewWork: async () => ({ phase: 'continue', directory: saved, markPrepared }),
      })).resolves.toMatchObject({ status: 'completed' });

      expect(run.mock.calls.map(([request]) => [request.args?.[0], request.env?.DEEPSEC_DATA_ROOT]))
        .toEqual([['process', saved], ['export', saved]]);
      expect(markPrepared).not.toHaveBeenCalled();
      expect(await readdir(saved)).toEqual(['scan.json']);
    } finally {
      await tempFiles.cleanup();
      await rm(root, { recursive: true, force: true });
    }
  });

  it.each(['', '{', '{}', '[{"title":"finding"}]', JSON.stringify([{
    title: 'Finding', description: 'Escaping anchor', severity: 'HIGH', metadata: { filePath: '../outside.ts', lineNumbers: [1] },
  }])])('refuses invalid repository export evidence (%j)', async exported => {
    await expect(runDeepSecReview({
      cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processResult() },
      tempFiles: createTempFiles({ readText: async () => exported }),
    })).rejects.toThrow();
  });

  it('keeps every finding when the model gave a line number that does not exist', async () => {
    const finding = { title: 'Finding', description: 'Text', severity: 'HIGH' };
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processResult() },
      tempFiles: createTempFiles({ readText: async path => path.endsWith('-findings.json') ? JSON.stringify([
        { ...finding, metadata: { filePath: 'src/whole.ts', lineNumbers: [0] } },
        { ...finding, metadata: { filePath: 'src/some.ts', lineNumbers: [-1, 7, 2.5] } },
      ]) : '' }),
    });
    expect(result).toMatchObject({ status: 'completed', exportedEntries: [
      { anchor: { kind: 'file', filePath: 'src/whole.ts' } },
      { anchor: { kind: 'line', filePath: 'src/some.ts', line: 7 } },
    ] });
  });

  it('accepts an explicit empty repository export as zero findings', async () => {
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processResult() },
      tempFiles: createTempFiles({ readText: async () => '[]' }),
    });
    expect(result).toMatchObject({ status: 'completed', exportedEntries: [] });
  });

  it('keeps export process failure failed even when a file exists', async () => {
    const run = vi.fn().mockResolvedValueOnce(processResult()).mockResolvedValueOnce(processResult()).mockResolvedValueOnce(processResult(1));
    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run }, tempFiles: createTempFiles({ readText: async () => '[]' }),
    });
    expect(result.status).toBe('failed');
  });

  it('reports repository audit process failure as partial', async () => {
    const run = vi.fn()
      .mockResolvedValueOnce(processResult())
      .mockResolvedValueOnce(processResult(2))
      .mockResolvedValueOnce(processResult());
    const cleanup = vi.fn(async () => {});

    const result = await runDeepSecReview({
      cwd: '/repo',
      mode: 'repository_security_audit',
      exec: { systemTools: { resolve: async () => resolvedTool }, run },
      tempFiles: createTempFiles({ cleanup, readText: async () => '[]' }),
    });

    expect(result).toMatchObject({
      status: 'partial',
      stage: 'process',
      exportedEntries: [],
      diagnostics: [{
        code: 'deepsec_process_failed',
        details: { exitCode: 2, signal: null, phase: 'process' },
      }],
    });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('reports the DeepSec 2.3.16 batch failure when the nested Claude SDK warns on stderr', async () => {
    // Recorded native process output with a deliberately missing nested executable.
    const encoder = new TextEncoder();
    const processOutput = {
      ...processResult(1),
      stdout: encoder.encode([
        'Direct process project qa-loopback',
        '    Agent SDK error: Claude Code process exited with code 127',
        '  Batch 1/1 failed: Claude Agent SDK produced no result after 3 attempt(s). Last error: Claude Code process exited with code 127. (0 in flight, 1/1 done)',
        'Processing complete. Run: 20261221171902-2248baacbc0a1a03',
      ].join('\n')),
      stderr: encoder.encode('(node:3214793) [CLAUDE_SDK_SETTINGS_ARGV_DEPRECATED] DeprecationWarning: This app starts its own Claude Code'),
    };

    const result = await runDeepSecReview({
      cwd: '/repo', mode: 'working_tree',
      exec: { systemTools: { resolve: async () => resolvedTool }, run: async () => processOutput },
      tempFiles: createTempFiles(),
    });

    expect(result).toMatchObject({ status: 'failed', diagnostic: {
      code: 'deepsec_process_failed',
      message: expect.stringContaining('Claude Code process exited with code 127'),
      details: { phase: 'process', exitCode: 1 },
    } });
    if (result.status === 'failed') expect(result.diagnostic.message).not.toContain('DeprecationWarning');
  });

  it('cleans temporary artifacts when execution rejects', async () => {
    const cleanup = vi.fn(async () => {});

    await expect(runDeepSecReview({
      cwd: '/repo',
      mode: 'current_diff',
      selectedFiles: ['src/auth.ts'],
      exec: {
        systemTools: { resolve: async () => resolvedTool },
        async run() {
          throw new Error('aborted');
        },
      },
      tempFiles: createTempFiles({ cleanup }),
    })).rejects.toThrow('aborted');

    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('cleans the temporary workspace when system-tool resolution rejects', async () => {
    const cleanup = vi.fn(async () => {});

    await expect(runDeepSecReview({
      cwd: '/repo',
      mode: 'current_diff',
      selectedFiles: ['src/auth.ts'],
      exec: {
        systemTools: {
          async resolve() {
            throw new Error('resolver unavailable');
          },
        },
        async run() {
          return processResult();
        },
      },
      tempFiles: createTempFiles({ cleanup }),
    })).rejects.toThrow('resolver unavailable');

    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('rejects invalid selected-file scopes before resolution', async () => {
    const resolve = vi.fn(async () => resolvedTool);
    const createTextFile = vi.fn(async () => '/tmp/deepsec-findings.json');
    const base = {
      cwd: '/repo',
      mode: 'selected_files' as const,
      exec: { systemTools: { resolve }, run: async () => processResult() },
      tempFiles: createTempFiles({ createTextFile }),
    };

    await expect(runDeepSecReview({ ...base, selectedFiles: [] }))
      .rejects.toThrow('selectedFiles must include at least one file path');
    await expect(runDeepSecReview({ ...base, selectedFiles: ['src/auth.ts\nsrc/extra.ts'] }))
      .rejects.toThrow('selectedFiles must be non-empty single-line paths');
    expect(resolve).not.toHaveBeenCalled();
    expect(createTextFile).not.toHaveBeenCalled();
  });

  it('fails closed when selected-file materialization blocks a path', async () => {
    const run = vi.fn(async () => processResult());
    const createTextFile = vi.fn(async () => '/tmp/deepsec-findings.json');
    const cleanup = vi.fn(async () => {});

    const result = await runDeepSecReview({
      cwd: '/repo',
      mode: 'selected_files',
      selectedFiles: ['src/outside/secret.ts'],
      exec: { systemTools: { resolve: async () => resolvedTool }, run },
      tempFiles: createTempFiles({
        async createScopedPathListFile() {
          return {
            status: 'blocked',
            diagnostics: [{
              code: 'path_escape',
              severity: 'error',
              messageKey: 'plugins.fs.scopedPathList.pathEscape',
              path: 'src/outside/secret.ts',
            }],
          };
        },
        createTextFile,
        cleanup,
      }),
    });

    expect(result).toEqual({
      status: 'selected_scope_failed',
      diagnostics: [{
        code: 'path_escape',
        severity: 'error',
        messageKey: 'plugins.fs.scopedPathList.pathEscape',
        path: 'src/outside/secret.ts',
      }],
    });
    expect(createTextFile).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledOnce();
  });
});
