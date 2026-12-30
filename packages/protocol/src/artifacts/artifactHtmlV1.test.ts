import { describe, expect, it, vi } from 'vitest';
import { runInNewContext } from 'node:vm';
import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { ARTIFACT_HTML_BUNDLE_MIME_V1, ArtifactHtmlBundleV1Schema, GeneratedArtifactHtmlBundleV1Schema, artifactHtmlBundleFromBodyV1,
  isArtifactHtmlHeaderV1 } from './artifactHtmlV1.js';
import { buildArtifactHtmlContentCspV1, buildArtifactHtmlDocumentV1, prepareArtifactVisualSnapshotV1,
  projectArtifactVisualSnapshotWordsV1, readArtifactHtmlDescriptionV1 } from './artifactHtmlDocumentV1.js';
import { readArtifactPublicNetworkPolicyV1 } from './artifactPublicNetworkPolicyV1.js';
import { readArtifactReturnedV1 } from './artifactReturnedV1.js';
import { isPortableRelativePath } from '../filesystem/portablePathSegment.js';
import { SESSION_WORK_OUTSIDE_SESSION_MESSAGE } from '../plugins/ui/sessionWorkResource.js';
import { createArtifactResourceClient } from './artifactHtmlDeferredResourcesV1.js';
import { ARTIFACT_HTML_RESOURCE_TRANSPORT_V1, ARTIFACT_HTML_RESOURCE_RESULT_V1, type ArtifactHtmlResourceTransportV1 } from './artifactHtmlResourceWireV1.js';

