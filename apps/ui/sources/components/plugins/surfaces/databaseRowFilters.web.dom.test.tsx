/**
 * @vitest-environment jsdom
 */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

import type { DatabaseFilterV1 } from '@happier-dev/plugin-sdk/database';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';

import { PluginUiPresentationHostProviderInternal } from '../../../../../../packages/plugin-ui/src/presentationHost/context';
import {
  createHostApiStub,
  createSurfaceContext,
} from '../../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';

import { RowFilters } from '../../../../../../packages/plugins/database-workbench/src/ui/surface/RowFilters';
import { createPluginUiPrivatePresentationHost } from './pluginUiPrivatePresentationHost';

(
  globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

// The Workbench filter's menu is checked and drawn by the App, which a stubbed host does not do (DBW-FIXREVIEW-B49 F1).
const viewport = vi.hoisted(() => ({ width: 390, height: 844 }));

vi.mock('react-native', async () => {
  const actual =
    await vi.importActual<typeof import('react-native-web')>(
      'react-native-web',
    );
  return {
    ...actual,
    Platform: {
      ...actual.Platform,
      OS: 'web',
      select: <T,>(
        values: Readonly<{
          web?: T;
          default?: T;
          native?: T;
          ios?: T;
          android?: T;
        }>,
      ) =>
        values.web ??
        values.default ??
        values.native ??
        values.ios ??
        values.android,
    },
    useWindowDimensions: () => ({ ...viewport, scale: 1, fontScale: 1 }),
    Dimensions: {
      get: () => ({ ...viewport, scale: 1, fontScale: 1 }),
      addEventListener: () => ({ remove: () => {} }),
    },
  };
});

vi.mock('react-native-unistyles', async () => {
  const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
  return createUnistylesMock();
});

vi.mock('@/components/markdown/MarkdownView', () => ({
  MarkdownView: () => null,
}));
vi.mock('@/components/ui/code/blocks/CodeBlockView', () => ({
  CodeBlockView: () => null,
}));

vi.mock('@/utils/web/radixCjs', async () => {
  const { createRadixCjsRealModule } =
    await import('@/dev/testkit/mocks/radixCjs');
  return await createRadixCjsRealModule();
});

vi.mock('@/utils/web/reactDomCjs', async () => {
  const ReactDOM = await import('react-dom');
  return { requireReactDOM: () => ReactDOM };
});

vi.mock('react-native-keyboard-controller', () => ({
  KeyboardAvoidingView: (
    props: React.PropsWithChildren<Record<string, unknown>>,
  ) => React.createElement('div', props, props.children),
}));

const columns = [
  { name: 'status', typeLabel: 'invoice_status', kind: 'text', allowedValues: ['open', 'paid', 'void'] },
  { name: 'plan', typeLabel: 'plan_name', kind: 'text', allowedValues: ['free', 'team'] },
] as const;

const pause = async () => { await act(async () => { await new Promise(resolve => setTimeout(resolve, 60)); }); };

async function press(name: string): Promise<void> {
  const control = await vi.waitFor(() => {
    const found = [...document.querySelectorAll<HTMLElement>('[role="button"],[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"],[role="checkbox"],[role="radio"],[role="option"]')]
      .filter(node => (node.getAttribute('aria-label') ?? node.textContent ?? '').startsWith(name)).at(-1);
    if (!found) throw new Error(`No control named ${name}`);
    return found;
  });
  await act(async () => { control.click(); });
  await pause();
}

it('opens Filter on a table with two enum columns and applies the values checked for the second', async () => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 200, 40));
  const onChange = vi.fn<(next: DatabaseFilterV1 | undefined) => void>();
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const context = createSurfaceContext();
  const host = createPluginUiPrivatePresentationHost(undefined);
  try {
    await act(async () => {
      root.render(
        <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
          <PluginUiPresentationHostProviderInternal host={host}>
            <RowFilters columns={columns} conditions={undefined} onChange={onChange} />
          </PluginUiPresentationHostProviderInternal>
        </PluginUiProvider>,
      );
    });
    await press('Filter');
    await press('plan');
    await press('is…');
    await press('team');
    await press('free');
    expect(onChange).not.toHaveBeenCalled();
    await press('Add filter');
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledExactlyOnceWith({ kind: 'or', filters: ['free', 'team'].map(value => (
      { kind: 'comparison', column: 'plan', operator: 'eq', value: { type: 'text', value } })) }));
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});
