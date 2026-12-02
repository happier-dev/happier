import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import type { WorkspaceAddressV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import postcss from 'postcss';
import valueParser from 'postcss-value-parser';

import { createDesignPackageAssetV1, type DesignPackageAssetV1, type DesignPackageFontFaceV1 } from './designPackageV1.js';

export async function readDesignWorkspaceImage(
    services: Pick<PluginInvocationContext['services'], 'fs' | 'worktreeEnvironment'>,
    input: Readonly<{ path: string; mime: string; checkout?: { projectKey: string; workspace: WorkspaceAddressV1 } }>,
    signal?: AbortSignal,
): Promise<DesignPackageAssetV1> {
    if (!input.mime.startsWith('image/')) {
        throw new PluginError({ code: 'design_package_invalid', message: 'Design image imports require an image MIME type.' });
    }
    const bytes = input.checkout
        ? (await services.worktreeEnvironment?.readFiles?.({ ...input.checkout, paths: [input.path] }))?.[0]
        : await services.fs.readFile({ root: 'workspace', relativePath: input.path }, signal ? { signal } : undefined);
    if (bytes === undefined) {
        throw new PluginError({ code: 'design_source_unavailable', message: 'Select an image in a checkout available to this Project and Machine.' });
    }
    return createDesignPackageAssetV1(input.mime, bytes);
}

type FontFaceSource = Omit<DesignPackageFontFaceV1, 'assetId' | 'family'> & Readonly<{ url: string }>;

function fontUnavailable(): never {
    throw new PluginError({ code: 'design_google_font_unavailable', message: 'Google Fonts did not provide the requested WOFF2 faces.' });
}

function parseFontFaces(css: Uint8Array): FontFaceSource[] {
    const faces: FontFaceSource[] = [];
    try {
        const sheet = postcss.parse(new TextDecoder('utf-8', { fatal: true }).decode(css));
        sheet.walkAtRules('font-face', rule => {
            const descriptors = new Map<string, string>();
            rule.each(node => {
                if (node.type === 'decl') descriptors.set(node.prop, node.value);
            });
            const source = descriptors.get('src');
            if (source === undefined) fontUnavailable();
            const [location, format, ...rest] = valueParser(source).nodes.filter(node => node.type !== 'space');
            if (location?.type !== 'function' || location.value !== 'url' || location.nodes.length !== 1
                || format?.type !== 'function' || format.value !== 'format' || format.nodes.length !== 1
                || format.nodes[0]?.value !== 'woff2' || rest.length !== 0) fontUnavailable();
            const url = new URL(location.nodes[0]!.value);
            if (url.origin !== 'https://fonts.gstatic.com' || url.username || url.password) fontUnavailable();
            const style = descriptors.get('font-style');
            const weight = descriptors.get('font-weight');
            const unicodeRange = descriptors.get('unicode-range');
            faces.push({
                url: url.href,
                ...(style === undefined ? {} : { style }),
                ...(weight === undefined ? {} : { weight }),
                ...(unicodeRange === undefined ? {} : { unicodeRange }),
            });
        });
    } catch {
        fontUnavailable();
    }
    if (faces.length === 0) fontUnavailable();
    return faces;
}

export async function readGoogleFontAssets(
    http: Pick<HttpService, 'request'>,
    input: Readonly<{ family: string }>,
    signal?: AbortSignal,
): Promise<Readonly<{ faces: readonly DesignPackageFontFaceV1[]; assets: readonly DesignPackageAssetV1[] }>> {
    const family = input.family.trim();
    // This operand is the family name. CSS2 reserves the colon for its axis syntax.
    if (!family || family.includes(':')) fontUnavailable();
    const stylesheet = new URL('https://fonts.googleapis.com/css2');
    stylesheet.searchParams.set('family', family);
    const options = signal === undefined ? undefined : { signal };
    const response = await http.request({
        url: stylesheet.href,
        redirect: 'error',
        headers: { 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Gecko/20100101 Firefox/128.0' },
    }, options);
    if (response.status !== 200) fontUnavailable();
    const sources = parseFontFaces(response.body);
    const urls = [...new Set(sources.map(source => source.url))];
    const byUrl = new Map(await Promise.all(urls.map(async url => {
        const font = await http.request({ url, redirect: 'error' }, options);
        if (font.status !== 200) fontUnavailable();
        return [url, createDesignPackageAssetV1('font/woff2', font.body)] as const;
    })));
    const assets = new Map([...byUrl.values()].map(asset => [asset.assetId, asset] as const));
    const faces = sources.map(({ url, ...descriptors }) => ({ assetId: byUrl.get(url)!.assetId, family, ...descriptors }));
    return { faces, assets: [...assets.values()] };
}
