import { describe, expect, it } from 'vitest';
import { PluginUiViewV2Schema } from './v2.js';
import { projectPluginUiDeclarationEntriesV1 } from './declarationProjection.js';
import { parsePluginUiOpenResourceRequestV1, PluginUiOpenResourceIntentV1Schema, PluginUiResourceIntentV1Schema } from './resourceLinks.js';

it('opens an Artifact by identity without accepting a caller-selected Home or widening provider URL lookups', () => {
    const artifact = { kind: 'artifact', artifactId: 'review/one' };
    expect(PluginUiOpenResourceIntentV1Schema.parse(artifact)).toEqual(artifact);
    expect(PluginUiOpenResourceIntentV1Schema.safeParse({ ...artifact, serverId: 'other-home' }).success).toBe(false);
    expect(PluginUiResourceIntentV1Schema.safeParse(artifact).success).toBe(false);
    expect(PluginUiOpenResourceIntentV1Schema.parse({ kind: 'pullRequest', url: 'https://forge.test/org/repo/pull/1' }))
        .toEqual({ kind: 'pullRequest', url: 'https://forge.test/org/repo/pull/1' });
});

it('allows an ordinary HTTPS navigation intent without treating it as a forge URL or allowing script schemes', () => {
    const link = { kind: 'external_url', url: 'https://preview.example.com/' };
    expect(PluginUiOpenResourceIntentV1Schema.parse(link)).toEqual(link);
    expect(PluginUiResourceIntentV1Schema.safeParse(link).success).toBe(false);
    expect(PluginUiOpenResourceIntentV1Schema.safeParse({ ...link, url: 'javascript:alert(1)' }).success).toBe(false);
});

it('carries the opening control beside the intent, never inside a stored intent', () => {
    const resource = { kind: 'artifact', artifactId: 'work', presentation: 'share' } as const;
    const anchor = { rect: { x: 900, y: 12, width: 72, height: 32 }, viewport: { width: 1180, height: 760 } };
    expect(parsePluginUiOpenResourceRequestV1({ ...resource, anchor })).toEqual({ resource, anchor });
    expect(parsePluginUiOpenResourceRequestV1(resource)).toEqual({ resource });
    expect(PluginUiOpenResourceIntentV1Schema.safeParse({ ...resource, anchor }).success).toBe(false);
    expect(parsePluginUiOpenResourceRequestV1({ ...resource, anchor: { ...anchor, viewport: { width: 0, height: 760 } } })).toBeNull();
});

it.each(['schedule', 'check'] as const)('asks a live host for the %s form of a named Artifact, never as a stored link', presentation => {
    const resource = { kind: 'artifact', artifactId: 'view', presentation, name: 'Orders per day' } as const;
    expect(parsePluginUiOpenResourceRequestV1(resource)).toEqual({ resource });
    expect(parsePluginUiOpenResourceRequestV1({ ...resource, name: '' })).toBeNull();
    expect(PluginUiOpenResourceIntentV1Schema.safeParse(resource).success).toBe(false);
});

it('carries a Review publication launch only as a host request', () => {
    const resource = { kind: 'pullRequest', url: 'https://forge.test/org/repo/pull/1',
        publishReview: { reviewId: 'review', commentIds: ['first', 'third'] } };
    expect(parsePluginUiOpenResourceRequestV1(resource)).toEqual({ resource });
    expect(parsePluginUiOpenResourceRequestV1({ ...resource, publishReview: { ...resource.publishReview, extra: true } })).toBeNull();
    expect(PluginUiOpenResourceIntentV1Schema.safeParse(resource).success).toBe(false);
    expect(PluginUiResourceIntentV1Schema.safeParse(resource).success).toBe(false);
});

describe('SCM resource link contribution', () => {
  it('admits typed URL handlers only on the SCM inline seam', () => {
    const view = { id: 'scm', renderer: 'native', container: 'scmPullRequest', target: { kind: 'session' },
      resourceLinks: [{ kind: 'pullRequest', urlPattern: '^https://forge.example/[^/]+/[^/]+/pull/[0-9]+$', destination: 'resource-details' }] };
    expect(PluginUiViewV2Schema.safeParse(view).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse({ ...view, container: 'sessionSubagentLaunch' }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({ ...view, resourceLinks: [{ ...view.resourceLinks[0], kind: 'repository' }] }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({ ...view, resourceLinks: [{ ...view.resourceLinks[0], urlPattern: '[' }] }).success).toBe(false);
  });

  it('retains resource handlers through canonical declaration projection', () => {
    const pluginId = 'acme.forge';
    const resourceLinks = [{
      kind: 'pullRequest', urlPattern: '^https://forge.example/.+/pull/[0-9]+$',
      destination: { pluginId: 'happier.triage', localId: 'resource-details' },
    }];
    const entries = projectPluginUiDeclarationEntriesV1({ registry: {
      uiRenderersV2: [{ pluginId, identity: { pluginId, localId: 'native' }, definition: {
        id: 'native', kind: 'declarative', root: { kind: 'text', text: 'Resource' },
      } }],
      uiViewsV2: [{ pluginId, identity: { pluginId, localId: 'scm' }, definition: PluginUiViewV2Schema.parse({
        id: 'scm', renderer: 'native', container: 'scmPullRequest', target: { kind: 'session' }, resourceLinks,
      }) }],
    } });
    expect(entries['surfacePlacement:acme.forge:scm']).toHaveProperty('resourceLinks', resourceLinks);
  });
});
