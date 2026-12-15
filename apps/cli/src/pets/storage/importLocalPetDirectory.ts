import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
  type PetAssetMediaTypeV1,
  type PetPackageManifestV1,
  type PetPackageValidationIssueV1,
  type PetPackageValidationResultV1,
} from '@happier-dev/protocol';

import { validatePetPackage } from '../validation/validatePetPackage';
import { importPetPackage, type ImportPetPackageResult } from './importPetPackage';

const LEGACY_MAX_DESCRIPTOR_BYTES = 64 * 1024;
const LEGACY_MAX_SHEET_BYTES = 16 * 1024 * 1024;
const CANONICAL_WIDTH = 1536;
const CANONICAL_HEIGHT = 1872;
const LEGACY_S0_HEIGHT = 2288;

function issue(code: PetPackageValidationIssueV1['code'], message: string): PetPackageValidationIssueV1 {
  return { code, message };
}

function failedValidation(issues: readonly PetPackageValidationIssueV1[]): ImportPetPackageResult {
  const validation: PetPackageValidationResultV1 = {
    ok: false,
    issues: [...issues],
  };
  return {
    ok: false,
    errorCode: 'validation_failed',
    error: 'Pet package validation failed.',
    validation,
  };
}

async function readBoundedRegularFile(
  directory: string,
  basename: string,
  limit: number,
  codes: Readonly<{ missing: PetPackageValidationIssueV1['code']; unsafe: PetPackageValidationIssueV1['code']; tooLarge: PetPackageValidationIssueV1['code'] }>,
): Promise<Buffer> {
  const filename = path.join(directory, basename);
  const before = await lstat(filename).catch(() => null);
  if (!before) throw Object.assign(new Error('missing'), { failureCode: codes.missing });
  if (!before.isFile() || before.isSymbolicLink()) {
    throw Object.assign(new Error('unsafe'), { failureCode: codes.unsafe });
  }
  const resolved = await realpath(filename).catch(() => null);
  if (!resolved || path.dirname(resolved) !== directory) {
    throw Object.assign(new Error('unsafe'), { failureCode: codes.unsafe });
  }
  if (before.size > limit) {
    throw Object.assign(new Error('too large'), { failureCode: codes.tooLarge });
  }
  const handle = await open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) {
    throw Object.assign(new Error('unsafe'), { failureCode: codes.unsafe });
  }
  try {
    const opened = await handle.stat();
    if (
      !opened.isFile()
      || opened.size > limit
      || opened.dev !== before.dev
      || opened.ino !== before.ino
    ) {
      throw Object.assign(new Error('changed'), { failureCode: 'internal_error' as const });
    }
    const buffer = Buffer.alloc(opened.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) {
      throw Object.assign(new Error('too large'), { failureCode: codes.tooLarge });
    }
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

function sanitizeDisplayName(value: unknown): string {
  if (typeof value !== 'string') return 'Imported pet';
  const sanitized = value
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim();
  const bounded = Array.from(sanitized).slice(0, 80).join('');
  return bounded || 'Imported pet';
}

function derivePetId(folder: string): string {
  const base = path.basename(folder)
    .replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return Array.from(base || 'pet').slice(0, 200).join('');
}

function isSafeLegacySheetBasename(value: unknown): value is string {
  return typeof value === 'string'
    && value.length > 0
    && !value.includes('..')
    && !/[/\\\x00-\x1f\x7f:]/u.test(value)
    && path.basename(value) === value;
}

type LegacyPetPrepared = Readonly<{
  manifest: PetPackageManifestV1;
  spritesheetPath: 'spritesheet.png' | 'spritesheet.webp';
  spritesheetBytes: Buffer;
}>;

async function prepareLegacyS0PetPackage(packageRoot: string): Promise<
  | Readonly<{ ok: true; prepared: LegacyPetPrepared }>
  | Readonly<{ ok: false; legacy: boolean; issues: PetPackageValidationIssueV1[] }>
> {
  let descriptorBytes: Buffer;
  try {
    descriptorBytes = await readBoundedRegularFile(
      packageRoot,
      'pet.json',
      LEGACY_MAX_DESCRIPTOR_BYTES,
      { missing: 'manifest_missing', unsafe: 'symlink_escape', tooLarge: 'manifest_too_large' },
    );
  } catch (error) {
    const code = (error as { failureCode?: string }).failureCode;
    if (code === 'symlink_escape') {
      return { ok: false, legacy: false, issues: [issue('symlink_escape', 'Pet manifest must not be a symlink.')] };
    }
    if (code === 'manifest_too_large') {
      return { ok: false, legacy: false, issues: [issue('manifest_too_large', 'Manifest exceeds maximum size.')] };
    }
    return { ok: false, legacy: false, issues: [issue('manifest_missing', 'Pet manifest is missing.')] };
  }
  let descriptor: unknown;
  try {
    descriptor = JSON.parse(descriptorBytes.toString('utf8'));
  } catch {
    return { ok: false, legacy: false, issues: [issue('manifest_invalid_json', 'Manifest is not valid JSON.')] };
  }
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
    return { ok: false, legacy: false, issues: [issue('manifest_invalid_shape', 'Manifest does not match the pet package contract.')] };
  }
  const raw = descriptor as Record<string, unknown>;
  if (raw.spriteVersionNumber !== 2) {
    return { ok: false, legacy: false, issues: [issue('manifest_invalid_shape', 'Manifest does not match the pet package contract.')] };
  }
  if (!isSafeLegacySheetBasename(raw.spritesheetPath)) {
    return { ok: false, legacy: true, issues: [issue('spritesheet_path_unsafe', 'Spritesheet path is unsafe.')] };
  }

  let spritesheetBytes: Buffer;
  try {
    spritesheetBytes = await readBoundedRegularFile(
      packageRoot,
      raw.spritesheetPath,
      LEGACY_MAX_SHEET_BYTES,
      { missing: 'spritesheet_missing', unsafe: 'symlink_escape', tooLarge: 'spritesheet_too_large' },
    );
  } catch (error) {
    const code = (error as { failureCode?: string }).failureCode;
    if (code === 'symlink_escape') {
      return { ok: false, legacy: true, issues: [issue('symlink_escape', 'Spritesheet must not be a symlink.')] };
    }
    if (code === 'spritesheet_too_large') {
      return { ok: false, legacy: true, issues: [issue('spritesheet_too_large', 'Spritesheet exceeds maximum size.')] };
    }
    return { ok: false, legacy: true, issues: [issue('spritesheet_missing', 'Spritesheet is missing.')] };
  }

  const sharp = (await import('sharp')).default;
  let format: string | undefined;
  let width: number | undefined;
  let height: number | undefined;
  try {
    const metadata = await sharp(spritesheetBytes, { failOn: 'error' }).metadata();
    format = metadata.format;
    width = metadata.width;
    height = metadata.height;
  } catch {
    return { ok: false, legacy: true, issues: [issue('spritesheet_invalid_media_type', 'Spritesheet must be PNG or WebP.')] };
  }
  if (format !== 'png' && format !== 'webp') {
    return { ok: false, legacy: true, issues: [issue('spritesheet_invalid_media_type', 'Spritesheet must be PNG or WebP.')] };
  }
  if (
    width !== CANONICAL_WIDTH
    || (height !== CANONICAL_HEIGHT && height !== LEGACY_S0_HEIGHT)
  ) {
    return {
      ok: false,
      legacy: true,
      issues: [issue('spritesheet_invalid_dimensions', 'Spritesheet dimensions do not match the pet atlas contract.')],
    };
  }

  let canonicalBytes = spritesheetBytes;
  if (height === LEGACY_S0_HEIGHT) {
    try {
      const cropped = sharp(spritesheetBytes, { failOn: 'error' })
        .extract({ left: 0, top: 0, width: CANONICAL_WIDTH, height: CANONICAL_HEIGHT });
      canonicalBytes = format === 'png'
        ? await cropped.png({ compressionLevel: 9 }).toBuffer()
        : await cropped.webp({ lossless: true }).toBuffer();
    } catch {
      return { ok: false, legacy: true, issues: [issue('spritesheet_invalid_media_type', 'Spritesheet could not be decoded.')] };
    }
  }

  const spritesheetPath = format === 'png' ? 'spritesheet.png' as const : 'spritesheet.webp' as const;
  const manifest: PetPackageManifestV1 = {
    id: derivePetId(packageRoot),
    displayName: sanitizeDisplayName(raw.displayName),
    description: 'Imported from SourcePet.',
    spritesheetPath,
  };
  return { ok: true, prepared: { manifest, spritesheetPath, spritesheetBytes: canonicalBytes } };
}

