/**
 * Seed parameterised Work for Fill and Bulk tests and specimens: the launch social kit the Design lab draws (Open Graph,
 * Instagram Portrait and Story formats of one launch card) with its seven parameter kinds, built through the real import
 * path and schema.
 */
import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import {
  DesignWorkV1Schema,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';

/** A 4 × 3 warm sand PNG, so specimens draw a real image. */
const PNG = Uint8Array.from([
  137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 4, 0, 0, 0, 3, 8, 2, 0, 0, 0, 59, 150, 57, 145, 0, 0, 0, 17,
  73, 68, 65, 84, 120, 156, 99, 120, 113, 114, 3, 28, 49, 224, 228, 0, 0, 47, 143, 28, 141, 69, 205, 82, 153, 0, 0, 0, 0, 73, 69, 78,
  68, 174, 66, 96, 130,
]);
/** The kit's hero image, packaged with the Work. */
export const FILL_TEMPLATE_HERO = createDesignPackageAssetV1('image/png', PNG);
export const FILL_TEMPLATE_MEDIA = {
  assets: new Map([[FILL_TEMPLATE_HERO.assetId, FILL_TEMPLATE_HERO]]),
  fontFaces: [],
};

const card = `
<article data-name="Card" style="display:flex;flex-direction:column;gap:16px;padding:48px;height:100%;background:var(--sc-background);color:var(--sc-foreground)">
  <b data-name="Logo">Acme</b>
  <span data-name="Badge" data-design-param="showBadge" style="align-self:flex-start;padding:2px 10px;border-radius:999px;background:var(--sc-accent);color:#fff">
    <span data-name="Badge text" data-design-param="badge">New in v0.3</span>
  </span>
  <h1 data-name="Headline" data-design-param="headline" style="margin:0;font-size:64px">Acme v0.3 is here</h1>
  <p data-name="Subhead" data-design-param="subhead" style="margin:0">Faster builds, calmer reviews, one place for your whole team.</p>
  <img data-name="Hero image" data-design-param="hero" alt="Product dashboard" style="flex:1;min-height:0;object-fit:cover;border-radius:12px">
</article>`;

export function createFillTemplate(): DesignWorkV1 {
  const frame = (frameId: string) => ({
    frameId,
    frameRevision: 1,
    viewportId: frameId,
    styles: {},
    stylesheet: '',
    layerTree: importDesignHtml(card),
  });
  const work = DesignWorkV1Schema.parse({
    v: 1,
    kind: DESIGN_WORK_ARTIFACT_KIND_V1,
    roots: ['kit'],
    nodes: {
      kit: {
        kind: 'screen',
        title: 'Social kit',
        children: ['og', 'portrait', 'story'],
      },
      og: { kind: 'frame', title: 'Open Graph', children: [] },
      portrait: { kind: 'frame', title: 'Instagram Portrait', children: [] },
      story: { kind: 'frame', title: 'Story / Reel', children: [] },
    },
    frames: {
      og: frame('og'),
      portrait: frame('portrait'),
      story: frame('story'),
    },
    viewports: [
      { id: 'og', name: 'Open Graph', width: 1200, height: 630 },
      { id: 'portrait', name: 'Instagram Portrait', width: 1080, height: 1350 },
      { id: 'story', name: 'Story / Reel', width: 1080, height: 1920 },
    ],
    themeModes: [
      {
        id: 'light',
        name: 'Light',
        kind: 'light',
        tokens: {
          '--sc-background': '#FBF7F2',
          '--sc-foreground': '#1C1B18',
          '--sc-accent': '#E0573A',
        },
      },
      {
        id: 'dark',
        name: 'Dark',
        kind: 'dark',
        tokens: {
          '--sc-background': '#1C1B18',
          '--sc-foreground': '#FBF7F2',
          '--sc-accent': '#E0573A',
        },
      },
    ],
    assets: [FILL_TEMPLATE_HERO.assetId],
    parameters: [
      {
        key: 'headline',
        kind: 'text',
        label: 'Headline',
        required: true,
        defaultValue: 'Acme v0.3 is here',
      },
      {
        key: 'subhead',
        kind: 'text',
        label: 'Subhead',
        multiline: true,
        defaultValue:
          'Faster builds, calmer reviews, one place for your whole team.',
      },
      {
        key: 'showBadge',
        kind: 'boolean',
        label: 'Show badge',
        defaultValue: true,
      },
      {
        key: 'badge',
        kind: 'text',
        label: 'Badge',
        defaultValue: 'New in v0.3',
      },
      {
        key: 'badgeStyle',
        kind: 'enum',
        label: 'Badge style',
        options: ['Solid', 'Outline', 'Soft'],
        defaultValue: 'Solid',
      },
      {
        key: 'hero',
        kind: 'image',
        label: 'Hero image',
        defaultAssetId: FILL_TEMPLATE_HERO.assetId,
      },
      {
        key: 'accent',
        kind: 'color',
        label: 'Accent colour',
        token: '--sc-accent',
        swatches: ['#E0573A', '#2F7D6B', '#5B5BD6', '#1C1B18'],
        defaultValue: '#E0573A',
      },
      { key: 'theme', kind: 'mode', label: 'Theme', defaultModeId: 'light' },
      {
        key: 'headlineSize',
        kind: 'range',
        label: 'Headline size',
        min: 80,
        max: 120,
        step: 5,
        unit: '%',
        defaultValue: 100,
      },
    ],
  });
  return work;
}
