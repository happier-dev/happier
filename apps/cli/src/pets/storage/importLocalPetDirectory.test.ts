import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { PET_ANIMATION_ROWS_V1 } from '@happier-dev/protocol';

import { importLocalPetDirectory } from './importLocalPetDirectory';
import { validatePetPackage } from '../validation/validatePetPackage';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'happier-local-pet-dir-'));
  roots.push(root);
  return root;
}

async function createLegacyAtlas(format: 'png' | 'webp', height = 2288): Promise<Buffer> {
  const width = 1536;
  const raw = Buffer.alloc(width * height * 4);
  for (const row of PET_ANIMATION_ROWS_V1) {
    for (let frame = 0; frame < row.frames; frame += 1) {
      const x = frame * 192 + 88;
      const y = row.row * 208 + 96;
      const offset = (y * width + x) * 4;
      raw[offset] = 120;
      raw[offset + 1] = 180;
      raw[offset + 2] = 220;
      raw[offset + 3] = 255;
    }
  }
  const image = sharp(raw, { raw: { width, height, channels: 4 } });
  const bytes = format === 'png'
    ? await image.png().toBuffer()
    : await image.webp({ lossless: true }).toBuffer();
  return bytes;
}

async function writeLegacyDirectory(
  root: string,
  id: string,
  options: Readonly<{
    format?: 'png' | 'webp';
    height?: number;
    displayName?: unknown;
    spritesheetPath?: string;
    descriptor?: Record<string, unknown>;
  }> = {},
): Promise<{ folder: string; atlasBytes: Buffer; manifestBytes: Buffer }> {
  const folder = join(root, id);
  await mkdir(folder, { recursive: true });
  const format = options.format ?? 'png';
  const atlasBytes = await createLegacyAtlas(format, options.height ?? 2288);
  const sheetName = options.spritesheetPath ?? `sheet.${format}`;
  const manifest = {
    spriteVersionNumber: 2,
    displayName: options.displayName ?? 'Mochi',
    spritesheetPath: sheetName,
    ...options.descriptor,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest));
  await writeFile(join(folder, 'pet.json'), manifestBytes);
  if (!sheetName.includes('/') && !sheetName.includes('\\') && !sheetName.includes('..')) {
    await writeFile(join(folder, sheetName), atlasBytes);
  }
  return { folder, atlasBytes, manifestBytes };
}

