import { z } from '../../zodRuntimePolicy.js';
import { isPortableRelativePath } from '../../filesystem/portablePathSegment.js';
import { RegistryFetchErrorV1 } from '../registryListV1.js';
import type { RegistryItemSummaryV1 } from '../registryItemsV1.js';
import { deriveRegistrySourceIdV1, REGISTRY_FORMAT_KINDS_V1, RegistryPackageContentPathV1Schema, type RegistrySourceV1 } from '../registrySourcesV1.js';
import { readGitHubRepositoryV1, readRegistryGitHubTextV1, readRegistryGitHubTreeV1 } from './github.js';
import type { RegistryDetectedSourceV1, RegistryFetchContextV1, RegistryFormatAdapterV1 } from './registryFormatAdapterV1.js';

const format = 'design-md';
const kinds = REGISTRY_FORMAT_KINDS_V1[format];
const designFile = 'DESIGN.md';
const tokensFile = 'tokens.css';
const manifestFile = 'manifest.json';
const manifestSchema = z.object({
  name: z.optional(z.string().check(z.trim(), z.minLength(1))),
  description: z.optional(z.string()),
  license: z.optional(z.string()),
  files: z.optional(z.object({
    design: z.optional(RegistryPackageContentPathV1Schema),
    tokens: z.optional(RegistryPackageContentPathV1Schema),
  })),
});

type Repository = Awaited<ReturnType<typeof readRegistryGitHubTreeV1>>;
type GitEntry = Repository['tree']['tree'][number];
const validPath = (path: string) => path === '' || isPortableRelativePath(path);
const regularFile = (entry: GitEntry) => entry.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755');

async function readIndex(ctx: RegistryFetchContextV1, source: RegistrySourceV1, version?: string) {
  const resolved = await readRegistryGitHubTreeV1(ctx, source, version);
  if (!/^[a-f0-9]{40}$/i.test(resolved.commit)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  const root = source.path ?? resolved.repo.path?.replace(/(?:^|\/)DESIGN\.md$/, '') ?? '';
  if (!validPath(root)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  const prefix = root ? `${root}/` : '';
  const entries = new Map(resolved.tree.tree.map(entry => [entry.path, entry]));
  const items = new Map<string, { path: string; treeSha: string }>();
  for (const entry of resolved.tree.tree) {
    if (!regularFile(entry) || !entry.path.startsWith(prefix) ||
      !(entry.path === designFile || entry.path.endsWith(`/${designFile}`))) continue;
    const path = entry.path.slice(0, -designFile.length).replace(/\/$/, '');
    if (!validPath(path)) continue;
    const directory = entries.get(path);
    const treeSha = !path ? resolved.tree.sha : directory?.type === 'tree' ? directory.sha : undefined;
    if (treeSha) items.set(path === root ? '' : path.slice(prefix.length), { path, treeSha });
  }
  return { ...resolved, entries, items };
}

function summary(source: RegistrySourceV1, index: Repository, itemId: string): RegistryItemSummaryV1 {
  return { sourceId: source.id, kind: 'designSystem', itemId, version: index.commit,
    title: itemId.split('/').at(-1) || source.title, links: { repository: index.repo.url } };
}

export async function detectDesignMdGitHubSourceV1(
  ctx: RegistryFetchContextV1, url: string, repo: NonNullable<ReturnType<typeof readGitHubRepositoryV1>>,
): Promise<RegistryDetectedSourceV1> {
  const source: RegistrySourceV1 = { id: deriveRegistrySourceIdV1(url, format), title: repo.repo, url, format,
    kinds: [...kinds], enabled: true, addedAt: 0 };
  try {
    const index = await readIndex(ctx, source);
    return index.items.size ? { format, kinds, title: source.title, itemCount: index.items.size } : { unsupported: 'unknown_format' };
  } catch (error) {
    if (!(error instanceof RegistryFetchErrorV1) || error.status.state === 'rate_limited') throw error;
    return { unsupported: error.status.state === 'auth_failed' || error.status.state === 'github_account_required' ? 'needs_token'
      : error.status.state === 'invalid_source' ? 'unknown_format' : 'unreachable' };
  }
}

function parseManifest(text: string) {
  try {
    return manifestSchema.parse(JSON.parse(text));
  } catch {
    throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  }
}

export const designMdRegistryAdapterV1: RegistryFormatAdapterV1 = {
  format, kinds, browserFetchable: source => readGitHubRepositoryV1(source.url) !== null, supportsQuery: true,
  async list(ctx, { source, query }) {
    try {
      const index = await readIndex(ctx, source);
      const search = query?.trim().toLowerCase();
      const items = [...index.items.keys()].map(itemId => summary(source, index, itemId))
        .filter(item => !search || `${item.title} ${item.itemId}`.toLowerCase().includes(search));
      return { sourceId: source.id, status: { state: 'ok', fetchedAt: index.fetchedAt }, items, total: items.length, nextCursor: null };
    } catch (error) {
      if (!(error instanceof RegistryFetchErrorV1)) throw error;
      return { sourceId: source.id, status: error.status, items: [], nextCursor: null };
    }
  },
  async read(ctx, { source, itemId, version }) {
    if (version !== undefined && !/^[a-f0-9]{40}$/i.test(version)) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    const index = await readIndex(ctx, source, version);
    const item = index.items.get(itemId);
    if (!item) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
    const prefix = item.path ? `${item.path}/` : '';
    const files: { path: string; blobSha: string }[] = [];
    async function readFile(path: string, required: true): Promise<string>;
    async function readFile(path: string, required?: boolean): Promise<string | undefined>;
    async function readFile(path: string, required = false) {
      const entry = index.entries.get(prefix + path);
      if (entry && regularFile(entry)) {
        files.push({ path, blobSha: entry.sha });
        return readRegistryGitHubTextV1(ctx, source, index, entry.path);
      }
      if (entry || required) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
      return undefined;
    }
    const manifestText = await readFile(manifestFile);
    const manifest = manifestText === undefined ? undefined : parseManifest(manifestText);
    const [designMarkdown, tokensCss] = await Promise.all([
      readFile(manifest?.files?.design ?? designFile, true),
      readFile(manifest?.files?.tokens ?? tokensFile, manifest?.files?.tokens !== undefined),
    ]);
    return {
      summary: { ...summary(source, index, itemId), ...(manifest?.name ? { title: manifest.name } : {}),
        ...(manifest?.description ? { description: manifest.description } : {}), ...(manifest?.license ? { license: manifest.license } : {}) },
      payload: { kind: 'designSystem', state: 'ready', itemId,
        ref: { kind: 'gitTree', repo: index.repo.url, commit: index.commit, ...item },
        designMarkdown, ...(tokensCss === undefined ? {} : { tokensCss }), files },
      fetchedAt: index.fetchedAt,
    };
  },
  async latest() { return new Map(); },
};
