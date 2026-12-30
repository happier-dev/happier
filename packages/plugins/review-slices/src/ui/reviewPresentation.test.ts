import { describe, expect, it } from 'vitest';
import { createPluginTestkit, createTestResourceInvocationContext } from '@happier-dev/plugin-sdk/testing';
import { PluginUiReviewContextV1Schema } from '@happier-dev/protocol/plugins/ui';
import { normalizePluginDeclarativeDocumentV1, PluginDeclarativeDocumentV1Schema } from '@happier-dev/protocol/plugins/contributions/ui';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { CLAWPATCH_PLUGIN } from '../manifest.js';
import { reviewPresentationResource } from './reviewPresentation.js';

describe('clawpatch contributed presentation', () => {
  it('renders the opened namespaced finding through its ordinary registered Resource', async () => {
    const plugin = await createPluginTestkit({ manifest: CLAWPATCH_PLUGIN.manifest, module: CLAWPATCH_PLUGIN });
    try {
      const resource = plugin.registration('resources', 'review-presentation');
      expect(resource, 'the ordinary engine must register its demanded presentation').toBeDefined();
      const review = PluginUiReviewContextV1Schema.parse({ kind: 'finding', reviewId: 'review-42', commentId: 'comment-3',
        namespace: CLAWPATCH_PLUGIN.manifest.id, extension: { featureId: 'auth', confidence: 'high',
          reproduction: 'Sign out, then reload the workspace.', suggestedRegressionTest: 'Preserve the signed-out result.' } });
      const bytes = await resource!.read(createTestResourceInvocationContext({ context: {
        kind: 'surface', mountInstanceKey: 'opened-finding', launchInput: null, target: { kind: 'app' }, review,
      } }));
      const document = PluginDeclarativeDocumentV1Schema.parse(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)));
      expect(JSON.stringify(document)).toContain('Sign out, then reload the workspace.');
      expect(JSON.stringify(document)).toContain('Preserve the signed-out result.');
      expect(JSON.stringify(document)).toContain('auth');

      const mounted = normalizePluginDeclarativeDocumentV1({
        pluginId: CLAWPATCH_PLUGIN.manifest.id, occurrenceId: 'finding-occurrence', actions: [], document,
        resourceContentTypes: { declaredContentType: reviewPresentationResource.contentType,
          returnedContentType: reviewPresentationResource.contentType },
      });
      const copy = mounted.nodes.find(node => node.kind === 'action' && 'hostAction' in node);
      if (!copy || !('hostAction' in copy) || !copy.hostAction) throw new Error('Opened finding offers no slice ID copy Action');
      expect(copy.label).toMatchObject({ key: 'bundledPlugins.reviewSlices.text.copySliceId' });
      expect(mounted.nodes).toContainEqual(expect.objectContaining({
        kind: 'group', title: expect.objectContaining({ key: 'bundledPlugins.reviewSlices.text.slice' }),
      }));
      const clipboard: string[] = [];
      const executor = createActionExecutor({
        clipboardWrite: async ({ text }) => { clipboard.push(text); return { status: 'copied' }; },
      } as ActionExecutorDeps);
      expect(await executor.execute(copy.hostAction, copy.input, { surface: 'ui', authority: 'present_user' }))
        .toEqual({ ok: true, result: { status: 'copied' } });
      expect(clipboard).toEqual(['auth']);
    } finally { await plugin.dispose(); }
  });

  it.each([
    { context: { kind: 'engineOptions', engineId: 'happier.review.clawpatch:clawpatch', profileId: 'review',
      options: { provider: 'native', model: 'review-model', featureIds: ['auth', 'checkout'] } },
      expected: ['native', 'review-model', 'auth, checkout'] },
  ])('renders demanded $context.kind content through the same Resource', async ({ context, expected }) => {
    const plugin = await createPluginTestkit({ manifest: CLAWPATCH_PLUGIN.manifest, module: CLAWPATCH_PLUGIN });
    try {
      const resource = plugin.registration('resources', 'review-presentation');
      expect(resource).toBeDefined();
      const bytes = await resource!.read(createTestResourceInvocationContext({ context: {
        kind: 'surface', mountInstanceKey: 'opened-review', launchInput: null, target: { kind: 'app' },
        review: PluginUiReviewContextV1Schema.parse(context),
      } }));
      const document = PluginDeclarativeDocumentV1Schema.parse(JSON.parse(typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes)));
      for (const value of expected) expect(JSON.stringify(document)).toContain(value);
    } finally { await plugin.dispose(); }
  });
});
