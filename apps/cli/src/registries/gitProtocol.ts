import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { removeHappierTempDir } from '@happier-dev/cli-common/tempDirs';
import { runWithAdmittedScmRequesterCredentials } from '@/scm/accountScope';
import { openAuthenticatedScmRepositoryRelay, runAuthenticatedScmRepositoryCommand, type AuthenticatedScmRepositoryRelay } from '@/scm/repositoryTransport';
import { runScmCommand } from '@/scm/runtime';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';
import { appendGitConfigEnvironment } from '@/scm/gitConfigEnvironment';
import {
  RegistryFetchErrorV1, computeGitBlobShaV1, computeGitTreeShaV1, type RegistryFetchContextV1, type RegistrySourceV1,
  type RegistrySkillSourceV1, type RegistrySkillFileBytesV1, type RegistryContentRefV1, registryTokenHeaderV1,
} from '@happier-dev/protocol/registries';
import { readSkillFrontmatterV1 } from '@happier-dev/protocol/prompts/library/skills/skillLibraryItemV1';

function admitRepository(url: string): void {
  const valid = /^(https|ssh|git):\/\//.test(url) || /^[\w.-]+@[\w.-]+:[^\0]+$/.test(url) || isAbsolute(url) || /^[A-Za-z]:[\\/]/.test(url);
  if (!valid || url.includes('\0') || url.startsWith('-')) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
}
function admitPath(path: string): string {
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(part => part === '..' || part === '.' || part === '')) {
    if (path === '') return ''; throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  }
  return path;
}
function resolveItemPath(source: RegistrySourceV1, itemId: string): string {
  return admitPath([source.path, itemId].filter(Boolean).join('/'));
}
function registryGitOutput(result: Awaited<ReturnType<typeof runScmCommand>>): string {
  if (!result.success) throw new RegistryFetchErrorV1({
    state: result.errorCode === SCM_OPERATION_ERROR_CODES.REMOTE_AUTH_REQUIRED ? 'auth_failed' : 'unreachable',
  });
  return result.stdout;
}

