import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import { browserFixtureResolution } from './browserFixtureResolution.mjs';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));

/** What a reader sees of the foot: each key hint's visible part, and whether each fact of the status is cut. */
function readFoot() {
  const hints = document.querySelector('[data-testid="tasks:hints"]');
  const box = hints.getBoundingClientRect();
  const drawn = [...hints.children].filter(hint => hint.textContent !== '').map((hint) => {
    const own = hint.getBoundingClientRect();
    const width = Math.max(0, Math.min(own.right, box.right) - Math.max(own.left, box.left));
    const height = Math.max(0, Math.min(own.bottom, box.bottom) - Math.max(own.top, box.top));
    return { words: hint.textContent, seen: width * height === 0 ? 'none' : width >= own.width - 1 && height >= own.height - 1 ? 'whole' : 'part' };
  });
  const cut = [...document.querySelectorAll('[data-testid="tasks:footer"] *')]
    .filter(node => node.children.length === 0 && !hints.contains(node) && node.scrollWidth > node.clientWidth + 1)
    .map(node => node.textContent);
  return { drawn, cut, keptForHints: Math.round(box.width) };
}

test('the foot of a list beside its detail draws each key hint whole or not at all', async (t) => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(repositoryRoot, 'packages/plugin-ui'),
      sourcefile: 'collectionFooter.browser.fixture.tsx',
      loader: 'tsx',
      contents: `
        import { createRoot } from 'react-dom/client';
        import { Collection } from './src/components/Collection.tsx';
        import { useHappierCollection } from './src/presentation/collection/useCollection.ts';
        import { Text } from './src/components/Text.tsx';
        import { PluginUiProviderInternal } from './src/components/PluginUiProvider.tsx';
        import { createSurfaceContextFixture } from '../plugin-sdk/src/ui/surfaceContext.fixture.ts';

        const hostApi = {
          version: () => ({ methods: [] }),
          watchContext: async () => ({ dispose() {} }),
          readResource: async () => { throw new Error('This fixture needs no Resources'); },
        };
        const items = ['New checkout', 'Small job', 'Five starts'];
        const more = { kind: 'partial', continuations: [{ key: 'entries', label: 'Load more', load() {} }] };
        const anatomy = { columnTitles: { title: 'Task' }, glyph: () => null, title: item => item, accessibilityLabel: item => item };

        function Tasks() {
          const model = useHappierCollection({ items, keyOf: item => item, openKey: 'New checkout', onOpenChange() {}, window: more });
          return <Collection model={model} anatomy={anatomy} accessibilityLabel="Tasks" presentation="list" detail="auto"
            minListWidth={240} minDetailWidth={400} preferredListRatio={0.4} listWidthPx={window.listWidth}
            renderDetail={key => <Text>{key}</Text>}
            windowStatement={['5 loaded', 'Happier tasks may have more']}
            testID="tasks" />;
        }

        createRoot(document.getElementById('root')).render(
          <PluginUiProviderInternal hostApi={hostApi} context={createSurfaceContextFixture()}><Tasks /></PluginUiProviderInternal>,
        );
      `,
    },
    bundle: true, write: false, jsx: 'automatic', conditions: ['happier-source', 'browser'],
    define: { 'process.env.NODE_ENV': '"production"' },
    ...browserFixtureResolution,
  });

  const browser = await chromium.launch({ headless: true });
  const open = async (listWidth) => {
    const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
    await page.setContent('<div id="root" style="height:800px;width:1600px;display:flex;flex-direction:column"></div>');
    await page.evaluate((width) => { window.listWidth = width; }, listWidth);
    await page.addScriptTag({ content: outputFiles[0].text });
    await page.getByTestId('tasks:hints').waitFor({ state: 'attached' });
    const foot = await page.evaluate(readFoot);
    t.diagnostic(`${listWidth}: ${JSON.stringify(foot)}`);
    await page.close();
    return foot;
  };
  try {
    for (const width of [260, 380, 410, 460]) {
      const { drawn, cut } = await open(width);
      assert.ok(drawn.length > 0);
      assert.deepEqual(drawn.filter(hint => hint.seen === 'part'), [], `at ${width}`);
      // The status gives up its words only where the hints left it no room to take.
      if (width >= 410) assert.deepEqual(cut, [], `at ${width}`);
    }
    const wide = await open(700);
    assert.deepEqual(wide.drawn.map(hint => hint.seen), wide.drawn.map(() => 'whole'));
    assert.deepEqual(wide.cut, []);
  } finally {
    await browser.close();
  }
});
