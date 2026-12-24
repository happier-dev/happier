import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { AsyncLocalStorage } from 'node:async_hooks';
import { ScmGitIdentitySchema, type ScmGitIdentity, type ScmGitIdentityResolution } from '@happier-dev/protocol/scm/gitIdentity';
import type { ScmRequestBase } from '@happier-dev/protocol/scm/requestBase';
import type { ScmCommandInput, ScmCommandRunner } from './runtime';

export type GitIdentityResolution = ScmGitIdentityResolution & Readonly<{
  environment: Readonly<Record<string, string>>;
  processEnvironment: Readonly<Record<string, string>>;
}>;

/** Empty values keep Git from falling back to the repository's or the Machine's identity: it refuses instead. */
export function gitIdentityEnvironment(identity: ScmGitIdentity | null): Readonly<Record<string, string>> {
  return {
    GIT_AUTHOR_NAME: identity?.name ?? '', GIT_AUTHOR_EMAIL: identity?.email ?? '',
    GIT_COMMITTER_NAME: identity?.name ?? '', GIT_COMMITTER_EMAIL: identity?.email ?? '',
  };
}

/** Whom an Agent launch names in Git. */
export type AgentLaunchGitIdentity = Readonly<{
  person: ScmGitIdentity | null;
  isCustodian: boolean;
  /** A Session's Agent: its turns can belong to different people. */
  turnsOfSessionId?: string;
  /** Work for somebody other than the Session's person: the name in the repository isn't theirs. */
  anotherPerson?: boolean;
}>;

/** The only precedence decision, shared by SCM and Agent launch composition. */
export async function resolveGitIdentity(input: Readonly<{
  person: ScmGitIdentity | null;
  isCustodian: boolean;
  /** Another person's turn: the name in the repository isn't theirs. */
  anotherPerson?: boolean;
  cwd: string;
  run: ScmCommandRunner;
}>): Promise<GitIdentityResolution> {
  if (input.anotherPerson) {
    const environment = gitIdentityEnvironment(input.person);
    return { source: input.person ? 'person' : 'none', identity: input.person, environment, processEnvironment: environment };
  }
  // No override: Git itself owns repository, environment and native fallback precedence.
  if (input.isCustodian && !input.person) {
    const native = await input.run({ bin: 'git', cwd: input.cwd, args: ['var', 'GIT_COMMITTER_IDENT'] });
    const match = native.success ? /^(.*) <([^<>]*)> \d+ [+-]\d+$/.exec(native.stdout.trim()) : null;
    return { source: 'native', identity: match ? { name: match[1]!, email: match[2]! } : null, environment: {}, processEnvironment: {} };
  }
  const local = await input.run({ bin: 'git', cwd: input.cwd, args: ['config', '--includes', '--null', '--show-scope', '--get-regexp', '^user\\.(name|email)$'] });
  const records = local.stdout.split('\0');
  const values = new Map<string, string>();
  for (let i = 0; i + 1 < records.length; i += 2) {
    if (records[i] !== 'local' && records[i] !== 'worktree') continue;
    const record = records[i + 1]!;
    const end = record.indexOf('\n');
    values.set(record.slice(0, end), record.slice(end + 1));
  }
  const name = values.get('user.name');
  const email = values.get('user.email');
  // Decision B: an explicit complete repository identity wins over the person.
  const parsedRepository = name && email && ![name, email].some(value => /\p{Cc}/u.test(value))
    ? ScmGitIdentitySchema.safeParse({ name, email }) : undefined;
  const repository = parsedRepository?.success ? parsedRepository.data : null;
  const identity = repository ?? input.person;
  const environment = gitIdentityEnvironment(identity);
  // The guest overlay follows the Agent into other repositories and keeps
  // Git from falling back to the Machine identity. Empty values make Git refuse.
  return {
    source: repository ? 'repository' : input.person ? 'person' : 'none',
    identity,
    environment,
    processEnvironment: repository && input.isCustodian ? {} : environment,
  };
}

/** Launch-only projection: default custodian inherits Git's native precedence without spawning `git var`. */
export async function resolveGitIdentityProcessEnvironment(input: AgentLaunchGitIdentity & Readonly<{
  cwd: string;
  run: ScmCommandRunner;
}>): Promise<Readonly<Record<string, string>>> {
  if (input.isCustodian && !input.person && !input.anotherPerson) return {};
  return (await resolveGitIdentity(input)).processEnvironment;
}

