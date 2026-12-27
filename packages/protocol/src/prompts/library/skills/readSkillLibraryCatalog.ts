import { readSkillBundleContentV1, readReadOnlySkillContentV1 } from '../promptBundleSchemas.js';
import { FIRST_PARTY_SKILLS_V1, type ReadOnlySkillV1 } from './firstPartySkillsV1.js';
import { isPluginSkillIdV1 } from './skillLibraryItemV1.js';
import { readRevisionedSkillListSummaryV1 } from './skillListSummaryV1.js';
import type { ArtifactCoarseKindV1 } from '../../../artifacts/artifactKindV1.js';
import type { ArtifactRevisionProvenanceV1, ArtifactSavedByV1 } from '../../../artifacts/artifactBinaryV1.js';

/** Plugin source outages may omit list rows, but never authorize retirement or GC. */
export async function readAvailablePluginSkillItemsV1<T>(
  read: () => readonly T[] | Promise<readonly T[]>, signal?: AbortSignal,
): Promise<readonly T[]> {
  signal?.throwIfAborted();
  try {
    const items = await read();
    signal?.throwIfAborted();
    return items;
  } catch (error) {
    signal?.throwIfAborted();
    const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    if (code === 'skill_content_unavailable' || code === 'needs_machine') return [];
    throw error;
  }
}

export type SkillLibraryInventoryArtifactV1 = Readonly<{
  artifactId: string; header: Readonly<Record<string, unknown>>; body?: unknown;
  bodyVersion?: number; provenance?: ArtifactRevisionProvenanceV1;
}>;
export type SkillLibraryCatalogItemV1 = Readonly<{ id: string; name: string; creator?: ArtifactSavedByV1 }>;
export type SkillLibraryInventoryPortV1<T extends SkillLibraryInventoryArtifactV1 = SkillLibraryInventoryArtifactV1> = Readonly<{
  readPluginSkills?(signal?: AbortSignal, skillIds?: readonly string[]): Promise<readonly ReadOnlySkillV1[]>;
  list(options: Readonly<{ includeBody: boolean; limit?: number; cursor?: string; coarseKind?: ArtifactCoarseKindV1; signal?: AbortSignal }>): Promise<Readonly<{
    items: readonly T[]; coverage: 'complete' | 'partial'; nextCursor?: string;
  }>>;
}>;

type SkillInventoryReadOptions = Readonly<{ includeBody: boolean; signal?: AbortSignal }>;

async function* readSkillLibraryInventoryPages<T extends SkillLibraryInventoryArtifactV1>(
  store: SkillLibraryInventoryPortV1<T>, options: SkillInventoryReadOptions,
): AsyncGenerator<readonly T[]> {
  let cursor: string | undefined;
  do {
    options.signal?.throwIfAborted();
    // The Artifact API admits at most 500 rows per request; continue until exhausted.
    const page = await store.list({ ...options, limit: 500, coarseKind: 'skill', ...(cursor ? { cursor } : {}) });
    options.signal?.throwIfAborted();
    if (page.coverage !== 'complete') throw Object.assign(new Error('Skill library unavailable'), { code: 'catalog_unavailable' });
    // Preserve malformed skill rows for delivery and GC, whose content reads own their refusal.
    yield page.items.filter(artifact => artifact.header.bundleSchemaId === 'skills.skill_md_v1');
    cursor = page.nextCursor;
  } while (cursor);
}

/** Paging is transport-sized, never a limit on the user's skill library. */
export async function readCompleteSkillLibraryInventoryV1<T extends SkillLibraryInventoryArtifactV1>(
  store: SkillLibraryInventoryPortV1<T>, options: SkillInventoryReadOptions,
): Promise<readonly T[]> {
  const items: T[] = [];
  for await (const page of readSkillLibraryInventoryPages(store, options)) items.push(...page);
  return items;
}

