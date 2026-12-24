import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { resolveSeparateUserToolsRoot } from '@happier-dev/cli-common/firstPartyRuntime';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ScmGitIdentitySchema, type ScmGitIdentity } from '@happier-dev/protocol/scm/gitIdentity';

import { configuration } from '@/configuration';

const IDENTITY_VARIABLES = [
  ['GIT_AUTHOR_NAME', 'author.name'], ['GIT_AUTHOR_EMAIL', 'author.email'],
  ['GIT_COMMITTER_NAME', 'committer.name'], ['GIT_COMMITTER_EMAIL', 'committer.email'],
] as const;

/**
 * Who a commit names while somebody other than the Session's own person has the turn. A running Agent keeps its
 * environment, so Git reads this file on every command. It is empty or missing in the Session person's own turns.
 * An isolated Agent is another system user: it can read the code folder that computer was set up with, not this
 * Happier folder, and nobody but this computer user can put a file in either.
 */
export function gitTurnIdentityFile(sessionId: string): string {
  return join(resolveSeparateUserToolsRoot(configuration.happyHomeDir) ?? join(configuration.happyHomeDir, 'tmp'), 'git-turn-identity',
    `${createHash('sha256').update(sessionId).digest('hex')}.gitconfig`);
}

/** The file for an Agent's launch. None where separate users were set up before their folder existed: Git stops at a file it can't open. */
export function gitTurnIdentityFileForLaunch(sessionId: string, isolated: boolean): string | undefined {
  return isolated && !resolveSeparateUserToolsRoot(configuration.happyHomeDir) ? undefined : gitTurnIdentityFile(sessionId);
}

const quoteGitValue = (value: string) => `"${value.replace(/["\\]/g, '\\$&').replace(/\n/g, '\\n')}"`;
/** Only who a commit names, never the computer's other Git settings, with the turn's file at its place in the Agent's target. */
export function projectGitIdentityToTarget(environment: NodeJS.ProcessEnv, file: string | undefined): Record<string, string> {
  const next: Record<string, string> = {};
  for (const [variable] of IDENTITY_VARIABLES) if (environment[variable] !== undefined) next[variable] = environment[variable];
  const settings = environment.GIT_CONFIG_PARAMETERS?.match(/'(?:[^']|'\\['!]')*'/g) ?? [];
  if (file && settings.some(setting => setting.startsWith("'include.path=") && setting.includes('/git-turn-identity/'))) {
    next.GIT_CONFIG_PARAMETERS = [...settings.filter(setting => /^'(?:author|committer|user)\.[^'=]+=/.test(setting)),
      quoteGitParameter('include.path', file)].join(' ');
  }
  return next;
}

/** Git's own quoting for GIT_CONFIG_PARAMETERS, the variable behind `git -c`. */
const quoteGitParameter = (key: string, value: string) => `'${`${key}=${value}`.replace(/['!]/g, "'\\$&'")}'`;

const commitsNamed = (person: ScmGitIdentity | null) => {
  const [name, email] = [quoteGitValue(person?.name ?? ''), quoteGitValue(person?.email ?? '')];
  return ['user', 'author', 'committer'].map(section => `[${section}]\n\tname = ${name}\n\temail = ${email}\n`).join('')
    + '[user]\n\tuseConfigOnly = true\n';
};

/**
 * An isolated Agent reads it as another system user, whatever this process's own file mask is. It is given the path;
 * others can't list the folder, which all Sessions of the computer share.
 */
async function writeTurnFile(file: string, content: string, mode?: number): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  if (mode) await chmod(file, mode);
  await chmod(dirname(file), 0o711);
}

/** Written before the turn's message reaches the Agent. Without a name, Git itself refuses and says why. */
export async function writeGitTurnIdentity(sessionId: string, turn: 'own' | Readonly<{ accountId?: string; person: ScmGitIdentity | null }>,
  agent: Readonly<{ isolated: boolean }>): Promise<void> {
  const file = gitTurnIdentityFile(sessionId);
  if (turn === 'own') {
    await truncate(file).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    return;
  }
  if (!gitTurnIdentityFileForLaunch(sessionId, agent.isolated)) {
    throw new PluginError({ code: 'agent_isolation_unavailable', retryable: false,
      message: 'This computer can\u2019t yet keep another person\u2019s commits apart from its owner\u2019s. Its owner needs to set up separate system users again and restart Happier there.' });
  }
  // Whose turn it is, for the commits of an Action or Run this person asks for (`readGitTurnIdentity`).
  const turnOf = turn.accountId && turn.person ? `# ${JSON.stringify({ accountId: turn.accountId, person: turn.person })}\n` : '';
  await writeTurnFile(file, turnOf + commitsNamed(turn.person), agent.isolated ? 0o644 : 0o600);
}

/** The name this person's current turn has, or null: another turn has begun, or it brought none. */
export function readGitTurnIdentity(turn: Readonly<{ sessionId: string; accountId: string }>): ScmGitIdentity | null {
  try {
    const [first] = readFileSync(gitTurnIdentityFile(turn.sessionId), 'utf8').split('\n', 1);
    const { accountId, person } = JSON.parse(first!.slice(2)) as { accountId?: unknown; person?: unknown };
    return accountId === turn.accountId ? ScmGitIdentitySchema.parse(person) : null;
  } catch { return null; }
}

/**
 * The turn file in the Session's own process. The daemon writes it while it admits a turn. When background work ends,
 * some Agents start a turn themselves, and nothing is admitted for it: it names the Session's own person, or nobody for
 * somebody else's work, and its end gives back what the file held, unless another turn was admitted meanwhile.
 */
export function createGitTurnFile(sessionId: string) {
  const file = gitTurnIdentityFile(sessionId);
  const nobody = commitsNamed(null);
  let selfStarted: { turnId: string; named: string; before: string; replaced: boolean } | null = null;
  let admitting = 0;
  let last = Promise.resolve();
  const read = () => readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  const inOrder = (change: () => Promise<void>) => {
    const changed = last.then(change);
    last = changed.catch(() => {});
    return changed;
  };
  return {
    async admit<T>(request: () => Promise<T>): Promise<T> {
      await last;
      if (selfStarted) selfStarted.replaced = true;
      admitting += 1;
      try { return await request(); } finally { admitting -= 1; }
    },
    /** Once more for the same turn after a message sent meanwhile was refused: admitting it had already written its name. */
    nameSelfStartedTurn: (turnId: string, whose: 'own' | 'nobody') => inOrder(async () => {
      const content = await read();
      // Empty names the Session's own person.
      const named = whose === 'own' ? '' : nobody;
      // The first name on this computer: nothing in it is anybody's, and an isolated Agent has to read it.
      if (named !== content) await writeTurnFile(file, named, content ? undefined : 0o644);
      selfStarted = { turnId, named, before: content === named && selfStarted?.turnId === turnId ? selfStarted.before : content,
        replaced: admitting > 0 };
    }),
    endTurn: (turnId: string) => inOrder(async () => {
      // Another person's name was for their turn alone.
      const withoutName = (content: string) => content.startsWith('# ') ? nobody : content;
      const content = await read();
      if (selfStarted?.turnId !== turnId) {
        if (selfStarted) selfStarted.before = withoutName(selfStarted.before);
        if (withoutName(content) !== content) await writeFile(file, nobody);
        return;
      }
      const { named, before, replaced } = selfStarted;
      selfStarted = null;
      if (!replaced && content === named && content !== before) await writeFile(file, before);
    }),
  };
}

export async function removeGitTurnIdentity(sessionId: string): Promise<void> {
  await rm(gitTurnIdentityFile(sessionId), { force: true });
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
