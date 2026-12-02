import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { RelationList } from '@happier-dev/plugin-ui/components';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { PUBLIC_TOOLCHAIN_COMPATIBILITY_V1 } from '@happier-dev/plugin-sdk/browser';
import type {
  PluginUiHostApi,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';

import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import { createSurfaceContextFixture } from '../../../../../../packages/plugin-sdk/src/ui/surfaceContext.fixture';
import { createPluginUiPrivatePresentationHost } from '@/components/plugins/surfaces/pluginUiPrivatePresentationHost';
import { ModalProvider } from '@/modal/ModalProvider';
import { WorkspaceBrowserPresentation } from './WorkspaceBrowserPresentation';

/**
 * A task's Blocked by chapter through the app's real menu host, its "Add a blocker" options handed lazily (a count and
 * a read), as the Triage detail hands them, held while the host's readiness is pending. The browser test presses Add once
 * on a fresh load.
 */
let reads = 0;
const SETTLES_AFTER_MS = 3_000;
const OPTIONS = [
  { id: 'b', label: 'Fix WebKit totals' },
  { id: 'c', label: 'Approval sheet keeps the old command after an edit' },
];

/**
 * The plugin host API at its boundary, for a page that never leaves the browser: the context, and a refusal for every
 * call this chapter never makes. (The package fixture imports the Node-only SDK testing entry, which a web graph refuses.)
 */
function browserHostApi(context: SurfaceContext): PluginUiHostApi {
  const known: Partial<PluginUiHostApi> = {
    version: () => ({
      apiVersion: PUBLIC_TOOLCHAIN_COMPATIBILITY_V1.ui.hostApiVersion,
      wireVersion: 1,
      methods: [],
    }),
    context: async () => context,
    watchContext: async () => ({ dispose() {} }),
    publishCurrentUiContext: () => undefined,
    diagnostic: () => undefined,
  };
  // A Proxy answers the remaining methods of a boundary this page does not exercise; the cast is that boundary's.
  return new Proxy(known, {
    get: (target, key) =>
      Reflect.get(target, key) ??
      (async () => {
        throw new Error(`Not offered here: ${String(key)}`);
      }),
  }) as PluginUiHostApi;
}

/** The chapter as a detail draws it: on the page's text edge, at a detail pane's width. */
const CHAPTER_STYLE = Object.freeze({ margin: HAPPIER_PAGE_METRICS.pageTextInsetPx, width: 600 });

/**
 * What delays a fresh detail's Add, as the live checks found it:
 * - `readiness` (delta 34): the detail holds its writes until the Machine host answers readiness (the Triage edit
 *   owner's `disabled`), a few seconds after the page draws.
 * - `lateRows` (delta 35): the list window, the picker's candidates, is still reading; the owner says so and its rows
 *   arrive a few seconds later.
 */
type BlockedByMode = 'readiness' | 'lateRows';

function BlockedBy({ mode }: Readonly<{ mode: BlockedByMode }>) {
  const context = React.useMemo(() => createSurfaceContextFixture(), []);
  const hostApi = React.useMemo(() => browserHostApi(context), [context]);
  const host = React.useMemo(
    () => createPluginUiPrivatePresentationHost(undefined),
    [],
  );
  // The test boundary's delay: whatever this mode waits for settles a few seconds after the page draws.
  const [settled, setSettled] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setSettled(true), SETTLES_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  const rowsKnown = mode !== 'lateRows' || settled;
  const choices = React.useMemo(
    () => ({
      count: rowsKnown ? OPTIONS.length : 0,
      read: () => {
        reads++;
        return rowsKnown ? OPTIONS : [];
      },
    }),
    [rowsKnown],
  );
  return (
    <PluginUiProvider hostApi={hostApi} context={context}>
      <PluginUiPresentationHostProviderInternal host={host}>
        <View style={CHAPTER_STYLE}>
          <RelationList
            testID="rel"
            accessibilityLabel="Blocked by"
            entries={[]}
            disabled={mode === 'readiness' && !settled}
            add={{ label: 'Add a blocker', choices, loading: !rowsKnown, onAdd: () => undefined }}
          />
        </View>
      </PluginUiPresentationHostProviderInternal>
    </PluginUiProvider>
  );
}

Object.assign(globalThis, {
  relationListAddBrowser: {
    readReads: () => reads,
    mount(mode: BlockedByMode = 'readiness') {
      createRoot(document.getElementById('root')!).render(
        <WorkspaceBrowserPresentation>
          <SafeAreaProvider
            initialMetrics={{
              frame: { x: 0, y: 0, width: innerWidth, height: innerHeight },
              insets: { top: 0, right: 0, bottom: 0, left: 0 },
            }}
          >
            <ModalProvider>
              <BlockedBy mode={mode} />
            </ModalProvider>
          </SafeAreaProvider>
        </WorkspaceBrowserPresentation>,
      );
    },
  },
});