export type LocalPetDirectoryInspection = Readonly<{
  packagePath: string;
  manifest: PetPackageManifestV1;
  mediaType: PetAssetMediaTypeV1;
  spritesheetPath: 'spritesheet.png' | 'spritesheet.webp';
  spritesheetBytes: Buffer;
  digest: string;
  sizeBytes: number;
  isLegacyS0: boolean;
}>;

export type InspectLocalPetDirectoryResult =
  | Readonly<{ ok: true; inspection: LocalPetDirectoryInspection }>
  | Readonly<{ ok: false; issues: PetPackageValidationIssueV1[] }>;

function computeInspectionDigest(
  manifest: PetPackageManifestV1,
  spritesheetBytes: Buffer,
): string {
  const canonicalManifestBytes = Buffer.from(JSON.stringify({
    id: manifest.id,
    displayName: manifest.displayName,
    description: manifest.description,
    spritesheetPath: manifest.spritesheetPath,
  }));
  return `sha256:${createHash('sha256').update(canonicalManifestBytes).update(spritesheetBytes).digest('hex')}`;
}

/**
 * Read and validate a local pet directory without copying or changing its source files.
 * Standard canonical packages and SourcePet v2 packages are both normalized to a
 * canonical manifest and a 1536x1872 atlas for preview/import.
 */
