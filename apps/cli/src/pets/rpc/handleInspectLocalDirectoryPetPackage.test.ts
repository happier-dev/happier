import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { PET_ANIMATION_ROWS_V1 } from '@happier-dev/protocol';

import { createPetPackageDiscoveryCache } from '../discovery/petPackageDiscoveryCache';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'happier-inspect-local-pet-'));
  roots.push(root);
  return root;
}

async function createAtlas(height: number): Promise<Buffer> {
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
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

describe('handleInspectLocalDirectoryPetPackage', () => {
  it('inspects and previews a SourcePet v2 directory before importing it without touching the source', async () => {
    const root = tempRoot();
    const folder = join(root, 'legacy-pet');
    const managedRoot = join(root, 'happier-home', 'pets', 'imports');
    await mkdir(folder, { recursive: true });
    const atlasBytes = await createAtlas(2288);
    const manifestBytes = Buffer.from(JSON.stringify({
      spriteVersionNumber: 2,
      displayName: 'My SourcePet',
      spritesheetPath: 'sheet.png',
    }));
    await writeFile(join(folder, 'pet.json'), manifestBytes);
    await writeFile(join(folder, 'sheet.png'), atlasBytes);
    const beforeAtlas = createHash('sha256').update(atlasBytes).digest('hex');

    const { handleInspectLocalDirectoryPetPackage } = await import('./handleInspectLocalDirectoryPetPackage');
    const { handleReadPetPreviewAsset } = await import('./handleReadPetAsset');
    const { handleImportLocalPetPackage } = await import('./handleImportPetPackage');
    const discoveryCache = createPetPackageDiscoveryCache();

    const inspected = await handleInspectLocalDirectoryPetPackage({ packagePath: folder }, { discoveryCache });
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) throw new Error('expected inspect to succeed');
    expect(inspected.package).toMatchObject({
      kind: 'localDirectory',
      petId: 'legacy-pet',
      displayName: 'My SourcePet',
      originLabel: 'Selected folder',
      packageFormat: 'codex-compatible-atlas-v1',
      mediaType: 'image/png',
      manifest: {
        id: 'legacy-pet',
        displayName: 'My SourcePet',
        description: 'Imported from SourcePet.',
        spritesheetPath: 'spritesheet.png',
      },
    });
    expect(JSON.stringify(inspected)).not.toContain(folder);

    const preview = await handleReadPetPreviewAsset({ sourceKey: inspected.package.sourceKey }, { discoveryCache });
    if ('ok' in preview) throw new Error('expected preview to succeed');
    expect(preview.mediaType).toBe('image/png');
    const previewBytes = Buffer.from(preview.dataBase64, 'base64');
    const metadata = await sharp(previewBytes).metadata();
    expect({ width: metadata.width, height: metadata.height }).toEqual({ width: 1536, height: 1872 });

    const imported = await handleImportLocalPetPackage(
      { sourceKey: inspected.package.sourceKey },
      { discoveryCache, managedRoot, companionFeatureEnabled: false },
    );
    expect(imported).toMatchObject({
      importedPet: {
        kind: 'happierManagedLocal',
        petId: 'legacy-pet',
        displayName: 'My SourcePet',
        mediaType: 'image/png',
      },
    });
    expect(createHash('sha256').update(await readFile(join(folder, 'sheet.png'))).digest('hex'))
      .toBe(beforeAtlas);
    expect(await readFile(join(folder, 'pet.json'))).toEqual(manifestBytes);
  });

  it('rejects relative, missing and malformed directories and respects the rate limiter', async () => {
    const { handleInspectLocalDirectoryPetPackage } = await import('./handleInspectLocalDirectoryPetPackage');
    const discoveryCache = createPetPackageDiscoveryCache();

    await expect(handleInspectLocalDirectoryPetPackage({ packagePath: 'relative/pet' }, { discoveryCache }))
      .resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(handleInspectLocalDirectoryPetPackage({
      packagePath: join(tempRoot(), 'missing'),
    }, { discoveryCache })).resolves.toMatchObject({ ok: false, errorCode: 'validation_failed' });
    await expect(handleInspectLocalDirectoryPetPackage({
      packagePath: join(tempRoot(), 'whatever'),
      extra: true,
    }, { discoveryCache })).resolves.toMatchObject({ ok: false, errorCode: 'invalid_request' });
    await expect(handleInspectLocalDirectoryPetPackage({ packagePath: '/tmp/anything' }, {
      discoveryCache,
      rateLimiter: {
        tryConsume(operation) {
          expect(operation).toBe('inspectLocalDirectory');
          return false;
        },
      },
    })).resolves.toMatchObject({ ok: false, errorCode: 'rate_limited' });
  });
});
