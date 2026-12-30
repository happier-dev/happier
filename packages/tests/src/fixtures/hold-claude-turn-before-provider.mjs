import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const directory = process.env.HAPPIER_E2E_HOLD_CLAUDE_TURN_DIR;
if (directory) {
  const absent = error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  };
  const hold = join(directory, 'hold');
  const entered = join(directory, 'entered');
  const release = join(directory, 'release');
  const waitForRelease = async (matches) => {
    const armed = await fs.readFile(hold, 'utf8').catch(absent);
    if (!armed || !matches(JSON.parse(armed))) return;
    if (await fs.rename(hold, entered).then(() => true).catch(absent) !== true) return;
    while (!(await fs.stat(release).catch(absent))) await setTimeout(10);
  };

  const truncate = fs.truncate;
  fs.truncate = async (path, ...args) => {
    // The host has claimed the queue row and is setting up its turn identity.
    if (typeof path === 'string' && path.includes(`${sep}git-turn-identity${sep}`)) {
      await waitForRelease(armed => armed.boundary === 'turn admission'
        && path.endsWith(`${sep}${armed.gitIdentity}.gitconfig`));
    }
    return await truncate(path, ...args);
  };

  const writeFile = fs.writeFile;
  fs.writeFile = async (path, data, ...args) => {
    // Claude is recording its new prompt echo before it submits the prompt to the provider.
    if (typeof path === 'string' && path.includes(`${sep}session-mutations${sep}`)
      && typeof data === 'string' && data.includes('claude-jsonl:main:user:')) {
      await waitForRelease(armed => armed.boundary === 'provider submission'
        && JSON.parse(data).mutations?.some(({ kind, payload }) => kind === 'transcript_message_append'
          && payload.sessionId === armed.sessionId
          && payload.localId?.startsWith('claude-jsonl:main:user:')
          && !armed.priorEchoes.includes(payload.localId)));
    }
    return await writeFile(path, data, ...args);
  };

  syncBuiltinESMExports();
}
