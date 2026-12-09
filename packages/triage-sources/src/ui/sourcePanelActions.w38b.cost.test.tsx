// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import { Tabs, defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { useTriageReviewPublicationDraftV1 } from './sourcePanelActions.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let mounted: Awaited<ReturnType<typeof createPluginUiTestkit>> | undefined;
afterEach(async () => {
  await mounted?.dispose();
  mounted = undefined;
});

function countArrayReads<T>(arr: readonly T[]): { proxy: readonly T[]; reads: () => number } {
  let count = 0;
  const proxy = new Proxy(arr, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        count += 1;
      }
      return Reflect.get(target, prop, receiver);
    },
  });
  return { proxy, reads: () => count };
}

describe('useTriageReviewPublicationDraftV1 cost contract (W38-B)', () => {
  it('builds finding commands and reconciles checklist selection in O(F) instead of O(F^2)', async () => {
    const count = 300;
    const findings = Array.from({ length: count }, (_, i) => ({ id: `finding-${i}`, title: `Finding ${i}` }));
    const initialSelected = ['external-keep', ...findings.filter((_, i) => i % 2 === 0).map((f) => f.id)];
    const selectedTracked = countArrayReads(initialSelected);
    const nextSelected = findings.filter((_, i) => i % 2 === 1).map((f) => f.id);
    const nextTracked = countArrayReads(nextSelected);

    let applied: readonly string[] | undefined;
    let controller!: ReturnType<typeof useTriageReviewPublicationDraftV1<'comment'>>;

    function Probe() {
      controller = useTriageReviewPublicationDraftV1({
        open: true,
        selection: {
          findings,
          selectedIds: selectedTracked.proxy,
          setSelectedIds: (ids) => {
            applied = ids;
          },
        },
        verdictOptions: [{ value: 'comment', label: 'Comment' }],
        setVerdict: () => {},
        setSummary: () => {},
      });
      return null;
    }

    await act(async () => {
      mounted = await createPluginUiTestkit({
        identity: { instanceId: 'w38b-source-panel-actions', mountNonce: 'w38b-source-panel-actions-mount' },
        authorPlugin: { id: 'example.source', version: '0.0.0' },
        surface: defineUiSurface(() => <Tabs value="pub" ariaLabel="pub"><Tabs.Item value="pub" title="Pub"><Probe /></Tabs.Item></Tabs>),
        surfaceContext: createSurfaceContextFixture(),
        adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      });
    });

    await act(async () => {
      controller.setSelectedIds(nextTracked.proxy);
    });

    // Exact semantics preserved: unknown id retained at front, removed ids dropped, newly added ids appended in findings order.
    expect(applied).toEqual(['external-keep', ...nextSelected]);

    // On HEAD: selectedTracked.reads() > 30,000 (findingCommands) and nextTracked.reads() > 40,000 (setSelectedFromSheet).
    // After O(F) fix: both read linearly (< 1,500 reads each).
    expect(selectedTracked.reads()).toBeLessThanOrEqual(1_500);
    expect(nextTracked.reads()).toBeLessThanOrEqual(1_500);
  });
});