/** Artifact inventory owns paging and decryption; the bundle owner supplies skill names. */
type SkillCatalogReadOptions = Readonly<{ signal?: AbortSignal }>;
export type SkillLibraryCatalogPortV1 = SkillLibraryInventoryPortV1 & Readonly<{
  read(id: string, options?: SkillCatalogReadOptions): Promise<SkillLibraryInventoryArtifactV1 | null>;
  readMany?(ids: readonly string[], options?: SkillCatalogReadOptions): Promise<readonly PromiseSettledResult<SkillLibraryInventoryArtifactV1 | null>[]>;
}>;

function skillName(artifact: SkillLibraryInventoryArtifactV1, name: string): SkillLibraryCatalogItemV1 {
  const creator = artifact.provenance?.skillCreator;
  return { id: artifact.artifactId, name, ...(creator ? { creator } : {}) };
}

function readOpenedSkillName(artifact: SkillLibraryInventoryArtifactV1 | null): SkillLibraryCatalogItemV1 | null {
  const content = artifact && readSkillBundleContentV1(artifact);
  return artifact && content ? skillName(artifact, content.frontmatter.name) : null;
}

async function readLegacySkillBodies(store: SkillLibraryCatalogPortV1, ids: readonly string[], signal?: AbortSignal) {
  if (!ids.length) return [];
  const results = store.readMany
    ? await store.readMany(ids, { signal })
    : await Promise.allSettled(ids.map(id => store.read(id, { signal })));
  signal?.throwIfAborted();
  if (results.length !== ids.length) throw Object.assign(new Error('Skill library unavailable'), { code: 'catalog_unavailable' });
  return results.map(result => {
    if (result.status === 'fulfilled') return result.value;
    // Unopenable content is omitted from name discovery; Session delivery reports it when selected.
    const error: unknown = result.reason;
    const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
    if (code === 'artifact_encryption_material_unavailable' || code === 'content_unavailable' || code === 'recipient_key_unavailable') return null;
    throw error;
  });
}

export async function readSkillLibraryCatalog(store: SkillLibraryCatalogPortV1, signal?: AbortSignal,
  skillIds?: readonly string[]): Promise<readonly SkillLibraryCatalogItemV1[]> {
  signal?.throwIfAborted();
  const readPlugins = () => store.readPluginSkills?.(signal, skillIds) ?? [];
  const pluginSkills = skillIds ? await readPlugins() : await readAvailablePluginSkillItemsV1(readPlugins, signal);
  signal?.throwIfAborted();
  const bundled = [...FIRST_PARTY_SKILLS_V1, ...pluginSkills].filter(skill => !skillIds || skillIds.includes(skill.skillId));
  const items: SkillLibraryCatalogItemV1[] = [];
  if (skillIds) {
    const nativeIds = [...new Set(skillIds)].filter(id => !isPluginSkillIdV1(id) && !bundled.some(skill => skill.skillId === id));
    const opened = await Promise.all(nativeIds.map(id => store.read(id, { signal })));
    signal?.throwIfAborted();
    for (const artifact of opened) {
      const item = readOpenedSkillName(artifact);
      if (item) items.push(item);
    }
  } else {
    for await (const page of readSkillLibraryInventoryPages(store, { includeBody: false, ...(signal ? { signal } : {}) })) {
      const candidates = page.map(artifact => {
        const summary = readRevisionedSkillListSummaryV1(artifact.header, artifact.bodyVersion);
        return { artifact, name: summary ? skillName(artifact, summary.name) : readOpenedSkillName(artifact) };
      });
      const legacyIds = candidates.flatMap(({ artifact, name }) => name ? [] : [artifact.artifactId]);
      const opened = await readLegacySkillBodies(store, legacyIds, signal);
      let legacyIndex = 0;
      for (const candidate of candidates) {
        const item = candidate.name ?? readOpenedSkillName(opened[legacyIndex++] ?? null);
        if (item) items.push(item);
      }
    }
  }
  return [...items, ...bundled.map(skill => ({ id: skill.skillId, name: readReadOnlySkillContentV1(skill.skillId, pluginSkills)!.frontmatter.name }))];
}
