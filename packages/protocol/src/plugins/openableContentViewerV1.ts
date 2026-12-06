import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { isPortableRelativePath } from '../filesystem/portablePathSegment.js';
import { WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { asProtocolZod } from "./actions/internalProtocolZodAdapter.js";

import {
  PluginContributionIdentityV1Schema,
  PluginContributionLocalIdSchema,
  type PluginContributionIdentityV1,
} from './contributionIdentity.js';

const MIME_TYPE_PATTERN = /^[a-z0-9!#$&^_.+-]+\/(?:[a-z0-9!#$&^_.+-]+|\*)$/u;
const EXTENSION_PATTERN = /^\.[a-z0-9][a-z0-9._+-]*$/u;

const OpenableContentRelativePathPatternV1Schema = lazyZodSchema(() => z.string().check(z.refine(
  (pattern) => isPortableRelativePath(pattern.split('/').map((segment) => segment === '*' ? 'segment' : segment).join('/')),
  'Openable content path selectors must be portable workspace-relative paths with optional whole-segment wildcards.',
)));

export function normalizeOpenableContentMimeTypeV1(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!MIME_TYPE_PATTERN.test(normalized)) {
    throw new Error('Openable content MIME selectors must be exact MIME types or type wildcards.');
  }
  return normalized;
}

export function normalizeOpenableContentExactMimeTypeV1(value: string): string {
  const normalized = normalizeOpenableContentMimeTypeV1(value);
  if (normalized.endsWith('/*')) {
    throw new Error('Openable content MIME metadata must be an exact MIME type.');
  }
  return normalized;
}

export function normalizeOpenableContentExtensionV1(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (!EXTENSION_PATTERN.test(normalized)) {
    throw new Error('Openable content extension selectors must begin with a dot and contain no path separators.');
  }
  return normalized;
}

function uniqueNormalizedEntries(
  values: readonly string[],
  normalize: (value: string) => string,
  label: string,
): readonly string[] {
  const entries = values.map(normalize);
  if (new Set(entries).size !== entries.length) {
    throw new Error(`Openable content ${label} selectors must not contain duplicates after normalization.`);
  }
  return Object.freeze(entries);
}

export const OpenableContentClassV1Schema = lazyZodSchema(() => z.enum(['text', 'image', 'binary']));
export type OpenableContentClassV1 = z.infer<typeof OpenableContentClassV1Schema>;

const openableContentViewerSelectorShape = () => ({
  contentClasses: z.array(OpenableContentClassV1Schema).check(z.minLength(1), z.maxLength(8)),
  mimeTypes: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(256))).check(z.maxLength(64))),
  extensions: z.optional(z.array(z.string().check(z.minLength(1), z.maxLength(256))).check(z.maxLength(64))),
  defaultForExtensions: z.optional(z.literal(true)),
  relativePathPattern: z.optional(OpenableContentRelativePathPatternV1Schema),
});

export const OpenableContentViewerSelectorV1Schema = lazyZodSchema(() => z.pipe(z.strictObject(openableContentViewerSelectorShape()), z.transform((value, context) => {
  const contentClasses = [...new Set(value.contentClasses)];
  if (contentClasses.length !== value.contentClasses.length) {
    context.issues.push({
      code: 'custom',
      path: ['contentClasses'],
      message: 'Openable content classes must not contain duplicates.', input: context.value });
  }
  if (value.defaultForExtensions && !value.extensions?.length) {
    context.issues.push({ code: 'custom', path: ['defaultForExtensions'],
      message: 'A default viewer must declare the extensions it opens.', input: context.value });
    return z.NEVER;
  }
  try {
    return {
      contentClasses,
      ...(value.mimeTypes === undefined ? {} : {
        mimeTypes: uniqueNormalizedEntries(value.mimeTypes, normalizeOpenableContentMimeTypeV1, 'MIME'),
      }),
      ...(value.extensions === undefined ? {} : {
        extensions: uniqueNormalizedEntries(value.extensions, normalizeOpenableContentExtensionV1, 'extension'),
      }),
      ...(value.defaultForExtensions ? { defaultForExtensions: true as const } : {}),
      ...(value.relativePathPattern === undefined ? {} : { relativePathPattern: value.relativePathPattern }),
    };
  } catch (error) {
    context.issues.push({
      code: 'custom',
      message: error instanceof Error ? error.message : 'Invalid openable content selector.', input: context.value });
    return z.NEVER;
  }
})));
export type OpenableContentViewerSelectorV1 = z.output<typeof OpenableContentViewerSelectorV1Schema>;

