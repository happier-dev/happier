import { readSkillLibraryCatalog, type SkillLibraryCatalogPortV1 } from '@happier-dev/protocol/prompts/library/skills/readSkillLibraryCatalog';
import type { AccountArtifactHeader } from '@/api/artifacts/accountArtifactStore';

export type SkillLibraryNameItem = Readonly<{ id: string; name: string }>;

/** Artifact inventory owns paging and decryption; skill names come from their canonical frontmatter reader. */
export async function readSkillLibraryItems(store: Omit<SkillLibraryCatalogPortV1, 'list'> & Readonly<{
  list(options: Readonly<{ kind: string; includeBody: boolean; limit?: number; cursor?: string }>): Promise<Readonly<{
    items: readonly AccountArtifactHeader[]; coverage: 'complete' | 'partial'; nextCursor?: string;
  }>>;
}>): Promise<readonly SkillLibraryNameItem[]> {
  return readSkillLibraryCatalog({ ...store, list: options => store.list({ ...options, kind: 'prompt_bundle.v2' }) });
}
