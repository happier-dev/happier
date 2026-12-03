import { appendFile, mkdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createMemberTranscriptFilesystemEffect } from '@/rpc/handlers/fileSystem/filesystemEffectOperation';
import type { MemberTranscriptFilesystemWithNativeHome } from './fileFollowGrants';
import { createAcpProviderJournalFollower, createAcpProviderJournalReader } from './acpProviderJournal';
import { createPluginTranscriptFileFollowService } from './fileFollow';
import { createTranscriptFileFollowPathGrantRegistry } from './fileFollowGrants';

it('follows only the resolved ACP journal and releases its exact grant with the source lifetime', async () => {
  await withTempDir('acp-journal-', async directory => {
    const path = join(directory, 'wire.jsonl');
    const foreign = join(directory, 'foreign.jsonl');
    await writeFile(path, '{"old":true}\n');
    await writeFile(foreign, '');
    const fileFollowPathGrants = createTranscriptFileFollowPathGrantRegistry();
    const identity = { pluginId: 'fixture', runtimeId: 'runtime', scope: { kind: 'session' as const, sessionId: 'public' } };
    const lifetime = new AbortController();
    const lines: string[] = [];
    const follow = createAcpProviderJournalFollower({ ...identity, fileFollowPathGrants });
    const ordinary = createPluginTranscriptFileFollowService({ ...identity,
      readScope: () => identity.scope, fileFollowPathGrants });
    const handle = await follow({ providerSessionId: 'native', signal: lifetime.signal }, {
      path, startAt: 'end', onLine: ({ line }) => { lines.push(line); },
    });
    try {
      await appendFile(path, '{"new":true}\n');
      await handle.drainNow();
      expect(lines).toEqual(['{"new":true}']);
      expect(await fileFollowPathGrants.canFollowPath({ ...identity, path })).toBe(true);
      await expect(ordinary.follow({ path: foreign, startAt: 'end', onLine() {} }))
        .rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
      expect(await fileFollowPathGrants.canFollowPath({ ...identity, runtimeId: 'foreign', path })).toBe(false);
      lifetime.abort();
      await handle.close();
      expect(await fileFollowPathGrants.canFollowPath({ ...identity, path })).toBe(false);
      await expect(ordinary.follow({ path, startAt: 'end', onLine() {} }))
        .rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_PATH_DENIED' });
      await appendFile(path, '{"stale":true}\n');
      await handle.drainNow();
      expect(lines).toEqual(['{"new":true}']);
    } finally { lifetime.abort(); await handle.close(); }
  });
});

it('does not retain a journal grant when the source has already stopped', async () => {
  await withTempDir('acp-journal-aborted-', async directory => {
    const path = join(directory, 'wire.jsonl');
    await writeFile(path, '');
    const fileFollowPathGrants = createTranscriptFileFollowPathGrantRegistry();
    const identity = { pluginId: 'fixture', runtimeId: 'runtime', scope: { kind: 'execution_run' as const, executionRunId: 'run' } };
    const lifetime = new AbortController();
    lifetime.abort();
    await expect(createAcpProviderJournalFollower({ ...identity, fileFollowPathGrants })({
      providerSessionId: 'native', signal: lifetime.signal,
    }, { path, startAt: 'end', onLine() {} })).rejects.toThrow();
    expect(await fileFollowPathGrants.canFollowPath({ ...identity, path })).toBe(false);
  });
});