type GitProtocol = NonNullable<RegistryFetchContextV1['git']>;
type RepositoryAccess = Readonly<{ env: Record<string, string>; header?: ReturnType<typeof registryTokenHeaderV1> }>;
type GitCommandOptions = Pick<Parameters<typeof runScmCommand>[0], 'maxOutputBytes' | 'stdoutConsumer' | 'stdin'>;
type Repository = Readonly<{ commit: string; run: (args: string[], options?: GitCommandOptions) => Promise<string> }>;
type GitCheckout = Readonly<{ sourceRootPath: string; commit: string }>;
type CheckoutGitProtocol = GitProtocol & Readonly<{
  withCheckout: <T>(source: RegistrySourceV1, subdirectory: string | undefined, consume: (checkout: GitCheckout) => Promise<T>) => Promise<T>;
}>;
export function createRegistryGitProtocolV1(input: Readonly<{ signal?: AbortSignal; resolveToken?: (source: RegistrySourceV1) => Promise<string | null>;
  /** The host's SCM custody decision: this read is for another Account, so it never uses this Machine's Git sign-in. */
  anotherAccount?: boolean }>): CheckoutGitProtocol {
  async function repositoryAccess(source: RegistrySourceV1): Promise<RepositoryAccess> {
    admitRepository(source.url);
    // Another Account reads over HTTPS only: never this Machine's folders or SSH keys.
    if (input.anotherAccount && !source.url.startsWith('https://')) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    const env: Record<string, string> = { GIT_TERMINAL_PROMPT: '0' };
    if (source.token) {
      const value = await input.resolveToken?.(source);
      if (!value) throw new RegistryFetchErrorV1({ state: 'auth_failed' });
      if (!source.url.startsWith('https://')) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      let header: ReturnType<typeof registryTokenHeaderV1>;
      try { header = registryTokenHeaderV1(source, value); } catch { throw new RegistryFetchErrorV1({ state: 'auth_failed' }); }
      if (input.anotherAccount) return { env, header };
      // Git matches scoped headers against the original URL, not redirect URLs.
      // A credentialed repository must therefore use its final HTTPS destination.
      // extraHeader is multi-valued. Reset it at this exact source before adding
      // its managed credential, so an inherited header cannot change identity.
      const config = appendGitConfigEnvironment(sessionProcessEnvironment(), [
        [`http.${source.url}.extraHeader`, ''],
        [`http.${source.url}.extraHeader`, `${header.name}: ${header.value}`],
        [`http.${source.url}.followRedirects`, 'false'],
      ]);
      if (!config) throw new RegistryFetchErrorV1({ state: 'unreachable' });
      Object.assign(env, config);
    }
    return { env };
  }
  /** The relay reads anonymously or with the source's own token. */
  function relayRepository(source: RegistrySourceV1, access: RepositoryAccess) {
    return { url: source.url,
      ...(access.header ? { authorizationHeader: access.header.value, authorizationHeaderName: access.header.name } : {}) };
  }
  function runRepositoryGit(source: RegistrySourceV1, access: RepositoryAccess,
    request: Pick<Parameters<typeof runScmCommand>[0], 'cwd' | 'args'> & GitCommandOptions,
    relay?: AuthenticatedScmRepositoryRelay): ReturnType<typeof runScmCommand> {
    const command = { bin: 'git', env: access.env, signal: input.signal, ...request };
    if (!input.anotherAccount) return runScmCommand(command);
    if (relay) return runWithAdmittedScmRequesterCredentials(null, () => relay.run(command));
    return runWithAdmittedScmRequesterCredentials(null, () => runAuthenticatedScmRepositoryCommand({
      repositories: [relayRepository(source, access)], command }));
  }
  async function withOperation<T>(consume: (git: CheckoutGitProtocol) => Promise<T>): Promise<T> {
    const directories: string[] = [];
    const relays: AuthenticatedScmRepositoryRelay[] = [];
    const repositories = new Map<string, Promise<Repository>>();
    const pending: Promise<unknown>[] = [];
    const keyFor = (source: RegistrySourceV1, ref: string) => JSON.stringify([source.url, source.token ?? null, ref]);
    async function acquireRepository(source: RegistrySourceV1, version: string | undefined): Promise<Repository> {
      const access = await repositoryAccess(source);
      const pinnedRef = source.ref && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(source.ref) ? source.ref.toLowerCase() : undefined;
      const pin = version ?? pinnedRef;
      if (pin && !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(pin)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const qualifiedRef = source.ref?.startsWith('refs/') ? source.ref : undefined;
      const branchOrTag = !pinnedRef && !qualifiedRef && source.ref !== 'HEAD' ? source.ref : undefined;
      input.signal?.throwIfAborted();
      const cwd = await mkdtemp(join(tmpdir(), 'happier-registry-git-'));
      directories.push(cwd);
      // Every command of this acquisition, including lazy blob reads, shares one relay.
      const relay = input.anotherAccount ? await openAuthenticatedScmRepositoryRelay({
        repositories: [relayRepository(source, access)], cwd, ...(input.signal ? { signal: input.signal } : {}) }) : undefined;
      if (relay) relays.push(relay);
      async function command(directory: string, args: string[], options?: GitCommandOptions) {
        input.signal?.throwIfAborted();
        const result = await runRepositoryGit(source, access, { cwd: directory, args: ['-c', 'core.symlinks=false', ...args], ...options }, relay);
        input.signal?.throwIfAborted();
        return registryGitOutput(result);
      }
      const repoCwd = join(cwd, 'repo');
      const run: Repository['run'] = (args, options) => command(repoCwd, args, options);
      if (qualifiedRef && !pin) {
        await command(cwd, ['check-ref-format', qualifiedRef]);
        await command(cwd, ['init', '--quiet', '--', repoCwd]);
        await run(['remote', 'add', 'origin', '--', source.url]);
        await run(['fetch', '--depth', '1', '--filter=blob:none', '--no-tags', '--', 'origin', qualifiedRef]);
        const commit = (await run(['rev-parse', 'FETCH_HEAD^{commit}'])).trim();
        return { commit, run };
      }
      // Even local sources use upload-pack so filtering does not copy every object by hardlink.
      await command(cwd, ['clone', '--depth', '1', '--filter=blob:none', '--no-local', '--no-checkout', ...(branchOrTag ? ['--branch', branchOrTag] : []), '--', source.url, repoCwd]);
      const head = (await run(['rev-parse', 'HEAD'])).trim();
      let commit = head;
      if (pin && pin !== head) {
        await run(['fetch', '--depth', '1', '--filter=blob:none', '--', 'origin', pin]);
        commit = (await run(['rev-parse', 'FETCH_HEAD^{commit}'])).trim();
      }
      return { commit, run };
    }
    function withRepository<T>(source: RegistrySourceV1, version: string | undefined, read: (repository: Repository) => Promise<T>): Promise<T> {
      const key = keyFor(source, version ?? source.ref ?? 'HEAD');
      let repository = repositories.get(key);
      if (!repository) {
        repository = acquireRepository(source, version).then(value => {
          repositories.set(keyFor(source, value.commit), Promise.resolve(value));
          return value;
        });
        repositories.set(key, repository);
      }
      const result = repository.then(read);
      pending.push(result);
      return result;
    }
    async function tree(repository: Repository, path?: string, includeSizes = path !== undefined) {
      // Listing names needs trees only. Blob sizes are read only inside the selected folder.
      const output = await repository.run(['ls-tree', '-r', '-z', ...(includeSizes ? ['-l'] : []), repository.commit,
        ...(path ? ['--', `:(literal)${admitPath(path)}/`] : [])]);
      return output.split('\0').filter(Boolean).map(line => { const match = /^(\d+) (\w+) ([a-f0-9]+)(?: +(-|\d+))?\t([\s\S]+)$/.exec(line); if (!match) throw new RegistryFetchErrorV1({ state: 'invalid_source' }); return { mode: match[1]!, type: match[2]!, sha: match[3]!, size: !match[4] || match[4] === '-' ? 0 : Number(match[4]), path: match[5]! }; });
    }
    async function bytes(repository: Repository, path: string, size: number): Promise<Uint8Array> {
      const chunks: Uint8Array[] = [];
      // Git's observed blob size owns this read, not SCM's default diagnostic-output budget.
      await repository.run(['show', `${repository.commit}:${admitPath(path)}`], { maxOutputBytes: Math.max(1, size), stdoutConsumer: chunk => { chunks.push(new Uint8Array(chunk)); return 'continue'; } });
      const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0)); let offset = 0; for (const chunk of chunks) { out.set(chunk, offset); offset += chunk.length; } return out;
    }
    const files = async (skill: RegistrySkillSourceV1, source: RegistrySourceV1) => {
      if (skill.ref.kind !== 'gitTree') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const ref = skill.ref;
      return withRepository(source, ref.commit, async repository => {
      const settled = await Promise.allSettled(skill.files.map(async file => {
        const content = await bytes(repository, [ref.path, file.path].filter(Boolean).join('/'), file.size);
        if (computeGitBlobShaV1(content) !== file.blobSha) throw new Error('registry_blob_sha_mismatch'); return { path: file.path, unixMode: file.unixMode, bytes: content };
      }));
      const files: RegistrySkillFileBytesV1[] = settled.map(result => { if (result.status === 'rejected') throw result.reason; return result.value; });
      if (computeGitTreeShaV1(files) !== ref.treeSha) throw new Error('registry_tree_sha_mismatch'); return files;
    }); };
    const git: CheckoutGitProtocol = {
      files,
      async withCheckout(source, subdirectory, consume) {
        return withRepository(source, undefined, async repository => {
          const { commit } = repository;
          const folder = subdirectory ? admitPath(subdirectory) : '';
          const entries = await tree(repository, folder, false);
          if (!entries.length || entries.some(entry => entry.mode === '120000' || entry.mode === '160000')) {
            throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          }
          // A path checkout in a partial clone lazy-fetches each missing blob separately.
          const selection = folder ? `${commit}:${folder}` : `${commit}^{tree}`;
          const objects = await repository.run(['rev-list', '--objects', '--no-object-names', '--missing=print', selection]);
          const missing = objects.split(/\r?\n/).filter(line => line.startsWith('?')).map(line => line.slice(1));
          if (missing.length) {
            await repository.run(['-c', 'fetch.negotiationAlgorithm=noop', 'fetch', '--no-tags', '--no-write-fetch-head',
              '--no-recurse-submodules', '--filter=blob:none', '--stdin', 'origin'], { stdin: `${missing.join('\n')}\n` });
          }
          const checkout = await mkdtemp(join(tmpdir(), 'happier-plugin-git-checkout-'));
          directories.push(checkout);
          if (folder) await repository.run(['--work-tree', checkout, 'checkout', commit, '--', `:(literal)${folder}`]);
          else await repository.run(['--work-tree', checkout, 'checkout', commit, '--', '.']);
          return consume({ sourceRootPath: folder ? join(checkout, folder) : checkout, commit });
        });
      },
      async list(_ctx, req) {
        return withRepository(req.source, undefined, async repository => {
          const { commit } = repository;
          const root = admitPath(req.source.path ?? ''); const entries = await tree(repository); const query = req.query?.toLowerCase();
          const paths = entries.filter(entry => entry.path === 'SKILL.md' || entry.path.endsWith('/SKILL.md')).map(entry => entry.path === 'SKILL.md' ? '' : entry.path.slice(0, -9))
            .filter(path => !root || path === root || path.startsWith(root + '/')).map(path => root ? path.slice(root.length).replace(/^\//, '') : path).filter(path => !query || path.toLowerCase().includes(query));
          return { sourceId: req.source.id, status: { state: 'ok', fetchedAt: Date.now() }, nextCursor: null, items: paths.map(path => ({ sourceId: req.source.id, kind: 'skill', itemId: path, title: path.split('/').at(-1) || req.source.title, version: commit })) };
        });
      },
      async read(_ctx, req) {
        return withRepository(req.source, req.version, async repository => {
          const { commit, run } = repository;
          const path = resolveItemPath(req.source, req.itemId);
          const prefix = path ? path + '/' : '';
          const entries = await tree(repository, path);
          if (!entries.some(entry => entry.path === prefix + 'SKILL.md')) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          const unsupported = entries.find(entry => entry.mode === '120000' || entry.mode === '160000');
          const treeSha = (await run(['rev-parse', path ? `${commit}:${path}` : `${commit}^{tree}`])).trim();
          const skillMarkdown = unsupported ? '' : new TextDecoder().decode(await bytes(repository, prefix + 'SKILL.md', entries.find(entry => entry.path === prefix + 'SKILL.md')!.size)); const frontmatter = readSkillFrontmatterV1(skillMarkdown);
          return {
            summary: {
              sourceId: req.source.id, kind: 'skill', itemId: req.itemId,
              title: frontmatter.name || req.itemId.split('/').at(-1) || req.source.title,
              description: frontmatter.description, version: commit,
              ...(unsupported ? { problem: { code: 'unsupported_entry' as const, reason: unsupported.mode === '120000' ? 'symlink' as const : 'submodule' as const } } : {}),
            },
            payload: {
              kind: 'skill', skill: {
                ref: { kind: 'gitTree', repo: req.source.url, path, commit, treeSha }, skillMarkdown,
                files: entries.filter(entry => entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755'))
                  .map(entry => ({ path: entry.path.slice(prefix.length), size: entry.size, unixMode: entry.mode === '100755' ? 0o755 : 0o644, blobSha: entry.sha })),
              },
            },
            fetchedAt: Date.now(),
          };
        });
      },
      async latest(_ctx, items, options) {
        const result = new Map<string, RegistryContentRefV1 | 'removed'>();
        for (const url of new Set(items.map(item => item.sourceUrl))) {
          const group = items.filter(item => item.sourceUrl === url && item.ref.kind === 'gitTree');
          if (!group.length) continue;
          if (options && options.source.url !== url || group.some(item => item.ref.kind === 'gitTree' && item.ref.repo !== url))
            throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          const source: RegistrySourceV1 = options?.source ?? { id: group[0]!.sourceId, title: url, format: 'git', kinds: ['skill'], url, enabled: true, addedAt: 0 };
          const access = await repositoryAccess(source);
          const pin = source.ref && /^[a-f0-9]{40}$/i.test(source.ref) ? source.ref : undefined;
          const ref = pin ? 'HEAD' : source.ref ?? 'HEAD';
          const advertised = await runRepositoryGit(source, access, { cwd: tmpdir(), args: ['ls-remote', '--', source.url, ref, ...(ref === 'HEAD' ? [] : [`${ref}^{}`])] });
          const references = new Map(registryGitOutput(advertised).trim().split(/\r?\n/).flatMap(line => {
            const match = /^([a-f0-9]{40})\s+(\S+)$/.exec(line); return match ? [[match[2]!, match[1]!] as const] : [];
          }));
          const commit = pin ?? references.get(ref) ?? references.get(`refs/heads/${ref}`) ?? references.get(`refs/tags/${ref}^{}`) ?? references.get(`refs/tags/${ref}`);
          if (!commit) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
          const changed: { itemId: string; path: string }[] = [];
          for (const { itemId, ref } of group) {
            if (ref.kind !== 'gitTree') continue;
            const path = options ? resolveItemPath(source, itemId) : admitPath(ref.path);
            if (ref.commit === commit && ref.path === path) result.set(itemId, ref);
            else changed.push({ itemId, path });
          }
          if (!changed.length) continue;
          await withRepository(source, commit, async repository => {
            const { commit: resolved, run } = repository;
            const entries = await tree(repository);
            for (const { itemId, path } of changed) {
              const skillPath = path ? `${path}/SKILL.md` : 'SKILL.md';
              if (!entries.some(entry => entry.path === skillPath && entry.type === 'blob')) { result.set(itemId, 'removed'); continue; }
              const subtree = (await run(['rev-parse', path ? `${resolved}:${path}` : `${resolved}^{tree}`])).trim();
              result.set(itemId, { kind: 'gitTree', repo: source.url, path, commit: resolved, treeSha: subtree });
            }
          });
        }
        return result;
      },
    };
    try {
      input.signal?.throwIfAborted();
      const result = await consume(git);
      input.signal?.throwIfAborted();
      return result;
    }
    finally {
      // A parallel reader's failure must not remove the acquisition beneath readers still settling.
      await Promise.allSettled(pending);
      await Promise.allSettled(relays.map(relay => relay.close()));
      for (const directory of directories) removeHappierTempDir(directory);
    }
  }
  return {
    withOperation,
    withCheckout: (...args) => withOperation(git => git.withCheckout(...args)),
    list: (...args) => withOperation(git => git.list(...args)),
    read: (...args) => withOperation(git => git.read(...args)),
    files: (...args) => withOperation(git => git.files(...args)),
    latest: (...args) => withOperation(git => git.latest(...args)),
  };
}
