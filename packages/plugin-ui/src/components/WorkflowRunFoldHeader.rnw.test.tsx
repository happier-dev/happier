import { act, useState, type ComponentType } from 'react';
import { Text, View, type LayoutChangeEvent } from 'react-native';
import { describe, expect, it, vi } from 'vitest';

import * as PluginUi from '@happier-dev/plugin-ui/components';
import { PluginUiProviderInternal } from './PluginUiProvider.js';
import { mountThroughReactNativeWeb } from '../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../surfaceFixture.testSupport.js';

describe('public Workflow Run band', () => {
  it('keeps disclosure, exact Run navigation and controls independent on the public surface', async () => {
    const Band = (PluginUi as typeof PluginUi & {
      WorkflowRunFoldHeader?: ComponentType<{
        runId: string;
        presentation: { verb: string; details: readonly string[]; meta: string | null };
        disclosure: { expanded: boolean; headerProps: { onPress(): void; accessibilityRole: 'button'; accessibilityState: { expanded: boolean } } } | null;
        onOpen: (() => void) | null;
        openLabel: string;
      }>;
    }).WorkflowRunFoldHeader;
    const context = createSurfaceContext();
    let opened: string | null = null;
    function Surface() {
      const [expanded, setExpanded] = useState(false);
      return <PluginUiProviderInternal context={context} hostApi={createHostApiStub(context)}>
        {Band ? <Band runId="run-a" presentation={{ verb: 'Review', details: ['Running'], meta: null }}
          disclosure={{ expanded, headerProps: { onPress: () => setExpanded(value => !value), accessibilityRole: 'button', accessibilityState: { expanded } } }}
          onOpen={() => { opened = 'run-a'; }} openLabel="Open" /> : null}
      </PluginUiProviderInternal>;
    }
    const view = mountThroughReactNativeWeb(<Surface />);
    try {
      const toggle = () => view.container.querySelector<HTMLElement>('[data-testid="workflow-run-fold-toggle:run-a"]');
      const open = () => view.container.querySelector<HTMLElement>('[data-testid="workflow-run-fold-open:run-a"]');
      expect(toggle(), 'the public Run presentation must render').not.toBeNull();
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      act(() => open()!.click());
      expect(opened).toBe('run-a');
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false');
      act(() => toggle()!.click());
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true');
      expect(opened).toBe('run-a');
    } finally { view.unmount(); }
  });
});

describe('Workflow Run band lifecycle', () => {
  const title = 'Review the complete accessibility, design and implementation of every Workflow step';
  const status = 'Needs you';

  it.each([
    { width: 900, textScale: 1, details: [status, 'One step in progress'], statusDetailIndex: 0 },
    { width: 340, textScale: 1.5, details: ['12 turns', status], statusDetailIndex: 1 },
  ])('keeps the lifecycle visible in a closed $width px row with controls', ({ width, textScale, details, statusDetailIndex }) => {
    const context = createSurfaceContext({ colorScheme: 'dark', textScale });
    const onOpen = vi.fn();
    const onToggle = vi.fn();
    const presentation = { verb: title, details, meta: 'When a turn ends', statusDetailIndex };
    const view = mountThroughReactNativeWeb(
      <PluginUiProviderInternal context={context} hostApi={createHostApiStub(context)}>
        <PluginUi.WorkflowRunFoldHeader
          runId="waiting"
          presentation={presentation}
          disclosure={{ expanded: false, headerProps: { onPress: onToggle, accessibilityRole: 'button', accessibilityState: { expanded: false } } }}
          onOpen={onOpen}
          openLabel="Open"
          actions={<View testID="run-actions"><Text>Another round</Text></View>}
        />
      </PluginUiProviderInternal>,
    );
    try {
      const toggle = view.container.querySelector<HTMLElement>('[data-testid="workflow-run-fold-toggle:waiting"]')!;
      const open = () => view.container.querySelector<HTMLElement>('[data-testid="workflow-run-fold-open:waiting"]')!;
      const measure = (element: HTMLElement, width: number) => {
        const { __reactLayoutHandler } = element as HTMLElement & { __reactLayoutHandler: (event: LayoutChangeEvent) => void };
        act(() => __reactLayoutHandler({ nativeEvent: { layout: { x: 0, y: 0, width, height: 36 } } }));
      };
      measure(open().parentElement!, 170);
      measure(toggle.parentElement!.parentElement!, width);
      const words = Array.from(toggle.querySelectorAll<HTMLElement>('*'));
      const titleText = words.find((node) => node.childElementCount === 0 && node.textContent === title)!;
      const statusText = words.filter((node) => node.textContent?.includes(status)).at(-1)!;
      const clippingAncestor = (node: HTMLElement) => {
        for (let current: HTMLElement | null = node; current && current !== toggle; current = current.parentElement) {
          if (getComputedStyle(current).overflow === 'hidden') return current;
        }
        return null;
      };
      expect(toggle.getAttribute('aria-label')).toBe([title, ...details].join(' · '));
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(titleText.parentElement?.contains(statusText)).toBe(false);
      if (width === 900) expect(clippingAncestor(titleText)).not.toBeNull();
      expect(clippingAncestor(statusText)).toBeNull();
      // Beside the title in a wide row; on its own line under it in a narrow one.
      expect(getComputedStyle(statusText.parentElement!).flexDirection).toBe(width === 900 ? 'row' : 'column');
      expect(view.container.querySelector('[data-testid="run-actions"]')).not.toBeNull();
      act(() => open().click());
      expect(onOpen).toHaveBeenCalledOnce();
      expect(onToggle).not.toHaveBeenCalled();
    } finally { view.unmount(); }
  });
});
