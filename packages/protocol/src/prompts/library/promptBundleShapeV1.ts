import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { decodeBase64, encodeBase64, readPaddedBase64DecodedLength } from '../../crypto/base64.js';
import { ArtifactRevisionV1Schema } from '../../artifacts/artifactRevisionV1.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { createPortablePathCollisionRegistry, isWindowsReservedPathSegment } from '../../filesystem/portablePathSegment.js';
import { PromptLibrarySaveOrganizationFieldsV1, isPromptLibrarySaveFolderAssignmentV1 } from './promptFolderActionSchemasV1.js';
import { readStoredSkillFrontmatterV1, skillNameCharactersV1, splitSkillMarkdownV1, writeSkillFrontmatterV1 } from './skills/skillLibraryItemV1.js';
import { computePromptBundleDigestV1 } from './promptLibraryDigests.js';

import { PromptBundleArtifactHeaderV1Schema, PromptBundleSchemaIdV1Schema, type PromptBundleSchemaIdV1 } from './promptBundleHeaderV1.js';
export { PromptBundleArtifactHeaderV1Schema, PromptBundleSchemaIdV1Schema, type PromptBundleSchemaIdV1 };

export const PromptBundleEntryV1Schema = lazyZodSchema(() => z.looseObject({
    path: z.string().check(z.minLength(1)),
    contentBase64: z.string(),
    contentKind: z.enum(['utf8', 'binary']),
    unixMode: z.optional(z.nullable(z.number().check(z.int(), z.minimum(0), z.maximum(0o7777)))),
  }));

export type PromptBundleEntryV1 = z.infer<typeof PromptBundleEntryV1Schema>;

// Mutation operands are closed even though stored bundle readers retain extensions.
export const PromptBundleActionEntryV1Schema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(PromptBundleEntryV1Schema));
const PromptBundleActionEntriesProjectionV1Schema = lazyZodSchema(() => z.array(createStoredReadSchema(PromptBundleActionEntryV1Schema)));

/** Retained annotations are read data, not operands of a current closed mutation. */
export function projectPromptBundleActionEntriesV1(entries: readonly PromptBundleEntryV1[]): PromptBundleCreateActionInputV1['entries'] {
  return PromptBundleActionEntriesProjectionV1Schema.parse(entries);
}
export const PromptBundleCreateActionInputV1Schema = lazyZodSchema(() => z.strictObject({
title: z.string().check(z.minLength(1)), bundleSchemaId: z.literal('skills.skill_md_v1'),
  entries: z.array(PromptBundleActionEntryV1Schema), ...PromptLibrarySaveOrganizationFieldsV1,
}).check(z.refine(isPromptLibrarySaveFolderAssignmentV1, { message: 'Folder assignment must match the reviewed folder creation' })));
export type PromptBundleCreateActionInputV1 = z.infer<typeof PromptBundleCreateActionInputV1Schema>;

const bundleUpdateFields = {
  artifactId: lazyZodSchema(() => z.string().check(z.minLength(1))), title: lazyZodSchema(() => z.string().check(z.minLength(1))),
  ...PromptLibrarySaveOrganizationFieldsV1,
} as const;
export const PromptBundleUpdateActionInputV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ ...bundleUpdateFields, skillMarkdown: z.string(), expectedRevision: z.optional(ArtifactRevisionV1Schema) }),
  z.strictObject({ ...bundleUpdateFields, entries: z.array(PromptBundleActionEntryV1Schema), expectedRevision: ArtifactRevisionV1Schema }),
]).check(z.refine(isPromptLibrarySaveFolderAssignmentV1, { message: 'Folder assignment must match the reviewed folder creation' })));
export type PromptBundleUpdateActionInputV1 = z.infer<typeof PromptBundleUpdateActionInputV1Schema>;

export const PromptBundleBodyV1Schema = lazyZodSchema(() => z.looseObject({
    v: z.literal(1),
    entries: z.array(PromptBundleEntryV1Schema),
    createdAtMs: z.number().check(z.int(), z.minimum(0)),
    updatedAtMs: z.number().check(z.int(), z.minimum(0)),
  }));

export type PromptBundleBodyV1 = z.infer<typeof PromptBundleBodyV1Schema>;

