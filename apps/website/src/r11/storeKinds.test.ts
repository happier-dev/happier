import { REGISTRY_KINDS_V1 } from '@happier-dev/protocol/registries';
import { describe, expect, it } from 'vitest';

import { DOT_ICONS } from './engines/doticon.js';
import { STORE_KINDS, storeKindHint } from './storeKinds';

/** Kinds the app's Store adds beyond the Protocol registry kinds (storeKinds.ts STORE_KIND_ORDER, plus Bot templates). */
const APP_ONLY_KINDS = ['software', 'provider', 'bot'];

describe('the website Store kinds are the product’s', () => {
  it('lists every Protocol registry kind and the app’s own kinds, once each', () => {
    expect(STORE_KINDS.map((kind) => kind.id).sort()).toEqual(
      [...REGISTRY_KINDS_V1, ...APP_ONLY_KINDS].sort(),
    );
  });

  it('gives every kind a dotted icon and a short menu hint', () => {
    for (const kind of STORE_KINDS) {
      expect(DOT_ICONS, kind.id).toHaveProperty(kind.icon);
      expect(storeKindHint(kind), kind.id).toMatch(/\S/);
    }
  });
});
