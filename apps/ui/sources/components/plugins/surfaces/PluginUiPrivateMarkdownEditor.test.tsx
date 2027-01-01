import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { MarkdownEditor, MarkdownEditorModeToggle, useMarkdownEditorModeControl } from '@happier-dev/plugin-ui';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { MarkdownEditModeMenu } from '@/components/ui/markdown/editorChrome/MarkdownEditModeMenu';
import { MarkdownEditorToolbar } from '@/components/ui/markdown/editorChrome/MarkdownEditorToolbar';
import { CorePluginUiPresentationScope } from './CorePluginUiPresentationScope';
import { PluginUiPrivateMarkdownEditor } from './PluginUiPrivateMarkdownEditor';
import { settingsDefaults } from '@/sync/domains/settings/settings';
import { storage } from '@/sync/domains/state/storageStore';

// Select the browser's rich-eligibility owner (the Tiptap round trip), as Metro does on web.
vi.mock(
  '@/components/ui/markdown/editor/core/eligibility/richEligibility',
  async () => import('@/components/ui/markdown/editor/core/eligibility/richEligibility.web'),
);
// The packaged native TipTap runtime asset is a Metro/Expo bundler boundary.
vi.mock('@/components/ui/markdown/editor/bridge/tiptapWebViewBundle.generated', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/ui/markdown/editor/bridge/tiptapWebViewBundle.generated')>()),
  requireTiptapWebViewBundleAsset: () => 'tiptap-native-test-asset',
}));
vi.mock('expo-asset', async (importOriginal) => {
  const actual = await importOriginal<typeof import('expo-asset')>();
  return {
    ...actual,
    Asset: Object.assign(Object.create(actual.Asset), {
      fromModule: (asset: unknown) => (
        asset === 'tiptap-native-test-asset'
          ? { localUri: 'file:///app/assets/tiptap-native-test-asset', downloadAsync: async () => {} }
          : actual.Asset.fromModule(asset as Parameters<typeof actual.Asset.fromModule>[0])
      ),
    }),
  };
});

describe('plugin-ui MarkdownEditor renders through the app Markdown editor', () => {
  beforeEach(async () => {
    const { File } = await import('expo-file-system');
    const runtime = new File('file:///app/assets/tiptap-native-test-asset');
    if (!runtime.exists) await runtime.write(new TextEncoder().encode('/* test tiptap runtime */'));
    const { loadTiptapWebViewRuntime } = await import('@/components/ui/markdown/editor/bridge/tiptapWebViewRuntime');
    await loadTiptapWebViewRuntime();
  });
  afterEach(standardCleanup);

  it('mounts the host editor with the plugin value, returns edits, and reseeds on a value it did not emit', async () => {
    const edits: string[] = [];
    function Author(props: Readonly<{ value: string }>) {
      const [value, setValue] = React.useState(props.value);
      React.useEffect(() => setValue(props.value), [props.value]);
      return (
        <MarkdownEditor
          accessibilityLabel="Notes"
          placeholder="Add notes…"
          presentation="document"
          value={value}
          onChange={(next) => {
            edits.push(next);
            setValue(next);
          }}
        />
      );
    }
    const tree = (value: string) => (
      <CorePluginUiPresentationScope>
        <Author value={value} />
      </CorePluginUiPresentationScope>
    );
    const screen = await renderScreen(tree('# Plan'));
    try {
      const field = async () => {
        // The editor graph loads on demand, as the diff viewer's does.
        await vi.waitFor(async () => {
          await flushHookEffects();
          expect(screen.tree.root.findAllByType(PluginUiPrivateMarkdownEditor).length).toBeGreaterThan(0);
        });
        const fields = screen.tree.root.findAllByType(MarkdownCodeEditorField);
        expect(
          fields,
          'the app Markdown editor, not a plugin text field',
        ).toHaveLength(1);
        return fields[0]!;
      };
      const mounted = await field();
      expect(mounted.props.value).toBe('# Plan');
      expect(mounted.props.language).toBe('markdown');
      expect(
        mounted.props.presentation,
        'a document is the page, unframed',
      ).toBe('canvas');
      const firstSeed = mounted.props.resetKey;

      await act(async () => {
        mounted.props.onChange('# Plan\n\n- ship it');
      });
      expect(edits, 'an edit reaches the plugin').toEqual([
        '# Plan\n\n- ship it',
      ]);
      const echoed = await field();
      expect(echoed.props.value).toBe('# Plan\n\n- ship it');
      expect(
        echoed.props.resetKey,
        'its own edit never reseeds the editor',
      ).toBe(firstSeed);

      await screen.update(tree(''));
      await flushHookEffects();
      const cleared = await field();
      expect(cleared.props.value).toBe('');
      expect(
        cleared.props.resetKey,
        'a value the editor did not emit reseeds it',
      ).not.toBe(firstSeed);
    } finally {
      await screen.unmount();
    }
  });

  it('writes a document without a toolbar, keeps its slash menu, and draws its Rich / Raw choice where the author puts it', async () => {
    function Author() {
      const [value, setValue] = React.useState('# Plan');
      const modeControl = useMarkdownEditorModeControl();
      return (
        <>
          <MarkdownEditor accessibilityLabel="Notes" presentation="document" value={value} onChange={setValue} modeControl={modeControl} />
          <MarkdownEditorModeToggle control={modeControl} testID="footer-mode" />
        </>
      );
    }
    storage.setState((state) => ({ settings: { ...state.settings, ...settingsDefaults } }));
    const screen = await renderScreen(
      <CorePluginUiPresentationScope>
        <Author />
      </CorePluginUiPresentationScope>,
    );
    // The rich editor is the one that hosts the slash menu.
    const slashMenus = () => screen.tree.root.findAll((node) => node.props.testID === 'markdown-slash-menu');
    try {
      await vi.waitFor(async () => {
        await flushHookEffects();
        expect(slashMenus().length, 'the rich document keeps its slash menu').toBeGreaterThan(0);
        // The editor offers its mode choice once it has read the document; the toggle follows it.
        expect(screen.tree.root.findAllByType(MarkdownEditModeMenu), 'the one mode choice is where the author placed it').toHaveLength(1);
      }, { timeout: 10_000 });
      expect(screen.tree.root.findAllByType(MarkdownEditorToolbar), 'a document has no formatting toolbar').toHaveLength(0);
      const field = screen.tree.root.findByType(MarkdownCodeEditorField);
      expect(field.findAllByType(MarkdownEditModeMenu), 'the mode choice is not drawn above the text').toHaveLength(0);
      const toggles = screen.tree.root.findAllByType(MarkdownEditModeMenu);
      expect(toggles[0]!.props.mode, 'it shows the editor\'s own mode').toBe('rich');
    } finally {
      await screen.unmount();
    }
  });
});