const WorkspaceFileViewerContributionV1Schema = lazyZodSchema(() => z.pipe(z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  /** Same-plugin direct V2 UI view which owns the viewer presentation. */
  destination: asProtocolZod(PluginContributionLocalIdSchema),
  ...openableContentViewerSelectorShape(),
}), z.transform((value, context) => {
  const { id, destination, ...selector } = value;
  const normalized = OpenableContentViewerSelectorV1Schema.safeParse(selector);
  if (!normalized.success) {
    normalized.error.issues.forEach((issue) => void context.issues.push({
      ...issue,
      path: issue.path === undefined ? [] : [...issue.path], input: ('input' in issue ? issue.input ?? context.value : context.value) } as z.core.$ZodRawIssue));
    return z.NEVER;
  }
  return { id, destination, ...normalized.data };
})));

const ArtifactReadOnlyViewerDeclarationV1Schema = lazyZodSchema(() => z.strictObject({
  id: asProtocolZod(PluginContributionLocalIdSchema),
  artifactKinds: z.array(z.string().check(z.minLength(1))).check(z.minLength(1), z.refine(
    kinds => kinds.every(kind => kind === kind.trim()) && new Set(kinds).size === kinds.length,
    'Artifact viewer kinds must be exact and distinct.',
  )),
  /** Source module relative to the declaring bundled package. */
  browserEntry: z.string().check(z.refine(
    value => isPortableRelativePath(value.startsWith('./') ? value.slice(2) : value),
    'Browser viewers must name a portable package-relative entry.',
  )),
}));

export const PluginOpenableContentViewerContributionV1Schema = lazyZodSchema(() => z.union([
  WorkspaceFileViewerContributionV1Schema,
  ArtifactReadOnlyViewerDeclarationV1Schema,
]));
export type PluginOpenableContentViewerContributionV1 = z.output<
  typeof PluginOpenableContentViewerContributionV1Schema
>;
export type ArtifactReadOnlyViewerDeclarationV1 = z.output<typeof ArtifactReadOnlyViewerDeclarationV1Schema>;

/** Workspace-relative browser entries for Artifacts owned by core. */
export const CORE_ARTIFACT_READ_ONLY_VIEWER_DECLARATIONS_V1 = [{
  id: 'workflow',
  artifactKinds: [WORKFLOW_DEFINITION_ARTIFACT_KIND_V1],
  browserEntry: './apps/ui/sources/components/workflows/flow/WorkflowReadOnlyViewer.ts',
}] satisfies readonly ArtifactReadOnlyViewerDeclarationV1[];

/** Index the admitted core and bundled declarations, with one viewer per exact kind. */
export function collectArtifactReadOnlyViewerDeclarationsV1<TRow extends Readonly<{
  owner: string; viewer: PluginOpenableContentViewerContributionV1;
}>>(rows: readonly TRow[]): ReadonlyMap<string, TRow & { viewer: ArtifactReadOnlyViewerDeclarationV1 }> {
  const viewers = new Map<string, TRow & { viewer: ArtifactReadOnlyViewerDeclarationV1 }>();
  for (const row of rows) {
    const viewer = row.viewer;
    if (!('artifactKinds' in viewer)) continue;
    for (const kind of viewer.artifactKinds) {
      const previous = viewers.get(kind);
      if (previous) throw new Error(`Artifact viewer conflict for ${kind}: ${previous.owner}/${previous.viewer.id} and ${row.owner}/${viewer.id}.`);
      viewers.set(kind, { ...row, viewer });
    }
  }
  return viewers;
}

