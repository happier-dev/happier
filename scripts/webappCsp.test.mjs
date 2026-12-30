import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, mkdtemp, mkdir, writeFile, rm, chmod } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { precompressUiWebAssets } from '../apps/stack/scripts/build/precompress_ui_web_assets.mjs';

// Exercise the actual nginx configuration emitted by the webapp Dockerfile,
// without rebuilding Expo or deploying the hosted image.
test('webapp HTML enforces page script hashes and supports startup and manual form validation', async () => {
  const dockerfile = await readFile(new URL('../Dockerfile', import.meta.url), 'utf8');
  const webapp = dockerfile.slice(dockerfile.indexOf('AS webapp\n'));
  const command = webapp.slice(webapp.indexOf("RUN echo '"));
  const end = command.indexOf('> /etc/nginx/conf.d/default.conf');
  assert.ok(end > 0);
  const dir = await mkdtemp(join(tmpdir(), 'happier-webapp-csp-'));
  let container;
  let browser;
  try {
    await chmod(dir, 0o755);
    const htmlDir = join(dir, 'html');
    await mkdir(htmlDir, { mode: 0o755 });
    // Docker removes continuation escapes before handing RUN to the shell.
    execFileSync('sh', ['-c', command.slice(4, end).replace(/\\\n/g, '') + '> "$1"', 'sh', join(dir, 'default.conf')]);
    const script = '\nwindow.launchTheme = "dark";\n';
    const rawScript = script.replaceAll('\n', '\r\n');
    const hash = createHash('sha256').update(script).digest('base64');
    const otherScript = 'window.otherPage = true;';
    const otherHash = createHash('sha256').update(otherScript).digest('base64');
    const runtimeConfigPath = join(dir, 'happier-runtime-config.js');
    const runtimeConfig = 'window.__HAPPIER_WEB_RUNTIME_CONFIG__ = { serverUrl: "https://home.example.test" };';
    await writeFile(runtimeConfigPath, runtimeConfig);
    await writeFile(join(htmlDir, 'index.html'), `<!doctype html><head><script data-launch-shell-theme>${rawScript}</script><script defer src="/assets/startup.js"></script></head><body>csp-route
      <form><label>Test token <input name="token"></label><button>Connect</button><output></output></form></body>`);
    await writeFile(join(htmlDir, 'other.html'), `<html><script>${otherScript}</script><body>other-route</body></html>`);
    await mkdir(join(htmlDir, 'embed'));
    await writeFile(join(htmlDir, 'embed', 'page.html'), `<!doctype html><head><script>${rawScript}</script></head><body>csp-route</body>`);
    const wrapper = '<!doctype html><head></head><body><script>window.guest = true;</script>sandbox-wrapper</body>';
    await writeFile(join(htmlDir, 'mcp-app-sandbox.html'), wrapper);
    const launchPath = '/document-editor-start.html';
    const launchHtml = await readFile(new URL('../apps/ui/public/document-editor-start.html', import.meta.url), 'utf8');
    await writeFile(join(htmlDir, launchPath.slice(1)), launchHtml);
    await mkdir(join(htmlDir, 'assets'));
    const requireUi = createRequire(new URL('../apps/ui/package.json', import.meta.url));
    const { build } = requireUi('esbuild');
    await build({
      platform: 'browser', bundle: true, outfile: join(htmlDir, 'assets', 'startup.js'),
      stdin: {
        resolveDir: fileURLToPath(new URL('../apps/ui/', import.meta.url)),
        contents: `
          import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
          document.body.dataset.started = window.launchTheme + " " + window.__HAPPIER_WEB_RUNTIME_CONFIG__.serverUrl;
          const form = document.querySelector('form');
          form.addEventListener('submit', event => {
            event.preventDefault();
            const output = form.querySelector('output');
            try {
              const validate = compilePluginJsonSchema({ type: 'string', minLength: 3 });
              const token = new FormData(form).get('token');
              output.value = isValidPluginJsonSchemaValue(validate, token) ? 'accepted' : 'invalid';
            } catch {
              output.value = 'validator unavailable';
            }
          });`,
      },
      conditions: ['happier-source'],
    });
    const localeModule = `export const bundle = ${JSON.stringify({ translated: 'locale copy '.repeat(300) })};\n`;
    await writeFile(join(htmlDir, 'assets', 'ja.web.locale.bundle'), localeModule);
    await precompressUiWebAssets({ dir: join(htmlDir, 'assets'), encodings: ['gzip'] });
    execFileSync(process.execPath, ['--conditions=happier-source', '--import', fileURLToPath(new URL('../packages/cli-common/registerSourceRuntime.mjs', import.meta.url)),
      fileURLToPath(new URL('../apps/ui/scripts/writeWebAppCsp.mjs', import.meta.url)), htmlDir, join(dir, 'happier-csp.conf'), join(dir, 'happier-standalone.conf')]);
    const image = process.env.HAPPIER_CSP_NGINX_TEST_IMAGE ?? 'nginxinc/nginx-unprivileged:alpine';
    container = execFileSync('docker', ['run', '--detach', '--pull=never', '--publish', '127.0.0.1::8080',
      '--mount', `type=bind,src=${join(dir, 'default.conf')},dst=/etc/nginx/conf.d/default.conf,readonly`,
      '--mount', `type=bind,src=${join(dir, 'happier-csp.conf')},dst=/etc/nginx/conf.d/happier-csp.conf,readonly`,
      '--mount', `type=bind,src=${join(dir, 'happier-standalone.conf')},dst=/etc/nginx/happier-standalone.conf,readonly`,
      '--mount', `type=bind,src=${htmlDir},dst=/usr/share/nginx/html,readonly`,
      '--mount', `type=bind,src=${runtimeConfigPath},dst=/tmp/happier-runtime-config.js,readonly`,
      '--entrypoint', 'nginx', image, '-g', 'daemon off;'], { encoding: 'utf8' }).trim();
    await new Promise((resolve, reject) => {
      const logs = spawn('docker', ['logs', '--follow', container]);
      let output = '';
      const observe = chunk => {
        output += chunk;
        if (output.includes('start worker processes')) {
          logs.kill();
          resolve();
        }
      };
      logs.stdout.on('data', observe);
      logs.stderr.on('data', observe);
      logs.on('error', reject);
      logs.on('exit', () => {
        if (!output.includes('start worker processes')) reject(new Error(output));
      });
    });
    const port = execFileSync('docker', ['port', container, '8080/tcp'], { encoding: 'utf8' }).trim();
    const injected = await fetch(`http://${port}/happier-runtime-config.js`);
    assert.equal(injected.status, 200);
    assert.match(injected.headers.get('content-type') ?? '', /^application\/javascript\b/);
    assert.equal(await injected.text(), runtimeConfig);
    const require = createRequire(new URL('../packages/tests/package.json', import.meta.url));
    const { chromium } = require('@playwright/test');
    browser = await chromium.launch();
    const page = await browser.newPage();
    const navigation = await page.goto(`http://${port}/settings`);
    assert.equal(navigation?.status(), 200);
    assert.equal(await page.locator('body').getAttribute('data-started'), 'dark https://home.example.test');
    const token = page.getByLabel('Test token');
    const connect = page.getByRole('button', { name: 'Connect' });
    await token.fill('synthetic-token');
    await connect.click();
    assert.equal(await page.locator('output').textContent(), 'accepted');
    await token.fill('x');
    await connect.click();
    assert.equal(await page.locator('output').textContent(), 'invalid');
    await page.reload();
    assert.equal(await page.locator('body').getAttribute('data-started'), 'dark https://home.example.test');
    await token.fill('synthetic-token');
    await connect.click();
    assert.equal(await page.locator('output').textContent(), 'accepted');

    for (const route of ['/', '/settings', '/index.html', '/embed/preview', '/embed/page', '/%65mbed/page', '/%65mbed/preview', '/embedder/session/x']) {
      const response = await fetch(`http://${port}${route}`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get('content-type') ?? '', /^text\/html\b/);
      const body = await response.text();
      assert.match(body, /csp-route/);
      assert.ok(body.includes(rawScript));
      assert.ok(body.includes('<script src="/happier-runtime-config.js"></script>'));
      const enforced = response.headers.get('content-security-policy');
      const report = response.headers.get('content-security-policy-report-only');
      assert.match(enforced ?? '', /object-src 'none'; base-uri 'self'; form-action 'self'/);
      assert.equal(enforced.includes('frame-ancestors'), !route.startsWith('/embed/'));
      const enforcedDirectives = enforced.split(';').map(directive => directive.trim());
      assert.ok(!enforcedDirectives.some(directive => /^default-src\b/.test(directive)), route);
      const scriptDirective = enforcedDirectives
        .find(directive => directive.startsWith('script-src '));
      assert.ok(scriptDirective, `missing enforced script-src for ${route}`);
      assert.match(scriptDirective, /^script-src 'self' blob: 'wasm-unsafe-eval'/);
      assert.ok(scriptDirective.includes(`'sha256-${hash}'`));
      assert.ok(!scriptDirective.includes(`'sha256-${otherHash}'`));
      assert.doesNotMatch(scriptDirective, /'unsafe-(?:inline|eval)'/);
      assert.match(report, /connect-src 'self' https: wss: http: ws:/);
      assert.equal(report.includes('frame-ancestors'), !route.startsWith('/embed/'));
    }
    const other = await fetch(`http://${port}/other.html`);
    assert.equal(other.status, 200);
    assert.match(await other.text(), /other-route/);
    assert.ok(other.headers.get('content-security-policy').includes(`'sha256-${otherHash}'`));
    assert.ok(!other.headers.get('content-security-policy').includes(`'sha256-${hash}'`));
    for (const encoding of ['identity', 'gzip']) {
      const locale = await fetch(`http://${port}/assets/ja.web.locale.bundle`, { headers: { 'accept-encoding': encoding } });
      assert.equal(locale.status, 200);
      assert.equal(locale.headers.get('content-type'), 'application/javascript');
      assert.equal(locale.headers.get('content-encoding'), encoding === 'gzip' ? 'gzip' : null);
      assert.equal(await locale.text(), localeModule);
    }
    const sandbox = await fetch(`http://${port}/mcp-app-sandbox.html?guest=1`);
    assert.equal(sandbox.status, 200);
    assert.equal(await sandbox.text(), wrapper);
    assert.equal(sandbox.headers.get('content-security-policy'), "frame-ancestors 'self'");
    assert.equal(sandbox.headers.get('content-security-policy-report-only'), null);
    await rm(join(htmlDir, 'mcp-app-sandbox.html'));
    const missing = await fetch(`http://${port}/mcp-app-sandbox.html`, { redirect: 'manual' });
    assert.equal(missing.status, 404);
    assert.doesNotMatch(await missing.text(), /csp-route/);

    const appOrigin = `http://${port}`;
    const editorOrigin = 'https://editor.example.test';
    const launchDocument = await fetch(appOrigin + launchPath);
    assert.equal(launchDocument.status, 200);
    assert.equal(await launchDocument.text(), launchHtml);
    assert.equal(launchDocument.headers.get('content-security-policy-report-only'), null);
    const launchHash = createHash('sha256').update(launchHtml.match(/<script>([\s\S]*?)<\/script>/u)[1]).digest('base64');
    assert.equal(launchDocument.headers.get('content-security-policy'),
      `default-src 'none'; script-src 'sha256-${launchHash}'; form-action https:; frame-ancestors 'self'; base-uri 'none'`);

    const submissions = [];
    await page.route(editorOrigin + '/**', async route => {
      const request = route.request();
      if (request.method() === 'POST') {
        submissions.push({
          url: request.url(),
          referrer: request.headers().referer,
          form: Object.fromEntries(new URLSearchParams(request.postData())),
        });
      }
      await route.fulfill({
        contentType: 'text/html',
        body: `<!doctype html><title>Editor</title><script>
          parent.postMessage({ type: 'fixture-editor-loaded' }, ${JSON.stringify(appOrigin)});
        </script>`,
      });
    });
    const mount = (path, expectedOrigin) => page.evaluate(async ({ path, expectedOrigin }) => {
      const frame = document.createElement('iframe');
      frame.id = 'launch';
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms');
      frame.referrerPolicy = 'no-referrer';
      frame.src = path;
      const mounted = expectedOrigin
        ? new Promise(resolve => {
          const onReady = event => {
            if (event.source !== frame.contentWindow || event.origin !== location.origin
              || event.data?.type !== 'happier.document-editor.ready') return;
            window.removeEventListener('message', onReady);
            resolve();
          };
          window.addEventListener('message', onReady);
          window.addEventListener('message', event => {
            if (event.source !== frame.contentWindow) return;
            if (event.origin === expectedOrigin && event.data?.type === 'fixture-editor-loaded') document.body.dataset.editor = 'loaded';
            if (event.origin === location.origin && event.data?.type === 'happier.document-editor.returned') document.body.dataset.editor = 'returned';
          });
        })
        : new Promise(resolve => { frame.onload = resolve; });
      document.body.append(frame);
      await mounted;
    }, { path, expectedOrigin });
    const payload = {
      type: 'happier.document-editor.launch',
      launch: {
        editorUrl: editorOrigin + '/editor?document=example',
        form: { access_token: 'fixture +&=%', access_token_ttl: '1893456000000' },
      },
    };
    const startUrl = launchPath + '?editorUrl=' + encodeURIComponent(editorOrigin + '/unexpected');
    await mount(startUrl, editorOrigin);
    const launcher = page.frames().find(frame => frame.url().startsWith(appOrigin + launchPath));
    const standby = editorOrigin + '/unexpected';
    // Exercise source and origin independently. The CSP separately prevents
    // a foreign parent from getting a runnable document in the first place.
    await launcher.evaluate(({ payload, standby, editorOrigin }) => {
      const invalid = { ...payload, launch: { ...payload.launch, editorUrl: standby } };
      window.postMessage(invalid, location.origin);
      window.dispatchEvent(new MessageEvent('message', { source: parent, origin: editorOrigin, data: invalid }));
    }, { payload, standby, editorOrigin });
    await page.evaluate(({ payload, standby }) => {
      const launch = document.querySelector('#launch').contentWindow;
      const send = data => launch.postMessage(data, location.origin);
      const invalid = { ...payload.launch, editorUrl: standby };
      send({ ...payload, launch: { ...invalid, form: { ...invalid.form, extra: 'unexpected' } } });
      send({ ...payload, launch: { ...invalid, form: { ...invalid.form, access_token_ttl: 1 } } });
      send({ ...payload, launch: { ...invalid, extra: true } });
      send({ ...payload, launch: invalid, extra: true });
      send({ ...payload, launch: { ...invalid, editorUrl: standby.replace('https:', 'http:') } });
      send({ ...payload, launch: { ...invalid, editorUrl: standby.replace('https://', 'https://user:pass@') } });
      send({ ...payload, launch: { ...invalid, editorUrl: '/relative' } });
      send(payload);
      send({ ...payload, launch: invalid });
    }, { payload, standby });
    await launcher.waitForURL(payload.launch.editorUrl);
    await page.locator('body[data-editor="loaded"]').waitFor();
    assert.deepEqual(submissions, [{ url: payload.launch.editorUrl, referrer: undefined, form: payload.launch.form }]);

    await launcher.evaluate(() => history.back());
    await launcher.waitForURL(appOrigin + startUrl, { timeout: 5000 });
    await page.locator('body[data-editor="returned"]').waitFor({ timeout: 5000 });
    assert.equal(submissions.length, 1);

    await page.goto(editorOrigin);
    await mount(appOrigin + launchPath);
    assert.equal(page.frames().length, 2);
    assert.equal(page.frames()[1].url(), 'chrome-error://chromewebdata/');
    assert.equal(submissions.length, 1);

    await rm(join(htmlDir, launchPath.slice(1)));
    assert.equal((await fetch(appOrigin + launchPath, { redirect: 'manual' })).status, 404);
  } finally {
    try {
      await browser?.close();
    } finally {
      if (container) execFileSync('docker', ['rm', '--force', container], { stdio: 'ignore' });
      await rm(dir, { recursive: true, force: true });
    }
  }
});
