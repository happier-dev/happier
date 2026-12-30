import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test } from '@playwright/test';

import { browserSandbox } from '../../scripts/playwrightRunnerTestApi.mjs';
import { createDesignPackageAssetV1 } from '../../../plugins/design/src/artifacts/designPackageV1.ts';
import { DesignWorkV1Schema, editDesignWorkLayers } from '../../../plugins/design/src/artifacts/designWorkV1.ts';
import { exportDesignCode } from '../../../plugins/design/src/artifacts/designExport.ts';
import { compileDesignRenderDocument } from '../../../plugins/design/src/render/compileDesignRenderDocument.ts';
import { useDesignLayerAsMask } from '../../../plugins/design/src/ui/editor/designLayerCommands.ts';

const workerChromium = join(homedir(), '.happier/tools/browser-chromium/current/chrome');
if (!existsSync(chromium.executablePath()) && existsSync(workerChromium)) {
    test.use({ launchOptions: { ...browserSandbox, executablePath: workerChromium } });
}

const viewport = { width: 100, height: 100 };
test.use({ viewport, colorScheme: 'light', video: 'off' });

test('paints four distinct image mask corners in the finite preview and portable SVG', async ({ page }) => {
    const png = await page.evaluate(async () => {
        const canvas = new OffscreenCanvas(100, 100);
        const context = canvas.getContext('2d');
        context.fillStyle = 'white';
        context.fillRect(0, 0, 100, 100);
        return Array.from(new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer()));
    });
    const asset = createDesignPackageAssetV1('image/png', Uint8Array.from(png));
    const work = DesignWorkV1Schema.parse({
        v: 1, kind: 'design_work.v1', roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Masked image', children: [] } },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
            layerTree: { roots: ['photo', 'surface'], nodes: {
                photo: { kind: 'element', namespace: 'html', tag: 'img', attributes: {}, assetId: asset.assetId, children: [],
                    styles: { width: '100px', height: '100px', 'object-fit': 'cover', 'border-radius': '5px 15% 30px 45px' } },
                surface: { kind: 'element', namespace: 'svg', tag: 'svg', attributes: { width: '100', height: '100' },
                    styles: {}, children: ['polygon'] },
                polygon: { kind: 'element', namespace: 'svg', tag: 'rect',
                    attributes: { width: '100', height: '100', fill: 'red' }, styles: {}, children: [] },
            } } } },
        assets: [asset.assetId], themeModes: [], viewports: [],
    });
    const operations = useDesignLayerAsMask(work.frames.frame.layerTree, 'photo', 'alpha', () => 'mask');
    expect(operations).toBeDefined();
    const frame = editDesignWorkLayers(work, 'frame', operations, 2).work.frames.frame;
    const input = { frame, viewport, tokens: {}, assets: new Map([[asset.assetId, asset]]) };
    const portableSvg = exportDesignCode('svg', input).code;
    const encoded = markup => Buffer.from(markup).toString('base64');
    expect(portableSvg).not.toContain('foreignObject');
    const samples = [
        [50, 50], // opaque interior
        [0, 0], [99, 0], [99, 99], [0, 99], // clipped tips
        [3, 3], [96, 3], [96, 96], [3, 96], // only the smallest radius still paints
        [10, 10], [89, 10], [89, 89], [10, 89], // the 15% and 30px radii now paint too
    ];
    const red = [255, 0, 0, 255];
    const white = [255, 255, 255, 255];
    const expected = [red, white, white, white, white, red, white, white, white, red, red, red, white];
    const paints = {};
    for (const [name, mime, markup] of [
        ['finite', 'text/html', compileDesignRenderDocument(input)],
        ['portable', 'image/svg+xml', portableSvg],
    ]) {
        await page.goto(`data:${mime};base64,${encoded(markup)}`);
        await page.evaluate(async () => {
            const host = document.querySelector('[data-sc-finite-host]');
            const image = (host?.shadowRoot ?? document).querySelector('mask image');
            const load = new Image();
            load.src = image.getAttribute('href');
            await load.decode();
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });
        const source = `data:image/png;base64,${(await page.screenshot()).toString('base64')}`;
        paints[name] = await page.evaluate(async ({ source, samples }) => {
            const image = new Image();
            image.src = source;
            await image.decode();
            const ctx = new OffscreenCanvas(100, 100).getContext('2d');
            ctx.drawImage(image, 0, 0);
            return samples.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data));
        }, { source, samples });
    }
    expect(paints).toEqual({ finite: expected, portable: expected });
});
