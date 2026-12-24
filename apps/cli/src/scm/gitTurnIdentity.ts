import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readlink, symlink, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import type { ScmGitIdentity } from '@happier-dev/protocol/scm/gitIdentity';

import { configuration } from '@/configuration';

const IDENTITY_VARIABLES = [
  ['GIT_AUTHOR_NAME', 'author.name'], ['GIT_AUTHOR_EMAIL', 'author.email'],
  ['GIT_COMMITTER_NAME', 'committer.name'], ['GIT_COMMITTER_EMAIL', 'committer.email'],
] as const;

/**
 * Who a commit names while somebody other than the Session's own person has the turn. A running Agent keeps its
 * environment, so Git reads this file on every command. It is empty or missing in the Session person's own turns.
 */
export function gitTurnIdentityFile(sessionId: string): string {
  return join(configuration.happyHomeDir, 'tmp', 'git-turn-identity',
    `${createHash('sha256').update(sessionId).digest('hex')}.gitconfig`);
}

/** Git runs as another system user there and can't read this Happier folder, so the file itself lives outside it. */
export async function placeGitTurnIdentityForMember(sessionId: string): Promise<string> {
  const file = gitTurnIdentityFile(sessionId);
  const placed = await readlink(file).catch(() => null);
  if (placed) return placed;
  const directory = await mkdtemp('/tmp/happier-git-');
  await chmod(directory, 0o755);
  const target = join(directory, 'turn.gitconfig');
  await mkdir(dirname(file), { recursive: true });
  await symlink(target, file);
  return target;
}

const quoteGitValue = (value: string) => `"${value.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n')}"`;
/** Git's own quoting for GIT_CONFIG_PARAMETERS, the variable behind `git -c`. */
const quoteGitParameter = (key: string, value: string) => `'${`${key}=${value}`.replace(/['!]/g, "'\\$&'")}'`;

/** Written before the turn's message reaches the Agent. Without a name, Git itself refuses and says why. */
export async function writeGitTurnIdentity(sessionId: string, turn: 'own' | Readonly<{ person: ScmGitIdentity | null }>): Promise<void> {
  const file = gitTurnIdentityFile(sessionId);
  if (turn === 'own') {
    await truncate(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return;
  }
  const name = quoteGitValue(turn.person?.name ?? '');
  const email = quoteGitValue(turn.person?.email ?? '');
  const content = ['user', 'author', 'committer'].map(section => `[${section}]\n\tname = ${name}\n\temail = ${email}\n`).join('')
    + '[user]\n\tuseConfigOnly = true\n';
  for (const path of [file, await readlink(file).catch(() => file)]) await mkdir(dirname(path), { recursive: true });
  await writeFile(file, content, { mode: 0o644 });
}

/**
 * The Session person's own name as Git settings of the Agent's process, then the turn's file, which wins. The four
 * identity variables outrank every setting, so a value they carried moves along. One variable without a secret-looking
 * name: some Agents hide variables named KEY or TOKEN from their shell, and half of a setting breaks every Git command.
 */
export function withGitTurnIdentity(environment: Readonly<Record<string, string>>, file: string): Record<string, string> {
  const next = { ...environment };
  const own: [string, string][] = [];
  for (const [variable, key] of IDENTITY_VARIABLES) {
    if (next[variable] !== undefined) own.push([key, next[variable]]);
    delete next[variable];
  }
  // A blank name means nobody is named: neither the repository nor the computer may fill it in.
  if (own.some(([, value]) => value === '')) own.push(['user.name', ''], ['user.email', ''], ['user.useConfigOnly', 'true']);
  next.GIT_CONFIG_PARAMETERS = [
    ...(next.GIT_CONFIG_PARAMETERS ? [next.GIT_CONFIG_PARAMETERS] : []),
    ...own.map(([key, value]) => quoteGitParameter(key, value)),
    quoteGitParameter('include.path', file.replaceAll('\\', '/')),
  ].join(' ');
  return next;
}
