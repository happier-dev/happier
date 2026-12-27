import { z } from '../../zodRuntimePolicy.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { decodeBase64 } from '../../crypto/base64.js';
import { computePromptBundleDigestV1 } from '../../prompts/library/promptLibraryDigests.js';
import { validatePromptBundleBodyV1AgainstSchemaId } from '../../prompts/library/promptBundleShapeV1.js';
import { readSkillFrontmatterV1 } from '../../prompts/library/skills/skillLibraryItemV1.js';
import { readSkillZipFilesV1, skillFileFromBytesV1 } from '../../prompts/library/skills/skillZipV1.js';
import { readTarGzipEntriesV1 } from '../../archives/tarEntriesV1.js';
import { computeGitBlobShaV1, type RegistrySkillFileBytesV1 } from '../registryGitTreeV1.js';
import { RegistryFetchErrorV1 } from '../registryListV1.js';
import { WellKnownSkillRefV1Schema, type RegistryProvenanceV1, type RegistrySkillItemV1, type WellKnownSkillRefV1 } from '../registryItemsV1.js';
import { isCatalogWebUrlV1 } from '../../marketplace/marketplaceSourceRegistryV1.js';
import { deriveRegistrySourceIdV1 } from '../registrySourcesV1.js';
import type { RegistryFetchContextV1, RegistryLatestRefV1 } from './registryFormatAdapterV1.js';

const discoverySchema = 'https://schemas.agentskills.io/discovery/0.2.0/schema.json';
const digestSchema = WellKnownSkillRefV1Schema.shape.digest;
const nameSchema = WellKnownSkillRefV1Schema.shape.name;
const entrySchema = z.union([
  z.object({ name: nameSchema, description: z.optional(z.string()), files: z.array(z.string()).check(z.minLength(1)) }),
  z.object({ name: nameSchema, description: z.optional(z.string()), type: z.enum(['skill-md', 'archive']),
    url: z.string().check(z.minLength(1)), digest: z.optional(digestSchema) }),
]);
type IndexEntry = z.infer<typeof entrySchema>;
type Index = Readonly<{ url: string; entries: readonly IndexEntry[]; names: ReadonlySet<string>; fetchedAt: number }>;
type Materialized = Readonly<{ item: RegistrySkillItemV1; files: readonly RegistrySkillFileBytesV1[] }>;
const fail = (): never => { throw new RegistryFetchErrorV1({ state: 'invalid_source' }); };

/** The site the person named, or what its index points at, which may not leave HTTPS. Never a credential destination. */
function siteUrl(raw: string, base?: string): string {
  const url = new URL(raw, base);
  if (!isCatalogWebUrlV1(url) || url.protocol === 'http:' && base?.startsWith('https:')) return fail();
  url.hash = '';
  return url.href;
}
function safePath(path: string): boolean {
  return !path.includes('\\') && !path.includes('\0') && !/^[a-z]:/i.test(path)
    && path.split('/').every(part => part !== '' && part !== '.' && part !== '..');
}

/** Known Git/catalog links keep their existing owner; other sites can publish a scoped index. */
export function couldReadWellKnownSkillsV1(raw: string): boolean {
  const url = new URL(raw);
  if (/\/.well-known\/(?:agent-skills|skills)\/index\.json$/.test(url.pathname)) return true;
  if (['github.com', 'gitlab.com', 'huggingface.co'].includes(url.hostname)
    || url.pathname.endsWith('.git') || url.pathname.endsWith('/marketplace.json')) return false;
  if (url.hostname === 'skills.sh' || url.hostname === 'www.skills.sh') return /^\/p\/[^/]+\/?$/.test(url.pathname);
  return true;
}

async function readIndex(ctx: RegistryFetchContextV1, raw: string): Promise<Index | null> {
  const url = new URL(siteUrl(raw));
  const explicit = /\/.well-known\/(?:agent-skills|skills)\/index\.json$/.test(url.pathname);
  // Like upstream discovery, a scoped site/pack never widens to the root catalog.
  const base = `${url.origin}${url.pathname.replace(/\/$/, '')}`;
  const candidates = explicit ? [url.href] : ['agent-skills', 'skills'].map(path => `${base}/.well-known/${path}/index.json`);
  for (const address of candidates) {
    ctx.signal?.throwIfAborted();
    const response = await ctx.http.getJson(address);
    if (!response.ok) {
      if (response.status.state === 'rate_limited' || response.status.state === 'auth_failed') throw new RegistryFetchErrorV1(response.status);
      continue;
    }
    const parsed = z.object({ $schema: z.optional(z.string()), skills: z.array(z.unknown()) }).safeParse(response.value);
    if (!parsed.success || parsed.data.$schema !== undefined && parsed.data.$schema !== discoverySchema) continue;
    const entries = parsed.data.skills.flatMap(rawEntry => {
      const entry = entrySchema.safeParse(rawEntry);
      return entry.success ? [entry.data] : [];
    });
    const names = new Set<string>();
    // Duplicate identities are ambiguous, including when only one entry is readable.
    for (const rawEntry of parsed.data.skills) {
      const identity = z.object({ name: nameSchema }).safeParse(rawEntry);
      if (!identity.success) continue;
      if (names.has(identity.data.name)) return fail();
      names.add(identity.data.name);
    }
    return { url: address, entries, names, fetchedAt: response.fetchedAt };
  }
  return null;
}

async function bytes(ctx: RegistryFetchContextV1, url: string): Promise<Uint8Array> {
  ctx.signal?.throwIfAborted();
  const response = await ctx.http.getBytes(siteUrl(url));
  if (!response.ok) throw new RegistryFetchErrorV1(response.status);
  return response.value;
}

