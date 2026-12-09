import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium, webkit } from 'playwright';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
const uiPackage = name => dirname(requireUi.resolve(`${name}/package.json`));

async function bundleFixture() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(repositoryRoot, 'packages/plugin-ui'),
      sourcefile: 'orderedCollection.browser.fixture.tsx',
      loader: 'tsx',
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { PageCollectionVirtualizer } from './src/presentation/collection/pageCollectionVirtualizer.tsx';

        const scroller = document.getElementById('scroller');
        const listeners = new Set();
        let viewport = { top: 0, bottom: 160 };
        const position = top => {
          scroller.scrollTop = top;
          viewport = { top: scroller.scrollTop, bottom: scroller.scrollTop + 160 };
          for (const listener of listeners) listener();
        };
        scroller.addEventListener('scroll', () => position(scroller.scrollTop));
        const tracker = {
          getWindow: () => viewport,
          getVisibleWindow: () => viewport,
          subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
          measureSpan: async () => ({ top: 0 }),
          getLayoutRevision: () => 0,
          invalidateLayout() {},
          scrollToOffset: position,
        };
        const ids = Array.from({ length: 40 }, (_, index) => String(index));
        const retainedKeys = new Set(['0']);
        const keyForItem = id => id;
        const rowHeight = () => 40;
        const noHandle = () => {};
        function Fixture() {
          const [rows, setRows] = useState(ids);
          const [width, setWidth] = useState(520);
          const [expanded, setExpanded] = useState(false);
          window.reorder = () => setRows([ids[1], ids[0], ...ids.slice(2)]);
          window.expand = () => setExpanded(true);
          window.resize = () => setWidth(200);
          window.position = position;
          const renderItem = id => <div style={{ height: id === '0' && expanded ? 64 : 40 }}>
            <button data-testid={id + '-open'}>Open</button>
            <button data-testid={id + '-action'}>Processes</button>
          </div>;
          return <div style={{ width }}><PageCollectionVirtualizer
            request={{ kind: 'flat', role: 'group', items: rows, keyForItem, renderItem, onHandle: noHandle }}
            geometry={{ width, rowHeight, defaultRowHeight: 40, headerHeight: 0,
              orderedColumns: { gap: 10, minColumnWidth: 140, stackedGap: 10 } }}
            tracker={tracker} retainedKeys={retainedKeys} tabStopKey={null} /></div>;
        }
        createRoot(document.getElementById('root')).render(<Fixture />);
      `,
    },
    bundle: true, write: false, jsx: 'automatic', conditions: ['happier-source', 'browser'],
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { react: uiPackage('react'), 'react-dom': uiPackage('react-dom'),
      'react-native': uiPackage('react-native-web'),
      'react-native-svg': requireUi.resolve('react-native-svg/lib/module/elements.web.js') },
  });
  return outputFiles[0].text;
}

async function mount(t, browser, fixture) {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent('<input id="editor" aria-label="Editor"><div id="scroller" style="height:160px;overflow:auto"><div id="root"></div></div>');
  await page.addScriptTag({ content: fixture });
  await page.getByTestId('0-open').waitFor();
  return page;
}

for (const [name, engine] of [['Chromium', chromium], ['WebKit', webkit]]) {
  test(`ordered Collection keeps the moved control focused in ${name}`, async t => {
    if (name === 'WebKit' && !existsSync(engine.executablePath())) return t.skip('Playwright WebKit is unavailable');
    const fixture = await bundleFixture();
    const browser = await engine.launch().catch(error => {
      if (name === 'WebKit' && error.message.includes('Host system is missing dependencies')) {
        t.skip('Playwright WebKit host dependencies are unavailable');
        return null;
      }
      throw error;
    });
    if (browser === null) return;
    t.after(() => browser.close());
    for (const control of ['open', 'action', 'editor']) {
      await t.test(control, async t => {
        const page = await mount(t, browser, fixture);
        const rowControl = page.getByTestId(control === 'editor' ? '0-action' : `0-${control}`);
        const element = await rowControl.elementHandle();
        await rowControl.focus();
        if (control === 'editor') await page.getByRole('textbox', { name: 'Editor' }).focus();
        await element.evaluate(node => {
          const row = node.closest('[data-collection-row]');
          const parent = row.parentNode;
          const insert = parent.insertBefore;
          // Exercise a host's physical move after the React commit. React DOM itself can
          // restore selection for moves performed synchronously inside its commit.
          parent.insertBefore = function (child, before) {
            if (child === row && child.parentNode === this) {
              queueMicrotask(() => {
                child.remove();
                insert.call(this, child, before);
                window.movedFocusedRow = true;
              });
              return child;
            }
            return insert.call(this, child, before);
          };
          window.reorder();
        });
        await page.waitForFunction(() => document.querySelector('[data-collection-row]')?.dataset.collectionRow === '1');
        assert.equal(await page.evaluate(() => window.movedFocusedRow), true);
        assert.equal(await element.evaluate((node, editing) => document.activeElement === (editing
          ? document.getElementById('editor') : node), control === 'editor'), true);
        assert.equal(await element.evaluate(node => node.isConnected), true);
      });
    }
  });
}

test('ordered Collection keeps the reading edge after a measured disclosure and reflow', async t => {
  const fixture = await bundleFixture();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await mount(t, browser, fixture);
  const position = () => page.locator('#scroller').evaluate(node => ({
    offset: node.scrollTop,
    inset: node.getBoundingClientRect().top - node.querySelector('[data-collection-row="1"]').getBoundingClientRect().top,
  }));
  await page.evaluate(() => window.position(53));
  await page.waitForFunction(() => document.getElementById('scroller').scrollTop === 53);
  assert.deepEqual(await position(), { offset: 53, inset: 13 });
  await page.evaluate(() => window.expand());
  await page.waitForFunction(() => document.querySelector('[data-collection-row="0"]').getBoundingClientRect().height === 64);
  await page.waitForFunction(() => document.querySelector('[data-collection-row="1"]').style.top === '64px');
  assert.deepEqual(await position(), { offset: 77, inset: 13 });
  await page.evaluate(() => window.resize());
  await page.waitForFunction(() => document.querySelector('[data-collection-row="20"]') === null);
  // RNW remeasures the expanded row after its width changes.
  await page.waitForFunction(() => document.querySelector('[data-collection-row="1"]').style.top === '64px');
  assert.deepEqual(await position(), { offset: 77, inset: 13 });
});
