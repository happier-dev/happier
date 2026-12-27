import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { runBugReportCommand } from './bugReportCommandCore';

describe('runBugReportCommand similar issue choice', () => {
  const run = async (answers: string[]) => {
    const submitted: Array<number | undefined> = [];
    const pending = [...answers];
    await runBugReportCommand(['--title', 'Broken list', '--summary', 'The list is empty', '--no-include-diagnostics'], {
      getActiveServerProfile: async () => ({ id: 'server-1', name: 'Test server',
        serverUrl: 'https://server.example', webappUrl: 'https://server.example' }),
      fetchBugReportsFeature: async () => ({ enabled: true, providerUrl: 'https://reports.example',
        defaultIncludeDiagnostics: false, acceptedArtifactKinds: [], maxArtifactBytes: 10_000,
        contextWindowMs: 60_000, uploadTimeoutMs: 1_000 }),
      searchSimilarIssues: async () => ({ issues: [{ owner: 'fixture', repo: 'fixture', updatedAt: '2026-01-01T00:00:00Z', number: 55, title: 'Empty list', state: 'open' as const, url: 'https://issues.example/55' }] }),
      submitBugReport: async ({ existingIssueNumber }) => {
        submitted.push(existingIssueNumber);
        return { reportId: 'report-1', issueNumber: 55, issueUrl: 'https://issues.example/55' };
      },
      isInteractiveTerminal: () => true,
      promptInput: async () => {
        const answer = pending.shift();
        if (answer === undefined) throw new Error('Canceled');
        return answer;
      },
    }).catch((error: unknown) => { if (!(error instanceof Error) || error.message !== 'Canceled') throw error; });
    return { submitted, unread: pending.length };
  };

  it.each([['#55', 55], ['55', 55], ['', undefined]])('takes %j as shown in the list', async (answer, issue) => {
    expect(await run([answer])).toEqual({ submitted: [issue], unread: 0 });
  });

  it('asks again after an answer that is no issue number and sends nothing meanwhile', async () => {
    expect(await run(['fifty', '#55'])).toEqual({ submitted: [55], unread: 0 });
    expect(await run(['fifty'])).toEqual({ submitted: [], unread: 0 });
  });
});

describe('runBugReportCommand export mode', () => {
  it.each([['--export'], ['--dry-run', '--output']])('keeps report text local with %s in an interactive terminal', async (...exportFlags) => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      requests.push(request.url ?? '');
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ issues: [] }));
    });
    const directory = await mkdtemp(join(tmpdir(), 'bug-report-export-'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      const providerUrl = `http://127.0.0.1:${address.port}`;
      const outputPath = join(directory, 'diagnostics.json');
      const summary = 'Private report description for local inspection';

      const result = await runBugReportCommand([
        '--title', 'Local diagnostics preview',
        '--summary', summary,
        '--no-include-diagnostics',
        ...exportFlags,
        outputPath,
      ], {
        getActiveServerProfile: async () => ({
          id: 'test', name: 'Test', serverUrl: providerUrl, webappUrl: providerUrl,
        }),
        fetchBugReportsFeature: async () => ({
          enabled: true,
          providerUrl,
          defaultIncludeDiagnostics: true,
          acceptedArtifactKinds: [],
          maxArtifactBytes: 10_000,
          contextWindowMs: 60_000,
          uploadTimeoutMs: 1_000,
        }),
        isInteractiveTerminal: () => true,
        promptInput: async () => { throw new Error('No prompt expected'); },
      });

      expect(result.mode).toBe('exported');
      expect(JSON.parse(await readFile(outputPath, 'utf8')).form.summary).toBe(summary);
      expect(requests).toEqual([]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('writes a local bundle without invoking the submission service', async () => {
    let writtenPath = '';
    let writtenContents = '';
    let submitted = false;

    const result = await runBugReportCommand([
      '--title', 'Export diagnostics',
      '--summary', 'Capture diagnostics locally',
      '--include-diagnostics',
      '--accept-privacy-notice',
      '--dry-run',
      '--output', '/tmp/diagnostics.json',
    ], {
      getActiveServerProfile: async () => ({
        id: 'server-1',
        name: 'Test server',
        serverUrl: 'https://server.example',
        webappUrl: 'https://server.example',
      }),
      fetchBugReportsFeature: async () => ({
        enabled: false,
        providerUrl: null,
        defaultIncludeDiagnostics: true,
        acceptedArtifactKinds: [],
        maxArtifactBytes: 10_000,
        contextWindowMs: 60_000,
        uploadTimeoutMs: 1_000,
      } as any),
      collectDiagnosticsArtifacts: async () => ({
        artifacts: [{
          filename: 'diagnostics.txt',
          sourceKind: 'cli',
          contentType: 'text/plain',
          content: 'diagnostic text',
        }],
        environment: {
          appVersion: '0.2.13',
          platform: 'darwin',
          deploymentType: 'cloud',
          serverUrl: 'https://server.example',
        },
      }),
      submitBugReport: async () => {
        submitted = true;
        throw new Error('submission should not run');
      },
      searchSimilarIssues: async () => ({ issues: [] }),
      isInteractiveTerminal: () => false,
      promptInput: async () => '',
      writeExportFile: async (path, contents) => {
        writtenPath = path;
        writtenContents = contents;
      },
    });

    expect(result).toMatchObject({
      mode: 'exported',
      outputPath: '/tmp/diagnostics.json',
      artifactCount: 1,
    });
    expect(JSON.parse(writtenContents).artifacts[0].content).toBe('diagnostic text');
    expect(writtenPath).toBe('/tmp/diagnostics.json');
    expect(submitted).toBe(false);
  });

  it('skips the similar-issue search when no bug report provider is configured', async () => {
    let searched = false;

    const result = await runBugReportCommand([
      '--title', 'Export diagnostics',
      '--summary', 'Capture diagnostics locally',
      '--current-behavior', 'Broken',
      '--expected-behavior', 'Working',
      '--repro-step', 'Run it',
      '--no-include-diagnostics',
      '--output', '/tmp/diagnostics.json',
    ], {
      getActiveServerProfile: async () => ({
        id: 'server-1',
        name: 'Test server',
        serverUrl: 'https://server.example',
        webappUrl: 'https://server.example',
      }),
      fetchBugReportsFeature: async () => ({
        enabled: false,
        providerUrl: null,
        defaultIncludeDiagnostics: false,
        acceptedArtifactKinds: [],
        maxArtifactBytes: 10_000,
        contextWindowMs: 60_000,
        uploadTimeoutMs: 1_000,
      } as any),
      collectDiagnosticsArtifacts: async () => ({
        artifacts: [],
        environment: {
          appVersion: '0.2.13',
          platform: 'darwin',
          deploymentType: 'cloud',
          serverUrl: 'https://server.example',
        },
      }),
      submitBugReport: async () => {
        throw new Error('submission should not run');
      },
      searchSimilarIssues: async () => {
        searched = true;
        return { issues: [] };
      },
      isInteractiveTerminal: () => true,
      promptInput: async () => '',
      writeExportFile: async () => {},
    });

    expect(result).toMatchObject({ mode: 'exported' });
    expect(searched).toBe(false);
  });
});
