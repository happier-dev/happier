import { describe, expect, it } from 'vitest';

import { DEFAULT_PUBLIC_PROFILE_POLICY_V1, PublicProfileSnapshotV1Schema } from '../account/publicProfile.js';
import { projectPublicProfile, resolvePublicProfileFieldDependencies } from '../account/projectPublicProfile.js';
import { readBuiltinWidgetDescriptorV1 } from './builtinWidgetDescriptorV1.js';
import type { WidgetInstanceV1 } from './widgetInstanceV1.js';
import {
  projectWidgetPublicProfileDescriptorV1,
  resolveWidgetPublicProfileInputsV1,
  resolveWidgetPublicSnapshotPresentationV1,
  translateWidgetPublicProfileCopyV1,
} from './widgetPublicProfileAdmissionV1.js';
import { PublicProfileLayoutV1Schema, PublicProfileLayoutV1StoredSchema } from './widgetPublicSnapshotV1.js';

describe('widgetPublicProfileAdmissionV1 — Published in Store widget', () => {
  const descriptor = readBuiltinWidgetDescriptorV1({ kind: 'builtin', id: 'store_published' })!;

  it('projects, translates, and admits store_published as a closed public-profile widget with no private inputs', () => {
    expect(descriptor).not.toBeNull();
    const projected = projectWidgetPublicProfileDescriptorV1({ kind: 'builtin', id: 'store_published' }, descriptor);
    expect(projected).not.toBeNull();
    expect(projected?.inputs?.fields).toEqual([]);
    expect(projected?.inputSchema).toMatchObject({ type: 'object', additionalProperties: false });

    const dirtyCopy: WidgetInstanceV1 = {
      v: 1,
      id: 'published-store',
      displayName: 'Private label',
      definition: { kind: 'builtin', id: 'store_published' },
      bindings: { privateFilter: { kind: 'value', value: 'secret' } },
    };
    const translated = translateWidgetPublicProfileCopyV1(dirtyCopy, descriptor);
    expect(translated).toEqual({
      v: 1,
      id: 'published-store',
      definition: { kind: 'builtin', id: 'store_published' },
      bindings: {},
    });

    expect(resolveWidgetPublicProfileInputsV1(translated!, descriptor)).toEqual({ status: 'ready', input: {} });
    expect(resolveWidgetPublicProfileInputsV1(dirtyCopy, descriptor)).toMatchObject({
      status: 'denied',
      fields: [{ path: 'input', status: 'denied', reasonCode: 'widget_public_profile_input_forbidden' }],
    });
    expect(resolveWidgetPublicProfileInputsV1(translated!, descriptor, { scope: { kind: 'value', value: 'private' } })).toMatchObject({
      status: 'denied',
      fields: [{ path: 'input', status: 'denied', reasonCode: 'widget_public_profile_input_forbidden' }],
    });

    expect(resolveWidgetPublicSnapshotPresentationV1(translated!, descriptor)).toEqual({
      kind: 'store_published',
      widgetId: 'store_published',
      inputs: {},
    });
  });

  it('validates layout sizes, retains store_published on stored reads, and projects it without requiring private usage fields', () => {
    const layout = PublicProfileLayoutV1Schema.parse({
      v: 1,
      items: [{
        kind: 'widget',
        id: 'store-items',
        size: 'full',
        frameStyle: 'plain',
        presentation: { kind: 'store_published', widgetId: 'store_published', inputs: {} },
      }],
    });
    expect(PublicProfileLayoutV1StoredSchema.parse(JSON.parse(JSON.stringify(layout)))).toEqual(layout);
    expect(PublicProfileLayoutV1Schema.safeParse({
      v: 1,
      items: [{
        kind: 'widget',
        id: 'store-items',
        size: 'small',
        frameStyle: 'plain',
        presentation: { kind: 'store_published', widgetId: 'store_published', inputs: {} },
      }],
    }).success).toBe(false);

    const deps = resolvePublicProfileFieldDependencies(layout);
    expect([...deps.get('store-items') ?? []]).toEqual([]);

    const coverage = { status: 'partial' as const, method: 'mixed' as const };
    const snapshot = PublicProfileSnapshotV1Schema.parse({
      v: 1,
      computedAtMs: 10,
      period: { startMs: 1, endMs: 9, timeZoneOffsetMinutes: 0 },
      coverage,
      facts: {},
      fieldCoverage: {},
    });
    const allUsageOff = {
      ...DEFAULT_PUBLIC_PROFILE_POLICY_V1,
      fields: Object.fromEntries(Object.keys(DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields).map((key) => [key, false])) as typeof DEFAULT_PUBLIC_PROFILE_POLICY_V1.fields,
    };
    const projected = projectPublicProfile({
      context: {
        handle: 'creator',
        identity: {},
        service: { displayName: 'Happier', publicBaseUrl: 'https://happier.dev' },
        urls: {
          page: 'https://happier.dev/@creator',
          json: 'https://happier.dev/v1/public/profiles/creator',
          badgeBase: 'https://happier.dev/@creator/badge',
          card: 'https://happier.dev/@creator/card.svg',
          og: 'https://happier.dev/@creator/og.png',
          report: 'mailto:operator@happier.dev',
        },
      },
      metadata: {},
      snapshot,
      layout,
      policy: allUsageOff,
      appearance: { theme: 'auto', atmosphere: { source: 'none' } },
    });
    expect(projected?.layout.items).toHaveLength(1);
    expect(projected?.layout.items[0]).toMatchObject({
      kind: 'widget',
      id: 'store-items',
      presentation: { kind: 'store_published', widgetId: 'store_published', inputs: {} },
    });
  });
});
