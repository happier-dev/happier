import { z } from '../../zodRuntimePolicy.js';
import { createGitHubRegistryOperationV1, githubRegistryAdapterV1, readGitHubRepositoryV1, readRegistryGitHubRepositoryV1, registryRelativePathV1 } from './github.js';
import type { RegistryDetectedSourceV1, RegistryFetchContextV1, RegistryFormatAdapterV1, RegistryHttpResultV1, RegistryLatestRefV1, RegistrySkillFormatAdapterV1 } from './registryFormatAdapterV1.js';
import { REGISTRY_FORMAT_KINDS_V1, type RegistrySourceV1 } from '../registrySourcesV1.js';
import { RegistryVendorPluginSummaryV1Schema } from '../registryItemsV1.js';
import type { RegistryItemSummaryV1, RegistryRemoteProvenanceV1, RegistrySkillItemV1, RegistryVendorPluginSummaryV1 } from '../registryItemsV1.js';
import { RegistryFetchErrorV1, settleRegistryEntryV1, type RegistrySourceStatusV1 } from '../registryListV1.js';
import { normalizePluginGitRepositoryUrl, PluginGitCatalogSourceV1Schema, PluginGitCommitV1Schema } from '../../plugins/sourceSpecV1.js';
import { PluginWorkflowContributionV1Schema } from '../../plugins/contributions/workflowDeclarationV1.js';

const pluginSchema=z.object({name:z.string().check(z.minLength(1)),description:z.optional(z.string()),source:z.union([z.string(),z.object({source:z.string(),repo:z.optional(z.string()),url:z.optional(z.string()),path:z.optional(z.string()),ref:z.optional(z.string()),sha:z.optional(PluginGitCommitV1Schema)})]),
  category: z.optional(z.unknown()), author: z.optional(z.unknown()), interface: z.optional(z.unknown()),
  skills: z.optional(z.unknown()), hooks: z.optional(z.unknown()), commands: z.optional(z.unknown()),
  mcpServers: z.optional(z.unknown()), agents: z.optional(z.unknown()), lspServers: z.optional(z.unknown()),
  extensions: z.optional(z.unknown()),
});
function catalogRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function catalogLabel(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined;
}

function declaredCount(value: unknown): number | undefined {
  if (Array.isArray(value)) return value.length;
  const record = catalogRecord(value);
  return record ? Object.keys(record).length : undefined;
}

function pluginPresentation(plugin: z.infer<typeof pluginSchema>): Pick<RegistryItemSummaryV1, 'publisher' | 'vendorPlugin'> {
  const presentation = catalogRecord(plugin.interface);
  const publisher = catalogLabel(catalogRecord(plugin.author)?.name) ?? catalogLabel(presentation?.developerName);
  const category = catalogLabel(plugin.category) ?? catalogLabel(presentation?.category);
  const extension = catalogRecord(catalogRecord(plugin.extensions)?.['dev.happier']);
  const schema = RegistryVendorPluginSummaryV1Schema.shape;
  const categories = schema.categories.safeParse(extension?.categories).data ?? (category ? [category] : undefined);
  const explicitCounts = schema.contentCounts.safeParse(extension?.contentCounts).data;
  const contentCounts: NonNullable<RegistryVendorPluginSummaryV1['contentCounts']> = {};
  for (const family of ['skills', 'commands', 'agents', 'mcpServers'] as const) {
    const count = explicitCounts?.[family] ?? declaredCount(plugin[family]);
    if (count !== undefined) contentCounts[family] = count;
  }
  const declaredOmissions = schema.notImported.safeParse(extension?.notImported).data;
  const hooks = declaredOmissions?.hooks ?? declaredCount(plugin.hooks);
  const other = plugin.lspServers === undefined ? declaredOmissions?.other
    : [...new Set([...(declaredOmissions?.other ?? []), 'lspServers'])];
  const suggestions = extension?.suggestedAutomations;
  const suggestedAutomations = Array.isArray(suggestions) ? suggestions.flatMap(raw => {
    const result = PluginWorkflowContributionV1Schema.safeParse(raw);
    return result.success ? [result.data] : [];
  }) : undefined;

  const vendorPlugin: RegistryVendorPluginSummaryV1 = {
    ...(categories?.length ? { categories } : {}),
    ...(Object.keys(contentCounts).length ? { contentCounts } : {}),
    ...(declaredOmissions || hooks !== undefined || other ? { notImported: {
      ...declaredOmissions, ...(hooks !== undefined ? { hooks } : {}), ...(other ? { other } : {}),
    } } : {}),
    ...(suggestedAutomations?.length ? { suggestedAutomations } : {}),
  };
  return {
    ...(publisher ? { publisher: { name: publisher } } : {}),
    ...(Object.keys(vendorPlugin).length ? { vendorPlugin } : {}),
  };
}
const marketplaceFormat = 'claude-marketplace';
const marketplaceKinds = REGISTRY_FORMAT_KINDS_V1[marketplaceFormat];
const marketplaceFilename = 'marketplace.json';
const marketplaceIndexPaths = [
  `.claude-plugin/${marketplaceFilename}`,
  `.agents/plugins/${marketplaceFilename}`,
  `.cursor-plugin/${marketplaceFilename}`,
];
const marketplaceIndexSchema = z.object({ plugins: z.array(z.unknown()) });