export type SkillBundleContentV1 = Readonly<{
  body: PromptBundleBodyV1; skillMd: string;
  frontmatter: ReturnType<typeof readStoredSkillFrontmatterV1> & Readonly<{ name: string }>;
  /** The command and folder an Agent gets: the written name, else one made from the document's title. */
  agentName: string;
  /** The files an Agent gets. They say `agentName`, whatever the stored SKILL.md says. */
  agentBody: PromptBundleBodyV1;
  /** Of `agentBody`: two Skills with the same text and different names are two copies. */
  digest: string;
}>;

const utf8Decoder = new TextDecoder();

/** Released 0.2 starts every new Skill with `name: skill`, whatever title the person gives it. */
const RELEASED_PREFILLED_SKILL_NAME = 'skill';

function skillAgentNameFromTitle(title: string, body: PromptBundleBodyV1): string {
  // Agents already have saved Skills under this cut, so it stays at the character.
  const name = skillNameCharactersV1(title).slice(0, 64).replace(/^-|-$/g, '');
  return name || `skill-${computePromptBundleDigestV1(body).slice(-8)}`;
}

function withSkillName(body: PromptBundleBodyV1, skillMd: string, name: string, description: string | undefined): PromptBundleBodyV1 {
  // A header that isn't valid YAML can't take a name, so the copy starts with a new one.
  const named = writeSkillFrontmatterV1(skillMd, { name })
    ?? writeSkillFrontmatterV1(splitSkillMarkdownV1(skillMd).body, { name, description })!;
  const contentBase64 = encodeBase64(new TextEncoder().encode(named), 'base64');
  return { ...body, entries: body.entries.map(entry => entry.path === 'SKILL.md' ? { ...entry, contentBase64 } : entry) };
}

/** Validate an already schema-parsed bundle body against its schema id. */
export function validatePromptBundleEntriesV1(
  bundleSchemaId: PromptBundleSchemaIdV1,
  body: PromptBundleBodyV1,
  portable: boolean,
): PromptBundleValidationResult {
  // Artifact document quotas and the containing HTTP/Action transport own byte admission.
  // Registry skills already exceed the former 1 MiB ceiling; file count has no separate resource boundary.
  const portablePaths = portable ? createPortablePathCollisionRegistry() : null;
  const seen = portable ? null : new Set<string>();
  let hasSkillMarkdown = false;
  for (const entry of body.entries) {
    const normalized = normalizePosixRelativePath(entry.path, portable);
    if (!normalized.ok) {
      return {
        ok: false,
        errorCode: 'invalid_path',
        message: normalized.message,
        path: entry.path,
      };
    }
    const path = normalized.normalized;
    const collision = portablePaths?.add(path, 'file');
    if (collision?.kind === 'file_directory_conflict') {
      return { ok: false, errorCode: 'invalid_path', message: 'entry path conflicts with a directory', path, conflictingPath: collision.existingPath };
    }
    if (collision?.kind === 'duplicate_or_case_alias' || seen?.has(path)) {
      return { ok: false, errorCode: 'duplicate_path', message: 'duplicate entry path', path,
        ...(collision ? { conflictingPath: collision.existingPath } : {}) };
    }
    seen?.add(path);
    if (path === 'SKILL.md') hasSkillMarkdown = true;
  }

  if (bundleSchemaId === 'skills.skill_md_v1') {
    if (!hasSkillMarkdown) {
      return {
        ok: false,
        errorCode: 'missing_required_entry',
        message: 'skills bundles require SKILL.md at bundle root',
        requiredPath: 'SKILL.md',
      };
    }
  } else if (bundleSchemaId !== 'bundle.generic_v1') {
    return { ok: false, errorCode: 'unsupported_schema', message: `unsupported schema: ${bundleSchemaId}` };
  }

  return { ok: true };
}

export function readSkillBundleMarkdownV1(entries: readonly PromptBundleEntryV1[]): string | null {
  const entry = entries.find(item => item.path === 'SKILL.md' && item.contentKind === 'utf8');
  return entry ? utf8Decoder.decode(decodeBase64(entry.contentBase64, 'base64')) : null;
}

