import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { createOpenSshRemoteCliTransport } from './openSshRemoteCliTransport.js';
import { pruneRemoteFirstPartyVersions, resolveRemoteFirstPartyInstallLayout } from './remoteFirstPartyInstallPath.js';

afterEach(() => { vi.unstubAllEnvs(); });

/** The ssh program is the boundary: this one runs the command in a real login shell on this computer, like sshd would. */
async function withRemoteComputer(run: (root: string) => Promise<void>): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'happier-remote-login-'));
  try {
    const tools = join(root, 'tools');
    await mkdir(tools);
    await writeFile(join(root, '.bash_profile'), `echo "Welcome to devbox"\nprintf "3 updates available"\nexport PATH="${tools}:$PATH"\n`);
    await writeFile(join(tools, 'ssh'), `#!/bin/sh
while [ "$1" != devbox ]; do shift; done
shift
HOME="${root}"; export HOME
exec sh -c "$*"
`, { mode: 0o755 });
    vi.stubEnv('PATH', `${tools}:${process.env.PATH}`);
    await run(root);
  } finally { await rm(root, { recursive: true, force: true }); }
}

const connect = () => createOpenSshRemoteCliTransport({
  ssh: { target: 'devbox', auth: 'agent' }, auth: { mode: 'agent' }, knownHostsMode: 'system', channel: 'stable',
});

describe.skipIf(process.platform === 'win32')('a remote computer whose login profile prints a welcome line', () => {
  it('lists the installed versions', async () => {
    await withRemoteComputer(async root => {
      const layout = resolveRemoteFirstPartyInstallLayout({ componentId: 'happier-cli', versionId: '1.0.0', remoteHomeDir: root });
      await mkdir(layout.versionDir, { recursive: true });
      await symlink('versions/1.0.0', layout.currentPath);
      await expect(pruneRemoteFirstPartyVersions({ layout, runRemoteText: async command => await connect().exec({ command }) }))
        .resolves.toEqual({ retainedVersionCount: 1 });
    });
  });

  it('streams and returns only what the command printed', async () => {
    await withRemoteComputer(async () => {
      let streamed = '';
      const result = await connect().exec({ command: `printf '%s\\n' '{"it'"'"'s":1}'; echo problem >&2; exit 3`,
        onStdoutChunk: chunk => { streamed += chunk; } });
      expect(result).toEqual({ status: 3, stdout: `{"it's":1}\n`, stderr: 'problem\n' });
      expect(streamed).toBe(result.stdout);
    });
  });
});