const bundle = { v: 1 as const, entrypoint: 'index.html', files: { 'index.html': {
  mime: 'text/html', contentBase64: encodeBase64(new TextEncoder().encode('<h1>Hello</h1>')),
} } };
describe('Artifact HTML bundle V1', () => {
  it('starts declared verified runtime reads while the first response is held', async () => {
    const worker = 'assets/sheet.worker-TEST.js';
    const wasm = 'assets/engine-TEST.wasm';
    const markup = artifactHtmlBundleFromBodyV1(
      '<meta name="happier-deferred-preload" content="./assets/sheet.worker.js">'
      + '<meta name="happier-deferred-preload" content="./assets/engine.wasm">'
      + '<meta name="happier-deferred-preload" content="./assets/absent.wasm">',
    );
    const html = buildArtifactHtmlDocumentV1(markup, {
      generatedArtifactNonce: 'mount-nonce',
      pluginAuthored: true,
      deferredResources: { [worker]: 'text/javascript', [wasm]: 'application/wasm', 'assets/extra-TEST.wasm': 'application/wasm' },
    });
    const scripts = [...html.matchAll(/<script[^>]*>(.*?)<\/script>/gsu)].map(match => match[1]);
    const browser = {
      document: { currentScript: { previousElementSibling: { textContent: scripts[0] } } },
      XMLHttpRequest: class { open() {} },
      Worker: class {},
      URL, fetch, Request, Response, ArrayBuffer, AbortController,
    };
    runInNewContext(scripts[1]!, browser);
    const transport = Object.getOwnPropertyDescriptor(browser, ARTIFACT_HTML_RESOURCE_TRANSPORT_V1)!.value as ArtifactHtmlResourceTransportV1;
    const requests: Parameters<Parameters<ArtifactHtmlResourceTransportV1['connect']>[0]>[0][] = [];
    transport.connect(request => requests.push(request));
    expect(requests.map(request => request.path)).toEqual([worker, wasm]);

    // The page finds the file itself by the address its hint now carries.
    const hints = [...html.matchAll(/<meta name="happier-deferred-preload" content="([^"]*)">/gu)].map(match => match[1]!);
    expect(hints[2]).toBe('./assets/absent.wasm');
    const verify = browser.fetch(hints[1]!);
    const bytes = Uint8Array.of(0, 97, 115, 109).buffer;
    transport.receive({ kind: ARTIFACT_HTML_RESOURCE_RESULT_V1, id: requests[1]!.id, bytes });
    expect(new Uint8Array(await (await verify).arrayBuffer())).toEqual(new Uint8Array(bytes));
    expect(requests.map(request => request.path)).toEqual([worker, wasm]);
    transport.disconnect();
  });

  it('asks once for a declared file that the page waits for and its worker then takes, at each start', async () => {
    const client = createArtifactResourceClient();
    const requested: string[] = [];
    client.transport.connect(request => {
      requested.push(request.path);
      queueMicrotask(() => client.transport.receive({ kind: ARTIFACT_HTML_RESOURCE_RESULT_V1, id: request.id, bytes: Uint8Array.of(1).buffer }));
    });
    client.preload(['engine.wasm']);
    for (const start of [1, 2]) {
      await client.read('engine.wasm');
      expect(new Uint8Array(await client.read('engine.wasm', undefined, 'worker-resource'))).toEqual(Uint8Array.of(1));
      expect(requested).toHaveLength(start);
    }
  });

  it('shows the Session entry point outside a live Work mount', () => {
    const source = artifactHtmlBundleFromBodyV1('<button id="native-work-row">Open</button>');
    const saved = buildArtifactHtmlDocumentV1(source, {
      requestedCapabilities: {
        hostMethods: ['readResource', 'watchResource'],
        resources: [{ hostRead: 'session.work.get', input: {} }],
        network: 'none',
      },
    });
    expect(saved).toContain(SESSION_WORK_OUTSIDE_SESSION_MESSAGE);
    expect(saved).not.toContain('native-work-row');
    expect(saved, 'readable on a dark page').toContain('<meta name="color-scheme" content="light dark">');
  });
  it('admits blob workers only in a verified plugin document that ships a worker', () => {
    const input = artifactHtmlBundleFromBodyV1('<main id="viewer"></main>');
    input.files['assets/engine.worker-TEST.js'] = {
      mime: 'text/javascript',
      contentBase64: encodeBase64(new TextEncoder().encode('postMessage("ready")')),
    };
    const mount = { generatedArtifactNonce: 'mount-nonce' };
    const hosted = buildArtifactHtmlDocumentV1(input, { ...mount, pluginAuthored: true });
    expect(hosted.match(/worker-src blob:/gu)).toHaveLength(2);
    expect(buildArtifactHtmlDocumentV1(input, mount)).not.toContain('worker-src blob:');
    expect(buildArtifactHtmlDocumentV1(artifactHtmlBundleFromBodyV1('<p>Text</p>'), {
      ...mount, pluginAuthored: true,
    })).not.toContain('worker-src blob:');
  });
  it('lets the small script of a generated page do what its modules import at run time, with the same rights', () => {
    const generated = { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true };
    const page = (source: string, options = generated) => buildArtifactHtmlDocumentV1(
      artifactHtmlBundleFromBodyV1(`<p>Page</p><script type="module">${source}</script>`), options);
    const source = "export const load = name => import(new URL('./parts/' + name, import.meta.url).href);";
    const plain = page('export const load = 1;');
    const importing = page(source);
    const from = JSON.stringify('https://happier-bundle.invalid/index.html');
    const importer = /Object\.defineProperty\(globalThis,"__HAPPIER_HTML_BUNDLE_IMPORT_V1__".*?\}\);/u;

    expect(importing).toContain(`load = name => globalThis.__HAPPIER_HTML_BUNDLE_IMPORT_V1__(new URL('./parts/' + name, ({url:${from}}).url).href,${from});`);
    // The importer and the page's own source are all that differs: policy, admission and scripts stay as they are.
    const withoutSource = (html: string) => html.replace(importer, '').replace(/data:text\/html;base64,[^"]*/u, '').replace(/export const load = .*?(?=<\/script>)/u, '');
    expect(plain).not.toMatch(importer);
    expect(withoutSource(importing)).toBe(withoutSource(plain));
    // Pages that other people or agents wrote keep the browser's own import.
    const { generatedArtifactNonce: _nonce, ...authored } = generated;
    expect(buildArtifactHtmlDocumentV1(artifactHtmlBundleFromBodyV1(`<script type="module">${source}</script>`), authored))
      .toContain(`load = name => import(globalThis.__HAPPIER_HTML_BUNDLE_RESOLVE_V1__(new URL('./parts/' + name, ({url:${from}}).url).href,${from}));`);
  });
  it('builds the same guest document when the host only exposes bytecode function bodies', () => {
    const options = { guestBootstrapScript: 'globalThis.guestStarted = true;' };
    const expected = buildArtifactHtmlDocumentV1(bundle, options);
    // Hermes can expose bytecode placeholders instead of executable function source.
    const nativeFunctionSource = vi.spyOn(Function.prototype, 'toString')
      .mockReturnValue('function compiled() { [bytecode] }');
    try {
      expect(buildArtifactHtmlDocumentV1(bundle, options) === expected).toBe(true);
    } finally {
      nativeFunctionSource.mockRestore();
    }
  });

  it('keeps the egress ceiling on Artifact HTML and leaves trusted plugin UI its link hints and RTC', () => {
    // Owner ruling 2026-10-29: plugins are trusted; the ceiling protects users
    // from HTML by agents or other people, which is the default.
    const bundle = artifactHtmlBundleFromBodyV1('<link rel="dns-prefetch" href="https://hint.example.test/"><iframe src="about:blank"></iframe><p>Body</p>');
    const artifact = buildArtifactHtmlDocumentV1(bundle);
    const plugin = buildArtifactHtmlDocumentV1(bundle, { pluginAuthored: true });
    expect(artifact).not.toContain('hint.example.test');
    expect(artifact).toContain('RTCPeerConnection');
    expect(plugin).toContain('<link rel="dns-prefetch" href="https://hint.example.test/">');
    expect(artifact).not.toContain('<iframe');
    expect(plugin).toContain('<iframe src="about:blank"></iframe>');
    expect(plugin).not.toContain('Nested browsing contexts are unavailable');
    expect(plugin).toContain('content="worker-src \'none\'"');
    expect(artifact).toContain('Content-Security-Policy');
  });

  it('keeps generated prototype-looking directories ordinary without changing prototypes or admitting inherited files', () => {
    const path = 'constructor/prototype/__proto__/asset#%.json';
    const input = { ...bundle, files: { ...bundle.files, [path]: { mime: 'application/json', contentBase64: 'e30=' } } };
    const parsed = GeneratedArtifactHtmlBundleV1Schema.parse(input);
    expect(Object.hasOwn(parsed.files, path)).toBe(true);
    expect(Object.getPrototypeOf(parsed.files)).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, 'mime')).toBe(false);
    const unsafe: unknown = JSON.parse(JSON.stringify(input).replace('"files":{', '"files":{"__proto__":{"mime":"application/json","contentBase64":"e30="},'));
    const opened = GeneratedArtifactHtmlBundleV1Schema.parse(unsafe);
    expect(Object.hasOwn(opened.files, '__proto__')).toBe(false);
    expect(Object.getPrototypeOf(opened.files)).toBe(Object.prototype);
    expect(Object.hasOwn(Object.prototype, 'mime')).toBe(false);
    const inherited = Object.assign(Object.create({ [path]: input.files[path] }), bundle.files);
    expect(Object.hasOwn(GeneratedArtifactHtmlBundleV1Schema.parse({ ...bundle, files: inherited }).files, path)).toBe(false);
  });
  it('rejects traversal and encoded separators through the generated resolver as well as unsafe physical paths', () => {
    for (const path of ['../index.html', '/index.html', 'a\\index.html', 'a//index.html', 'a/./index.html', 'https:x', 'a\u0000x']) {
      expect(GeneratedArtifactHtmlBundleV1Schema.safeParse({ ...bundle, entrypoint: path, files: { [path]: bundle.files['index.html'] } }).success).toBe(false);
    }
    for (const source of ['../index.html', '%2e%2e/index.html', 'a%2findex.html', 'a%5cindex.html']) {
      expect(() => buildArtifactHtmlDocumentV1(artifactHtmlBundleFromBodyV1(`<script src="${source}"></script>`), { generatedArtifactNonce: 'mount-nonce' })).toThrow();
    }
  });
  it('opens producer-portable generated filenames without widening caller HTML paths or aliasing encoded names', () => {
    const input = artifactHtmlBundleFromBodyV1('<script type="module" src="constructor/main%23%25.js"></script>'
      + '<link rel="stylesheet" href="constructor/style%23%25.css">');
    const file = (mime: string, text: string) => ({ mime, contentBase64: encodeBase64(new TextEncoder().encode(text)) });
    input.files['constructor/main#%.js'] = file('text/javascript', 'import "./child%23%25.js"; import("./%252e%252e/dynamic%23%25.js"); fetch("./@data%23%25.json")');
    input.files['constructor/child#%.js'] = file('text/javascript', 'export const value = 42');
    input.files['constructor/%2e%2e/dynamic#%.js'] = file('text/javascript', 'export const value = 84');
    input.files['constructor/@data#%.json'] = file('application/json', '{"value":42}');
    input.files['constructor/style#%.css'] = file('text/css', '@import "./nested%23%25.css";');
    input.files['constructor/nested#%.css'] = file('text/css', 'body { color: red }');
    input.files['unused#%.txt'] = file('text/plain', 'A declared unused producer asset must remain valid');
    expect(Object.keys(input.files).every(isPortableRelativePath)).toBe(true);
    expect(ArtifactHtmlBundleV1Schema.safeParse(input).success).toBe(false);
    const html = buildArtifactHtmlDocumentV1(input, { generatedArtifactNonce: 'mount-nonce' });
    expect(html).toContain('https://happier-bundle.invalid/constructor/main%23%25.js');
    expect(html).toContain('https://happier-bundle.invalid/constructor/%252e%252e/dynamic%23%25.js');
    expect(html).toContain('https://happier-bundle.invalid/constructor/@data%23%25.json');
    expect(html).toContain('https://happier-bundle.invalid/unused%23%25.txt');
  });
  it('rejects a generated nonce that could be empty or alter the CSP grammar', () => {
    for (const generatedArtifactNonce of ['', "nonce'; script-src *", 'nonce" data-x="injected', 'two nonces']) {
      expect(() => buildArtifactHtmlDocumentV1(bundle, { generatedArtifactNonce })).toThrow();
    }
  });
  it('opens a source set with inline and bundled images and preserves their descriptors', () => {
    const inline = 'data:image/svg+xml,%3Csvg%20viewBox=%220,0,1,1%22%2F%3E';
    const local = { mime: 'image/png', contentBase64: 'AQID' };
    const source = (path: string) => artifactHtmlBundleFromBodyV1(
      `<img srcset="${inline} 1x, ${path} 2x">`,
    );
    const input = source('picture.png');
    input.files['picture.png'] = local;

    expect(buildArtifactHtmlDocumentV1(input)).toContain(
      `srcset="${inline} 1x, data:image/png;base64,${local.contentBase64} 2x"`,
    );
  });

  it('opens a page that names a missing picture, and refuses it only for an author who can still add the file', () => {
    const input = { ...artifactHtmlBundleFromBodyV1('<h1>Trip</h1><img src="img/missing.png" alt="The harbour"><img src="there.png">'
      + '<div style="background: url(gone.png)"></div>'), requestedCapabilities: { network: 'open' as const } };
    input.files['there.png'] = { mime: 'image/png', contentBase64: 'AQID' };

    const html = buildArtifactHtmlDocumentV1(input);
    expect(html).toContain('<h1>Trip</h1>');
    expect(html).toContain('src="data:image/png;base64,AQID"');
    // Never a relative address: with an open network the browser would ask the Home for it.
    expect(html).toContain('<img src="https://happier-bundle.invalid/img/missing.png" alt="The harbour">');
    expect(html).toContain('https://happier-bundle.invalid/gone.png');
    expect(() => buildArtifactHtmlDocumentV1(input, { refuseMissingAssets: true })).toThrow('missing.png');
  });

  it.each(['', ' type="module"'])('refuses a page whose script%s is missing', type => {
    const input = artifactHtmlBundleFromBodyV1(`<h1>Trip</h1><script${type} src="main.js"></script>`);
    expect(() => buildArtifactHtmlDocumentV1(input)).toThrow('main.js');
  });

  it('carries a page module once: the entry script imports the copy local reads use', () => {
    const input = artifactHtmlBundleFromBodyV1('<script type="module" src="assets/app.js"></script>');
    const source = 'export const start = () => document.title = "Studio"; start();';
    input.files['assets/app.js'] = { mime: 'text/javascript', contentBase64: encodeBase64(new TextEncoder().encode(source)) };

    const html = buildArtifactHtmlDocumentV1(input, { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true });

    const contentBase64 = encodeBase64(new TextEncoder().encode(`${source}\n//# sourceURL=https://happier-bundle.invalid/assets/app.js`));
    expect(html.split(`data:text/javascript;base64,${contentBase64}`)).toHaveLength(2);
    const imports = JSON.parse(/<script type="importmap"[^>]*>(.*?)<\/script>/su.exec(html)![1]!).imports;
    const entry = /<script type="module" nonce="mount-nonce">import "([^"]+)";<\/script>/u.exec(html);
    expect(imports[entry![1]!]).toContain(contentBase64);
  });

  it.each(['\u2028', '\u2029'])('keeps the name of a page script on one line when its path holds a line separator', separator => {
    const input = artifactHtmlBundleFromBodyV1(`<script type="module" src="a${separator}alert(1).js"></script>`);
    input.files[`a${separator}alert(1).js`] = { mime: 'text/javascript', contentBase64: encodeBase64(new TextEncoder().encode('start();')) };

    const html = buildArtifactHtmlDocumentV1(input, { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true });

    const script = /data:text\/javascript;base64,([^"]+)/u.exec(html)![1]!;
    expect(Buffer.from(script, 'base64').toString('utf8').split(/[\n\r\u2028\u2029]/u)).toEqual([
      'start();', `//# sourceURL=https://happier-bundle.invalid/a${encodeURIComponent(separator)}alert(1).js`,
    ]);
  });

  it('lets a verified plugin defer an optional bare dynamic import to the browser', () => {
    const makeBundle = (source: string, importMap = '') => {
      const input = artifactHtmlBundleFromBodyV1(`${importMap}<script type="module" src="main.js"></script>`);
      input.files['main.js'] = {
        mime: 'text/javascript', contentBase64: encodeBase64(new TextEncoder().encode(source)),
      };
      return input;
    };
    const dynamicSource = 'if (globalThis.runNodeBranch) await import("process");';
    const verifiedPlugin = { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true };
    const optional = makeBundle(dynamicSource);

    const written = 'if (globalThis.runNodeBranch) await globalThis.__HAPPIER_HTML_BUNDLE_IMPORT_V1__("process","https://happier-bundle.invalid/main.js");\n//# sourceURL=https://happier-bundle.invalid/main.js';
    expect(buildArtifactHtmlDocumentV1(optional, verifiedPlugin)).toContain(encodeBase64(new TextEncoder().encode(written)));
    expect(() => buildArtifactHtmlDocumentV1(optional)).toThrow('Unresolved HTML bundle module: process');
    expect(() => buildArtifactHtmlDocumentV1(makeBundle('import "process";'), verifiedPlugin))
      .toThrow('Unresolved HTML bundle module: process');
    expect(() => buildArtifactHtmlDocumentV1(makeBundle('await import("./missing.js");'), verifiedPlugin))
      .toThrow('HTML bundle asset is missing: missing.js');
    expect(() => buildArtifactHtmlDocumentV1(makeBundle(dynamicSource,
      '<script type="importmap">{"imports":{"process":null}}</script>'), verifiedPlugin))
      .toThrow('Unresolved HTML bundle module: process');
  });

  it('authorizes only verified archive scripts and host bootstrap in the generated nonce profile', () => {
    const input = artifactHtmlBundleFromBodyV1('<script src="main.js" nonce="authored"></script>'
      + '<script nonce="mount-nonce">globalThis.injected = true</script>'
      + '<script src="data:text/javascript,globalThis.injected=true" nonce="mount-nonce"></script>'
      + '<script src="https://attacker.example/attack.js" nonce="mount-nonce"></script>'
      + '<script src="payload.json" nonce="mount-nonce"></script>'
      + '<script src="payload.html" nonce="mount-nonce"></script>'
      + '<script src="payload.css" nonce="mount-nonce"></script>'
      + '<script src="payload.txt" nonce="mount-nonce"></script>'
      + '<svg><script src="main.js" nonce="mount-nonce">globalThis.svgInjected = true</script></svg>'
      + '<p nonce="mount-nonce" onclick="globalThis.injected=true">Hello</p>');
    input.files['main.js'] = { mime: 'text/javascript', contentBase64: encodeBase64(new TextEncoder().encode('globalThis.started = true')) };
    for (const [path, mime] of [['payload.json', 'application/json'], ['payload.html', 'text/html'], ['payload.css', 'text/css'], ['payload.txt', 'text/plain']] as const) {
      input.files[path] = { mime, contentBase64: input.files['main.js'].contentBase64 };
    }
    const html = buildArtifactHtmlDocumentV1(input, {
      generatedArtifactNonce: 'mount-nonce',
      requestedCapabilities: { network: 'open' },
      guestBootstrapScript: 'globalThis.guestStarted = true;',
    });
    const csp = /content="([^"]*)"/u.exec(html)?.[1] ?? '';
    expect(csp).toContain("script-src 'nonce-mount-nonce';");
    expect(csp).toContain('style-src data:;');
    expect(csp).toContain("media-src 'none';");
    expect(csp).toContain('connect-src data:;');
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval|https:|blob:/u);
    const policies = [...html.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/gu)].map(match => match[1]);
    expect(policies).toHaveLength(2);
    expect(policies[1]).toBe(buildArtifactHtmlContentCspV1({ network: 'none' }));
    expect(policies[1]).not.toContain('nonce-');
    for (const directive of ['default-src', 'frame-src', 'worker-src', 'object-src', 'base-uri', 'form-action']) {
      expect(csp).toContain(`${directive} 'none'`);
    }
    const tags = html.match(/<script\b[^>]*>/gu) ?? [];
    expect(tags).toHaveLength(11);
    expect(tags.filter(tag => tag.includes('nonce="mount-nonce"'))).toHaveLength(3);
    expect(tags.slice(0, 3).every(tag => tag.includes('nonce="mount-nonce"'))).toBe(true);
    expect(tags[2]).toContain('src="data:text/javascript;base64,');
    expect(tags.slice(3).some(tag => tag.includes('nonce='))).toBe(false);
    expect(html).not.toContain('<p nonce=');
    expect(html).not.toContain('nonce="authored"');
  });
  it('lets trusted generated plugin UI compile WebAssembly while scripts stay nonce-bound', () => {
    const bundle = artifactHtmlBundleFromBodyV1('<p>Player</p>');
    const plugin = buildArtifactHtmlDocumentV1(bundle, { generatedArtifactNonce: 'mount-nonce', pluginAuthored: true });
    // Every policy applies: each one must admit WebAssembly or compilation is refused.
    const policies = (html: string) => [...html.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/gu)].map(match => match[1]);
    const pluginPolicies = policies(plugin);
    expect(pluginPolicies[0]).toContain("script-src 'nonce-mount-nonce' 'wasm-unsafe-eval';");
    expect(pluginPolicies[0]).not.toMatch(/script-src [^;]*'unsafe-inline'/u);
    expect(pluginPolicies.length).toBeGreaterThan(1);
    for (const policy of pluginPolicies) {
      expect(policy).toMatch(/script-src [^;]*'wasm-unsafe-eval'/u);
      expect(policy).not.toContain("'unsafe-eval'");
    }
    const other = buildArtifactHtmlDocumentV1(bundle, { generatedArtifactNonce: 'mount-nonce' });
    expect(policies(other)[0]).toContain("script-src 'nonce-mount-nonce';");
    for (const policy of policies(other)) expect(policy).not.toContain('wasm-unsafe-eval');
  });
  it('allows local blob images and declared image origins in both trusted generated policies', () => {
    const bundle = artifactHtmlBundleFromBodyV1('<p>Photo editor</p>');
    const origin = 'https://images.unsplash.com';
    const options = { generatedArtifactNonce: 'mount-nonce', requestedCapabilities: { networkOrigins: [origin] } };
    const policies = (html: string) => [...html.matchAll(/http-equiv="Content-Security-Policy" content="([^"]*)"/gu)].map(match => match[1]);
    const online = policies(buildArtifactHtmlDocumentV1(bundle, { ...options, pluginAuthored: true }));
    expect(online).toHaveLength(2);
    for (const policy of online) {
      expect(policy).toContain(`img-src data: blob: ${origin};`);
      expect(policy).toContain('connect-src data:;');
    }
    for (const policy of policies(buildArtifactHtmlDocumentV1(bundle, { ...options, pluginAuthored: true, networkOff: true }))) {
      expect(policy).toContain('img-src data: blob:;');
      expect(policy).toContain('connect-src data:;');
      expect(policy).not.toMatch(/script-src [^;]*blob:/u);
    }
    for (const policy of policies(buildArtifactHtmlDocumentV1(bundle, options))) expect(policy).toContain('img-src data:;');
    for (const policy of policies(buildArtifactHtmlDocumentV1(bundle))) expect(policy).toContain('img-src data:;');
  });
  it('reads retained bundle annotations without relaxing executable authoring or known paths', () => {
    const saved = { ...bundle, requestedCapabilities: { network: 'open' } };
    const retained = { ...saved, retired: true, files: { 'index.html': {
      ...saved.files['index.html'], retired: true } }, requestedCapabilities: {
      ...saved.requestedCapabilities, retired: true } };
    const encoded = JSON.stringify(retained);
    expect(artifactHtmlBundleFromBodyV1(encoded, ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored')).toEqual(saved);
    expect(readArtifactPublicNetworkPolicyV1({ artifactId: 'artifact', header: { kind: 'html' }, htmlBundle: retained }))
      .toEqual({ network: 'open', networkOrigins: [] });
    expect(readArtifactPublicNetworkPolicyV1({ artifactId: 'artifact',
      header: { kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 }, body: encoded }))
      .toEqual({ network: 'open', networkOrigins: [] });
    expect(() => artifactHtmlBundleFromBodyV1(encoded, ARTIFACT_HTML_BUNDLE_MIME_V1)).toThrow();
    expect(() => artifactHtmlBundleFromBodyV1(JSON.stringify({ ...retained,
      entrypoint: '../index.html' }), ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored')).toThrow();
    expect(() => artifactHtmlBundleFromBodyV1(JSON.stringify({ ...retained,
      requestedCapabilities: { network: '*' } }), ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored')).toThrow();
  });
  it('projects the same allowed origins without walking an already admitted multi-file bundle', () => {
    const header = { kind: 'html', mime: ARTIFACT_HTML_BUNDLE_MIME_V1 };
    const body = JSON.stringify({ ...bundle, files: { ...bundle.files,
      'style.css': { mime: 'text/css', contentBase64: 'YQ==' } },
      requestedCapabilities: { networkOrigins: ['https://b.example.test', 'https://a.example.test'] } });
    const admitted = artifactHtmlBundleFromBodyV1(body, header.mime, 'stored');
    const assets = vi.spyOn(admitted, 'files', 'get');
    try {
      const expected = { network: 'origins', networkOrigins: ['https://a.example.test', 'https://b.example.test'] };
      expect(readArtifactPublicNetworkPolicyV1({ artifactId: 'artifact', header, body })).toEqual(expected);
      expect(readArtifactPublicNetworkPolicyV1({ artifactId: 'artifact', header, htmlBundle: admitted })).toEqual(expected);
      expect(assets).not.toHaveBeenCalled();
    } finally { assets.mockRestore(); }
  });

  it('executes a supplied guest bootstrap before author scripts without widening network policy', () => {
    const input = artifactHtmlBundleFromBodyV1('<script>globalThis.authorStarted = true</script>');
    const html = buildArtifactHtmlDocumentV1(input, { guestBootstrapScript: 'globalThis.guestStarted = "</script>";' });
    expect(html.indexOf('guestStarted')).toBeGreaterThan(0);
    expect(html.indexOf('guestStarted')).toBeLessThan(html.indexOf('authorStarted'));
    expect(html).toContain('<\\/script>');
    expect(html).toContain("script-src 'unsafe-inline' data:;");
    expect(html).toContain('connect-src data:;');
    expect(html).not.toContain('https:;');
  });
  it('persists the effective network declaration in a self-contained saved bundle and rejects malformed declarations', () => {
    for (const requestedCapabilities of [{ network: 'open' }, { network: 'none' }, { networkOrigins: ['https://cdn.example.com'] }]) {
      const saved = { ...bundle, requestedCapabilities };
      expect(ArtifactHtmlBundleV1Schema.safeParse(saved).success).toBe(true);
      expect(artifactHtmlBundleFromBodyV1(JSON.stringify(saved), ARTIFACT_HTML_BUNDLE_MIME_V1)).toEqual(saved);
    }
    for (const requestedCapabilities of [{ network: '*' }, { networkOrigins: ['https://*.example.com'] }]) {
      expect(ArtifactHtmlBundleV1Schema.safeParse({ ...bundle, requestedCapabilities }).success).toBe(false);
    }
  });
  it('reopens the visual snapshot without script execution or network even under an open viewer policy', () => {
    const html = '<h1>Frozen totals</h1><p onclick="globalThis.authorRan = true">42</p>'
      + '<script>globalThis.authorRan = true</script><img src="https://images.example.test/photo.png" alt="Photo">'
      + '<a href="javascript:globalThis.authorRan = true">Ignored address</a>';
    const saved = { ...artifactHtmlBundleFromBodyV1(html), inert: true, requestedCapabilities: { network: 'none' } };
    const reopened = artifactHtmlBundleFromBodyV1(JSON.stringify(saved), ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored');
    const replay = buildArtifactHtmlDocumentV1(reopened, {
      pluginAuthored: true,
      guestBootstrapScript: 'globalThis.bridgeRan = true',
      requestedCapabilities: { network: 'open' },
      externalHttpLinks: true,
    });

    expect(replay).toContain('<h1>Frozen totals</h1>');
    expect(replay).toContain("script-src 'none'");
    expect(replay).toContain("connect-src 'none'");
    expect(replay).not.toMatch(/<script|onclick|javascript:|images\.example\.test|bridgeRan/u);
  });

  it('keeps the visual and words from the same saved bytes, with usable inline content and inert link metadata', () => {
    const prepared = prepareArtifactVisualSnapshotV1('<style>strong { color: red }</style>'
      + '<h2>Frozen report</h2><p>Total <strong>42</strong></p><ul><li>Reviewed</li><li>Ready</li></ul>'
      + '<table><tr><th>Month</th><th>Total</th></tr><tr><td>June</td><td>42</td></tr></table>'
      + '<p><span role="img" aria-label="External chart">External chart</span>'
      + '<span role="img" aria-label="Unreadable canvas"></span></p>'
      + '<img src="data:image/png;base64,AA==" alt="Inline picture">'
      + '<svg><image href="data:image/png;base64,AA=="></image><text>Graph label</text><text>May</text></svg>'
      + '<p><input value="Approved"><textarea>Original note</textarea></p>'
      + '<p><a href="https://example.test/report">Read <strong>report</strong></a> and '
      + '<a href="http://example.test/calendar">calendar</a></p><a href="javascript:void(0)">Bad link</a>'
      + '<script>Not part of the report</script><div hidden>Hidden words</div>');
    const reopened = artifactHtmlBundleFromBodyV1(JSON.stringify(prepared), ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored');
    const savedHtml = new TextDecoder().decode(decodeBase64(reopened.files[reopened.entrypoint].contentBase64));

    expect(buildArtifactHtmlDocumentV1(reopened)).toBe(savedHtml);
    expect(savedHtml).toContain('style>strong { color: red }');
    expect(savedHtml).toContain('<img src="data:image/png;base64,AA==" alt="Inline picture">');
    expect(savedHtml).not.toMatch(/<script|javascript:|<a href=/u);
    expect(projectArtifactVisualSnapshotWordsV1(reopened)).toEqual({
      text: 'Frozen report\nTotal 42\nReviewed\nReady\nMonth\tTotal\nJune\t42\nExternal chart Unreadable canvas'
        + '\nInline picture\nGraph label\nMay\nApproved Original note\nRead report and calendar\nBad link',
      links: [
        { label: 'Read report', href: 'https://example.test/report' },
        { label: 'calendar', href: 'http://example.test/calendar' },
      ],
    });
  });

  it.each([
    ['its own sentence', '<meta name="description" content="Stock and orders &amp; what to buy"><h1>Stock</h1>', 'Stock and orders & what to buy'],
    ['none without one', '<title>Stock</title><h1>Stock</h1>', null],
    ['none for an empty one', '<meta name="description" content=" \n ">', null],
    ['entities decoded once, markup as the letters it is', '<meta name="Description" content="&lt;b&gt;Now&lt;/b&gt; &amp;lt;i&amp;gt;">', '<b>Now</b> &lt;i&gt;'],
    ['one line without characters that turn the text around it', '<meta name="description" content="Stock\n\tby &#x202e;shelf">', 'Stock by shelf'],
    ['none from words that only look like a head', '<h1>Stock</h1><pre>&lt;meta name="description" content="No"&gt;</pre>', null],
  ])('reads what a page says about itself, and leaves it out of a snapshot: %s', (_name, html, expected) => {
    expect(readArtifactHtmlDescriptionV1(artifactHtmlBundleFromBodyV1(html))).toBe(expected);
    expect(readArtifactHtmlDescriptionV1(prepareArtifactVisualSnapshotV1(html))).toBeNull();
  });

  it('freezes captured form values for the same read-only display before and after saving', () => {
    const prepared = prepareArtifactVisualSnapshotV1('<input value="Frozen number"><input type="checkbox" checked>'
      + '<textarea>Frozen note</textarea><select><option>First</option><option selected>Second</option></select>');
    const reopened = artifactHtmlBundleFromBodyV1(JSON.stringify(prepared), ARTIFACT_HTML_BUNDLE_MIME_V1, 'stored');
    const replay = buildArtifactHtmlDocumentV1(reopened);
    expect(replay).toBe(buildArtifactHtmlDocumentV1(prepared));
    expect(replay).toContain('<input value="Frozen number" readonly="">');
    expect(replay).toContain('<input type="checkbox" checked="" disabled="">');
    expect(replay).toContain('<textarea readonly="">Frozen note</textarea>');
    expect(replay).toContain('<select disabled=""><option>First</option><option selected="">Second</option></select>');
  });

  it('reopens the posted snapshot with its Account maker and source revision alongside legacy returns', () => {
    const returned = {
      v: 1, at: 123,
      by: { kind: 'account', id: 'admitted-account', sessionId: 'original-page-session' },
      source: { itemId: 'chart', revision: 'r1' },
    };
    expect(readArtifactReturnedV1(JSON.parse(JSON.stringify({ returned })))).toEqual(returned);
    expect(readArtifactReturnedV1({ returned: {
      ...returned,
      by: { kind: 'account', id: 'admitted-account' },
    } })).toBeNull();

    for (const kind of ['session', 'execution_run', 'workflow_run']) {
      const legacy = { v: 1, at: 25, by: { kind, id: 'legacy-maker' }, forSessionId: 'original-session' };
      expect(readArtifactReturnedV1({ returned: { ...legacy, unknownField: true } })).toEqual(legacy);
    }
  });

  it('fails malformed reader policy closed and lets explicit stored/share overrides narrow a saved policy', () => {
    for (const policy of [null, { network: '*' }, { network: 'open', networkOrigins: ['https://api.example.com'] }, { networkOrigins: ['https://*.example.com'] }]) {
      expect(buildArtifactHtmlContentCspV1(policy)).not.toContain('https:');
    }
    const saved = { ...bundle, requestedCapabilities: { network: 'open' as const } };
    expect(buildArtifactHtmlDocumentV1(saved)).toContain('connect-src data: https:;');
    expect(buildArtifactHtmlDocumentV1(saved, { networkOff: true })).toContain('connect-src data:;');
    expect(buildArtifactHtmlDocumentV1(saved, { requestedCapabilities: { network: 'none' } })).toContain('connect-src data:;');
  });
  it('normalizes a document and authenticates the closed bundle shape', () => {
    expect(artifactHtmlBundleFromBodyV1('<h1>Hello</h1>')).toEqual(bundle);
    expect(artifactHtmlBundleFromBodyV1('<h1>Hello</h1>', ' Text/HTML; charset=utf-8 ')).toEqual(bundle);
    expect(artifactHtmlBundleFromBodyV1(new TextEncoder().encode(JSON.stringify(bundle)), ARTIFACT_HTML_BUNDLE_MIME_V1)).toEqual(bundle);
    expect(isArtifactHtmlHeaderV1({ kind: 'html' })).toBe(true);
    expect(isArtifactHtmlHeaderV1({ kind: ' html ' })).toBe(false);
    expect(() => artifactHtmlBundleFromBodyV1(new Uint8Array([255]), 'text/html')).toThrow();
    expect(() => artifactHtmlBundleFromBodyV1('x', 'text/plain')).toThrow();
    expect(ArtifactHtmlBundleV1Schema.safeParse({ ...bundle, extra: true }).success).toBe(false);
  });
  it.each(['../index.html', '/index.html', 'a\\index.html', 'a//index.html', 'a/./index.html', 'https:x', 'a%2findex.html', '__proto__', 'a?x', 'a#x'])('rejects unsafe bundle path %s', path => {
    expect(ArtifactHtmlBundleV1Schema.safeParse({ ...bundle, entrypoint: path, files: { [path]: bundle.files['index.html'] } }).success).toBe(false);
  });
  it('accepts ordinary Unicode and space-bearing relative filenames', () => {
    expect(ArtifactHtmlBundleV1Schema.safeParse({ v: 1, entrypoint: '日本 index.html', files: {
      '日本 index.html': bundle.files['index.html'],
      'café image.svg': { mime: 'image/svg+xml', contentBase64: '' },
    } }).success).toBe(true);
  });
  it('refuses noncanonical base64 pad bits and missing asset MIME before execution', () => {
    for (const contentBase64 of ['Zh==', 'Zm9=', 'not base64']) {
      expect(ArtifactHtmlBundleV1Schema.safeParse({ ...bundle, files: {
        'index.html': { mime: 'text/html', contentBase64 },
      } }).success).toBe(false);
    }
    expect(ArtifactHtmlBundleV1Schema.safeParse({ ...bundle, files: {
      'index.html': { contentBase64: '' },
    } }).success).toBe(false);
  });
});