it('follows a persistent execution-Run journal only through its exact admitted member native home', async () => {
  await withTempDir('acp-member-journal-', async directory => {
    const memberHome = join(directory, 'member');
    const nativeHome = join(memberHome, 'runtime', 'native-home');
    const outsideNativeHome = join(memberHome, 'other-native-home');
    await mkdir(nativeHome, { recursive: true });
    await mkdir(outsideNativeHome, { recursive: true });
    const path = `${nativeHome}/nested/../wire.jsonl`;
    const canonicalPath = join(nativeHome, 'wire.jsonl');
    const outsidePath = join(outsideNativeHome, 'outside.jsonl');
    const linkedPath = join(nativeHome, 'linked.jsonl');
    const bootstrapPath = join(nativeHome, 'bootstrap.jsonl');
    await writeFile(canonicalPath, '{"existing":true}\n');
    await writeFile(outsidePath, '{"outside":true}\n');
    await writeFile(bootstrapPath, '{"first":true}\n{"trailing":true}');
    await symlink(outsidePath, linkedPath);

    const opened: string[] = [];
    let disposed = 0;
    const memberFilesystem: MemberTranscriptFilesystemWithNativeHome = {
      home: memberHome,
      nativeHome,
      async open(configuration, signal) {
        const target = configuration.memberTranscript;
        if (!target) throw new Error('Expected the exact member transcript configuration');
        opened.push(target.home);
        const effect = createMemberTranscriptFilesystemEffect(target, signal);
        let closed = false;
        return {
          request: request => effect.execute(request),
          async dispose() { if (!closed) { closed = true; disposed++; } },
        };
      },
    };
    const identity = { pluginId: 'fixture', runtimeId: 'runtime',
      scope: { kind: 'execution_run' as const, executionRunId: 'run' } };
    const lifetime = new AbortController();
    const lines: string[] = [];
    const fileFollowPathGrants = createTranscriptFileFollowPathGrantRegistry();
    const follow = createAcpProviderJournalFollower({
      ...identity,
      memberFilesystem,
      fileFollowPathGrants,
    });
    const handle = await follow({ providerSessionId: 'native', signal: lifetime.signal }, {
      path,
      startAt: 'beginning',
      policy: { pollIntervalMs: 25, missingFileRetryIntervalMs: 25 },
      onLine: ({ line }) => { lines.push(line); },
    });
    try {
      expect(opened).toEqual([nativeHome]);
      expect(lines).toEqual(['{"existing":true}']);
      await appendFile(canonicalPath, '{"manual":true}\n');
      await handle.drainNow();
      await appendFile(canonicalPath, '{"polled":true}\n');
      await expect.poll(() => lines).toEqual([
        '{"existing":true}',
        '{"manual":true}',
        '{"polled":true}',
      ]);

      const read = createAcpProviderJournalReader({ ...identity, memberFilesystem });
      const readLines: string[] = [];
      await read(
        { providerSessionId: 'native', signal: lifetime.signal },
        { path: bootstrapPath, onLine(line) { readLines.push(line); } },
      );
      expect(readLines).toEqual(['{"first":true}', '{"trailing":true}']);
      const firstLine: string[] = [];
      await read(
        { providerSessionId: 'native', signal: lifetime.signal },
        { path: bootstrapPath, onLine(line) { firstLine.push(line); return false; } },
      );
      expect(firstLine).toEqual(['{"first":true}']);
      const releaseFailureFilesystem: MemberTranscriptFilesystemWithNativeHome = {
        ...memberFilesystem,
        async open(configuration, signal) {
          const channel = await memberFilesystem.open(configuration, signal);
          return { request: channel.request, async dispose() {
            await channel.dispose();
            throw Object.assign(new Error('release failed'), { code: 'release_failed' });
          } };
        },
      };
      await expect(createAcpProviderJournalReader({ ...identity, memberFilesystem: releaseFailureFilesystem })(
        { providerSessionId: 'native', signal: lifetime.signal },
        { path: bootstrapPath, onLine() {} },
      )).resolves.toBeUndefined();
      const typedFailureFilesystem: MemberTranscriptFilesystemWithNativeHome = {
        ...memberFilesystem,
        async open() {
          return {
            async request() { throw Object.assign(new Error('typed refusal'), { code: 'access_denied' }); },
            async dispose() { throw new Error('release failed'); },
          };
        },
      };
      await expect(createAcpProviderJournalFollower({ ...identity, memberFilesystem: typedFailureFilesystem })(
        { providerSessionId: 'native', signal: lifetime.signal },
        { path, startAt: 'beginning', onLine() {} },
      )).rejects.toMatchObject({ code: 'access_denied' });

      await expect(follow({ providerSessionId: 'native', signal: lifetime.signal }, {
        path: outsidePath, startAt: 'beginning', onLine() {},
      })).rejects.toMatchObject({ code: 'PLUGIN_TRANSCRIPTS_FILE_FOLLOW_GRANT_INVALID' });
      await expect(follow({ providerSessionId: 'native', signal: lifetime.signal }, {
        path: linkedPath, startAt: 'beginning', onLine() {},
      })).rejects.toMatchObject({ code: 'access_denied' });

      await appendFile(canonicalPath, '{"final":true}\n');
      await handle.close({ finalDrain: true });
      expect(lines).toContain('{"final":true}');
      const revokedLines: string[] = [];
      const revoked = await follow({ providerSessionId: 'native', signal: lifetime.signal }, {
        path, startAt: 'end', onLine: ({ line }) => { revokedLines.push(line); },
      });
      await fileFollowPathGrants.revokeScope(identity);
      await appendFile(canonicalPath, '{"revoked":true}\n');
      await revoked.drainNow();
      expect(revokedLines).toEqual([]);
      expect(disposed).toBe(6);
      await appendFile(canonicalPath, '{"closed":true}\n');
      await handle.drainNow();
      expect(lines).not.toContain('{"closed":true}');
    } finally {
      lifetime.abort();
      await handle.close({ finalDrain: false });
    }
  });
});
