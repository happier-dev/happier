import { z } from '../../zodRuntimePolicy.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { RegistryFetchErrorV1, type RegistryListPageV1 } from '../registryListV1.js';
import type { RegistrySourceV1 } from '../registrySourcesV1.js';
import type { RegistrySkillItemV1, RegistryRemoteProvenanceV1, RegistryContentRefV1 } from '../registryItemsV1.js';
import type { RegistryFetchContextV1, RegistrySkillFormatAdapterV1, RegistryHttpResultV1 } from './registryFormatAdapterV1.js';

export function readGitHubRepositoryV1(url: string): Readonly<{ owner: string; repo: string; url: string;ref?:string;path?:string }> | null {
  const match = /^https:\/\/github\.com\/([^/?#]+)\/([^/?#]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^/?#]+)(?:\/([^?#]*))?)?\/?$/.exec(url);
  return match ? { owner: match[1]!, repo: match[2]!, url: `https://github.com/${match[1]}/${match[2]}`,
    ...(match[3]?{ref:decodeURIComponent(match[3]),path:decodeURIComponent(match[4]??'').replace(/\/+$/,'').replace(/(?:^|\/)SKILL\.md$/,'')}: {}) } : null;
}
export function readRegistryGitHubRepositoryV1(source: Pick<RegistrySourceV1, 'format' | 'url'>): ReturnType<typeof readGitHubRepositoryV1> {
  const repository = readGitHubRepositoryV1(source.url);
  if (repository || source.format !== 'claude-marketplace') return repository;
  const url = new URL(source.url);
  if (url.hostname !== 'raw.githubusercontent.com' || !url.pathname.endsWith('/marketplace.json')) return null;
  const raw = /^\/([^/]+)\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname);
  return raw ? { owner: raw[1]!, repo: raw[2]!, url: `https://github.com/${raw[1]}/${raw[2]}`,
    ref: decodeURIComponent(raw[3]!), path: decodeURIComponent(raw[4]!) } : null;
}

/** The destinations a repository credential may address over GitHub HTTP. */
export function isGitHubRegistryRepositoryRequestV1(
  target: URL,
  repository: Readonly<{ owner: string; repo: string }>,
): boolean {
  const repositoryPath = `/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}`;
  const apiPath = `/repos${repositoryPath}`;
  return (target.origin === 'https://api.github.com' && (target.pathname === apiPath || target.pathname.startsWith(apiPath + '/')))
    || (target.origin === 'https://raw.githubusercontent.com' && target.pathname.startsWith(repositoryPath + '/'));
}
export function registryRelativePathV1(path: string): string {
  if (path.startsWith('/') || path.includes('\\') || path.split('/').some(p => p === '..' || p === '.' || p.includes('\0'))) throw new RegistryFetchErrorV1({state:'invalid_source'});
  return path.replace(/\/+$/, '');
}
function requireHttp<T>(result: RegistryHttpResultV1<T>): T {
  if (!result.ok) throw new RegistryFetchErrorV1(result.status);
  return result.value;
}
const treeSchema = z.object({ sha: z.string().check(z.minLength(1)), truncated: z.optional(z.boolean()), tree: z.array(z.object({
  path: z.string(), mode: z.string(), type: z.string(), sha: z.string(), size: z.optional(z.number()),
})) });
export async function readRegistryGitHubCommitV1(ctx: RegistryFetchContextV1, source: RegistrySourceV1, version?: string, credentials = source) {
  ctx.signal?.throwIfAborted();
  const repo = readGitHubRepositoryV1(source.url);
  if (!repo) throw new RegistryFetchErrorV1({state:'invalid_source'});
  const base = `https://api.github.com/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.repo)}`;
  // A complete Git object id already resolves an immutable revision. Checking it
  // through the mutable commit API spends its budget without changing the pin.
  if (version !== undefined && /^[a-f0-9]{40}$/i.test(version)) return { repo, commit: version, base };
  const commitResult=z.object({sha:z.string().check(z.minLength(1))}).safeParse(requireHttp(await ctx.http.getJson(`${base}/commits/${encodeURIComponent(version ?? source.ref ?? repo.ref ?? 'HEAD')}`, {source:credentials})));
  if(!commitResult.success)throw new RegistryFetchErrorV1({state:'invalid_source'});
  const commit=commitResult.data.sha;
  return {repo, commit, base};
}
async function readCommittedTree(ctx: RegistryFetchContextV1, resolved: Awaited<ReturnType<typeof readRegistryGitHubCommitV1>>, credentials: RegistrySourceV1) {
  const {repo, commit, base} = resolved;
  const result = await ctx.http.getJson(`${base}/git/trees/${commit}?recursive=1`, {source:credentials});
  const parsedTree=treeSchema.safeParse(requireHttp(result));if(!parsedTree.success)throw new RegistryFetchErrorV1({state:'invalid_source'});
  return {repo, commit, base, tree:parsedTree.data, fetchedAt: result.ok ? result.fetchedAt : 0};
}
type CommittedTree = Awaited<ReturnType<typeof readCommittedTree>>;
/** GitHub cuts the complete list of a very large repository. One named folder is then read by itself, with repository paths. */
async function readFolderTree(ctx: RegistryFetchContextV1, committed: CommittedTree, path: string, credentials: RegistrySourceV1): Promise<z.infer<typeof treeSchema>> {
  if (!committed.tree.truncated) return committed.tree;
  if (!path) throw new RegistryFetchErrorV1({state:'invalid_source'});
  const folder = path.split('/').map(encodeURIComponent).join('/');
  const parsed = treeSchema.safeParse(requireHttp(await ctx.http.getJson(`${committed.base}/git/trees/${committed.commit}:${folder}?recursive=1`, {source:credentials})));
  if (!parsed.success || parsed.data.truncated) throw new RegistryFetchErrorV1({state:'invalid_source'});
  return {sha:committed.tree.sha, tree:[{path,mode:'040000',type:'tree',sha:parsed.data.sha},
    ...parsed.data.tree.map(entry => ({...entry,path:`${path}/${entry.path}`}))]};
}
async function readRepositoryCommittedTree(ctx: RegistryFetchContextV1, source: RegistrySourceV1, version?: string) {
  return readCommittedTree(ctx, await readRegistryGitHubCommitV1(ctx, source, version), source);
}
export async function readRegistryGitHubTreeV1(ctx: RegistryFetchContextV1, source: RegistrySourceV1, version?: string) {
  const committed = await readRepositoryCommittedTree(ctx, source, version);
  if (committed.tree.truncated) throw new RegistryFetchErrorV1({state:'invalid_source'});
  return committed;
}
export async function readRegistryGitHubTextV1(
  ctx: RegistryFetchContextV1, source: RegistrySourceV1,
  resolved: Pick<Awaited<ReturnType<typeof readRegistryGitHubCommitV1>>, 'repo' | 'commit'>, path: string,
): Promise<string> {
  const { repo, commit } = resolved;
  const encoded = registryRelativePathV1(path).split('/').map(encodeURIComponent).join('/');
  return requireHttp(await ctx.http.getText(`https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${commit}/${encoded}`, { source }));
}
function sourceRoot(source: RegistrySourceV1): string {
  return registryRelativePathV1(source.path ?? readGitHubRepositoryV1(source.url)?.path ?? '');
}
function skillPaths(tree: z.infer<typeof treeSchema>, root: string): string[] {
  return tree.tree.filter(entry => entry.type === 'blob' && (entry.path === 'SKILL.md' || entry.path.endsWith('/SKILL.md')))
    .map(entry => entry.path === 'SKILL.md' ? '' : entry.path.slice(0, -'/SKILL.md'.length))
    .filter(path => !root || path === root || path.startsWith(root + '/'))
    .map(path => root ? path.slice(root.length).replace(/^\//, '') : path);
}
function createGitHubRegistryAdapterV1(
  readRepositoryTree: typeof readRepositoryCommittedTree,
  readSkillMarkdown: typeof readRegistryGitHubTextV1 = readRegistryGitHubTextV1,
): RegistrySkillFormatAdapterV1 {
return {
  format:'git', kinds:['skill'], browserFetchable: source => readGitHubRepositoryV1(source.url) !== null, supportsQuery:true,
  async list(ctx, req): Promise<RegistryListPageV1> {
    if (!readGitHubRepositoryV1(req.source.url)) {
      if (ctx.git) return ctx.git.list(ctx,req);
      throw new RegistryFetchErrorV1({state:'needs_machine'});
    }
    try {
      const committed = await readRepositoryTree(ctx,req.source);
      const {commit,fetchedAt} = committed;
      const root = sourceRoot(req.source);
      const tree = await readFolderTree(ctx,committed,root,req.source);
      const query = req.query?.trim().toLowerCase();
      const paths = skillPaths(tree,root).filter(path => !query || path.toLowerCase().includes(query));
      return {sourceId:req.source.id,status:{state:'ok',fetchedAt},nextCursor:null,total:paths.length,
        items:paths.map(path => ({sourceId:req.source.id,kind:'skill',itemId:path,title:path.split('/').at(-1) || req.source.title,
          version:commit,links:{repository:req.source.url}}))};
    } catch(error) {
      if (!(error instanceof RegistryFetchErrorV1)) throw error;
      return {sourceId:req.source.id,status:error.status,items:[],nextCursor:null};
    }
  },
  async read(ctx,req): Promise<RegistrySkillItemV1> {
    if (!readGitHubRepositoryV1(req.source.url)) {
      if (ctx.git) return ctx.git.read(ctx,req);
      throw new RegistryFetchErrorV1({state:'needs_machine'});
    }
    const committed = await readRepositoryTree(ctx,req.source,req.version);
    const {repo,commit,fetchedAt} = committed;
    const path = registryRelativePathV1([req.source.path ?? repo.path,registryRelativePathV1(req.itemId)].filter(Boolean).join('/'));
    const tree = await readFolderTree(ctx,committed,path,req.source);
    const prefix = path ? `${path}/` : '';
    const entries = tree.tree.filter(entry => entry.path.startsWith(prefix) && entry.type !== 'tree');
    const treeSha = path ? tree.tree.find(entry => entry.path === path && entry.type === 'tree')?.sha : tree.sha;
    if (!treeSha || !entries.some(entry => entry.path === prefix+'SKILL.md')) throw new RegistryFetchErrorV1({state:'invalid_source'});
    const unsupported = entries.find(entry => entry.mode === '120000' || entry.mode === '160000' || entry.type === 'commit');
    const files = entries.filter(entry => entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755'))
      .map(entry => ({path:entry.path.slice(prefix.length),size:entry.size ?? 0,unixMode:entry.mode === '100755' ? 0o755 as const : 0o644 as const,blobSha:entry.sha}));
    const skillMarkdown = unsupported ? '' : await readSkillMarkdown(ctx, req.source, { repo, commit }, prefix + 'SKILL.md');
    const frontmatter = readSkillFrontmatterV1(skillMarkdown);
    return {summary:{sourceId:req.source.id,kind:'skill',itemId:req.itemId,title:frontmatter.name || req.itemId.split('/').at(-1) || req.source.title,
      ...(frontmatter.description ? {description:frontmatter.description} : {}),version:commit,links:{repository:repo.url},
      ...(unsupported ? {problem:{code:'unsupported_entry',reason:unsupported.mode === '120000' ? 'symlink' : 'submodule'} as const} : {})},
      payload:{kind:'skill',skill:{ref:{kind:'gitTree',repo:repo.url,path,commit,treeSha},skillMarkdown,files}},fetchedAt};
  },
  async latest(ctx,items,options) {
    const repos = new Map<string,RegistryRemoteProvenanceV1[]>();
    for (const item of items) { const group = repos.get(item.sourceUrl) ?? []; group.push(item); repos.set(item.sourceUrl,group); }
    const readRepository = async ([url, group]: [string, RegistryRemoteProvenanceV1[]]) => {
      const source:RegistrySourceV1 = options ? {...options.source,url} : {id:group[0]!.sourceId,title:url,format:'git',kinds:['skill'],url,enabled:true,addedAt:0};
      const credentials = options?.source ?? source;
      if (!readGitHubRepositoryV1(url)) {
        if(options&&options.source.format!=='git')throw new RegistryFetchErrorV1({state:'invalid_source'});
        if (!ctx.git) throw new RegistryFetchErrorV1({state:'needs_machine'});
        return ctx.git.latest(ctx,group,{source});
      }
      const resolved = await readRegistryGitHubCommitV1(ctx,source,undefined,credentials);
      const targetPath = (item: RegistryRemoteProvenanceV1) => registryRelativePathV1(options?.source.format==='git'
        ? [source.path ?? readGitHubRepositoryV1(source.url)?.path, registryRelativePathV1(item.itemId)].filter(Boolean).join('/')
        : item.ref.kind==='gitTree' ? item.ref.path : '');
      const unchanged = (item: RegistryRemoteProvenanceV1) => item.ref.kind==='gitTree' && item.ref.commit===resolved.commit
        && item.ref.repo===resolved.repo.url && item.ref.path===targetPath(item);
      const changed = group.filter(item=>item.ref.kind==='gitTree' && !unchanged(item));
      const committed = changed.length ? await readCommittedTree(ctx,resolved,credentials) : undefined;
      const result = new Map<string, RegistryContentRefV1 | 'removed'>();
      for (const item of group) {
        if (item.ref.kind !== 'gitTree') continue;
        const ref = item.ref;
        if (unchanged(item)) {result.set(item.itemId,ref);continue;}
        const path=targetPath(item);
        const tree = await readFolderTree(ctx,committed!,path,credentials);
        const sha = path ? tree.tree.find(entry => entry.path === path && entry.type === 'tree')?.sha : tree.sha;
        const skillPath=path?`${path}/SKILL.md`:'SKILL.md';
        result.set(item.itemId,sha && tree.tree.some(entry=>entry.path===skillPath && entry.type==='blob')
          ? {kind:'gitTree',repo:resolved.repo.url,path,commit:resolved.commit,treeSha:sha} : 'removed');
      }
      return result;
    };
    const result = new Map<string, RegistryContentRefV1 | 'removed'>();
    const merge = (entries: ReadonlyMap<string, RegistryContentRefV1 | 'removed'>) => {
      for (const [key, value] of entries) result.set(key, value);
    };
    const groups = [...repos];
    if (groups.length > 1 && groups.every(([url]) => readGitHubRepositoryV1(url) !== null)) {
      // Repositories within one admitted source are independent. Keep the source's ordering for results and refusals.
      for (const outcome of await Promise.allSettled(groups.map(readRepository))) {
        if (outcome.status === 'rejected') throw outcome.reason;
        merge(outcome.value);
      }
    } else {
      for (const group of groups) merge(await readRepository(group));
    }
    return result;
  },
};
}
export const githubRegistryAdapterV1 = createGitHubRegistryAdapterV1(readRepositoryCommittedTree);

/** A link listing and its pinned reads share trees and immutable Skill markdown during the operation. */
export function createGitHubRegistryOperationV1(): RegistrySkillFormatAdapterV1 {
  const reads = new Map<string, ReturnType<typeof readRepositoryCommittedTree>>();
  const markdownReads = new Map<string, ReturnType<typeof readRegistryGitHubTextV1>>();
  const keyFor = (source: RegistrySourceV1, ref: string) => JSON.stringify([
    readGitHubRepositoryV1(source.url)?.url, ref, source.token ?? null,
  ]);
  return createGitHubRegistryAdapterV1((ctx, source, version) => {
    const ref = version ?? source.ref ?? readGitHubRepositoryV1(source.url)?.ref ?? 'HEAD';
    const key = keyFor(source, ref);
    const existing = reads.get(key);
    if (existing) return existing;
    const pending = readRepositoryCommittedTree(ctx, source, version).then(result => {
      reads.set(keyFor(source, result.commit), Promise.resolve(result));
      return result;
    });
    reads.set(key, pending);
    return pending;
  }, (ctx, source, resolved, path) => {
    ctx.signal?.throwIfAborted();
    const key = JSON.stringify([keyFor(source, resolved.commit), source.id, source.url, path]);
    const existing = markdownReads.get(key);
    if (existing) return existing;
    const pending = readRegistryGitHubTextV1(ctx, source, resolved, path);
    markdownReads.set(key, pending);
    return pending;
  });
}
