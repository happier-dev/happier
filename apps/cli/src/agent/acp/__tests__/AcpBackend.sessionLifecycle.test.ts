import { mkdtemp, mkdir, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { ACP_SESSION_HOLDER_HANDSHAKE } from '../acpSessionHolderHandshake';
import { AcpReplayCapture } from '../history/acpReplayCapture';

function backendWithPeer(input: Readonly<{
  capabilities?: Readonly<{
    listSessions?: boolean;
    closeSession?: boolean;
    deleteSession?: boolean;
    loadSession?: boolean;
    resumeSession?: boolean;
  }>;
  peer: Record<string, unknown>;
  preferSessionResume?: boolean;
}>): AcpBackend {
  const backend = new AcpBackend({
    agentName: 'test',
    cwd: '/workspace',
    command: 'noop',
    ...(input.preferSessionResume ? { preferSessionResume: true } : {}),
  });
  (backend as any).connection = { peer: input.peer };
  (backend as any).negotiatedSessionCapabilities = Object.freeze({
    loadSession: input.capabilities?.loadSession === true,
    resumeSession: input.capabilities?.resumeSession === true,
    listSessions: input.capabilities?.listSessions === true,
    forkSession: false,
    closeSession: input.capabilities?.closeSession === true,
    deleteSession: input.capabilities?.deleteSession === true,
  });
  return backend;
}

describe('AcpBackend negotiated session lifecycle', () => {
  it('reports unsupported fork when the connection has no peer', async () => {
    const backend = new AcpBackend({ agentName: 'test', cwd: '/workspace', command: 'noop' });
    Reflect.set(backend, 'connection', { close: () => {}, closed: Promise.resolve() });
    await expect(backend.forkSession({ sessionId: 'source-session' }))
      .rejects.toThrow('test does not support ACP session/fork');
  });

  it('lists through the standard peer method with cwd and cursor unchanged', async () => {
    const listSessions = vi.fn(async () => ({
      sessions: [{
        sessionId: ' session\nid ',
        cwd: '/workspace/project',
        title: 'Project',
        updatedAt: '2026-09-13T08:30:00.000Z',
      }],
      nextCursor: ' cursor\n2 ',
    }));
    const backend = backendWithPeer({
      capabilities: { listSessions: true },
      peer: { listSessions },
    });

    await expect(backend.listSessions({ cwd: '/workspace/project', cursor: ' cursor\n1 ' }))
      .resolves.toEqual({
        sessions: [{
          sessionId: ' session\nid ',
          cwd: '/workspace/project',
          title: 'Project',
          updatedAt: '2026-09-13T08:30:00.000Z',
        }],
        nextCursor: ' cursor\n2 ',
      });
    expect(listSessions).toHaveBeenCalledWith({
      cwd: '/workspace/project',
      cursor: ' cursor\n1 ',
    });
  });

  it('defaults the listing filter to its own workspace but sends no filter for an explicit null', async () => {
    const listSessions = vi.fn(async () => ({ sessions: [], nextCursor: null }));
    const backend = backendWithPeer({
      capabilities: { listSessions: true },
      peer: { listSessions },
    });

    await backend.listSessions();
    expect(listSessions).toHaveBeenLastCalledWith({ cwd: '/workspace' });

    await backend.listSessions({ cwd: null, cursor: ' cursor\n1 ' });
    // `cwd` filters the Agent's sessions, so a caller that owns no workspace must
    // be able to ask for all of them rather than inherit an unrelated directory.
    expect(listSessions).toHaveBeenLastCalledWith({ cursor: ' cursor\n1 ' });
  });

  it('keeps only the requested folder when the Agent ignores the listing filter', async () => {
    // agy 1.5.25 answers every session of every folder, without a cursor, whatever `cwd` says.
    const listed = [
      { sessionId: 'here', cwd: '/workspace/project' },
      { sessionId: 'here-trailing', cwd: '/workspace/project/' },
      { sessionId: 'elsewhere', cwd: '/workspace/other' },
      { sessionId: 'sibling', cwd: '/workspace/project2' },
      { sessionId: 'no-cwd' },
    ];
    const listSessions = vi.fn(async () => ({ sessions: listed, nextCursor: null }));
    const backend = backendWithPeer({ capabilities: { listSessions: true }, peer: { listSessions } });

    const filtered = await backend.listSessions({ cwd: '/workspace/project' });
    expect(filtered.sessions.map((session) => session.sessionId)).toEqual(['here', 'here-trailing', 'no-cwd']);
    expect(filtered.nextCursor).toBeNull();
    const unfiltered = await backend.listSessions({ cwd: null });
    expect(unfiltered.sessions).toHaveLength(5);
  });

  it.skipIf(process.platform === 'win32')('keeps a listed session whose folder is the requested one through a symlink', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'acp-list-symlink-'));
    try {
      const real = join(dir, 'real-project');
      const link = join(dir, 'linked-project');
      await mkdir(real);
      await symlink(real, link, 'dir');
      const listSessions = vi.fn(async () => ({ sessions: [
        { sessionId: 'via-real-path', cwd: real },
        { sessionId: 'via-link', cwd: link },
        { sessionId: 'elsewhere', cwd: join(dir, 'other') },
      ] }));
      const backend = backendWithPeer({ capabilities: { listSessions: true }, peer: { listSessions } });
      const page = await backend.listSessions({ cwd: link });
      expect(page.sessions.map((session) => session.sessionId)).toEqual(['via-real-path', 'via-link']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('keeps session/load for an advertised session/resume the provider did not opt into', async () => {
    const loadSession = vi.fn(async () => ({}));
    const resumeSession = vi.fn(async () => ({}));
    const backend = backendWithPeer({
      capabilities: { loadSession: true, resumeSession: true },
      peer: { loadSession, resumeSession },
    });
    (backend as any).sessionHolderAdoption = null;

    await (backend as any).loadSessionOnCurrentConnection('acp-1', 1_000);
    expect(loadSession).toHaveBeenCalledTimes(1);
    expect(resumeSession).not.toHaveBeenCalled();
  });

  it('reopens with session/resume when advertised and preferred, and with session/load only while history is captured', async () => {
    const loadSession = vi.fn(async () => ({}));
    const resumeSession = vi.fn(async () => ({}));
    const backend = backendWithPeer({
      capabilities: { loadSession: true, resumeSession: true },
      peer: { loadSession, resumeSession },
      preferSessionResume: true,
    });
    (backend as any).sessionHolderAdoption = null;

    await (backend as any).loadSessionOnCurrentConnection('acp-1', 1_000);
    expect(resumeSession).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'acp-1', cwd: '/workspace' }));
    expect(loadSession).not.toHaveBeenCalled();

    await (backend as any).loadSessionOnCurrentConnection('acp-1', 1_000, undefined, new AcpReplayCapture());
    expect(loadSession).toHaveBeenCalledTimes(1);
    expect(resumeSession).toHaveBeenCalledTimes(1);
  });

  it('answers a replacement runner for the child Session opened by a fork', () => {
    const sessionId = 'acp-child';
    const fork = { sessionId: 'acp-parent', cwd: '/workspace' };
    const response = { sessionId, modes: null };
    expect(ACP_SESSION_HOLDER_HANDSHAKE.requests['session/fork']).toBe('session');
    const stored = ACP_SESSION_HOLDER_HANDSHAKE.record!('session/fork', fork, response);
    expect(ACP_SESSION_HOLDER_HANDSHAKE.answer!('session/load', { sessionId }, stored, false)).toEqual(response);
    expect(ACP_SESSION_HOLDER_HANDSHAKE.answer!('session/load', fork, stored, false)).toBeUndefined();
  });

  it('answers a held Session reopened with session/resume from the stored handshake', () => {
    const stored = ACP_SESSION_HOLDER_HANDSHAKE.record!('session/resume', { sessionId: 'acp-held' }, { modes: null });
    expect(ACP_SESSION_HOLDER_HANDSHAKE.requests['session/resume']).toBe('session');
    expect(ACP_SESSION_HOLDER_HANDSHAKE.answer!('session/resume', { sessionId: 'acp-held' }, stored, false)).toEqual(stored);
    expect(ACP_SESSION_HOLDER_HANDSHAKE.answer!('session/load', { sessionId: 'acp-held' }, stored, false)).toEqual(stored);
    expect(ACP_SESSION_HOLDER_HANDSHAKE.answer!('session/resume', { sessionId: 'other' }, stored, false)).toBeUndefined();
  });

  it.each([
    ['closeSession', 'closeSession'],
    ['deleteSession', 'deleteSession'],
  ] as const)('sends the exact opaque id through negotiated %s', async (method, capability) => {
    const operation = vi.fn(async () => ({}));
    const backend = backendWithPeer({
      capabilities: { [capability]: true },
      peer: { [method]: operation },
    });

    await expect(backend[method](' session\nid ')).resolves.toBeUndefined();
    expect(operation).toHaveBeenCalledWith({ sessionId: ' session\nid ' });
  });

  it.each([
    ['listSessions', (): unknown => ({})],
    ['closeSession', (): unknown => 'session-id'],
    ['deleteSession', (): unknown => 'session-id'],
  ] as const)('refuses %s before invoking an unnegotiated peer method', async (method, buildArgument) => {
    const operation = vi.fn(async () => ({}));
    const backend = backendWithPeer({ peer: { [method]: operation } });

    const argument = buildArgument();
    await expect((backend[method] as (value: unknown) => Promise<unknown>)(argument))
      .rejects.toThrow(/did not negotiate ACP session\/(?:list|close|delete) support during initialize/);
    expect(operation).not.toHaveBeenCalled();
  });

  it('re-enters an adopted held Session without the Agent negotiating session/load', async () => {
    // The adopt contract answers the held Session's load from the stored handshake.
    // Only a fresh Agent without load support is refused.
    const outcomes = await Promise.all([false, true].map(async (adopted) => {
      const loadSession = vi.fn(async () => ({}));
      const backend = backendWithPeer({ peer: { loadSession } });
      (backend as any).sessionHolderAdoption = adopted ? { adopted: Promise.resolve(true) } : null;
      const load = (backend as any).loadSessionOnCurrentConnection('acp-held-1', 1_000) as Promise<unknown>;
      return await load.then(() => loadSession.mock.calls.length, () => 'refused' as const);
    }));
    expect(outcomes).toEqual(['refused', 1]);
  });

  it.each(['closeSession', 'deleteSession'] as const)('rejects a blank id before %s', async (method) => {
    const operation = vi.fn(async () => ({}));
    const backend = backendWithPeer({
      capabilities: { [method]: true },
      peer: { [method]: operation },
    });

    await expect(backend[method]('   ')).rejects.toThrow(/Session ID is required/);
    expect(operation).not.toHaveBeenCalled();
  });
});