/** Shared structured projection for an already-parsed skills bundle body. */
export function readAdmittedSkillBundleContentV1(
  body: PromptBundleBodyV1,
  readFrontmatter: (skillMd: string) => ReturnType<typeof readStoredSkillFrontmatterV1> = readStoredSkillFrontmatterV1,
  storedTitle?: string,
): SkillBundleContentV1 | null {
  if (!validatePromptBundleEntriesV1('skills.skill_md_v1', body, false).ok) return null;
  try {
    const skillMd = readSkillBundleMarkdownV1(body.entries);
    if (skillMd === null) return null;
    const frontmatter = readFrontmatter(skillMd);
    // Released 0.2 names a Skill by its document title and saves SKILL.md with any name or none.
    const written = storedTitle && storedTitle !== RELEASED_PREFILLED_SKILL_NAME && frontmatter.name === RELEASED_PREFILLED_SKILL_NAME ? undefined : frontmatter.name;
    const name = written ?? storedTitle;
    if (!name || !written && body.entries.some(entry => readPaddedBase64DecodedLength(entry.contentBase64) === null)) return null;
    const agentName = written ?? skillAgentNameFromTitle(name, body);
    const agentBody = written ? body : withSkillName(body, skillMd, agentName, frontmatter.description);
    return { body, skillMd, frontmatter: { ...frontmatter, name }, agentName, agentBody, digest: computePromptBundleDigestV1(agentBody) };
  } catch { return null; }
}

/** The same opened bundle projection supplies discovery, delivery and skill reads. */
export function readSkillBundleContentV1(artifact: Readonly<{ header: unknown; body?: unknown }>): SkillBundleContentV1 | null {
  const header = PromptBundleArtifactHeaderV1Schema.safeParse(artifact.header);
  if (!header.success || header.data.bundleSchemaId !== 'skills.skill_md_v1' || typeof artifact.body !== 'string') return null;
  let value: unknown;
  try { value = JSON.parse(artifact.body); } catch { return null; }
  const body = PromptBundleBodyV1Schema.safeParse(value);
  if (!body.success) return null;
  return readAdmittedSkillBundleContentV1(body.data, readStoredSkillFrontmatterV1, header.data.title);
}

/** Normalize an already-admitted retained body for current writes, preserving the raw read contract. */
export const PromptBundleBodyV1WriteSchema = createStoredReadSchema(PromptBundleBodyV1Schema);

export type PromptBundleValidationResult =
  | Readonly<{ ok: true }>
  | Readonly<{
      ok: false;
      errorCode: 'unsupported_schema' | 'missing_required_entry' | 'invalid_request' | 'invalid_path' | 'duplicate_path' | 'size_limit_exceeded';
      message: string;
      path?: string;
      /** The other entry `path` can't be written beside. */
      conflictingPath?: string;
      requiredPath?: string;
    }>;

function normalizePosixRelativePath(raw: string, portable: boolean): { ok: true; normalized: string } | { ok: false; message: string } {
  // Generic bundles retain their released whitespace normalization; Skills are portable filesystem inputs.
  const value = portable ? String(raw ?? '') : String(raw ?? '').trim();
  if (!value) return { ok: false, message: 'path is empty' };
  if (value.startsWith('/')) return { ok: false, message: 'path must be relative' };
  if (value.includes('\\')) return { ok: false, message: 'path must use posix separators' };
  if (value.includes('\u0000')) return { ok: false, message: 'path contains null byte' };

  const segments = value.split('/');
  if (segments.some((s) => s.length === 0)) return { ok: false, message: 'path contains empty segment' };
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return { ok: false, message: 'path contains dot segment' };
    if (portable && (/[<>:"|?*\u0000-\u001f]/.test(seg) || /[. ]$/.test(seg)
      || isWindowsReservedPathSegment(seg))) {
      return { ok: false, message: 'path contains a Windows-invalid name' };
    }
  }

  return { ok: true, normalized: segments.join('/') };
}

type PromptBundleValidationInput = Readonly<{
  bundleSchemaId: PromptBundleSchemaIdV1;
  body: PromptBundleBodyV1;
}>;

/** New imports and writes require portable skill paths. */
export function validatePromptBundleBodyV1AgainstSchemaId(input: PromptBundleValidationInput): PromptBundleValidationResult {
  return validatePromptBundleBody(input, input.bundleSchemaId === 'skills.skill_md_v1');
}

/** The cd2bb4d853 predecessor admitted safe relative POSIX names, including CON.txt. */
export function validateStoredPromptBundleBodyV1AgainstSchemaId(input: PromptBundleValidationInput): PromptBundleValidationResult {
  return validatePromptBundleBody(input, false);
}

function validatePromptBundleBody(input: PromptBundleValidationInput, portable: boolean): PromptBundleValidationResult {
  const bodyParsed = PromptBundleBodyV1Schema.safeParse(input.body);
  if (!bodyParsed.success) {
    return { ok: false, errorCode: 'invalid_request', message: 'invalid_body' };
  }
  return validatePromptBundleEntriesV1(input.bundleSchemaId, bodyParsed.data, portable);
}