/**
 * Parses a selector through the same canonicalizer used for manifest
 * contributions. Consumers must store or compare this output, never raw MIME
 * or extension spellings.
 */
export function normalizeOpenableContentViewerSelectorV1(
  input: unknown,
): OpenableContentViewerSelectorV1 {
  return OpenableContentViewerSelectorV1Schema.parse(input);
}

const OpenableContentPreferenceSelectorInputV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('mime'), value: z.string().check(z.minLength(1), z.maxLength(256)) }),
  z.strictObject({ kind: z.literal('extension'), value: z.string().check(z.minLength(1), z.maxLength(256)) }),
  z.strictObject({ kind: z.literal('class'), value: OpenableContentClassV1Schema }),
]));

/**
 * The compact persisted selector vocabulary. It is deliberately separate from
 * a viewer declaration's arrays: Account preference data chooses one matching
 * key, while declarations may advertise many keys.
 */
export const OpenableContentPreferenceSelectorV1Schema = lazyZodSchema(() => z.pipe(z.unknown(), z.transform((value, context) => {
  const parsed = OpenableContentPreferenceSelectorInputV1Schema.safeParse(value);
  if (!parsed.success) {
    parsed.error.issues.forEach((issue) => void context.issues.push({
      ...issue,
      path: issue.path === undefined ? [] : [...issue.path], input: ('input' in issue ? issue.input ?? context.value : context.value) } as z.core.$ZodRawIssue));
    return z.NEVER;
  }
  try {
    switch (parsed.data.kind) {
      case 'mime':
        return { kind: 'mime' as const, value: normalizeOpenableContentMimeTypeV1(parsed.data.value) };
      case 'extension':
        return { kind: 'extension' as const, value: normalizeOpenableContentExtensionV1(parsed.data.value) };
      case 'class':
        return parsed.data;
    }
  } catch (error) {
    context.issues.push({
      code: 'custom',
      message: error instanceof Error ? error.message : 'Invalid openable content preference selector.', input: context.value });
    return z.NEVER;
  }
})));
export type OpenableContentPreferenceSelectorV1 = z.output<
  typeof OpenableContentPreferenceSelectorV1Schema
>;

/** Parses and returns the canonical persisted selector shape. */
export function normalizeOpenableContentPreferenceSelectorV1(
  input: unknown,
): OpenableContentPreferenceSelectorV1 {
  return OpenableContentPreferenceSelectorV1Schema.parse(input);
}

/**
 * A stable compact serialization for map keys and duplicate checks. It is
 * derived only from an already-normalized selector and never encodes a file,
 * handle, path, viewer runtime state, or viewer identity.
 */
export function serializeOpenableContentPreferenceSelectorV1(input: unknown): string {
  const selector = normalizeOpenableContentPreferenceSelectorV1(input);
  return `${selector.kind}:${selector.value}`;
}

/** Parses the compact persisted key through the same normalizer. */
export function parseOpenableContentPreferenceSelectorV1(
  serialized: string,
): OpenableContentPreferenceSelectorV1 {
  if (typeof serialized !== 'string') throw new Error('Openable content preference selectors must be strings.');
  const delimiter = serialized.indexOf(':');
  if (delimiter <= 0 || delimiter === serialized.length - 1) {
    throw new Error('Openable content preference selector serialization is malformed.');
  }
  return normalizeOpenableContentPreferenceSelectorV1({
    kind: serialized.slice(0, delimiter),
    value: serialized.slice(delimiter + 1),
  });
}

/**
 * Normalizes a collection and rejects aliases that would otherwise produce two
 * persisted keys for the same semantic selector.
 */
export function normalizeOpenableContentPreferenceSelectorsV1(
  input: readonly unknown[],
): readonly OpenableContentPreferenceSelectorV1[] {
  if (!Array.isArray(input)) throw new Error('Openable content preference selectors must be an array.');
  const selectors = input.map(normalizeOpenableContentPreferenceSelectorV1);
  const keys = selectors.map(serializeOpenableContentPreferenceSelectorV1);
  if (new Set(keys).size !== keys.length) {
    throw new Error('Openable content preference selectors must not duplicate after normalization.');
  }
  return Object.freeze(selectors);
}

