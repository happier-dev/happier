import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, mergeConfig, resolveConfig } from 'vite';
import { describe, expect, it, vi } from 'vitest';

import websiteConfig, { assertSupporterCheckoutLinks } from './vite.config';
import { productionSupporterCheckoutProblem } from './src/r11/engines/supporterCheckout';

const LIVE = 'https://buy.polar.sh/fixture-once';
const LIVE_MONTHLY = 'https://buy.polar.sh/fixture-monthly';
const SANDBOX_ONCE = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-once/redirect';
const SANDBOX_MONTHLY = 'https://sandbox-api.polar.sh/v1/checkout-links/fixture-monthly/redirect';

it('serves the localized page and its island containers on a direct development request', async () => {
    const server = await createServer(mergeConfig(await websiteConfig({ command: 'serve', mode: 'development' }), {
        root: import.meta.dirname,
        configFile: false,
        envFile: false,
        server: { host: '127.0.0.1', port: 0, ws: false, watch: null },
        optimizeDeps: { noDiscovery: true },
        // Workspace packages come from their sources, as in vitest.config.ts.
        ssr: { resolve: { conditions: ['happier-source', 'module', 'node', 'development|production'] } },
    }));
    try {
        await server.listen();
        const origin = server.resolvedUrls!.local[0];
        const response = await fetch(new URL('/de/plans/?source=test', origin), {
            headers: { Accept: 'text/html' },
        });
        expect(response.status).toBe(200);
        const html = await response.text();
        expect(/<div id="root">\s*<\/div>/.test(html)).toBe(false);
        expect(html).toContain('<html lang="de"');
        expect(html).toContain('data-page-copy=');
        expect(html.includes('data-island="r11-page-boot"')).toBe(true);
        expect(/rel="canonical" href="[^"]+\/de\/plans\/?"/.test(html)).toBe(true);
    } finally {
        await server.close();
    }
}, 60_000);

// The page refuses a pair it can't use and quietly shows the web app offer, so production refuses the same pairs at build time.
describe('production Supporter checkout links', () => {
    it.each([
        [LIVE, LIVE_MONTHLY, false],
        [`${LIVE}?amount=500`, LIVE_MONTHLY, false],
        [undefined, undefined, false],
        [SANDBOX_ONCE, LIVE_MONTHLY, true],
        [LIVE, SANDBOX_MONTHLY, true],
        [SANDBOX_ONCE, SANDBOX_MONTHLY, true],
        [LIVE, undefined, true],
        [undefined, LIVE_MONTHLY, true],
        [LIVE, LIVE, true],
        ['https://buy.polar.sh/a/b', LIVE_MONTHLY, true],
    ])('%s + %s refused: %s', (once, monthly, refused) => {
        expect(productionSupporterCheckoutProblem(once, monthly) !== null).toBe(refused);
    });

    it.each([
        { target: 'production', once: SANDBOX_ONCE, monthly: SANDBOX_MONTHLY, refused: true },
        { target: 'production', once: LIVE, monthly: LIVE_MONTHLY, refused: false },
        { target: 'production', once: undefined, monthly: undefined, refused: false },
        { target: 'preview', once: SANDBOX_ONCE, monthly: SANDBOX_MONTHLY, refused: false },
    ])('resolves $target checkout from its build env file (refused: $refused)', async ({ target, once, monthly, refused }) => {
        const root = await mkdtemp(join(tmpdir(), 'website-checkout-config-'));
        const onceKey = 'VITE_POLAR_SUPPORTER_ONCE_CHECKOUT_URL';
        const monthlyKey = 'VITE_POLAR_SUPPORTER_MONTHLY_CHECKOUT_URL';
        try {
            vi.stubEnv('WEBSITE_TARGET', target);
            vi.stubEnv(onceKey, undefined);
            vi.stubEnv(monthlyKey, undefined);
            if (once && monthly) {
                await writeFile(join(root, '.env.production'), `${onceKey}=${once}\n${monthlyKey}=${monthly}\n`);
            }

            const resolved = resolveConfig({ root, mode: 'production', configFile: false, plugins: [assertSupporterCheckoutLinks()] }, 'build');
            if (refused) {
                const error = await resolved.then(() => null, (reason: unknown) => reason);
                expect(error).toBeInstanceOf(Error);
                expect((error as Error).message).toContain('https://buy.polar.sh');
            } else {
                const { env } = await resolved;
                expect(env[onceKey]).toBe(once);
                expect(env[monthlyKey]).toBe(monthly);
            }
        } finally {
            vi.unstubAllEnvs();
            await rm(root, { force: true, recursive: true });
        }
    });
});
