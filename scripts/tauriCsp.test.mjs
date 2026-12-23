import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

// Tauri hashes the packaged HTML at build time. This checks the configured
// script sources before the WebView adds the hashes for the loaded document.
test('desktop shell enforces the shared script sources and allows Tauri to hash trusted scripts', async () => {
    const { buildWebAppContentSecurityPolicy } = await import('../packages/protocol/src/webAppCsp.ts');
    const config = JSON.parse(await readFile(new URL('../apps/ui/src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
    const directives = policy => policy.split(';').map(directive => directive.trim());
    const desktop = directives(config.app.security.csp);
    const web = buildWebAppContentSecurityPolicy({ html: '', pathname: '/' });
    const script = directives(web.enforced).find(value => value.startsWith('script-src '));
    assert.ok(script);
    for (const directive of ["object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", script]) {
        assert.ok(desktop.includes(directive), directive);
    }
    assert.ok(!desktop.some(directive => directive.startsWith('connect-src ')));
    assert.deepEqual(config.app.security.dangerousDisableAssetCspModification, ['style-src']);
});
