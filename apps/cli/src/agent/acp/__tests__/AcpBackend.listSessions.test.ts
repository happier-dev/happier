import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { AcpBackend } from '../AcpBackend';
import { writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import { withTempDir } from '@/testkit/fs/tempDir';

/** An agent that ignores the session/list `cwd` filter and answers every session in one page. */
function writeUnfilteredListAgentScript(dir: string, sessions: unknown[]): string {
  return writeAcpTestAgentScript({
    dir,
    fileName: 'fake-acp-unfiltered-list.mjs',
    source: `
      import readline from 'node:readline';
      const rl = readline.createInterface({ input: process.stdin });
      const send = (value) => process.stdout.write(JSON.stringify(value) + '\\n');
      rl.on('line', (line) => {
        const request = JSON.parse(line);
        if (request.method === 'initialize') {
          send({ jsonrpc: '2.0', id: request.id, result: {
            protocolVersion: 1, authMethods: [],
            agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
          } });
          return;
        }
        if (request.method === 'session/list') {
          send({ jsonrpc: '2.0', id: request.id, result: { sessions: ${JSON.stringify(sessions)} } });
          return;
        }
        send({ jsonrpc: '2.0', id: request.id, result: {} });
      });
    `,
  });
}

describe('AcpBackend session/list', () => {
  it('returns only sessions of the requested folder when the agent ignores the cwd filter', async () => {
    await withTempDir('happier-acp-list-cwd-', async (dir) => {
      const scriptPath = writeUnfilteredListAgentScript(dir, [
        { sessionId: 'here', cwd: '/work/project', title: 'Here' },
        { sessionId: 'here-trailing', cwd: '/work/project/', title: 'Here too' },
        { sessionId: 'elsewhere', cwd: '/work/other', title: 'Other' },
        { sessionId: 'sibling-prefix', cwd: '/work/project2', title: 'Sibling' },
        { sessionId: 'no-cwd', title: 'Unknown folder' },
      ]);
      const backend = new AcpBackend({ agentName: 'test', cwd: dir, command: process.execPath, args: [scriptPath] });
      try {
        const page = await backend.listSessions({ cwd: '/work/project' });
        expect(page.sessions.map((session) => session.sessionId)).toEqual(['here', 'here-trailing', 'no-cwd']);
        expect(page.nextCursor).toBeNull();

        const unfiltered = await backend.listSessions({});
        expect(unfiltered.sessions).toHaveLength(5);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);

  it.skipIf(process.platform === 'win32')('keeps a session whose folder is the requested one through a symlink', async () => {
    await withTempDir('happier-acp-list-symlink-', async (dir) => {
      const real = join(dir, 'real-project');
      const link = join(dir, 'linked-project');
      mkdirSync(real);
      symlinkSync(real, link, 'dir');
      const scriptPath = writeUnfilteredListAgentScript(dir, [
        { sessionId: 'via-real-path', cwd: real },
        { sessionId: 'via-link', cwd: link },
        { sessionId: 'elsewhere', cwd: join(dir, 'other') },
      ]);
      const backend = new AcpBackend({ agentName: 'test', cwd: dir, command: process.execPath, args: [scriptPath] });
      try {
        const page = await backend.listSessions({ cwd: link });
        expect(page.sessions.map((session) => session.sessionId)).toEqual(['via-real-path', 'via-link']);
      } finally {
        await backend.dispose();
      }
    });
  }, 20_000);
});