export async function inspectLocalPetDirectory(packagePathInput: string): Promise<InspectLocalPetDirectoryResult> {
  const direct = await validatePetPackage({ packagePath: packagePathInput });
  if (direct.ok) {
    let packageRoot: string;
    try {
      packageRoot = await realpath(packagePathInput);
    } catch {
      return { ok: false, issues: [issue('package_path_unsafe', 'Pet package path is not readable.')] };
    }
    let spritesheetBytes: Buffer;
    try {
      spritesheetBytes = await readFile(direct.spritesheetPath);
    } catch {
      return { ok: false, issues: [issue('spritesheet_missing', 'Spritesheet is missing.')] };
    }
    const manifest: PetPackageManifestV1 = {
      id: direct.manifest.id,
      displayName: direct.manifest.displayName,
      description: direct.manifest.description,
      spritesheetPath: direct.manifest.spritesheetPath,
    };
    const digest = computeInspectionDigest(manifest, spritesheetBytes);
    const manifestBytes = Buffer.byteLength(JSON.stringify({
      id: manifest.id,
      displayName: manifest.displayName,
      description: manifest.description,
      spritesheetPath: manifest.spritesheetPath,
    }));
    return {
      ok: true,
      inspection: {
        packagePath: packageRoot,
        manifest,
        mediaType: direct.mediaType,
        spritesheetPath: manifest.spritesheetPath,
        spritesheetBytes,
        digest,
        sizeBytes: manifestBytes + spritesheetBytes.byteLength,
        isLegacyS0: false,
      },
    };
  }

  let packageRoot: string;
  try {
    const resolved = await realpath(packagePathInput);
    const stats = await stat(resolved);
    if (!stats.isDirectory()) {
      return { ok: false, issues: [issue('package_path_unsafe', 'Pet package path must be a directory.')] };
    }
    packageRoot = resolved;
  } catch {
    return { ok: false, issues: [issue('package_path_unsafe', 'Pet package path is not readable.')] };
  }

  const prepared = await prepareLegacyS0PetPackage(packageRoot);
  if (!prepared.ok) {
    return { ok: false, issues: prepared.legacy ? prepared.issues : direct.issues };
  }
  const manifest = prepared.prepared.manifest;
  const spritesheetBytes = prepared.prepared.spritesheetBytes;
  const mediaType: PetAssetMediaTypeV1 = prepared.prepared.spritesheetPath === 'spritesheet.png'
    ? 'image/png'
    : 'image/webp';
  const digest = computeInspectionDigest(manifest, spritesheetBytes);
  const manifestBytes = Buffer.byteLength(JSON.stringify({
    id: manifest.id,
    displayName: manifest.displayName,
    description: manifest.description,
    spritesheetPath: manifest.spritesheetPath,
  }));
  return {
    ok: true,
    inspection: {
      packagePath: packageRoot,
      manifest,
      mediaType,
      spritesheetPath: prepared.prepared.spritesheetPath,
      spritesheetBytes,
      digest,
      sizeBytes: manifestBytes + spritesheetBytes.byteLength,
      isLegacyS0: true,
    },
  };
}

