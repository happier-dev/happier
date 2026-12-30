import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { createBoundedTextFileAppender, createSubprocessStderrAppender } from './subprocessArtifacts';
import { runAddedHostedSession } from './lifecycle/hostedSessionScope';

describe('subprocessArtifacts', () => {
  it('settles close when the diagnostic file cannot be opened', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'happier-stderr-directory-'));
    try {
      const appender = await createBoundedTextFileAppender({ filePath: directory, maxBytes: 5 });
      appender.append('hello');
      await appender.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('keeps concurrent hosted Sessions diagnostic selection and byte budgets isolated', async () => {
    const artifactsRoot = mkdtempSync(join(tmpdir(), 'happier-scoped-artifacts-'));
    try {
      const run = (name: string, enabled: string) => runAddedHostedSession({
        environment: { HAPPIER_DEBUG_ARTIFACTS_DIR: join(artifactsRoot, name),
          HAPPIER_SUBPROCESS_ARTIFACTS_ENABLED: enabled, HAPPIER_SUBPROCESS_STDERR_MAX_BYTES: '5' },
        workingDirectory: artifactsRoot, end: () => {},
      }, async () => {
        const appender = await createSubprocessStderrAppender({ agentName: 'test', pid: 123, label: name });
        if (appender) {
          appender.append('hello\n');
          appender.append('world\n');
          await appender.close();
        }
        return appender;
      });
      const [enabled, disabled] = await Promise.all([run('enabled', 'true'), run('disabled', 'false')]);
      expect(disabled).toBeNull();
      expect(enabled?.path).toContain(join(artifactsRoot, 'enabled', 'subprocess', 'test'));
      expect(readFileSync(enabled!.path, 'utf8')).toBe('hello\n...[truncated]\n');
    } finally {
      rmSync(artifactsRoot, { recursive: true, force: true });
    }
  });

  it('redacts stderr across chunks and flushes the unterminated line on close', async () => {
    const artifactsRoot = mkdtempSync(join(tmpdir(), 'happier-stderr-lines-'));
    try {
      await runAddedHostedSession({
        environment: { HAPPIER_DEBUG_ARTIFACTS_DIR: artifactsRoot },
        workingDirectory: artifactsRoot, end: () => {},
      }, async () => {
        const appender = await createSubprocessStderrAppender({ agentName: 'test', pid: 123, label: 'acp' });
        if (!appender) throw new Error('Expected stderr capture');
        appender.append('Connection refused token=synthetic-');
        appender.append('private-token\r');
        appender.append('\n');
        appender.append('Retry failed token=synthetic-');
        appender.append('final-token');
        await appender.close();

        const content = readFileSync(appender.path, 'utf8');
        expect(content.split('\r\n')).toEqual([
          expect.stringContaining('Connection refused'),
          expect.stringContaining('Retry failed'),
        ]);
        expect(content).not.toMatch(/synthetic-|private-token|final-token/);
      });
    } finally {
      rmSync(artifactsRoot, { recursive: true, force: true });
    }
  });

  it('returns null when HAPPIER_SUBPROCESS_STDERR_MAX_BYTES=0', async () => {
    const artifactsRoot = mkdtempSync(join(tmpdir(), 'happier-debug-artifacts-'));

    const prevRoot = process.env.HAPPIER_DEBUG_ARTIFACTS_DIR;
    const prevMax = process.env.HAPPIER_SUBPROCESS_STDERR_MAX_BYTES;

    try {
      process.env.HAPPIER_DEBUG_ARTIFACTS_DIR = artifactsRoot;
      process.env.HAPPIER_SUBPROCESS_STDERR_MAX_BYTES = '0';

      const appender = await createSubprocessStderrAppender({ agentName: 'test', pid: 123, label: 'acp' });
      expect(appender).toBeNull();
    } finally {
      if (prevRoot === undefined) delete process.env.HAPPIER_DEBUG_ARTIFACTS_DIR;
      else process.env.HAPPIER_DEBUG_ARTIFACTS_DIR = prevRoot;

      if (prevMax === undefined) delete process.env.HAPPIER_SUBPROCESS_STDERR_MAX_BYTES;
      else process.env.HAPPIER_SUBPROCESS_STDERR_MAX_BYTES = prevMax;

      rmSync(artifactsRoot, { recursive: true, force: true });
    }
  });

  it('truncates text when maxBytes is reached', async () => {
    const artifactsRoot = mkdtempSync(join(tmpdir(), 'happier-bounded-text-'));
    const filePath = join(artifactsRoot, 'stderr.log');

    try {
      const appender = await createBoundedTextFileAppender({ filePath, maxBytes: 5 });
      appender.append('hello');
      appender.append('world');
      await appender.close();

      const content = readFileSync(filePath, 'utf8');
      expect(content).toContain('hello');
      expect(content).toContain('...[truncated]');
    } finally {
      rmSync(artifactsRoot, { recursive: true, force: true });
    }
  });
});

