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
});
