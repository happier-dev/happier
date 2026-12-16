import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('the production Worker owns the happier.dev custom domain', async () => {
    const config = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');

    assert.match(
        config,
        /\[\[routes\]\]\s+pattern\s*=\s*"happier\.dev"\s+custom_domain\s*=\s*true/,
    );
});

test('next owns only the prerelease site', async () => {
    const config = await readFile(new URL('../wrangler.toml', import.meta.url), 'utf8');
    const [production, next] = config.split('[env.next]');
    assert.doesNotMatch(production, /pattern\s*=\s*"marketplace\.happier\.dev[^"]*"/);
    assert.ok(next, 'next must be a separate Worker environment');
    assert.match(next, /name\s*=\s*"happier-website-next"/);
    assert.match(next, /workers_dev\s*=\s*false/);
    const routes = [...next.matchAll(/pattern\s*=\s*"([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(routes, ['next.happier.dev']);
    assert.match(next, /\[\[env\.next\.routes\]\]\s+pattern\s*=\s*"next\.happier\.dev"\s+custom_domain\s*=\s*true/);
});

test('the marketplace custom domain applies only to the same Worker’s custom target', async () => {
    const config = await readFile(new URL('../marketplace/wrangler.toml', import.meta.url), 'utf8');
    const [workersDev, custom] = config.split('[env.custom]');
    assert.ok(custom, 'the custom deployment target must be configured');
    assert.match(workersDev, /^name\s*=\s*"happier-marketplace"$/m);
    assert.match(workersDev, /^workers_dev\s*=\s*true$/m);
    assert.doesNotMatch(workersDev, /^pattern\s*=/m);
    assert.match(custom, /^name\s*=\s*"happier-marketplace"$/m);
    assert.match(custom, /^workers_dev\s*=\s*false$/m);
    assert.match(custom, /\[\[env\.custom\.routes\]\]\s+pattern\s*=\s*"marketplace\.happier\.dev"\s+custom_domain\s*=\s*true/);
});