/** GitHub answers a missing file and a repository hidden from the reader alike. */
function mayBeMissingFile(status: RegistrySourceStatusV1): boolean {
  return status.state === 'invalid_source' || status.state === 'github_account_required';
}

function endsWithPath(path: string, suffix: string): boolean {
  return path === suffix || path.endsWith('/' + suffix);
}

async function readMarketplaceIndex(
  ctx: RegistryFetchContextV1,
  source: Pick<RegistrySourceV1, 'url' | 'path' | 'ref'>,
  credentials?: RegistrySourceV1,
) {
  const github = readGitHubRepositoryV1(source.url);
  const repo = readRegistryGitHubRepositoryV1({ ...source, format: marketplaceFormat });
  const repoPath = repo?.path ?? '';
  const explicitIndex = endsWithPath(repoPath, marketplaceFilename);
  const indexSuffix = marketplaceIndexPaths.find(indexPath => endsWithPath(repoPath, indexPath)) ?? marketplaceFilename;
  const catalogPath = source.path ?? (explicitIndex ? repoPath.slice(0, -indexSuffix.length).replace(/\/$/, '') : repoPath);
  const path = github ? registryRelativePathV1(catalogPath) : catalogPath;
  const ref = source.ref ?? repo?.ref;
  const indexUrls = github
    ? (explicitIndex ? [indexSuffix] : marketplaceIndexPaths).map(indexPath => {
      const encodedPath = (path ? `${path}/${indexPath}` : indexPath).split('/').map(encodeURIComponent).join('/');
      return `https://raw.githubusercontent.com/${github.owner}/${github.repo}/${encodeURIComponent(ref ?? 'HEAD')}/${encodedPath}`;
    })
    : [source.url];
  let missing: Extract<RegistryHttpResultV1<unknown>, { ok: false }> | undefined;
  for (const indexUrl of indexUrls) {
    const result = await ctx.http.getJson(indexUrl, credentials ? { source: credentials } : undefined);
    if (!result.ok) {
      if (indexUrls.length === 1 || !mayBeMissingFile(result.status)) return result;
      missing ??= result;
      continue;
    }
    const value = marketplaceIndexSchema.safeParse(result.value).data;
    if (value || indexUrls.length === 1) return { ...result, value, repo, path, ref };
  }
  return missing ?? { ok: false as const, status: { state: 'invalid_source' as const } };
}