async function archiveFiles(content: Uint8Array): Promise<readonly RegistrySkillFileBytesV1[]> {
  if (content[0] === 0x50 && content[1] === 0x4b) {
    return (await readSkillZipFilesV1(content)).map(file => ({ path: file.path,
      unixMode: file.unixMode != null && (file.unixMode & 0o111) !== 0 ? 0o755 : 0o644, bytes: decodeBase64(file.contentBase64) }));
  }
  // Index links run on the daemon through the existing non-browser fetch plan; the archive leaf uses the standard Web
  // compression API, so Protocol keeps no Node-only import.
  const entries = await readTarGzipEntriesV1(content).catch((error: unknown) => {
    if ((error as { code?: unknown } | null)?.code === 'tar_invalid') return fail();
    throw error;
  });
  return entries.map(entry => ({ path: entry.path, bytes: entry.bytes,
    unixMode: entry.unixMode !== undefined && (entry.unixMode & 0o111) !== 0 ? 0o755 as const : 0o644 as const }));
}

async function materialize(ctx: RegistryFetchContextV1, index: Index, entry: IndexEntry, pin?: WellKnownSkillRefV1): Promise<Materialized> {
  let files: readonly RegistrySkillFileBytesV1[];
  let publishedDigest: string | undefined;
  if ('files' in entry) {
    if (entry.files.some(path => !safePath(path)) || new Set(entry.files).size !== entry.files.length) return fail();
    files = await Promise.all(entry.files.map(async path => ({ path, unixMode: 0o644 as const,
      bytes: await bytes(ctx, new URL(`${encodeURIComponent(entry.name)}/${path.split('/').map(encodeURIComponent).join('/')}`, index.url).href) })));
  } else {
    const content = await bytes(ctx, siteUrl(entry.url, index.url));
    if (entry.digest !== undefined) {
      const actual = `sha256:${bytesToHex(sha256(content))}`;
      if (actual !== entry.digest) return fail();
      publishedDigest = actual;
    }
    files = entry.type === 'skill-md' ? [{ path: 'SKILL.md', unixMode: 0o644, bytes: content }] : await archiveFiles(content);
  }
  if (files.some(file => !safePath(file.path))) return fail();
  const body = { v: 1 as const, entries: files.map(file => skillFileFromBytesV1(file.path, file.bytes, file.unixMode)), createdAtMs: 0, updatedAtMs: 0 };
  if (!validatePromptBundleBodyV1AgainstSchemaId({ bundleSchemaId: 'skills.skill_md_v1', body }).ok) return fail();
  const skillMarkdown = new TextDecoder('utf-8', { fatal: true }).decode(files.find(file => file.path === 'SKILL.md')?.bytes ?? new Uint8Array());
  const frontmatter = readSkillFrontmatterV1(skillMarkdown);
  if (!frontmatter.name) return fail();
  const ref: WellKnownSkillRefV1 = { kind: 'wellKnown', indexUrl: index.url, name: entry.name,
    digest: computePromptBundleDigestV1(body), ...(publishedDigest ? { publishedDigest } : {}) };
  if (pin && (pin.indexUrl !== ref.indexUrl || pin.name !== ref.name || pin.digest !== ref.digest
    || pin.publishedDigest !== ref.publishedDigest)) return fail();
  return { files, item: { summary: { kind: 'skill', sourceId: deriveRegistrySourceIdV1(index.url), itemId: entry.name,
    title: frontmatter.name, description: frontmatter.description ?? entry.description, version: ref.digest,
    links: { website: index.url } }, fetchedAt: index.fetchedAt,
    payload: { kind: 'skill', skill: { ref, skillMarkdown, files: files.map(file => ({ path: file.path,
      size: file.bytes.length, unixMode: file.unixMode, blobSha: computeGitBlobShaV1(file.bytes) })) } } } };
}

/** One format reader for Link preview, re-verification, and Updates. No persistent cache. */
export async function readWellKnownSkillsV1(ctx: RegistryFetchContextV1, url: string, pin?: WellKnownSkillRefV1): Promise<readonly Materialized[] | null> {
  const index = await readIndex(ctx, pin?.indexUrl ?? url);
  if (!index) return pin ? fail() : null;
  if (pin) {
    const entry = index.entries.find(entry => entry.name === pin.name);
    return entry ? [await materialize(ctx, index, entry, pin)] : fail();
  }
  const items = await Promise.all(index.entries.map(async entry => {
    try { return await materialize(ctx, index, entry); }
    catch { ctx.signal?.throwIfAborted(); return null; }
  }));
  return items.filter(item => item !== null);
}

/** Missing entries are removed; an entry that could not be read keeps its reason. */
export async function readWellKnownSkillUpdatesV1(ctx: RegistryFetchContextV1, items: readonly RegistryProvenanceV1[]): Promise<ReadonlyMap<string, RegistryLatestRefV1>> {
  const result = new Map<string, RegistryLatestRefV1>();
  const indexes = new Map<string, Promise<Index | null>>();
  for (const item of items) {
    if (item.ref.kind !== 'wellKnown') continue;
    const address = item.ref.indexUrl;
    let read = indexes.get(address);
    if (!read) { read = readIndex(ctx, address); indexes.set(address, read); }
    const index = await read;
    if (!index) continue;
    const entry = index.entries.find(entry => entry.name === item.itemId);
    if (!entry) { if (!index.names.has(item.itemId)) result.set(item.itemId, 'removed'); continue; }
    try { result.set(item.itemId, (await materialize(ctx, index, entry)).item.payload.skill.ref); }
    catch (error) {
      ctx.signal?.throwIfAborted();
      if (error instanceof RegistryFetchErrorV1) result.set(item.itemId, error);
    }
  }
  return result;
}