type IdentityScope = { person: ScmGitIdentity | null; isCustodian: boolean; anotherPerson?: boolean; resolutions: Map<string, Promise<GitIdentityResolution>> };
const scope = new AsyncLocalStorage<IdentityScope>();
/** Requester data, or the custodian's own Account preference; never the host's setting for a guest. */
export function readScmPersonGitIdentity(person: ScmGitIdentity | undefined, isCustodian: boolean): ScmGitIdentity | null {
  const current = scope.getStore();
  return current ? current.person : person ?? (isCustodian ? getActiveAccountSettingsSnapshot()?.settings.scmGitIdentity : null) ?? null;
}
export function runWithGitIdentity<T>(input: Readonly<{ person: ScmGitIdentity | null; isCustodian: boolean; anotherPerson?: boolean }>, run: () => T): T {
  return scope.getStore() ? run() : scope.run({ ...input, resolutions: new Map() }, run);
}

/** Whose name a request's commits carry. In another person's turn it is theirs, or none; only this computer's own Account may ask by turn. */
export async function readScmRequestGitIdentity(request: Pick<ScmRequestBase, 'gitIdentity' | 'gitIdentityOfTurn'>, isCustodian: boolean,
  openTurn?: (turn: NonNullable<ScmRequestBase['gitIdentityOfTurn']>) => Promise<ScmGitIdentity | null>) {
  const turn = request.gitIdentityOfTurn;
  return { isCustodian, anotherPerson: turn !== undefined,
    person: turn ? (isCustodian && await openTurn?.(turn) || null) : readScmPersonGitIdentity(request.gitIdentity, isCustodian) };
}

/** Explicit describe and author-writing commands share the admitted operation's resolution. */
export function resolveScmGitIdentity(cwd: string, run: ScmCommandRunner): Promise<GitIdentityResolution> | undefined {
  const current = scope.getStore();
  if (!current) return undefined;
  let result = current.resolutions.get(cwd);
  if (!result) {
    result = resolveGitIdentity({ ...current, cwd, run });
    current.resolutions.set(cwd, result);
  }
  return result;
}

/** Git's author-producing commands, including explicit attribution probes used by publication. */
export function gitCommandUsesIdentity(args: readonly string[]): boolean {
  let index = 0;
  while (args[index]?.startsWith('-')) {
    const option = args[index++];
    if (option === '-c' || option === '-C' || option === '--git-dir' || option === '--work-tree' || option === '--config-env') index++;
  }
  const command = args[index];
  const rest = args.slice(index + 1);
  switch (command) {
    case 'var': return rest[0] === 'GIT_AUTHOR_IDENT' || rest[0] === 'GIT_COMMITTER_IDENT';
    case 'stash': return rest.length === 0 || rest[0] === 'push' || rest[0] === 'save' || rest[0] === 'create';
    case 'commit': case 'commit-tree': case 'merge': case 'rebase': case 'revert': case 'cherry-pick': case 'am': case 'pull':
      return !rest.includes('--abort') && !rest.includes('--quit') && !rest.includes('--show-current-patch');
    default: return false;
  }
}

const EXPLICIT_GIT_IDENTITY_ENV_KEYS = [
  'GIT_AUTHOR_NAME',
  'GIT_AUTHOR_EMAIL',
  'GIT_COMMITTER_NAME',
  'GIT_COMMITTER_EMAIL',
] as const;

function hasCompleteExplicitGitIdentityEnv(env: Record<string, string | undefined> | undefined): boolean {
  if (!env) return false;
  return EXPLICIT_GIT_IDENTITY_ENV_KEYS.every((key) => typeof env[key] === 'string');
}

/** Resolve once per repository per admitted operation, through its already-selected process port. */
export async function applyGitIdentity(input: ScmCommandInput, run: ScmCommandRunner): Promise<ScmCommandInput> {
  // `resolved.environment` only supplies the four author/committer variables and
  // is overridden by `input.env`; skip probing Git when the caller already set all four.
  if (hasCompleteExplicitGitIdentityEnv(input.env)) return input;
  const resolved = await resolveScmGitIdentity(input.cwd, run);
  if (!resolved) return input;
  return { ...input, env: { ...resolved.environment, ...input.env } };
}