describe('importLocalPetDirectory', () => {
  it('converts a SourcePet v2 1536x2288 PNG package into a canonical managed local package without touching the source', async () => {
    const root = tempRoot();
    const managedRoot = join(root, 'happier-home', 'pets', 'imports');
    const { folder, atlasBytes, manifestBytes } = await writeLegacyDirectory(root, '贞德alter', {
      displayName: '  贞德\u0000alter  ',
    });
    const beforeManifest = createHash('sha256').update(manifestBytes).digest('hex');
    const beforeAtlas = createHash('sha256').update(atlasBytes).digest('hex');

    const imported = await importLocalPetDirectory({ packagePath: folder, managedRoot });

    expect(imported.ok).toBe(true);
    if (!imported.ok || imported.target !== 'local') throw new Error('expected local import');
    expect(imported.manifest).toEqual({
      id: 'alter',
      displayName: '贞德alter',
      description: 'Imported from SourcePet.',
      spritesheetPath: 'spritesheet.png',
    });
    expect(imported.source.kind).toBe('happierManagedLocal');
    if (imported.source.kind !== 'happierManagedLocal') throw new Error('expected managed local source');
    const converted = await readFile(join(imported.source.packagePath, 'spritesheet.png'));
    const metadata = await sharp(converted).metadata();
    expect({ width: metadata.width, height: metadata.height, hasAlpha: metadata.hasAlpha }).toEqual({
      width: 1536,
      height: 1872,
      hasAlpha: true,
    });
    const validation = await validatePetPackage({ packagePath: imported.source.packagePath, strict: true });
    expect(validation.ok).toBe(true);
    expect(validation.ok && validation.mediaType).toBe('image/png');

    expect(createHash('sha256').update(await readFile(join(folder, 'pet.json'))).digest('hex'))
      .toBe(beforeManifest);
    expect(createHash('sha256').update(await readFile(join(folder, 'sheet.png'))).digest('hex'))
      .toBe(beforeAtlas);
  });

  it('converts a SourcePet v2 WebP atlas while preserving WebP media type', async () => {
    const root = tempRoot();
    const managedRoot = join(root, 'managed');
    const { folder } = await writeLegacyDirectory(root, 'webp-pet', {
      format: 'webp',
      spritesheetPath: 'sprite.webp',
      displayName: 'Webby',
    });

    const imported = await importLocalPetDirectory({ packagePath: folder, managedRoot });
    if (!imported.ok || imported.target !== 'local') throw new Error('expected local import');
    expect(imported.mediaType).toBe('image/webp');
    expect(imported.manifest.spritesheetPath).toBe('spritesheet.webp');
    if (imported.source.kind !== 'happierManagedLocal') throw new Error('expected managed local source');
    const metadata = await sharp(join(imported.source.packagePath, 'spritesheet.webp')).metadata();
    expect({ width: metadata.width, height: metadata.height, format: metadata.format }).toEqual({
      width: 1536,
      height: 1872,
      format: 'webp',
    });
  });

  it('normalizes a SourcePet manifest that already uses canonical atlas dimensions without re-encoding', async () => {
    const root = tempRoot();
    const managedRoot = join(root, 'managed');
    const { folder, atlasBytes } = await writeLegacyDirectory(root, 'canonical-height', {
      format: 'png',
      height: 1872,
      spritesheetPath: 'sheet.png',
      displayName: 'Canonical',
    });

    const imported = await importLocalPetDirectory({ packagePath: folder, managedRoot });
    if (!imported.ok || imported.target !== 'local' || imported.source.kind !== 'happierManagedLocal') {
      throw new Error('expected local import');
    }
    expect(await readFile(join(imported.source.packagePath, 'spritesheet.png'))).toEqual(atlasBytes);
    expect(imported.manifest.displayName).toBe('Canonical');
  });

  it('still imports standard Happier packages through the strict canonical path', async () => {
    const root = tempRoot();
    const managedRoot = join(root, 'managed');
    const folder = join(root, 'standard-pet');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'pet.json'), JSON.stringify({
      id: 'standard',
      displayName: 'Standard',
      description: 'Standard package',
      spritesheetPath: 'spritesheet.png',
    }));
    await writeFile(join(folder, 'spritesheet.png'), await createLegacyAtlas('png', 1872));

    const imported = await importLocalPetDirectory({ packagePath: folder, managedRoot });
    expect(imported).toMatchObject({
      ok: true,
      target: 'local',
      manifest: { id: 'standard', displayName: 'Standard' },
    });
  });

  it('rejects missing assets, unsafe paths, wrong versions and symlinked sheets without deleting the source', async () => {
    const root = tempRoot();
    const managedRoot = join(root, 'managed');

    const missingSheet = join(root, 'missing-sheet');
    await mkdir(missingSheet, { recursive: true });
    await writeFile(join(missingSheet, 'pet.json'), JSON.stringify({
      spriteVersionNumber: 2,
      displayName: 'Broken',
      spritesheetPath: 'sheet.png',
    }));

    const unsafePath = await writeLegacyDirectory(root, 'unsafe-path');
    await writeFile(join(unsafePath.folder, 'pet.json'), JSON.stringify({
      spriteVersionNumber: 2,
      displayName: 'Unsafe',
      spritesheetPath: '../sheet.png',
    }));

    const wrongVersion = await writeLegacyDirectory(root, 'wrong-version');
    await writeFile(join(wrongVersion.folder, 'pet.json'), JSON.stringify({
      spriteVersionNumber: 1,
      displayName: 'Old',
      spritesheetPath: 'sheet.png',
    }));

    const wrongSize = await writeLegacyDirectory(root, 'wrong-size', { height: 1872 });
    // Re-encode a genuinely wrong-sized atlas so metadata rejects it.
    await writeFile(
      join(wrongSize.folder, 'sheet.png'),
      await sharp({
        create: { width: 100, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
      }).png().toBuffer(),
    );

    const outside = await writeLegacyDirectory(root, 'outside');
    const symlinked = await writeLegacyDirectory(root, 'symlinked');
    await writeFile(join(symlinked.folder, 'pet.json'), JSON.stringify({
      spriteVersionNumber: 2,
      displayName: 'Symlink',
      spritesheetPath: 'sheet.png',
    }));
    await rm(join(symlinked.folder, 'sheet.png'));
    await symlink(join(outside.folder, 'sheet.png'), join(symlinked.folder, 'sheet.png'));

    for (const folder of [missingSheet, unsafePath.folder, wrongVersion.folder, wrongSize.folder, symlinked.folder, join(root, 'missing')]) {
      const result = await importLocalPetDirectory({ packagePath: folder, managedRoot });
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected rejection');
      expect(result.errorCode).toBe('validation_failed');
    }
    expect(await readFile(join(outside.folder, 'sheet.png'))).toEqual(outside.atlasBytes);
    expect(await readFile(join(symlinked.folder, 'pet.json'), 'utf8')).toContain('Symlink');
  });
});
