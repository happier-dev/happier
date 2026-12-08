import { PUBLIC_RENDERER_ASSET_PATHS } from './publicRendererAssetPaths.mjs';

export async function loadPublicShareViewerBrowserFixture() {
    const assetUrl = new URL(`../${PUBLIC_RENDERER_ASSET_PATHS.share}`, import.meta.url);
    const { publicShareViewerEntryId, readPublicShareViewerAsset } = await import(assetUrl.href);

    return {
        moduleUrl: `/s/_viewer/${publicShareViewerEntryId}.js`,
        async fulfillModule(route, pathname) {
            const match = /^\/s\/_viewer\/([^/]+)\.js$/u.exec(pathname);
            if (!match) return false;
            const body = readPublicShareViewerAsset(match[1]);
            await route.fulfill(body === undefined ? { status: 404 } : { contentType: 'application/javascript', body });
            return true;
        },
    };
}
