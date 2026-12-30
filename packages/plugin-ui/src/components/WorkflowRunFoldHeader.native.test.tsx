import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { StyleSheet } from 'react-native';
import { expect, it, vi } from 'vitest';

import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { WorkflowRunFoldHeader } from './WorkflowRunFoldHeader.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';

vi.mock('react-native', () => ({
  Platform: { OS: 'ios', select: (options: { ios?: unknown; native?: unknown; default?: unknown }) => options.ios ?? options.native ?? options.default },
  Easing: { bezier: () => (value: number) => value },
  StyleSheet: {
    hairlineWidth: 0.5,
    create: (styles: unknown) => styles,
    flatten: (style: unknown) => Object.assign({}, ...[style].flat(Infinity).filter(Boolean)),
  },
  Pressable: 'Pressable',
  Text: 'Text',
  View: 'View',
}));

it('gives the native lifecycle its own untruncated text at a larger dark text scale', () => {
  const title = 'Review the complete accessibility, design and implementation of every Workflow step';
  function mount(textScale: number) {
    const context = createSurfaceContext({ platform: 'ios', colorScheme: 'dark', textScale });
    return <PluginUiProviderInternal context={context} hostApi={createHostApiStub(context)}>
      <WorkflowRunFoldHeader runId="waiting" disclosure={null}
        presentation={{ verb: title, details: ['12 turns', 'Needs you'], meta: null, statusDetailIndex: 1 }}
        onOpen={() => {}} openLabel="Open" />
    </PluginUiProviderInternal>;
  }
  let renderer!: ReactTestRenderer;
  act(() => { renderer = create(mount(1)); });
  try {
    const status = () => renderer.root.find(node => node.type === 'Text' && [node.props.children].flat().includes(' · Needs you'));
    const initialSize = StyleSheet.flatten(status().props.style).fontSize;
    act(() => renderer.update(mount(1.5)));
    const titleText = renderer.root.find(node => node.type === 'Text' && node.props.children === title);
    const statusText = status();
    expect(statusText.props.numberOfLines).toBeUndefined();
    expect(StyleSheet.flatten(statusText.props.style)).toMatchObject({ fontSize: initialSize * 1.5, flexShrink: 0 });
    for (let ancestor = statusText.parent; ancestor; ancestor = ancestor.parent) {
      expect(ancestor.props.numberOfLines).toBeUndefined();
    }
    const titleAncestors = [];
    for (let ancestor = titleText.parent; ancestor; ancestor = ancestor.parent) {
      titleAncestors.push(ancestor.props.numberOfLines);
    }
    expect(titleAncestors).toContain(1);
  } finally { act(() => renderer.unmount()); }
});
