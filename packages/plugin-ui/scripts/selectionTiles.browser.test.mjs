import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
const uiPackage = name => dirname(requireUi.resolve(`${name}/package.json`));

async function bundleFixture() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(root, 'packages/plugin-ui'),
      sourcefile: 'selectionTiles.browser.fixture.tsx',
      loader: 'tsx',
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { HappierSelectionTiles } from './src/presentation/form/SelectionTiles.tsx';
        import { PluginUiScrollActivityProvider } from './src/presentationHost/scrollActivity.ts';

        const scroller = document.getElementById('scroller');
        const listeners = new Set();
        let viewport = { top: 0, bottom: scroller.clientHeight };
        scroller.addEventListener('scroll', () => {
          viewport = { top: scroller.scrollTop, bottom: scroller.scrollTop + scroller.clientHeight };
          listeners.forEach(listener => listener());
        });
        const tracker = {
          getWindow: () => viewport,
          subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
          measureSpan: async () => ({ top: 0 }),
          getLayoutRevision: () => 0,
          invalidateLayout() {},
        };
        const options = Array.from({ length: 200 }, (_, index) => ({
          id: String(index), title: 'Choice ' + index, disabled: index === 0 || index === 2,
        }));
        const colors = {
          tileBackground: 'white', tileBorder: 'gray', selection: 'black', glyph: 'black',
          ring: 'black', previewBackground: 'white', actionBackground: 'white', tileBorderHovered: 'gray',
        };
        function Fixture() {
          const [value, setValue] = useState(window.initialChoice);
          return <>
            <PluginUiScrollActivityProvider tracker={tracker}>
              <HappierSelectionTiles scroll="page" variant={window.variant} maximumColumns={1}
                colors={colors} options={options} value={value}
                onChange={next => { window.chosen = next; setValue(next); }} testIdPrefix="choice"
                renderText={({ text }) => <span>{text}</span>} renderGlyph={() => null} />
            </PluginUiScrollActivityProvider>
            <button id="after">After the choices</button>
          </>;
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

test('page radio tiles keep a native Tab stop after wheeling away before first focus', async t => {
  const fixture = await bundleFixture();
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const variant of ['visual', 'card']) {
    for (const initialChoice of [null, '2', '4']) {
      const expected = initialChoice === '4' ? '4' : '1';
      await t.test(`${variant}, selection ${initialChoice}`, async t => {
        const page = await browser.newPage({ viewport: { width: 390, height: 600 } });
        t.after(() => page.close());
        await page.setContent('<button id="before">Before the choices</button><div id="scroller" style="height:240px;overflow:auto"><div id="root"></div></div>');
        await page.evaluate(input => Object.assign(window, input), { variant, initialChoice });
        await page.addScriptTag({ content: fixture });
        await page.getByTestId(`choice:${expected}`).waitFor();
        await page.locator('#before').focus();
        await page.mouse.move(150, 100);
        await page.mouse.wheel(0, 3200);
        await page.waitForFunction(() => document.getElementById('scroller').scrollTop > 2000 &&
          [...document.querySelectorAll('[data-testid^="choice:"]')].some(node => Number(node.dataset.testid.split(':')[1]) > 25));
        assert.equal(await page.evaluate(() => document.activeElement.id), 'before');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.dataset.testid), `choice:${expected}`);
        await page.keyboard.press('Space');
        assert.equal(await page.evaluate(() => window.chosen), expected);
        assert.equal(await page.getByTestId(`choice:${expected}`).getAttribute('aria-checked'), 'true');
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(() => document.activeElement.id), 'after');
      });
    }
  }
});
