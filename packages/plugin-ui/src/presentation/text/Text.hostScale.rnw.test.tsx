import { createElement } from 'react';
import { describe, expect, it } from 'vitest';

import { HappierUiEnvironmentProvider, HappierUiTypographyProvider } from '../../environment/context.js';
import { projectHappierUiEnvironment } from '../../environment/projectEnvironment.js';
import type { HappierTypeRole, HappierUiTypography } from '../../environment/types.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';
import { HappierTextField } from '../form/Fields.js';
import { HAPPIER_TYPE_SCALE } from './typeScale.js';
import { HappierText } from './Text.js';

const roles = Object.keys(HAPPIER_TYPE_SCALE) as HappierTypeRole[];
const hostTypography = Object.fromEntries(roles.map(role => [role, { ...HAPPIER_TYPE_SCALE[role] }])) as HappierUiTypography;
const environment = projectHappierUiEnvironment(createSurfaceContext({ textScale: 2 }));

function mountAtDoubleSize(stylesScaledByHost: boolean, child: Parameters<typeof createElement>[0], props: object) {
  return mountThroughReactNativeWeb(createElement(HappierUiEnvironmentProvider, { environment },
    createElement(HappierUiTypographyProvider, { typography: { ...hostTypography, stylesScaledByHost } },
      createElement(child, props))));
}

const sizeOf = (root: HTMLElement, selector: string) => parseFloat(getComputedStyle(root.querySelector(selector)!).fontSize);

describe('shared text under a host whose stylesheet already draws the person’s text size', () => {
  it('draws the words once at that size: its own styles add no second scale', () => {
    const own = mountAtDoubleSize(false, HappierText, { variant: 'body', testID: 'words', children: 'Agentenzeit' });
    const hosted = mountAtDoubleSize(true, HappierText, { variant: 'body', testID: 'words', children: 'Agentenzeit' });
    try {
      expect(sizeOf(own.container, '[data-testid="words"]')).toBe(HAPPIER_TYPE_SCALE.body.fontSize * 2);
      expect(sizeOf(hosted.container, '[data-testid="words"]')).toBe(HAPPIER_TYPE_SCALE.body.fontSize);
    } finally { own.unmount(); hosted.unmount(); }
  });

  it('keeps a field’s typed words to the host’s scale while its box still makes room for the drawn size', () => {
    const field = { theme: environment.theme, label: 'Note', value: 'Agentenzeit', onChangeText: () => {},
      appearance: 'document', documentRole: 'body', multiline: true, testID: 'note' };
    const own = mountAtDoubleSize(false, HappierTextField, field);
    const hosted = mountAtDoubleSize(true, HappierTextField, field);
    try {
      const input = (root: HTMLElement) => root.querySelector<HTMLElement>('textarea, input')!;
      expect(sizeOf(hosted.container, 'textarea, input')).toBe(sizeOf(own.container, 'textarea, input') / 2);
      expect(getComputedStyle(input(hosted.container)).minHeight).toBe(getComputedStyle(input(own.container)).minHeight);
    } finally { own.unmount(); hosted.unmount(); }
  });
});
