import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import fileSystem from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join, relative, sep } from 'node:path';

import { describe, expect, it, vi } from 'vitest';
import { openSqliteDatabaseSync } from '@happier-dev/plugin-sdk/fs';
import { sessionFileNameMatchesSessionId } from '@happier-dev/plugin-sdk/sessions/file-stores';
import type { AgentConnectedAccountLaunchContributionV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import { GROK_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../../packages/plugins/grok/src/agent/connectedAccount';
import { verifyResumeReachableCodex } from '../../../../../../packages/plugins/codex/src/agent/auth/services/runtime/control/verifyResumeReachable';
import { verifyResumeReachableClaude } from '../../../../../../packages/plugins/claude/src/agent/auth/services/runtime/verifyResumeReachable';
import { antigravityConnectedAccountLaunch } from '../../../../../../packages/plugins/antigravity/src/agent/connectedServices/continuity';
import { DROID_CONNECTED_ACCOUNT_LAUNCH } from '../../../../../../packages/plugins/droid/src/agent/runtime/connectedAccount';
import { verifyResumeReachableOhMyPi } from '../../../../../../packages/plugins/ohmypi/src/agent/connectedServices/reachability';
import { createDevinNativeFixture } from '../../../../../../packages/plugins/devin/src/agent/externalSessions/__fixtures__/nativeSession.test-support';
import { createDevinConnectedAccountLaunch } from '../../../../../../packages/plugins/devin/src/agent/connectedAccount';
import { FX_STATE_SHARING, verifyFxResumeReachable } from '../../../../../../packages/plugins/fx/src/agent/auth/connectedAccount';

import { verifyDeclaredResumeFileReachability } from './verifyDeclaredResumeFileReachability';
import { importConnectedServiceSessionFiles, withPreparedConnectedServiceSessionImports } from './importConnectedServiceSessionFiles';

// Keep the OS read boundary observable even when a plugin loads the SDK first.
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual,
    open: (...args: Parameters<typeof actual.open>) => actual.open(...args),
    realpath: (...args: Parameters<typeof actual.realpath>) => actual.realpath(...args),
  };
});

const descriptor = {
  providerId: 'test-agent',
  providerSupportStatus: 'supported',
  config: { supported: false, modes: ['isolated'], entries: [] },
  state: {
    supported: true,
    modes: ['shared'],
    entries: [{ path: 'sessions', mode: 'linked' }],
    symlinkUnavailableDegradePolicy: 'block_continuity',
  },
  authIsolation: { mode: 'process_env', secretEntries: [] },
} as const;

