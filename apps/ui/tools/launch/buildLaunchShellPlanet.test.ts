import { readFile } from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';

import {
  glyphFaceOutline,
  launchPlanetChars,
  launchPlanetFontPath,
  subsetGlyphFace,
} from './buildLaunchShellPlanet.mjs';
import { buildLaunchShellPlanet, buildLaunchShellTheme, readLaunchShellTheme } from './buildLaunchShellPlanet.mjs';

const uiDir = resolve(__dirname, '../..');

it("subsets the planet's mono face to the glyphs the planet draws, outlines unchanged", async () => {
  const source = new Uint8Array(
    await readFile(resolve(uiDir, launchPlanetFontPath)),
  );
  const subset = subsetGlyphFace(source, launchPlanetChars);

  for (const char of launchPlanetChars) {
    const kept = glyphFaceOutline(subset, char);
    const original = glyphFaceOutline(source, char);
    expect(original.length, char).toBeGreaterThan(0);
    // Composite glyphs (':' is two '.') point at renumbered components; every other byte is the source's.
    const composite = new DataView(original.buffer, original.byteOffset).getInt16(0) < 0;
    if (composite) expect(kept.subarray(0, 10), char).toEqual(original.subarray(0, 10));
    else expect(kept.subarray(0, original.length), char).toEqual(original);
    expect(kept.subarray(original.length).every(byte => byte === 0), char).toBe(true);
  }
  expect(glyphFaceOutline(subset, ':').length).toBeGreaterThan(0);
  expect(glyphFaceOutline(source, 'A').length).toBeGreaterThan(0);
  // Anything else draws the face's missing-glyph box, as an unmapped character does.
  expect(glyphFaceOutline(subset, 'A')).toEqual(glyphFaceOutline(subset, '\uFFFE'));
  expect(glyphFaceOutline(subset, 'A')).not.toEqual(glyphFaceOutline(source, 'A').slice(0, 100));
  expect(subset.byteLength).toBeLessThan(source.byteLength / 5);
});

it('emits a standalone script that leaves a page without the shell planet alone', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-launch-planet-'));
  try {
    const { outputFile, bytes } = await buildLaunchShellPlanet({
      outputFile: join(directory, 'launch-planet.js'),
    });
    const script = await readFile(outputFile, 'utf8');
    expect(script.length).toBe(bytes);
    // No module system and no app runtime: it runs as a plain script and returns when there is nothing to draw.
    const unhandled: unknown[] = [];
    runInNewContext(script, {
      document: {
        getElementById: () => null,
        documentElement: { classList: { contains: () => true } },
      },
      HTMLCanvasElement: class {},
      Promise,
      console: { error: (...args: unknown[]) => unhandled.push(args) },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(unhandled).toEqual([]);
    console.log(
      `[launch-planet] ${bytes} B minified, ${gzipSync(script, { level: 9 }).byteLength} B gzip`,
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it("carries the shell's theme script as built from the theme owner (regenerate: node tools/launch/buildLaunchShellPlanet.mjs)", async () => {
  expect(await readLaunchShellTheme()).toBe(await buildLaunchShellTheme());
});
