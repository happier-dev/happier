import { STREAM_WEBVIEW_BUNDLE } from './bundle.generated';

let cachedHtml: string | null = null;

function readStreamWebViewHtml(): string {
    if (cachedHtml === null) {
        cachedHtml = `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>html,body,#root{margin:0;width:100%;height:100%;overflow:hidden;background:transparent}</style></head><body><div id="root"></div><script>${STREAM_WEBVIEW_BUNDLE.replace(/<\/script/giu, '<\\/script')}</script></body></html>`;
    }
    return cachedHtml;
}

export const STREAM_WEBVIEW_SOURCE = {
    baseUrl: 'https://localhost',
    get html(): string {
        return readStreamWebViewHtml();
    },
};