async function detectMarketplace(ctx: RegistryFetchContextV1, url: string): Promise<RegistryDetectedSourceV1 | null> {
  const repo = readGitHubRepositoryV1(url);
  const parsedUrl = new URL(url);
  if (!repo && !endsWithPath(parsedUrl.pathname, marketplaceFilename)) return null;

  const result = await readMarketplaceIndex(ctx, { url });
  if (!result.ok && result.status.state === 'rate_limited') throw new RegistryFetchErrorV1(result.status);
  if (!result.ok) {
    return repo ? null : { unsupported: result.status.state === 'auth_failed' ? 'needs_token' : 'unreachable' };
  }
  if (!result.value) return repo ? null : { unsupported: 'unknown_format' };
  return { format: marketplaceFormat, kinds: marketplaceKinds, title: repo?.repo ?? parsedUrl.hostname };
}

async function plugins(ctx:RegistryFetchContextV1,source:RegistrySourceV1) {
  const result = await readMarketplaceIndex(ctx, source, source);
  if (!result.ok) throw new RegistryFetchErrorV1(result.status);
  const { value: body, repo, path, ref } = result;
  if (!body) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  const declaredNames=new Set(body.plugins.flatMap(raw=>raw&&typeof raw==='object'&&'name' in raw&&typeof raw.name==='string'?[raw.name]:[]));
  return {fetchedAt:result.fetchedAt,repo,source:{...source,path,ref},declaredNames,items:body.plugins.flatMap(raw=>{const parsed=pluginSchema.safeParse(raw);return parsed.success?[parsed.data]:[];})};
}
function pluginSource(source:RegistrySourceV1,plugin:z.infer<typeof pluginSchema>,repo:ReturnType<typeof readGitHubRepositoryV1>):RegistrySourceV1|null {
  const entry = plugin.source;
  const relative = typeof entry === 'string' ? entry : entry.source === 'local' ? entry.path : undefined;
  const repository = typeof entry === 'object'
    ? entry.source === 'github' ? entry.repo : entry.source === 'url' || entry.source === 'git-subdir' ? entry.url : undefined
    : undefined;
  const path = relative !== undefined
    ? [source.path, relative.replace(/^\.\//, '')].filter(part => part && part !== '.').join('/')
    : typeof entry === 'object' ? entry.path?.replace(/^\.\//, '') : undefined;
  const locator = relative !== undefined ? repo?.url : repository && (/^[\w.-]+\/[\w.-]+$/.test(repository) ? `https://github.com/${repository}` : repository);
  const url = locator && normalizePluginGitRepositoryUrl(locator);
  const ref = relative !== undefined ? source.ref : typeof entry === 'object' ? entry.sha ?? entry.ref : undefined;
  if (!url || !PluginGitCatalogSourceV1Schema.safeParse({ locator: url, subdirectory: path || undefined, ref }).success) return null;
  const { token: _token, ...catalog } = source;
  return { ...catalog, format: 'git', url, path: path || undefined, ref };
}
/** Keep the opened source's access only when reading its own repository. */
export function marketplaceRepositoryAccessV1(source: RegistrySourceV1, repository: RegistrySourceV1): RegistrySourceV1 {
  const github = readGitHubRepositoryV1(repository.url);
  return github && readRegistryGitHubRepositoryV1(source)?.url === github.url ? source : repository;
}

function marketplaceRepositoryContext(ctx: RegistryFetchContextV1, catalog: RegistrySourceV1, repository: RegistrySourceV1): RegistryFetchContextV1 {
  const source = marketplaceRepositoryAccessV1(catalog, repository);
  const options = { source, ...(source === repository ? { marketplaceChild: true as const } : {}) };
  return { ...ctx, http: {
    getJson: url => ctx.http.getJson(url, options),
    getText: url => ctx.http.getText(url, options),
    getBytes: url => ctx.http.getBytes(url, options),
  } };
}

function count(value: unknown): number { return declaredCount(value) ?? (value ? 1 : 0); }
type ClaudeMarketplaceAdapterV1 = RegistryFormatAdapterV1 & Readonly<{
  detect: typeof detectMarketplace;
  read(ctx: RegistryFetchContextV1, req: Parameters<RegistryFormatAdapterV1['read']>[1] & { kind: 'skill' }): Promise<RegistrySkillItemV1>;
}>;

export function createClaudeMarketplaceRegistryAdapterV1(operationGithub?: RegistrySkillFormatAdapterV1): ClaudeMarketplaceAdapterV1 {
  const github = operationGithub ?? githubRegistryAdapterV1;
  function pluginSummary(source: RegistrySourceV1, plugin: z.infer<typeof pluginSchema>, target: RegistrySourceV1 | null): RegistryItemSummaryV1 {
    return { sourceId: source.id, kind: 'plugin', itemId: plugin.name, title: plugin.name,
      ...(plugin.description ? { description: plugin.description } : {}),
      ...pluginPresentation(plugin),
      ...(target ? { pluginGit: { locator: target.url, ...(target.path ? { subdirectory: target.path } : {}),
          ...(target.ref ? { ref: target.ref } : {}) }, links: { repository: target.url } }
        : { problem: { code: 'unsupported_entry', reason: 'distribution' } }),
    };
  }
  async function read(ctx: RegistryFetchContextV1, req: Parameters<RegistryFormatAdapterV1['read']>[1] & { kind: 'skill' }): Promise<RegistrySkillItemV1>;
  async function read(ctx: RegistryFetchContextV1, req: Parameters<RegistryFormatAdapterV1['read']>[1]): ReturnType<RegistryFormatAdapterV1['read']>;
  async function read(ctx: RegistryFetchContextV1, req: Parameters<RegistryFormatAdapterV1['read']>[1]): ReturnType<RegistryFormatAdapterV1['read']> {
    const catalog=await plugins(ctx,req.source);
    if (req.kind === 'plugin') {
      const plugin = catalog.items.find(item => item.name === req.itemId);
      if (!plugin) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      const summary = pluginSummary(req.source, plugin, pluginSource(catalog.source, plugin, catalog.repo));
      if (!summary.pluginGit) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      return { summary, payload: { kind: 'plugin', git: summary.pluginGit, catalog: { sourceId: req.source.id, itemId: req.itemId } }, fetchedAt: catalog.fetchedAt };
    }
    const slash=req.itemId.indexOf('/');
    const plugin=catalog.items.find(item=>item.name === req.itemId.slice(0,slash));
    const source=plugin && pluginSource(catalog.source,plugin,catalog.repo);
    if(!plugin || !source) throw new RegistryFetchErrorV1({state:'invalid_source'});
    const repositoryCtx = marketplaceRepositoryContext(ctx, req.source, source);
    const item=await github.read(repositoryCtx,{source,kind:'skill',itemId:req.itemId.slice(slash+1),version:req.version});
    if (item.payload.skill.ref.kind !== 'gitTree') throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    const repo=readGitHubRepositoryV1(source.url);
    const manifest=repo ? await repositoryCtx.http.getJson(`https://raw.githubusercontent.com/${repo.owner}/${repo.repo}/${item.payload.skill.ref.commit}/${source.path?source.path+'/':''}.claude-plugin/plugin.json`,{source}) : null;
    // The skill was just read from this repository, so a manifest GitHub doesn't show is one the plugin doesn't have.
    if(manifest&&!manifest.ok&&!mayBeMissingFile(manifest.status))throw new RegistryFetchErrorV1(manifest.status);
    const metadata=manifest?.ok&&manifest.value&&typeof manifest.value==='object'&&!Array.isArray(manifest.value)?manifest.value as Record<string,unknown>:{};
    return {...item,summary:{...item.summary,itemId:req.itemId},payload:{kind:'skill' as const,skill:{...item.payload.skill,
      notImported:{hooks:count(metadata.hooks??plugin.hooks),commands:count(metadata.commands??plugin.commands),mcpServers:count(metadata.mcpServers??plugin.mcpServers),agents:count(metadata.agents??plugin.agents)}}}};
  }
return {
  format: marketplaceFormat, kinds: marketplaceKinds, detect: detectMarketplace,
  supportsQuery:true,browserFetchable:source=>readGitHubRepositoryV1(source.url)!==null || /^https:\/\//.test(source.url),
  async list(ctx,req) {
    const catalog=await plugins(ctx,req.source);
    if (req.kind === 'plugin') {
      const query = req.query?.trim().toLowerCase();
      const items = catalog.items.filter(plugin => !query || plugin.name.toLowerCase().includes(query) || plugin.description?.toLowerCase().includes(query))
        .map(plugin => pluginSummary(req.source, plugin, pluginSource(catalog.source, plugin, catalog.repo)));
      return { sourceId: req.source.id, status: { state: 'ok', fetchedAt: catalog.fetchedAt }, items, nextCursor: null };
    }
    const items=[];
    // Relative plugins share one tree and pin for this listing. Other repositories
    // are read independently so the listing holds at most the marketplace's tree.
    const marketplaceGithub = operationGithub ?? createGitHubRegistryOperationV1();
    for(const plugin of catalog.items) {
      const source=pluginSource(catalog.source,plugin,catalog.repo);
      if (!source) {items.push({sourceId:req.source.id,kind:'skill' as const,itemId:plugin.name+'/',title:plugin.name,problem:{code:'unsupported_entry' as const,reason:'distribution' as const}});continue;}
      const reader = source.url === catalog.repo?.url && source.ref === catalog.source.ref ? marketplaceGithub : github;
      const page=await reader.list(marketplaceRepositoryContext(ctx, req.source, source),{source,kind:'skill',query:req.query});
      if(page.status.state !== 'ok') return {...page,sourceId:req.source.id};
      items.push(...page.items.map(item=>({...item,itemId:`${plugin.name}/${item.itemId}`})));
    }
    return {sourceId:req.source.id,status:{state:'ok' as const,fetchedAt:catalog.fetchedAt},items,nextCursor:null};
  },
  read,
  async latest(ctx,items,options){
    const result=new Map<string,RegistryLatestRefV1>();
    if(!items.length)return result;
    const source:RegistrySourceV1=options?.source??{id:items[0]!.sourceId,title:items[0]!.sourceUrl,format:'claude-marketplace',kinds:['skill'],url:items[0]!.sourceUrl,enabled:true,addedAt:0};
    const catalog=await plugins(ctx,source);
    const groups=new Map<string,{source:RegistrySourceV1;items:{original:string;provenance:RegistryRemoteProvenanceV1}[]}>();
    for(const item of items){
      const selected=await settleRegistryEntryV1(()=>{
        const slash=item.itemId.indexOf('/'),name=item.itemId.slice(0,slash);
        const plugin=slash<1?undefined:catalog.items.find(plugin=>plugin.name===name);
        if(slash>0&&!plugin&&!catalog.declaredNames.has(name))return 'removed' as const;
        const target=plugin&&pluginSource(catalog.source,plugin,catalog.repo);
        if(!target||item.ref.kind!=='gitTree')throw new RegistryFetchErrorV1({state:'invalid_source'});
        return {target,path:registryRelativePathV1([target.path,item.itemId.slice(slash+1)].filter(Boolean).join('/'))};
      });
      if(selected==='removed'||selected instanceof RegistryFetchErrorV1){result.set(item.itemId,selected);continue;}
      const {target,path}=selected;
      const key=JSON.stringify([target.url,target.ref??'']);
      const group=groups.get(key)??{source:{...target,path:''},items:[]};
      group.items.push({original:item.itemId,provenance:{...item,sourceUrl:target.url,itemId:path}});groups.set(key,group);
    }
    for(const group of groups.values()){
      // Each group is one plugin repository: its refusal says nothing about the others.
      const latest=await settleRegistryEntryV1(()=>github.latest(marketplaceRepositoryContext(ctx, source, group.source),group.items.map(item=>item.provenance),{source:group.source}));
      for(const item of group.items){const ref=latest instanceof RegistryFetchErrorV1?latest:latest.get(item.provenance.itemId);if(ref!==undefined)result.set(item.original,ref);}
    }
    return result;
  },
};
}
export const claudeMarketplaceRegistryAdapterV1 = createClaudeMarketplaceRegistryAdapterV1();
