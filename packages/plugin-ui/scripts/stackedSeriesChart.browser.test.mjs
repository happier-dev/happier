import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const requireUi = createRequire(new URL('../../../apps/ui/package.json', import.meta.url));
const uiPackage = name => dirname(requireUi.resolve(`${name}/package.json`));

test('a pointer reaches chart values through a naturally sized tooltip anchor', async t => {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: resolve(repositoryRoot, 'packages/plugin-ui'),
      sourcefile: 'stackedSeriesChart.browser.fixture.tsx', loader: 'tsx',
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { View } from 'react-native';
        import { ChartDatum, ChartInteractionProvider } from './src/presentation/data/ChartDatum.tsx';
        import { StackedSeriesChart } from './src/presentation/data/StackedSeriesChart.tsx';
        import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../plugin-sdk/src/ui/surfaceContext.fixture.ts';

        const series = [{ id: 'used', label: 'Used', points: [{ id: 'now', x: 'Now', y: 30 }, { id: 'reset', x: 'Reset', y: 60 }] }];
        const renderBucket = (bucket, visual, _select, control) =>
          <ChartDatum datum={{ label: bucket.label, value: 'Plan allowance' }} renderTrigger={interaction => control({ interaction })}>{visual}</ChartDatum>;
        function Chart({ variant, height, render }) {
          const [interacted, setInteracted] = useState('');
          return <ChartInteractionProvider renderDatum={(datum, visual, _testID, trigger) =>
            <View pointerEvents="box-none">{trigger ? trigger({
              onFocusChange() {},
              onHoverChange(hovered) { if (hovered) setInteracted('Hovered ' + datum.label); },
              onPress() { setInteracted('Pressed ' + datum.label); },
            }) : visual}</View>}>
            <StackedSeriesChart theme={theme} testID={variant} label="Plan allowance" width={320} viewportHeight={height}
              variant={variant} series={series} size="full" renderBucket={render} showAxis={false} showReadout={false} />
            <output data-testid={variant + '-interaction'}>{interacted}</output>
          </ChartInteractionProvider>;
        }
        createRoot(document.getElementById('root')).render(<>
          <Chart variant="line" height={120} render={renderBucket} />
          <Chart variant="bar" height={150} />
        </>);
      `,
    },
    bundle: true, write: false, jsx: 'automatic', conditions: ['happier-source', 'browser'],
    define: { 'process.env.NODE_ENV': '"production"' },
    alias: { react: uiPackage('react'), 'react-dom': uiPackage('react-dom'),
      'react-native': uiPackage('react-native-web'),
      'react-native-svg': requireUi.resolve('react-native-svg/lib/module/elements.web.js') },
  });
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({ content: outputFiles[0].text });
    for (const variant of ['line', 'bar']) {
      await t.test(variant, async () => {
        const target = page.getByTestId(`${variant}-bucket-now`);
        const { x, y, receivesPointer } = await target.evaluate(button => {
          const { left, width } = button.getBoundingClientRect();
          const column = button.parentElement.parentElement.getBoundingClientRect();
          const x = left + width / 2;
          const y = column.top + column.height / 2;
          return { x, y, receivesPointer: button.contains(document.elementFromPoint(x, y)) };
        });
        assert.equal(receivesPointer, true, `${variant} datum must receive a pointer in the plotted column`);
        const interaction = page.getByTestId(`${variant}-interaction`);
        await page.mouse.move(x, y);
        assert.equal(await interaction.textContent(), 'Hovered Now');
        await page.mouse.click(x, y);
        assert.equal(await interaction.textContent(), 'Pressed Now');
        assert.equal(await target.getAttribute('aria-pressed'), 'true');
      });
    }
  } finally { await browser.close(); }
});
