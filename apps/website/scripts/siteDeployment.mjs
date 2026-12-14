import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HAPPIER_PUBLIC_WEBSITE_ORIGIN_V1 } from '@happier-dev/protocol/server/urls';

const PRODUCTION_DOCS_ORIGIN = 'https://docs.happier.dev';

export function websiteDeployment(env = process.env) {
    const next = env.HAPPIER_NEXT_DEPLOYMENT === 'true';
    return {
        siteOrigin: next ? 'https://next.happier.dev' : HAPPIER_PUBLIC_WEBSITE_ORIGIN_V1,
        docsOrigin: next ? 'https://docs.next.happier.dev' : PRODUCTION_DOCS_ORIGIN,
        noindex: false,
    };
}

export function renderSiteOrigin(content, siteOrigin) {
    return content.replaceAll('%HAPPIER_SITE_ORIGIN%', siteOrigin);
}

/** Rebase absolute links in authored JS, JSON, HTML and static text. */
export function rebaseDocsLinks(content, docsOrigin) {
    if (docsOrigin === PRODUCTION_DOCS_ORIGIN) return content;
    return content.replace(/https:\/\/docs\.happier\.dev(?=[/?#"'\x60\\\s<]|$)/g, docsOrigin);
}

export async function prepareStaticDeployment(output, { siteOrigin, docsOrigin }) {
    // These public assets bypass Vite's source transforms. Include the
    // changelog feed because the browser renders its release-note links.
    const publicLinks = [
        '404.html',
        '_redirects',
        'llms.txt',
        '.well-known/security.txt',
        'r11/data/changelog.json',
        'robots.txt',
    ];
    for (const file of publicLinks) {
        const target = join(output, file);
        const content = await readFile(target, 'utf8');
        const rebased = renderSiteOrigin(rebaseDocsLinks(content, docsOrigin), siteOrigin);
        if (rebased !== content) await writeFile(target, rebased, 'utf8');
    }
}
