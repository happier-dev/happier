import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { writeSitemap } from './sitemap.mjs';

test('publishes a crawlable next artifact with its own sitemap and docs links', async (t) => {
    const { websiteDeployment, prepareStaticDeployment } = await import('./siteDeployment.mjs');
    const output = await mkdtemp(join(tmpdir(), 'website-deploy-'));
    t.after(() => rm(output, { recursive: true }));
    const files = {
        '404.html': '<a href="https://docs.happier.dev/">Docs</a>',
        '_redirects': '/docs/* https://docs.happier.dev/:splat 301\n',
        'llms.txt': '[Docs](https://docs.happier.dev/)\n',
        'r11/data/changelog.json': '{"link":"https://docs.happier.dev/releases"}',
        '.well-known/security.txt': '# Encryption: https://docs.happier.dev/security/encryption\n',
        '_headers': '/*\n  X-Frame-Options: SAMEORIGIN\n',
        'robots.txt': 'User-agent: *\nAllow: /\nSitemap: %HAPPIER_SITE_ORIGIN%/sitemap.xml\n',
        'index.html': '<main>Home</main>',
    };
    const read = (name) => readFile(join(output, name), 'utf8');
    await mkdir(join(output, 'r11/data'), { recursive: true });
    await mkdir(join(output, '.well-known'));
    await Promise.all(Object.entries(files).map(([name, content]) => writeFile(join(output, name), content)));

    const production = websiteDeployment({});
    await prepareStaticDeployment(output, production);
    for (const [name, content] of Object.entries(files)) {
        assert.equal(await read(name), content.replace('%HAPPIER_SITE_ORIGIN%', 'https://happier.dev'));
    }
    await writeFile(join(output, 'robots.txt'), files['robots.txt']);

    const next = websiteDeployment({ HAPPIER_NEXT_DEPLOYMENT: 'true' });
    await prepareStaticDeployment(output, next);
    writeSitemap({ dist: output, routes: [{ path: '/', file: 'index.html' }], siteOrigin: next.siteOrigin });
    for (const [name, content] of Object.entries(files).filter(([, content]) => content.includes('https://docs.happier.dev'))) {
        assert.equal(await read(name), content.replace('https://docs.happier.dev', 'https://docs.next.happier.dev'));
    }
    assert.equal(await read('_headers'), files._headers);
    assert.equal(await read('robots.txt'), 'User-agent: *\nAllow: /\nSitemap: https://next.happier.dev/sitemap.xml\n');
    assert.match(await read('sitemap.xml'), /<loc>https:\/\/next\.happier\.dev\/<\/loc>/);
    assert.deepEqual(production, {
        siteOrigin: 'https://happier.dev', docsOrigin: 'https://docs.happier.dev', noindex: false,
    });
    assert.deepEqual(next, {
        siteOrigin: 'https://next.happier.dev', docsOrigin: 'https://docs.next.happier.dev', noindex: false,
    });
});
