// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface, List, useListMultiSelectionController } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { PluginUiPresentationHostProviderInternal, type PluginUiPresentationHost } from '../../../../../plugin-ui/src/presentationHost/context.js';
import { TriageBulkActionBar } from './BulkActionBar.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let fixture: PluginUiTestkit | undefined;
afterEach(async () => { await fixture?.dispose(); fixture = undefined; });

// Icons are a genuine host renderer boundary. The selection and bar beneath it remain real.
const iconHost: PluginUiPresentationHost = {
  renderMarkdown: () => null, renderCodeBlock: () => null, renderPopover: () => null,
  renderIcon: ({ name }) => <span data-icon-token={name} />,
};

it('distinguishes Pin from Unpin by glyph in the selection bar', async () => {
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'pin-glyphs', mountNonce: 'pin-glyphs' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => {
        const store = useListMultiSelectionController({ scopeKey: 'entries', rows: 'collection' });
        React.useEffect(() => { store.replaceWith('task'); }, [store]);
        return <PluginUiPresentationHostProviderInternal host={iconHost}>
          <List items={['task']} keyForItem={item => item} accessibilityLabel="Tasks"
            selection={{ multiple: { store } }} renderItem={item => <List.Item title={item} />}
            footer={<TriageBulkActionBar actions={[]} selectedWorkflowSubjects={() => []}
              destinationUnavailableReason={() => null} phase={{ kind: 'idle' }} selectedActionId={null}
              retryable={false} onRun={() => undefined} onRetry={() => undefined} onCancel={() => undefined}
              onDismiss={() => store.exit()} pins={{ busy: false, unavailableReason: null, onRun: () => undefined }} />} />
        </PluginUiPresentationHostProviderInternal>;
      }), surfaceContext: createSurfaceContextFixture(),
      adapter: createPluginUiRnwSemanticSurfaceAdapter(), handlers: {},
    });
  });
  const glyph = (name: string) => document.querySelector(`[aria-label="${name} selected"] [data-icon-token]`)?.getAttribute('data-icon-token');
  expect(glyph('Pin')).toBe('pin');
  expect(glyph('Unpin')).toBe('close');
});
