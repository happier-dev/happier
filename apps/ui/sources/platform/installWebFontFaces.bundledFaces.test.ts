// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('expo-asset', () => ({
  Asset: { fromModule: (module: unknown) => ({ uri: String(module) }) },
}));

import { resolveBundledFontFaces } from '@/constants/bundledFonts';
import { installWebFontFaces } from './installWebFontFaces';

function installedRules(): string {
  return document.getElementById('happier-web-font-faces')?.textContent ?? '';
}

function ruleFor(family: string): string {
  return (
    installedRules()
      .split('\n')
      .find((rule) => rule.includes(`font-family:"${family}"`)) ?? ''
  );
}

describe('bundled web font faces', () => {
  beforeEach(() => {
    document.head.innerHTML = '';
    Object.defineProperty(document, 'fonts', {
      configurable: true,
      value: { load: async () => [] },
    });
  });

  afterEach(() => {
    Reflect.deleteProperty(document, 'fonts');
    vi.unstubAllGlobals();
  });

  it('draws upright Inter from the variable file at its declared weight where one exists', async () => {
    const faces = resolveBundledFontFaces(() => 'InterVariable.ttf');
    const fontMap = Object.fromEntries(
      Object.entries(faces).map(([family, face]) => [family, face.asset()]),
    );
    const weights = Object.fromEntries(
      Object.entries(faces).flatMap(([family, face]) =>
        face.weight === undefined ? [] : [[family, face.weight]],
      ),
    );

    await installWebFontFaces(fontMap, weights);

    expect(ruleFor('Inter-Regular')).toContain('InterVariable.ttf');
    expect(ruleFor('Inter-Regular')).toContain('font-weight:450;');
    expect(ruleFor('Inter-Medium')).toContain('font-weight:500;');
    expect(ruleFor('Inter-SemiBold')).toContain('font-weight:600;');
    // Italic and the other families keep their own static files and declare no weight.
    expect(ruleFor('Inter-Italic')).not.toContain('InterVariable.ttf');
    expect(ruleFor('Inter-Italic')).not.toContain('font-weight');
    expect(ruleFor('IBMPlexMono-Regular')).not.toContain('font-weight');
  });

  it('keeps every static face where no variable file exists (native)', () => {
    const faces = resolveBundledFontFaces(null);

    expect(
      Object.values(faces).every((face) => face.weight === undefined),
    ).toBe(true);
    expect(Object.keys(faces)).toContain('Inter-Regular');
  });

  it('acquires shared variable bytes once and retains each alias weight', async () => {
    const bytes = new ArrayBuffer(8);
    const fetch = vi.fn(async () => ({ ok: true, arrayBuffer: async () => bytes }));
    const faces: Array<{ family: string; source: unknown; descriptors: FontFaceDescriptors }> = [];
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('FontFace', class {
      constructor(public family: string, public source: unknown, public descriptors: FontFaceDescriptors) {
        faces.push(this);
      }
      async load() { return this; }
    });
    const add = vi.fn();
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add } });
    const bundled = resolveBundledFontFaces(() => 'InterVariable.ttf');
    const fontMap = Object.fromEntries(Object.entries(bundled).map(([family, face]) => [family, face.asset()]));
    const weights = Object.fromEntries(Object.entries(bundled).flatMap(([family, face]) => face.weight === undefined ? [] : [[family, face.weight]]));

    await installWebFontFaces(fontMap, weights);
    await installWebFontFaces(fontMap, weights);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('InterVariable.ttf');
    expect(faces.map(face => [face.family, face.descriptors.weight])).toEqual([
      ['Inter-Regular', '450'], ['Inter-Medium', '500'], ['Inter-SemiBold', '600'],
    ]);
    expect(faces.every(face => face.source === bytes && face.descriptors.display === 'swap')).toBe(true);
    expect(add).toHaveBeenCalledTimes(3);
    expect(ruleFor('Inter-Regular')).toBe('');
    expect(ruleFor('Inter-Italic')).toContain('Inter-Italic.ttf');
  });

  it('settles a failed shared acquisition while registering independent faces on demand without eager load', async () => {
    const fetch = vi.fn(async () => ({ ok: false, status: 404 }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('FontFace', vi.fn());
    const load = vi.fn(async () => []);
    const add = vi.fn();
    Object.defineProperty(document, 'fonts', { configurable: true, value: { add, load } });

    await expect(installWebFontFaces({
      'Inter-Regular': 'missing.ttf', 'Inter-Medium': 'missing.ttf', SpaceMono: 'SpaceMono.ttf',
    })).resolves.toBeUndefined();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
    expect(ruleFor('SpaceMono')).toContain('SpaceMono.ttf');
    expect(load).not.toHaveBeenCalled();
  });
});