export type OpenableContentMetadataV1 = Readonly<{
  contentClass: OpenableContentClassV1;
  mimeType?: string;
  extension?: string;
  /** Host-selected workspace-relative path. Never part of opaque stat/read metadata. */
  relativePath?: string;
}>;

export type OpenableContentViewerMatchV1 = Readonly<{
  specificity: 0 | 1 | 2 | 3 | 4;
  selector: 'contentClass' | 'extension' | 'mimeWildcard' | 'mimeExact' | 'relativePath';
}>;

function normalizeMetadataMime(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    const normalized = normalizeOpenableContentMimeTypeV1(value);
    return normalized.endsWith('/*') ? null : normalized;
  } catch {
    return null;
  }
}

function normalizeMetadataExtension(value: string | undefined): string | null {
  if (value === undefined) return null;
  try {
    return normalizeOpenableContentExtensionV1(value);
  } catch {
    return null;
  }
}

/**
 * Match a canonical viewer declaration to host-provided metadata. Path
 * selectors require the whole path and take precedence over MIME, extension
 * and class. A path-scoped viewer cannot match through a broader selector.
 */
export function matchOpenableContentViewerV1(
  viewer: PluginOpenableContentViewerContributionV1,
  metadata: OpenableContentMetadataV1,
): OpenableContentViewerMatchV1 | null {
  if (!('destination' in viewer)) return null;
  if (!viewer.contentClasses.includes(metadata.contentClass)) return null;
  if (viewer.relativePathPattern !== undefined) {
    const path = metadata.relativePath;
    if (path === undefined || !isPortableRelativePath(path)) return null;
    const patternSegments = viewer.relativePathPattern.split('/');
    const pathSegments = path.split('/');
    return patternSegments.length === pathSegments.length
      && patternSegments.every((segment, index) => segment === '*' || segment === pathSegments[index])
      ? { specificity: 4, selector: 'relativePath' }
      : null;
  }
  const mimeType = normalizeMetadataMime(metadata.mimeType);
  if (mimeType !== null && viewer.mimeTypes?.includes(mimeType)) {
    return { specificity: 3, selector: 'mimeExact' };
  }
  if (mimeType !== null && viewer.mimeTypes?.includes(`${mimeType.split('/', 1)[0]}/*`)) {
    return { specificity: 2, selector: 'mimeWildcard' };
  }
  const extension = normalizeMetadataExtension(metadata.extension);
  if (extension !== null && viewer.extensions?.includes(extension)) {
    return { specificity: 1, selector: 'extension' };
  }
  if (viewer.mimeTypes !== undefined || viewer.extensions !== undefined) return null;
  return { specificity: 0, selector: 'contentClass' };
}

export type QualifiedOpenableContentViewerMatchV1 = Readonly<{
  identity: PluginContributionIdentityV1;
  match: OpenableContentViewerMatchV1;
}>;

/** Stable ordering for selector resolution: specificity, then qualified id. */
export function compareOpenableContentViewerMatchesV1(
  left: QualifiedOpenableContentViewerMatchV1,
  right: QualifiedOpenableContentViewerMatchV1,
): number {
  if (left.match.specificity !== right.match.specificity) {
    return right.match.specificity - left.match.specificity;
  }
  const plugin = left.identity.pluginId.localeCompare(right.identity.pluginId);
  if (plugin !== 0) return plugin;
  return left.identity.localId.localeCompare(right.identity.localId);
}

export const OpenableContentViewerIdentityV1Schema = PluginContributionIdentityV1Schema;
export type OpenableContentViewerIdentityV1 = PluginContributionIdentityV1;

export function parseOpenableContentViewerIdentityV1(input: unknown): PluginContributionIdentityV1 {
  return OpenableContentViewerIdentityV1Schema.parse(input);
}
