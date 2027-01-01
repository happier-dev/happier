import { readFile } from 'node:fs/promises';
import { artifactHtmlBundleFromBodyV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { buildArtifactHtmlDocumentV1 } from '@happier-dev/protocol/artifacts/artifactHtmlDocumentV1';
import { chromium } from 'playwright';
import { expect, it } from 'vitest';

import { resolveChromiumExecutable } from '@/dev/testkit/render/measureWebLayout';
import { createDesignPackageAssetV1 } from '../../../../../../packages/plugins/design/src/artifacts/designPackageV1';
import type { DesignLayerV1 } from '../../../../../../packages/plugins/design/src/artifacts/designMarkup';
import { compileDesignRenderSvg } from '../../../../../../packages/plugins/design/src/render/compileDesignRenderDocument';
import { compileDesignCoverPicture } from '../../../../../../packages/plugins/design/src/ui/native/compileDesignWorkCover';
import { ARTIFACT_COVER_PAGE } from './artifactCoverPage';

const viewport = { width: 300, height: 140 };
const pageSize = { width: 390, height: 180 };
const render = (node: DesignLayerV1, extra: Partial<Parameters<typeof compileDesignRenderSvg>[0]> = {}) => ({
    ...viewport,
    svg: compileDesignRenderSvg({
        viewport,
        tokens: {},
        frame: {
            frameId: 'cover',
            frameRevision: 1,
            layerTree: { roots: ['content'], nodes: { content: node, label: { kind: 'text', text: 'Hamburgefonstiv' } } },
            stylesheet: '',
            styles: { background: '#ffffff' },
        },
        ...extra,
    }),
});

it('paints the authorized embedded image and the requested web font in actual cover PNGs with network closed', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage();
        const external: string[] = [];
        const failures: string[] = [];
        page.on('pageerror', failure => failures.push(failure.message));
        await page.route(/https?:/, route => {
            external.push(route.request().url());
            return route.abort();
        });
        await page.setContent(buildArtifactHtmlDocumentV1(artifactHtmlBundleFromBodyV1(ARTIFACT_COVER_PAGE), {
            requestedCapabilities: { network: 'none' },
        }));
        const pixelsOf = (frame: ReturnType<typeof render>) => page.evaluate(async ({ frame, size }) => {
            const png = await new Promise<string | null>(resolve => {
                Object.assign(window, { ReactNativeWebView: {
                    postMessage: (value: string) => resolve(JSON.parse(value).png),
                } });
                window.dispatchEvent(new MessageEvent('message', {
                    data: JSON.stringify({ id: 1, frames: [frame], ...size, backgroundColor: '#171717' }),
                }));
            });
            if (png === null) return null;
            const image = new Image();
            image.src = 'data:image/png;base64,' + png;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = size.width;
            canvas.height = size.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
            let lime = 0;
            let ink = 0;
            for (let i = 0; i < data.length; i += 4) {
                if (data[i] === 49 && data[i + 1] === 237 && data[i + 2] === 71) lime++;
                if (data[i] === 33 && data[i + 1] === 51 && data[i + 2] === 99) ink++;
            }
            return { lime, ink, png };
        }, { frame, size: pageSize });

        const embeddedImage = createDesignPackageAssetV1('image/svg+xml', new TextEncoder().encode(
            '<svg xmlns="http://www.w3.org/2000/svg" width="70" height="70"><rect width="70" height="70" fill="#31ed47"/></svg>',
        ));
        const withImage = await pixelsOf(render({
            kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Sample image' },
            styles: { width: '70px', height: '70px' }, assetId: embeddedImage.assetId,
        }, { assets: new Map([[embeddedImage.assetId, embeddedImage]]) }));
        expect(withImage?.lime).toBeGreaterThan(2000);

        const font = createDesignPackageAssetV1('font/woff2', await readFile(new URL(
            '../../../../../../apps/website/public/r11/media/design/fonts/bagel.woff2', import.meta.url,
        )));
        const typographicDesign: DesignLayerV1 = {
            kind: 'element', namespace: 'html', tag: 'div', children: ['label'], attributes: {},
            styles: { 'font-family': 'Cover Font, monospace', 'font-size': '32px', color: '#213363' },
        };
        const fallback = await pixelsOf(render(typographicDesign));
        const withFont = await pixelsOf(render(typographicDesign, {
            assets: new Map([[font.assetId, font]]),
            fontFaces: [{ assetId: font.assetId, family: 'Cover Font' }],
        }));
        expect(fallback?.ink).toBeGreaterThan(100);
        expect(withFont?.ink).toBeGreaterThan(100);
        expect(withFont?.png).not.toBe(fallback?.png);
        expect(failures).toEqual([]);
        expect(external).toEqual([]);
    } finally {
        await browser.close();
    }
});

it('crops both sides of an embedded JPEG strip in the network-closed native cover compositor', async () => {
    const browser = await chromium.launch({ executablePath: resolveChromiumExecutable() });
    try {
        const page = await browser.newPage();
        await page.setContent(buildArtifactHtmlDocumentV1(artifactHtmlBundleFromBodyV1(ARTIFACT_COVER_PAGE), {
            requestedCapabilities: { network: 'none' },
        }));
        const jpeg = await page.evaluate(() => {
            const canvas = document.createElement('canvas');
            canvas.width = 120;
            canvas.height = 40;
            const context = canvas.getContext('2d')!;
            context.fillStyle = '#ff0000';
            context.fillRect(0, 0, 40, 40);
            context.fillStyle = '#0000ff';
            context.fillRect(40, 0, 80, 40);
            return canvas.toDataURL('image/jpeg', 0.8).split(',')[1]!;
        });
        const frames = compileDesignCoverPicture({ jpeg, aspects: [1, 2] });
        const colors = await page.evaluate(async ({ frames, size }) => {
            const png = await new Promise<string | null>(resolve => {
                Object.assign(window, { ReactNativeWebView: {
                    postMessage: (value: string) => resolve(JSON.parse(value).png),
                } });
                window.dispatchEvent(new MessageEvent('message', {
                    data: JSON.stringify({ id: 1, frames, ...size, backgroundColor: '#171717' }),
                }));
            });
            if (!png) return null;
            const image = new Image();
            image.src = 'data:image/png;base64,' + png;
            await image.decode();
            const canvas = document.createElement('canvas');
            canvas.width = size.width;
            canvas.height = size.height;
            const context = canvas.getContext('2d')!;
            context.drawImage(image, 0, 0);
            const rgbAt = (x: number) => Array.from(context.getImageData(x, size.height / 2, 1, 1).data.slice(0, 3));
            return [rgbAt(80), rgbAt(270)];
        }, { frames, size: pageSize });
        expect(colors?.[0]?.[0]).toBeGreaterThan(240);
        expect(colors?.[0]?.[2]).toBeLessThan(15);
        expect(colors?.[1]?.[0]).toBeLessThan(15);
        expect(colors?.[1]?.[2]).toBeGreaterThan(240);
    } finally {
        await browser.close();
    }
});