async function importPreparedLegacyPackage(input: Readonly<{
  prepared: LegacyPetPrepared;
  managedRoot?: string;
}>): Promise<ImportPetPackageResult> {
  const stagingRoot = await mkdtemp(path.join(tmpdir(), 'happier-legacy-pet-'));
  try {
    await writeFile(
      path.join(stagingRoot, 'pet.json'),
      JSON.stringify(input.prepared.manifest),
      { mode: 0o600 },
    );
    await writeFile(
      path.join(stagingRoot, input.prepared.spritesheetPath),
      input.prepared.spritesheetBytes,
      { mode: 0o600 },
    );
    return await importPetPackage({
      target: 'local',
      packagePath: stagingRoot,
      managedRoot: input.managedRoot,
    });
  } finally {
    await rm(stagingRoot, { recursive: true, force: true }).catch(() => undefined);
  }
}

/**
 * Import a user-selected local pet directory. Standard Happier/Codex packages use
 * the existing strict import path. SourcePet (s0) v2 packages are read without
 * changing the original files; their 1536x2288 atlas is cropped to the canonical
 * 1536x1872 nine-row atlas and the manifest is normalized for Happier.
 */
export async function importLocalPetDirectory(input: Readonly<{
  packagePath: string;
  managedRoot?: string;
}>): Promise<ImportPetPackageResult> {
  const inspected = await inspectLocalPetDirectory(input.packagePath);
  if (!inspected.ok) return failedValidation(inspected.issues);
  if (!inspected.inspection.isLegacyS0) {
    return importPetPackage({
      target: 'local',
      packagePath: input.packagePath,
      managedRoot: input.managedRoot,
    });
  }
  return importPreparedLegacyPackage({
    prepared: {
      manifest: inspected.inspection.manifest,
      spritesheetPath: inspected.inspection.spritesheetPath,
      spritesheetBytes: inspected.inspection.spritesheetBytes,
    },
    managedRoot: input.managedRoot,
  });
}

export function isLegacyS0PetManifest(raw: unknown): boolean {
  return Boolean(
    raw
    && typeof raw === 'object'
    && !Array.isArray(raw)
    && (raw as { spriteVersionNumber?: unknown }).spriteVersionNumber === 2
    && isSafeLegacySheetBasename((raw as { spritesheetPath?: unknown }).spritesheetPath),
  );
}

export const LEGACY_S0_PET_DESCRIPTION = 'Imported from SourcePet.';
export const LEGACY_S0_CANONICAL_ATLAS = Object.freeze({
  width: CANONICAL_WIDTH,
  height: CANONICAL_HEIGHT,
  sourceHeight: LEGACY_S0_HEIGHT,
  packageFormat: PET_PACKAGE_FORMAT_CODEX_ATLAS_V1,
});
export const LEGACY_S0_MEDIA_TYPES = Object.freeze(['image/png', 'image/webp'] as PetAssetMediaTypeV1[]);
