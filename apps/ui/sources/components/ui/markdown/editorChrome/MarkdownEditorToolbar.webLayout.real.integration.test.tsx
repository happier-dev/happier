// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';

import { measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import type { MarkdownEditorController } from '@/components/ui/markdown/editor/markdownEditorTypes';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () =>
  (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock(),
);
vi.mock('@/text', async () =>
  (await import('@/dev/testkit/mocks/text')).createTextModuleMock(),
);

const { MarkdownEditorToolbar } = await import('./MarkdownEditorToolbar');

const CHIP_IDS = [
  'heading1',
  'heading2',
  'heading3',
  'bold',
  'italic',
  'strike',
  'code',
  'bulletList',
  'orderedList',
  'taskList',
  'blockquote',
  'codeBlock',
  'horizontalRule',
] as const;

// The toolbar's input contract: the editor surface publishes selection and takes commands.
const controller = {
  runCommand: () => {},
  subscribeSelection: () => () => {},
} as unknown as MarkdownEditorController;

it('wraps the inline toolbar so every formatting action stays in view beside the Rich | Raw switch', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    // A phone Description header: the toolbar's flexible slot beside the Rich | Raw switch, as the field lays them out.
    await act(async () =>
      root.render(
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'flex-end',
            width: 358,
            gap: 8,
          }}
        >
          <View testID="slot" style={{ flex: 1, minWidth: 0 }}>
            <MarkdownEditorToolbar
              controller={controller}
              variant="inline"
              testID="tb"
            />
          </View>
          <View style={{ width: 101, height: 34, flexShrink: 0 }} />
        </View>,
      ),
    );
    const layout = await measureWebLayout(host, {
      viewport: { width: 390, height: 700 },
    });
    const slot = layout.rect('slot');
    // Every key sits inside the slot, whole and pressable: none is cut at the slot's edge or left past it.
    for (const id of CHIP_IDS) {
      const chip = layout.rect(`tb:${id}`);
      expect(chip.left, id).toBeGreaterThanOrEqual(slot.left - 0.5);
      expect(chip.right, id).toBeLessThanOrEqual(slot.right + 0.5);
      expect(chip.receivesPointer, id).toBe(true);
    }
    // The keys that do not fit take a second line.
    const first = layout.rect(`tb:${CHIP_IDS[0]}`);
    const last = layout.rect(`tb:${CHIP_IDS[CHIP_IDS.length - 1]}`);
    expect(last.top).toBeGreaterThan(first.top);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
