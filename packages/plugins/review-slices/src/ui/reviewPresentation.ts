import type { PluginDynamicResourceRuntime } from '@happier-dev/plugin-sdk/resources';
import { definePluginDeclarativeDocumentV1, PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1 } from '@happier-dev/plugin-sdk/ui';
import type { PluginUiDeclarativeNodeV2, PluginUiJsonObjectV1 } from '@happier-dev/plugin-sdk/ui';

function panelText(key: string, fallback: string) {
  return { key: `bundledPlugins.reviewSlices.text.${key}`, fallback };
}

/** The Resource reads only the demanded context; execution and Review access stay with their owners. */
const runtime: PluginDynamicResourceRuntime = {
  read({ context }) {
    const review = context.kind === 'surface' ? context.review : undefined;
    const children: PluginUiDeclarativeNodeV2[] = [];
    if (review?.kind === 'finding' && review.namespace === 'happier.review.clawpatch') {
      const evidence = review.extension !== null && typeof review.extension === 'object' && !Array.isArray(review.extension)
        // Array.isArray's type predicate does not eliminate readonly JSON arrays.
        ? review.extension as PluginUiJsonObjectV1 : {};
      for (const [field, label] of [
        ['featureId', panelText('slice', 'Slice')],
        ['confidence', panelText('confidence', 'Confidence')],
        ['reproduction', panelText('reproduction', 'Reproduction')],
        ['whyTestsDoNotAlreadyCoverThis', panelText('existingCoverage', 'Existing coverage')],
        ['suggestedRegressionTest', panelText('regressionTest', 'Regression test')],
        ['minimumFixScope', panelText('minimumFix', 'Minimum fix')],
      ] as const) {
        const value = evidence[field];
        if (typeof value === 'string' && value.length > 0) children.push({ kind: 'group', title: label,
          children: [{ kind: 'text', text: value }] });
      }
      if (typeof evidence.featureId === 'string' && evidence.featureId.length > 0) {
        children.push({
          kind: 'action',
          hostAction: 'clipboard.write',
          label: panelText('copySliceId', 'Copy slice ID'),
          input: { text: evidence.featureId },
        });
      }
    } else if (review?.kind === 'engineOptions') {
      children.push({ kind: 'text', text: panelText('costNotReported', 'clawpatch does not report review cost.') });
      for (const [field, label] of [
        ['provider', panelText('nativeProvider', 'Native provider')],
        ['model', panelText('model', 'Model')],
        ['featureIds', panelText('selectedSliceIds', 'Selected slice IDs')],
      ] as const) {
        const value = review.options[field];
        const display = Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').join(', ')
          : typeof value === 'string' ? value : '';
        if (display) children.push({ kind: 'status', label, value: display });
      }
    }
    return JSON.stringify(definePluginDeclarativeDocumentV1({ version: 1, root: { kind: 'stack', gap: 'medium', children } }));
  },
  // Context changes are pushed by the existing surface Resource binding; there is no background source.
  observe() { return { dispose() {} }; },
};

export const reviewPresentationResource = {
  source: 'dynamic' as const, kind: 'config' as const, contentType: PLUGIN_DECLARATIVE_DOCUMENT_CONTENT_TYPE_V1,
  // The declarative-document media contract requires an explicit Resource ceiling of at most 512 KiB.
  maxBytes: 512 * 1024,
  scope: 'surface' as const, execution: { target: 'daemon' as const }, runtime,
};
