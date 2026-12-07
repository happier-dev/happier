import { z } from '../zodRuntimePolicy.js';

import { createStoredReadSchema } from '../json/storedReadSchema.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import type { PromptFoldersV1 } from '../prompts/library/promptFoldersV1.js';

/** Generic library metadata. Personal placement is stored in the existing private folders row. */
export const ArtifactOrganizationHeaderV1Schema = lazyZodSchema(() => z.strictObject({
  folderId: z.optional(z.nullable(z.string().check(z.minLength(1)))),
  tags: z.optional(z.array(z.string().check(z.minLength(1)))),
}));
export type ArtifactOrganizationHeaderV1 = z.infer<typeof ArtifactOrganizationHeaderV1Schema>;
export const StoredArtifactOrganizationHeaderV1Schema = createStoredReadSchema(ArtifactOrganizationHeaderV1Schema);

const deletedLegacyFolderIdSetCache = new WeakMap<readonly string[], Readonly<{ length: number; set: ReadonlySet<string> }>>();

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1;
}

function isValidTagsArray(value: unknown): value is readonly string[] {
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i += 1) {
    if (!isNonEmptyString(value[i])) return false;
  }
  return true;
}

function parsePersonalOrganizationHeaderFast(raw: unknown): ArtifactOrganizationHeaderV1 {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return ArtifactOrganizationHeaderV1Schema.parse(raw);
  }
  const record = raw as Record<string, unknown>;
  const keys = Object.keys(record);
  const result: { folderId?: string | null; tags?: string[] } = {};
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i]!;
    if (key === 'folderId') {
      const value = record.folderId;
      if (value !== null && !isNonEmptyString(value)) {
        return ArtifactOrganizationHeaderV1Schema.parse(raw);
      }
      result.folderId = value;
    } else if (key === 'tags') {
      const value = record.tags;
      if (!isValidTagsArray(value)) {
        return ArtifactOrganizationHeaderV1Schema.parse(raw);
      }
      result.tags = [...value];
    } else {
      return ArtifactOrganizationHeaderV1Schema.parse(raw);
    }
  }
  return result;
}

function parseLegacyOrganizationHeaderFast(
  header: Readonly<Record<string, unknown>>,
  hasPersonalFolderId: boolean,
  hasPersonalTags: boolean,
): ArtifactOrganizationHeaderV1 {
  const checkFolderId = !hasPersonalFolderId && Object.hasOwn(header, 'folderId');
  const checkTags = !hasPersonalTags && Object.hasOwn(header, 'tags');
  if (!checkFolderId && !checkTags) return {};
  const result: { folderId?: string | null; tags?: string[] } = {};
  if (checkFolderId) {
    const value = header.folderId;
    if (value !== null && !isNonEmptyString(value)) {
      return StoredArtifactOrganizationHeaderV1Schema.parse({
        folderId: header.folderId,
        ...(checkTags ? { tags: header.tags } : {}),
      });
    }
    result.folderId = value;
  }
  if (checkTags) {
    const value = header.tags;
    if (!isValidTagsArray(value)) {
      return StoredArtifactOrganizationHeaderV1Schema.parse({
        ...(checkFolderId ? { folderId: header.folderId } : {}),
        tags: header.tags,
      });
    }
    result.tags = [...value];
  }
  return result;
}

function isDeletedLegacyFolderId(deletedLegacyFolderIds: readonly string[] | undefined, folderId: string): boolean {
  if (!deletedLegacyFolderIds || deletedLegacyFolderIds.length === 0) return false;
  let cached = deletedLegacyFolderIdSetCache.get(deletedLegacyFolderIds);
  if (!cached || cached.length !== deletedLegacyFolderIds.length) {
    cached = { length: deletedLegacyFolderIds.length, set: new Set(deletedLegacyFolderIds) };
    deletedLegacyFolderIdSetCache.set(deletedLegacyFolderIds, cached);
  }
  return cached.set.has(folderId);
}

export function normalizeArtifactTagsV1(value: readonly string[] | null | undefined): string[] {
  if (!value || value.length === 0) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of value) {
    const normalized = String(raw ?? '').trim().replace(/\s+/g, ' ');
    if (!normalized) continue;
    const key = normalized.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(normalized);
  }
  return tags;
}

/** A received Artifact never imports its owner's private folder or tags. */
export function resolveArtifactOrganizationHeaderV1(input: Readonly<{
  artifactId: string;
  organization?: Pick<PromptFoldersV1, 'artifactHeadersById' | 'deletedLegacyFolderIds'>;
  header: Readonly<Record<string, unknown>>;
  owned: boolean;
}>): ArtifactOrganizationHeaderV1 {
  const artifactHeadersById = input.organization?.artifactHeadersById;
  const personal = artifactHeadersById && Object.hasOwn(artifactHeadersById, input.artifactId)
    ? parsePersonalOrganizationHeaderFast(artifactHeadersById[input.artifactId]) : {};
  const legacy = input.owned
    ? parseLegacyOrganizationHeaderFast(input.header, Object.hasOwn(personal, 'folderId'), Object.hasOwn(personal, 'tags'))
    : {};
  return { ...legacy,
    ...(legacy.folderId && isDeletedLegacyFolderId(input.organization?.deletedLegacyFolderIds, legacy.folderId) ? { folderId: null } : {}),
    ...personal };
}