describe('verifyDeclaredResumeFileReachability', () => {
  it('reports permanent Claude conversation loss after a complete lookup misses the native identity', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-claude-miss-'));
    try {
      const sessions = join(root, 'sessions');
      await mkdir(sessions);
      await writeFile(join(sessions, 'sibling.jsonl'), '{"sessionId":"sibling"}\n');
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root, stateSharingDescriptor: descriptor,
        vendorResumeId: 'selected-claude-session', verifyResumeReachable: verifyResumeReachableClaude,
      })).resolves.toEqual({ ok: false, reason: 'codex_continuation_unreachable', proof: 'conversation_gone', continuesFromSummary: true });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('reports an unavailable Claude lookup when the declared root cannot be enumerated', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-claude-enumeration-'));
    try {
      await writeFile(join(root, 'sessions'), 'not a directory');
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root, stateSharingDescriptor: descriptor,
        vendorResumeId: 'selected-claude-session', verifyResumeReachable: verifyResumeReachableClaude,
      })).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32')('takes a home without a history folder for a lost conversation, but not a shared folder or home that is gone', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-claude-no-history-'));
    const verify = (home: string) => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: home, stateSharingDescriptor: { ...descriptor, state: { ...descriptor.state,
        entries: [{ path: 'sessions', mode: 'linked', createIfMissing: 'directory' }] } },
      vendorResumeId: 'selected-claude-session', verifyResumeReachable: verifyResumeReachableClaude,
    });
    try {
      await expect(verify(root)).resolves.toEqual({ ok: false, reason: 'codex_continuation_unreachable', proof: 'conversation_gone', continuesFromSummary: true });
      await symlink(join(root, 'shared-sessions'), join(root, 'sessions'));
      await expect(verify(root)).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
      await expect(verify(join(root, 'home-that-is-gone'))).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('preserves a failed Claude transcript header read and can recover on a later lookup', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-claude-header-'));
    const candidate = join(root, 'sessions', 'transcript.jsonl');
    try {
      await mkdir(join(root, 'sessions'));
      await writeFile(candidate, '{"sessionId":"selected-claude-session"}\n');
      const verify = () => verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root, stateSharingDescriptor: descriptor,
        vendorResumeId: 'selected-claude-session', verifyResumeReachable: verifyResumeReachableClaude,
      });
      const open = vi.spyOn(fileSystem, 'open').mockRejectedValueOnce(Object.assign(new Error('Read denied'), { code: 'EACCES' }));
      syncBuiltinESMExports();
      try {
        await expect(verify()).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
      } finally { open.mockRestore(); syncBuiltinESMExports(); }
      await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: candidate });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('resolves Grok fixed native history filenames and requires the selected session summary', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-grok-'));
    const id = 'fake-native-grok';
    const directory = join(root, 'sessions', 'workspace', id);
    const history = join(directory, 'chat_history.jsonl');
    const summary = join(directory, 'summary.json');
    const launch: AgentConnectedAccountLaunchContributionV1 = GROK_CONNECTED_ACCOUNT_LAUNCH;
    try {
      await mkdir(directory, { recursive: true });
      await writeFile(history, 'fake native history');
      await writeFile(summary, '{}');
      const verifyResumeReachable = launch.continuity?.verifyResumeReachable;
      if (!verifyResumeReachable) throw new Error('Grok resume hook unavailable');
      const verify = () => verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root, stateSharingDescriptor: { ...descriptor, ...launch.stateSharingDescriptor },
        vendorResumeId: id, verifyResumeReachable,
      });
      await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: history, requiredPaths: [history, summary, directory] });
      await rm(summary);
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'grok_session_state_not_found' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([false, true])('correlates fixed filenames by declared-root-relative path (hinted=%s)', async hinted => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-relative-path-'));
    const id = 'selected-native-session';
    const selectedSession = join(root, 'sessions', 'workspace', id);
    const selectedState = join(selectedSession, 'state.json');
    const otherSession = join(root, 'sessions', 'workspace', 'another-session');
    try {
      await mkdir(selectedSession, { recursive: true });
      await mkdir(otherSession);
      await writeFile(selectedState, '{}');
      await writeFile(join(otherSession, 'state.json'), '{}');
      const verify = () => verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root, stateSharingDescriptor: descriptor,
        vendorResumeId: id,
        ...(hinted ? { candidatePersistedSessionFile: selectedState } : {}),
        verifyResumeReachable: async input => {
          const found = await input.sessionFiles.findDeclaredCandidate({
            includeNativeSessionId: false,
            matchesCandidate: candidate => candidate.fileName === 'state.json'
              && candidate.stateEntryPath === 'sessions'
              && candidate.relativePath === `workspace/${input.vendorResumeId}/state.json`,
          });
          return found.found ? { ok: true } : { ok: false, reason: 'native_state_not_found' };
        },
      });
      await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: selectedState });
      await rm(selectedState);
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'native_state_not_found' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('resolves Antigravity trajectory filenames without reading database bodies and carries available companion state', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-agy-names-'));
    const id = 'native-conversation';
    const conversations = join(root, 'antigravity-acp', 'conversations');
    const candidate = join(conversations, `${id}.db`);
    const verifyResumeReachable = antigravityConnectedAccountLaunch.continuity?.verifyResumeReachable;
    if (!verifyResumeReachable) throw new Error('Antigravity resume hook unavailable');
    const verify = () => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: root,
      stateSharingDescriptor: { ...descriptor, ...antigravityConnectedAccountLaunch.stateSharingDescriptor },
      vendorResumeId: id, verifyResumeReachable,
    });
    try {
      await mkdir(conversations, { recursive: true });
      await mkdir(join(root, 'antigravity-acp', 'brain', id), { recursive: true });
      await writeFile(candidate, 'native trajectory database');
      await writeFile(join(conversations, `${id}.meta`), '{}');
      const opens = vi.spyOn(fileSystem, 'open');
      syncBuiltinESMExports();
      try {
        await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: candidate, sqliteSnapshotPaths: [candidate], requiredPaths: [
          candidate, join(conversations, `${id}.meta`), join(root, 'antigravity-acp', 'brain', id),
        ] });
        expect(opens.mock.calls).toEqual([]);
        await rm(join(conversations, `${id}.meta`));
        await expect(verify()).resolves.toEqual({ ok: true, resolvedPath: candidate, sqliteSnapshotPaths: [candidate], requiredPaths: [candidate] });
        await rm(candidate);
        await expect(verify()).resolves.toEqual({ ok: false, reason: 'agy_session_state_not_found', proof: 'conversation_gone' });
      } finally { opens.mockRestore(); syncBuiltinESMExports(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform === 'win32')('never takes a store it could not read for a lost conversation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-unreadable-'));
    const database = join(root, 'devin', 'cli', 'sessions.db');
    const launch = createDevinConnectedAccountLaunch('linux');
    const verify = () => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: root, stateSharingDescriptor: { ...descriptor, ...launch.stateSharingDescriptor },
      vendorResumeId: 'native-conversation', verifyResumeReachable: launch.continuity!.verifyResumeReachable!,
    });
    try {
      await mkdir(join(root, 'devin', 'cli'), { recursive: true });
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'devin_session_state_not_found', proof: 'conversation_gone' });
      // A link loop fails to resolve for every user, root included.
      await symlink(database, database);
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'resume_reachability_check_failed' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps the committed Devin reply in both the live and detached databases', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'happier-resume-devin-detach-')));
    const sourceRoot = join(root, 'shared');
    const destinationRoot = join(root, 'isolated');
    const fixture = createDevinNativeFixture(join(sourceRoot, 'devin', 'cli'));
    try {
      fixture.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      const checkpointed = await readFile(fixture.path);
      const reply = 'Assistant reply committed in the WAL';
      const nodeId = fixture.append(reply, 'assistant');
      expect(await readFile(fixture.path)).toEqual(checkpointed);

      const launch = createDevinConnectedAccountLaunch('linux');
      const proof = await verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: sourceRoot,
        stateSharingDescriptor: { ...descriptor, ...launch.stateSharingDescriptor },
        vendorResumeId: fixture.sessionId,
        verifyResumeReachable: launch.continuity!.verifyResumeReachable!,
      });
      if (!proof.ok || !proof.resolvedPath) throw new Error('Devin session is not reachable');
      const homeRelative = (path: string) => relative(sourceRoot, path).split(sep).join('/');
      const sessionFile = homeRelative(proof.resolvedPath);
      await withPreparedConnectedServiceSessionImports([{
        sourceRoot, destinationRoot, includePaths: [sessionFile],
        sqliteSnapshotPaths: new Set(proof.sqliteSnapshotPaths?.map(homeRelative)),
      }], async roots => importConnectedServiceSessionFiles({ roots: roots! }));

      const detached = openSqliteDatabaseSync(join(destinationRoot, sessionFile), { readOnly: true });
      try {
        const query = "SELECT json_extract(chat_message, '$.content') AS content FROM message_nodes WHERE session_id=? AND node_id=?";
        expect(fixture.db.prepare(query).get(fixture.sessionId, nodeId)).toEqual({ content: reply });
        expect(detached.prepare(query).get(fixture.sessionId, nodeId)).toEqual({ content: reply });
        expect(await readFile(fixture.path)).toEqual(checkpointed);
      } finally { detached.close(); }
    } finally { fixture.close(); await rm(root, { recursive: true, force: true }); }
  });

  it('resolves FX exact native state without correlating another session fixed filename', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-fx-'));
    const id = 'native-fx-session';
    const session = join(root, '.fx', 'sessions', id);
    const events = join(session, 'events.jsonl');
    const metadata = join(session, 'session.json');
    const verify = () => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: root, stateSharingDescriptor: { providerId: 'fx', ...FX_STATE_SHARING },
      vendorResumeId: id, verifyResumeReachable: verifyFxResumeReachable,
    });
    try {
      await mkdir(session, { recursive: true });
      await mkdir(join(root, '.fx', 'sessions', 'another-session'));
      await writeFile(join(root, '.fx', 'sessions', 'another-session', 'events.jsonl'), '{}\n');
      await writeFile(events, '{}\n');
      await writeFile(metadata, JSON.stringify({ schema_version: 4, id }));
      await mkdir(join(session, 'images'));
      await writeFile(join(session, 'images', 'native-snapshot.png'), 'native image sidecar');
      const proof = await verify();
      expect(proof).toEqual({ ok: true, resolvedPath: events, requiredPaths: [events, metadata, session] });
      if (!proof.ok) throw new Error('FX state not reachable');
      const sessions = join(root, '.fx', 'sessions');
      const destination = join(root, 'target', '.fx', 'sessions');
      await importConnectedServiceSessionFiles({ roots: [{ sourceRoot: sessions, destinationRoot: destination,
        includePaths: proof.requiredPaths?.map(path => relative(sessions, path)),
      }] });
      expect(await readFile(join(destination, id, 'events.jsonl'), 'utf8')).toBe('{}\n');
      expect(JSON.parse(await readFile(join(destination, id, 'session.json'), 'utf8'))).toEqual({ schema_version: 4, id });
      expect(await readFile(join(destination, id, 'images', 'native-snapshot.png'), 'utf8')).toBe('native image sidecar');
      await expect(readFile(join(destination, 'another-session', 'events.jsonl'))).rejects.toMatchObject({ code: 'ENOENT' });
      await rm(metadata);
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'fx_session_not_found', proof: 'conversation_gone' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retains FX v2 session logs and blobs through resume proof and import', async () => {
    // FX481104fdbc24 session_adapter.zig:178 and session_manager/session.zig:541–578:
    // the native writer publishes v2/<id>/log.jsonl with per-session blobs.
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-fx-v2-'));
    const id = 'agREN7IUrM7Q';
    const sessions = join(root, '.fx', 'sessions');
    const session = join(sessions, 'v2', id);
    const log = join(session, 'log.jsonl');
    const verify = (vendorResumeId = id) => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: root, stateSharingDescriptor: { providerId: 'fx', ...FX_STATE_SHARING },
      vendorResumeId, verifyResumeReachable: verifyFxResumeReachable,
    });
    try {
      await mkdir(join(session, 'blobs'), { recursive: true });
      await writeFile(log, 'native framed log bytes');
      await writeFile(join(session, 'blobs', 'snapshot'), 'native blob bytes');
      const proof = await verify();
      expect(proof).toEqual({ ok: true, resolvedPath: log, requiredPaths: [log, session] });
      if (!proof.ok) throw new Error('FX v2 state not reachable');
      const destination = join(root, 'target', '.fx', 'sessions');
      await importConnectedServiceSessionFiles({ roots: [{ sourceRoot: sessions, destinationRoot: destination,
        includePaths: proof.requiredPaths?.map(path => relative(sessions, path)),
      }] });
      expect(await readFile(join(destination, 'v2', id, 'log.jsonl'), 'utf8')).toBe('native framed log bytes');
      expect(await readFile(join(destination, 'v2', id, 'blobs', 'snapshot'), 'utf8')).toBe('native blob bytes');
      await expect(verify('another-session')).resolves.toEqual({ ok: false, reason: 'fx_session_not_found', proof: 'conversation_gone' });
      await rm(log);
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'fx_session_not_found', proof: 'conversation_gone' });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(['.jsonl', '.jsonl.zst'])('resolves a Codex %s resume without opening transcript bodies', async extension => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-codex-names-'));
    const sessions = join(root, 'sessions');
    const id = '019e7327-46cc-7dca-bb14-8473727db321';
    const candidate = join(sessions, `rollout-2026-11-08T15-02-00-${id}${extension}`);
    try {
      await mkdir(sessions);
      await writeFile(join(sessions, 'rollout-2026-11-07T12-00-00-unrelated.jsonl'), '{}\n');
      await writeFile(candidate, 'native transcript');
      const opens = vi.spyOn(fileSystem, 'open');
      syncBuiltinESMExports();
      try {
        await expect(verifyDeclaredResumeFileReachability({
          targetMaterializedRoot: root, stateSharingDescriptor: descriptor,
          vendorResumeId: id, verifyResumeReachable: verifyResumeReachableCodex,
        })).resolves.toEqual({ ok: true, resolvedPath: candidate });
        // Codex correlates by filename, independently of store size or body format.
        expect(opens.mock.calls).toEqual([]);
      } finally { opens.mockRestore(); syncBuiltinESMExports(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([
    ['codex', verifyResumeReachableCodex, (id: string) => `rollout-2026-11-08T15-02-00-${id}.jsonl`],
    ['claude', verifyResumeReachableClaude, (id: string) => `${id}.jsonl`],
    ['droid', DROID_CONNECTED_ACCOUNT_LAUNCH.continuity.verifyResumeReachable, (id: string) => `${id}.jsonl`],
    ['ohmypi', verifyResumeReachableOhMyPi, (id: string) => `2026-07-23T10-00-00-000Z_${id}.jsonl`],
  ] as const)('finds a %s conversation by name with file work that does not grow with the store', async (_agent, verifyResumeReachable, nameFor) => {
    const id = '019e7327-46cc-7dca-bb14-8473727db321';
    const countFileWork = async (unrelated: number) => {
      const root = await mkdtemp(join(tmpdir(), 'happier-resume-fallback-cost-'));
      const older = join(root, 'sessions', '2026', '07');
      const newer = join(root, 'sessions', '2026', '08');
      const candidate = join(newer, nameFor(id));
      try {
        await mkdir(older, { recursive: true });
        await mkdir(newer);
        await Promise.all(Array.from({ length: unrelated }, (_, index) =>
          writeFile(join(older, nameFor(`019e7327-46cc-7dca-bb14-${String(index).padStart(12, '0')}`)), '{}\n')));
        await writeFile(candidate, '{}\n');
        const opens = vi.spyOn(fileSystem, 'open');
        const resolves = vi.spyOn(fileSystem, 'realpath');
        syncBuiltinESMExports();
        try {
          await expect(verifyDeclaredResumeFileReachability({
            targetMaterializedRoot: root, stateSharingDescriptor: descriptor, vendorResumeId: id, verifyResumeReachable,
          })).resolves.toEqual({ ok: true, resolvedPath: candidate });
          return { opens: opens.mock.calls.length, resolves: resolves.mock.calls.map(([path]) => relative(root, String(path))) };
        } finally { opens.mockRestore(); resolves.mockRestore(); syncBuiltinESMExports(); }
      } finally { await rm(root, { recursive: true, force: true }); }
    };
    // The declared root, then only the file that is used.
    const expected = { opens: 0, resolves: ['sessions', join('sessions', '2026', '08', nameFor(id))] };
    expect(await countFileWork(2)).toEqual(expected);
    expect(await countFileWork(200)).toEqual(expected);
  });

  it.each([false, true])('uses a target-visible persisted hint without reading unrelated file heads (linked=%s)', async linked => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-visible-hint-'));
    const sessions = join(root, linked ? 'native-sessions' : 'target/sessions');
    const target = join(root, 'target');
    const id = 'native-session-id';
    const candidate = join(sessions, `z-session-${id}.jsonl`);
    try {
      await mkdir(sessions, { recursive: true });
      if (linked) {
        await mkdir(target);
        await symlink(sessions, join(target, 'sessions'), process.platform === 'win32' ? 'junction' : 'dir');
      }
      await writeFile(join(sessions, 'a-unrelated.jsonl'), '{"type":"session","id":"unrelated"}\n');
      await writeFile(candidate, `{"type":"session","id":"${id}"}\n`);
      // Observe genuine OS reads while leaving filesystem custody and native correlation real.
      const opens = vi.spyOn(fileSystem, 'open');
      syncBuiltinESMExports();
      try {
        await expect(verifyDeclaredResumeFileReachability({
          targetMaterializedRoot: target, stateSharingDescriptor: descriptor,
          vendorResumeId: id, candidatePersistedSessionFile: candidate,
          verifyResumeReachable: async input => {
            const found = await input.sessionFiles.findDeclaredCandidate({ matchesCandidate: candidate => candidate.nativeSessionId === id });
            return found.found ? { ok: true } : { ok: false, reason: 'not_found' };
          },
        })).resolves.toEqual({ ok: true, resolvedPath: candidate });
        expect(opens.mock.calls.map(([path]) => path)).toEqual([candidate]);
      } finally { opens.mockRestore(); syncBuiltinESMExports(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('does not read or accept a persisted hint outside the declared target store', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-source-only-hint-'));
    const candidate = join(root, 'old-sessions', 'session-native-session-id.jsonl');
    const target = join(root, 'target');
    try {
      await mkdir(join(root, 'old-sessions'));
      await mkdir(join(target, 'sessions'), { recursive: true });
      await writeFile(candidate, '{"type":"session","id":"native-session-id"}\n');
      const opens = vi.spyOn(fileSystem, 'open');
      syncBuiltinESMExports();
      try {
        await expect(verifyDeclaredResumeFileReachability({
          targetMaterializedRoot: target, stateSharingDescriptor: descriptor,
          vendorResumeId: 'native-session-id', candidatePersistedSessionFile: candidate,
          verifyResumeReachable: async input => {
            const found = await input.sessionFiles.findDeclaredCandidate({ matchesCandidate: candidate => candidate.nativeSessionId === 'native-session-id' });
            return found.found ? { ok: true } : { ok: false, reason: 'not_found' };
          },
        })).resolves.toEqual({ ok: false, reason: 'not_found' });
        expect(opens.mock.calls).toEqual([]);
      } finally { opens.mockRestore(); syncBuiltinESMExports(); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('requires trajectory, JSON metadata and brain state in declared roots without admitting private auth paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-companions-'));
    const id = 'native-session-id';
    const state = { ...descriptor.state, entries: [
      { path: 'antigravity-acp/conversations', mode: 'linked' as const },
      { path: 'antigravity-acp/brain', mode: 'linked' as const },
    ] };
    const paths = [
      { path: `antigravity-acp/conversations/${id}.db`, kind: 'file' as const },
      { path: `antigravity-acp/conversations/${id}.meta`, kind: 'json_object' as const },
      { path: `antigravity-acp/brain/${id}`, kind: 'directory' as const },
    ];
    const verify = () => verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: root, stateSharingDescriptor: { ...descriptor, state }, vendorResumeId: id,
      verifyResumeReachable: async (input) => {
        const complete = await input.sessionFiles.verifyDeclaredPaths({ paths });
        const privateAuth = await input.sessionFiles.verifyDeclaredPaths({ paths: [{ path: 'antigravity-acp/acp_token.json', kind: 'file' }] });
        expect(privateAuth?.found).not.toBe(true);
        const candidate = await input.sessionFiles.findDeclaredCandidate({ matchesCandidate: ({ fileName }) => fileName === `${id}.db` });
        return complete?.found && candidate.found ? { ok: true } : { ok: false, reason: 'required_native_state_missing' };
      },
    });
    try {
      await mkdir(join(root, 'antigravity-acp', 'conversations'), { recursive: true });
      await mkdir(join(root, 'antigravity-acp', 'brain', id), { recursive: true });
      await writeFile(join(root, paths[0].path), 'trajectory');
      await writeFile(join(root, paths[1].path), '{}');
      await writeFile(join(root, 'antigravity-acp', 'acp_token.json'), '{}');
      await expect(verify()).resolves.toMatchObject({ ok: true });
      await writeFile(join(root, paths[1].path), 'invalid');
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'required_native_state_missing' });
      await writeFile(join(root, paths[1].path), '{}');
      await rm(join(root, paths[2].path), { recursive: true });
      await expect(verify()).resolves.toEqual({ ok: false, reason: 'required_native_state_missing' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('keeps paths in the host while admitting a host-linked declared root and excluding nested symlink escapes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-root-'));
    const linkedSessions = await mkdtemp(join(tmpdir(), 'happier-resume-linked-'));
    const escapedSessions = await mkdtemp(join(tmpdir(), 'happier-resume-escaped-'));
    const verifyResumeReachable = vi.fn(async (input: Parameters<
      typeof verifyDeclaredResumeFileReachability
    >[0]['verifyResumeReachable'] extends (value: infer Input) => unknown ? Input : never) => {
      expect(input).toEqual(expect.objectContaining({
        vendorResumeId: 'native-session-id',
      }));
      expect(input).not.toHaveProperty('targetMaterializedRoot');
      expect(input).not.toHaveProperty('targetMaterializedEnv');
      expect(input).not.toHaveProperty('cwd');

      const found = await input.sessionFiles.findDeclaredCandidate({
        matchesCandidate: (candidate) => {
          expect(candidate).not.toHaveProperty('path');
          return candidate.nativeSessionId === 'native-session-id';
        },
      });
      return found.found ? { ok: true as const } : { ok: false as const, reason: 'not_found' };
    });

    try {
      await mkdir(join(linkedSessions, '2026', '08'), { recursive: true });
      await writeFile(
        join(linkedSessions, '2026', '08', 'rollout-native-session-id.jsonl'),
        '{"type":"session","id":"native-session-id"}\n',
      );
      await writeFile(
        join(escapedSessions, 'session-native-session-id.jsonl'),
        '{"type":"session","id":"native-session-id"}\n',
      );
      await symlink(linkedSessions, join(root, 'sessions'), 'dir');
      await symlink(escapedSessions, join(linkedSessions, 'escaped'), 'dir');

      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root,
        stateSharingDescriptor: descriptor,
        vendorResumeId: 'native-session-id',
        verifyResumeReachable,
      })).resolves.toEqual({
        ok: true,
        resolvedPath: join(linkedSessions, '2026', '08', 'rollout-native-session-id.jsonl'),
      });
      expect(verifyResumeReachable).toHaveBeenCalledTimes(1);
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(linkedSessions, { recursive: true, force: true });
      await rm(escapedSessions, { recursive: true, force: true });
    }
  });

  it('finds an Oh My Pi session beneath its declared sessions root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-omp-resume-'));
    const sessionId = 'omp-session-1';
    const sessionPath = join(root, 'sessions', '-repo', `2026-08-28T12-00-00-000Z_${sessionId}.jsonl`);
    try {
      await mkdir(join(root, 'sessions', '-repo'), { recursive: true });
      await writeFile(sessionPath, '{"type":"message","role":"user"}\n');
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root,
        stateSharingDescriptor: descriptor,
        vendorResumeId: sessionId,
        verifyResumeReachable: async (input) => {
          const found = await input.sessionFiles.findDeclaredCandidate({
            matchesCandidate: ({ fileName, nativeSessionId }) => (
              nativeSessionId === sessionId
              || sessionFileNameMatchesSessionId(fileName, sessionId)
            ),
          });
          return found.found
            ? { ok: true }
            : { ok: false, reason: 'ohmypi_session_file_not_found' };
        },
      })).resolves.toEqual({ ok: true, resolvedPath: sessionPath });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('fails closed when an Agent claims success without resolving one declared candidate', async () => {
    await expect(verifyDeclaredResumeFileReachability({
      targetMaterializedRoot: '/missing/materialized-root',
      stateSharingDescriptor: descriptor,
      vendorResumeId: 'native-session-id',
      verifyResumeReachable: async () => ({ ok: true }),
    })).resolves.toEqual({
      ok: false,
      reason: 'resume_session_file_not_found',
    });
  });

  it('does not replace Agent-owned native correlation with a host session-id match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-correlation-'));
    try {
      await mkdir(join(root, 'sessions'));
      await writeFile(
        join(root, 'sessions', 'session-native-session-id.jsonl'),
        '{"type":"session","id":"native-session-id"}\n',
      );
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root,
        stateSharingDescriptor: descriptor,
        vendorResumeId: 'native-session-id',
        verifyResumeReachable: async (input) => {
          const found = await input.sessionFiles.findDeclaredCandidate({
            matchesCandidate: () => false,
          });
          return found.found ? { ok: true } : { ok: false, reason: 'agent_rejected_candidate' };
        },
      })).resolves.toEqual({ ok: false, reason: 'agent_rejected_candidate' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('ignores unsafe descriptor entries instead of resolving them outside the materialized root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-contained-'));
    const outside = await mkdtemp(join(tmpdir(), 'happier-resume-outside-'));
    try {
      await writeFile(
        join(outside, 'session-native-session-id.jsonl'),
        '{"type":"session","id":"native-session-id"}\n',
      );
      const unsafeDescriptor = {
        ...descriptor,
        state: {
          ...descriptor.state,
          entries: [{ path: join('..', basename(outside)), mode: 'linked' }],
        },
      } as never;
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root,
        stateSharingDescriptor: unsafeDescriptor,
        vendorResumeId: 'native-session-id',
        verifyResumeReachable: async (input) => {
          const found = await input.sessionFiles.findDeclaredCandidate({
            matchesCandidate: () => true,
          });
          return found.found ? { ok: true } : { ok: false, reason: 'not_found' };
        },
      })).resolves.toEqual({ ok: false, reason: 'not_found' });
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outside, { recursive: true, force: true });
    }
  });

  it.each(['', 'relative/materialized-root'])(
    'fails closed before lookup for an unresolved target root %j',
    async (targetMaterializedRoot) => {
      const verifyResumeReachable = vi.fn();
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot,
        stateSharingDescriptor: descriptor,
        vendorResumeId: 'native-session-id',
        verifyResumeReachable,
      })).resolves.toEqual({
        ok: false,
        reason: 'resume_session_file_not_found',
      });
      expect(verifyResumeReachable).not.toHaveBeenCalled();
    },
  );

  it('fails closed when an Agent reachability callback throws', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-resume-throw-'));
    try {
      await mkdir(join(root, 'sessions'));
      await expect(verifyDeclaredResumeFileReachability({
        targetMaterializedRoot: root,
        stateSharingDescriptor: descriptor,
        vendorResumeId: 'native-session-id',
        verifyResumeReachable: async () => {
          throw new Error(join(root, 'sessions', 'private.jsonl'));
        },
      })).resolves.toEqual({
        ok: false,
        reason: 'resume_reachability_check_failed',
      });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
