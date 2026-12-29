import { parse as parseHtml, serialize, defaultTreeAdapter, type DefaultTreeAdapterTypes } from 'parse5';
import { parse as parseModule } from 'es-module-lexer/js';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import { isArtifactHtmlNetworkHintRelV1 } from './artifactHtmlFrameAdmissionV1.js';
import artifactHtmlGuest from './artifactHtmlGuest.generated.json' with { type: 'json' };
import { ArtifactHtmlBundleV1Schema, GeneratedArtifactHtmlBundleV1Schema, type ArtifactHtmlBundleV1 } from './artifactHtmlV1.js';
import type { PluginHostedWebBridgeBootstrapConfigV1 } from '../plugins/ui/hostedWebBridge.js';
import { normalizeUiSurfaceCapabilityRequestV1, type UiSurfaceCapabilityRequestV1 } from '../plugins/contributions/ui/hostedHtmlCapabilitiesV1.js';

export const ARTIFACT_HTML_SANDBOX_V1 = 'allow-scripts';
/** Native top-level documents need a response header; meta cannot sandbox. */
export const ARTIFACT_HTML_RESPONSE_SANDBOX_CSP_V1 = `sandbox ${ARTIFACT_HTML_SANDBOX_V1}`;
// data: connects only to opened bundle bytes. No HTTP, host-origin, worker or
// nested-frame permission is needed to execute modules or read local resources.
export function buildArtifactHtmlContentCspV1(requestedCapabilities?: unknown): string {
  const policy = normalizeUiSurfaceCapabilityRequestV1(requestedCapabilities);
  const destinations = policy?.network === 'open' ? ['https:'] : policy?.network === 'origins' ? policy.networkOrigins : [];
  const remote = destinations.length > 0 ? ' ' + destinations.join(' ') : '';
  return `default-src 'none'; script-src 'unsafe-inline' data:${remote}; style-src 'unsafe-inline' data:${remote}; img-src data:${remote}; font-src data:${remote}; media-src data:${remote}; connect-src data:${remote}; frame-src 'none'; worker-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`;
}
export const ARTIFACT_HTML_CONTENT_CSP_V1 = buildArtifactHtmlContentCspV1();
/** srcdoc inherits this ceiling and adds its own stored, narrower guest policy. */
export const ARTIFACT_HTML_SHELL_CSP_V1 = buildArtifactHtmlContentCspV1({ network: 'open' })
  .replace("script-src 'unsafe-inline' data:", "script-src 'self' 'unsafe-inline' blob: data:")
  .replace("connect-src data:", "connect-src 'self' data:")
  .replace('img-src data:', 'img-src blob: data:')
  .replace('media-src data:', 'media-src blob: data:')
  .replace("object-src 'none'", 'object-src blob:');

const BUNDLE_ORIGIN = 'https://happier-bundle.invalid';
const JAVASCRIPT_MIMES = new Set(['text/javascript', 'application/javascript', 'application/ecmascript', 'text/ecmascript']);
type Element = DefaultTreeAdapterTypes.Element;
type ImportMap = Readonly<Record<string, string | null>>;

function collectFrameElements(parsed: DefaultTreeAdapterTypes.ParentNode, egressCeiling = true): Element[] {
  const elements: Element[] = [];
  const collect = (node: DefaultTreeAdapterTypes.ParentNode): void => {
    for (const child of [...node.childNodes]) {
      if (!('tagName' in child)) continue;
      if (child.tagName === 'base'
        || (egressCeiling && ['iframe', 'frame', 'frameset', 'object', 'embed'].includes(child.tagName))
        || (egressCeiling && child.tagName === 'link' && child.attrs.some(attr => attr.name === 'rel' && isArtifactHtmlNetworkHintRelV1(attr.value)))
        || (child.tagName === 'meta' && child.attrs.some(attr => attr.name === 'http-equiv'))) {
        defaultTreeAdapter.detachNode(child);
        continue;
      }
      elements.push(child);
      collect(child);
      if (child.tagName === 'template' && 'content' in child) collect(child.content);
    }
  };
  collect(parsed);
  return elements;
}
function scriptJson(value: unknown): string {
  return JSON.stringify(value).replaceAll('<', '\\u003c').replaceAll('\u2028', '\\u2028').replaceAll('\u2029', '\\u2029');
}

/**
 * The single portable bundle resolver and document/CSP owner. Parsing happens
 * without a DOM so native, authenticated and public consumers share the same
 * decisions. Module import maps use data URLs: opaque-origin browser tests
 * prove cycles work, while relative imports from a data/blob URL do not.
 */
export function buildArtifactHtmlDocumentV1(bundleInput: ArtifactHtmlBundleV1, options: Readonly<{
  bootstrapConfig?: PluginHostedWebBridgeBootstrapConfigV1;
  /** Host-owned browser client, executed under the same CSP before author code. */
  guestBootstrapScript?: string;
  externalHttpLinks?: boolean;
  requestedCapabilities?: UiSurfaceCapabilityRequestV1;
  networkOff?: boolean;
  /** An author who can still add a forgotten file is told; a reader gets the page with that picture shown as missing. */
  refuseMissingAssets?: boolean;
  /** Generated archive scripts are trusted only after the host verifies their bytes. */
  generatedArtifactNonce?: string;
  /**
   * Trusted plugin UI (owner ruling 2026-10-29): no egress ceiling. Artifact
   * HTML from agents or other people keeps the default ceiling.
   */
  pluginAuthored?: boolean;
}> = {}): string {
  const generatedNonce = options.generatedArtifactNonce;
  const egressCeiling = options.pluginAuthored !== true;
  if (generatedNonce !== undefined && !/^[A-Za-z0-9+/_-]+={0,2}$/u.test(generatedNonce)) {
    throw new Error('Invalid generated Artifact nonce');
  }
  const bundle = (generatedNonce === undefined ? ArtifactHtmlBundleV1Schema : GeneratedArtifactHtmlBundleV1Schema).parse(bundleInput);
  // The trusted generated document gets blob-worker capability when it ships
  // a worker entry. The list resolves local URLs to the verified graph.
  const workerPaths = generatedNonce === undefined || egressCeiling ? [] : Object.keys(bundle.files).filter((path) =>
    /\.worker-[A-Z0-9]+\.js$/u.test(path) && JAVASCRIPT_MIMES.has(bundle.files[path]!.mime.toLowerCase()));
  const workerSource = workerPaths.length ? 'blob:' : "'none'";
  const styleSources = egressCeiling ? 'data:' : "'unsafe-inline' data:";
  const generatedImageOrigins = generatedNonce !== undefined && !egressCeiling && options.networkOff !== true
    ? normalizeUiSurfaceCapabilityRequestV1(options.requestedCapabilities)?.networkOrigins ?? []
    : [];
  const generatedImageSources = ['data:', ...generatedImageOrigins].join(' ');
  // Local resource data URLs represent the verified archive. Script permission
  // is narrower: only the host bootstrap/import map and resolved archive srcs.
  const contentCsp = !egressCeiling && generatedNonce === undefined ? "worker-src 'none'" : generatedNonce === undefined
    ? buildArtifactHtmlContentCspV1(options.networkOff === true ? { network: 'none' }
      : options.requestedCapabilities ?? bundle.requestedCapabilities)
    // Trusted plugin UI may compile WebAssembly (e.g. terminal players); script
    // execution stays bound to the verified archive nonce, and eval stays off.
    : `default-src 'none'; script-src 'nonce-${generatedNonce}'${egressCeiling ? '' : " 'wasm-unsafe-eval'"}; style-src ${styleSources}; img-src ${generatedImageSources}; font-src data:; media-src 'none'; connect-src data:; frame-src 'none'; worker-src ${workerSource}; object-src 'none'; base-uri 'none'; form-action 'none'`;
  const textDecoder = new TextDecoder('utf-8', { fatal: true });
  const textEncoder = new TextEncoder();
  const text = (path: string): string => textDecoder.decode(decodeBase64(bundle.files[path].contentBase64));
  // Physical names are not URL references. Escape URL metacharacters exactly
  // once while retaining the browser's spelling for ordinary path characters.
  const virtualUrl = (path: string): string => new URL(path.replace(/[%#?]/gu, character => encodeURIComponent(character)), BUNDLE_ORIGIN + '/').href;
  const locate = (reference: string, from: string): string | null => {
    if (reference.startsWith('data:') || reference.startsWith('#')) return null;
    const url = new URL(reference, virtualUrl(from));
    if (url.origin !== BUNDLE_ORIGIN) return null;
    // URL normalizes dot segments. Check traversal before that normalization,
    // including encoded segments, so a reference cannot climb above the root.
    const pathname = reference.startsWith(BUNDLE_ORIGIN) ? reference.slice(BUNDLE_ORIGIN.length).split(/[?#]/u)[0] : reference.split(/[?#]/u)[0];
    const segments = pathname.startsWith('/') ? [] : from.split('/').slice(0, -1);
    for (const encoded of pathname.split('/')) {
      const part = decodeURIComponent(encoded);
      if (/[\\\u0000-\u001f\u007f]/u.test(part) || part.includes('/') || (part === '..' && segments.length === 0)) throw new Error('Unsafe HTML bundle resource path');
      if (part === '..') segments.pop();
      else if (part && part !== '.') segments.push(part);
    }
    return decodeURIComponent(url.pathname.slice(1));
  };
  const resolvePath = (reference: string, from: string): string | null => {
    const path = locate(reference, from);
    if (path !== null && !Object.hasOwn(bundle.files, path)) throw new Error('HTML bundle asset is missing: ' + path);
    return path;
  };
  const parsed = parseHtml(text(bundle.entrypoint));
  const elements = collectFrameElements(parsed, egressCeiling);
  const attr = (element: Element, name: string): string | undefined => element.attrs.find(value => value.name === name)?.value;
  const content = (element: Element): string => element.childNodes.filter((child): child is DefaultTreeAdapterTypes.TextNode => child.nodeName === '#text').map(child => child.value).join('');
  const setContent = (element: Element, value: string): void => { element.childNodes = []; defaultTreeAdapter.insertText(element, value); };
  const imports: Record<string, string | null> = Object.create(null);
  const scopes: Record<string, ImportMap> = Object.create(null);
  const readImports = (value: unknown): ImportMap => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid HTML import map');
    const result: Record<string, string | null> = Object.create(null);
    for (const [key, target] of Object.entries(value)) {
      if (target !== null && typeof target !== 'string') throw new Error('Invalid HTML import map target');
      result[key] = target;
    }
    return result;
  };
  for (const element of elements.filter(element => element.tagName === 'script' && attr(element, 'type')?.toLowerCase() === 'importmap')) {
    const value: unknown = JSON.parse(content(element));
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid HTML import map');
    const map = value as Readonly<Record<string, unknown>>;
    if (map.imports !== undefined) Object.assign(imports, readImports(map.imports));
    if (map.scopes !== undefined) {
      if (!map.scopes || typeof map.scopes !== 'object' || Array.isArray(map.scopes)) throw new Error('Invalid HTML import map scopes');
      for (const [scope, values] of Object.entries(map.scopes)) scopes[new URL(scope, virtualUrl(bundle.entrypoint)).href] = readImports(values);
    }
    defaultTreeAdapter.detachNode(element);
  }
  type CompiledImportMap = Readonly<{
    exact: Readonly<Record<string, string | null>>;
    prefixes: readonly (readonly [string, string | null])[];
  }>;
  const compileImportMap = (mapping: ImportMap): CompiledImportMap => {
    const prefixes: Array<readonly [string, string | null]> = [];
    for (const [key, value] of Object.entries(mapping)) {
      if (key.endsWith('/')) prefixes.push([key, value]);
    }
    prefixes.sort((a, b) => b[0].length - a[0].length);
    return { exact: mapping, prefixes };
  };
  const rootImportMap = compileImportMap(imports);
  const compiledScopes = Object.keys(scopes)
    .sort((a, b) => b.length - a.length)
    .map(scope => [scope, compileImportMap({ ...imports, ...scopes[scope] })] as const);
  const resolveModule = (reference: string, from: string): string => {
    if (!/^(?:\.{0,2}\/|[a-zA-Z][a-zA-Z\d+.-]*:)/u.test(reference)) {
      const source = virtualUrl(from);
      let compiled = rootImportMap;
      for (const [scope, scopedMap] of compiledScopes) {
        if (source.startsWith(scope)) {
          compiled = scopedMap;
          break;
        }
      }
      let matchedKey: string | undefined;
      let matchedTarget: string | null | undefined;
      if (Object.hasOwn(compiled.exact, reference)) {
        matchedKey = reference;
        matchedTarget = compiled.exact[reference];
      } else {
        for (const [prefix, target] of compiled.prefixes) {
          if (reference.startsWith(prefix)) {
            matchedKey = prefix;
            matchedTarget = target;
            break;
          }
        }
      }
      if (matchedKey === undefined || matchedTarget === null || matchedTarget === undefined) {
        throw new Error('Unresolved HTML bundle module: ' + reference);
      }
      reference = matchedTarget + reference.slice(matchedKey.length);
      from = bundle.entrypoint;
    }
    const path = resolvePath(reference, from);
    return path === null ? reference : virtualUrl(path);
  };
  const rewriteJavaScript = (code: string, from: string): string => {
    const [references] = parseModule(code);
    if (references.length === 0) return code;
    const fromUrl = virtualUrl(from);
    let fromUrlJson: string | undefined;
    const formatRef = (reference: (typeof references)[number]): string => {
      if (reference.d === -2) {
        fromUrlJson ??= scriptJson(fromUrl);
        return `({url:${fromUrlJson}})`;
      }
      if (reference.n !== undefined) {
        const target = resolveModule(reference.n, from);
        return reference.d === -1 ? target.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('"', '\\"') : scriptJson(target);
      }
      fromUrlJson ??= scriptJson(fromUrl);
      return `globalThis.__HAPPIER_HTML_BUNDLE_RESOLVE_V1__(${code.slice(reference.s, reference.e)},${fromUrlJson})`;
    };
    let nonOverlapping = true;
    for (let i = 1; i < references.length; i += 1) {
      if (references[i]!.s < references[i - 1]!.e) {
        nonOverlapping = false;
        break;
      }
    }
    if (nonOverlapping) {
      const chunks: string[] = [];
      let cursor = 0;
      for (const reference of references) {
        if (reference.s > cursor) chunks.push(code.slice(cursor, reference.s));
        chunks.push(formatRef(reference));
        cursor = reference.e;
      }
      if (cursor < code.length) chunks.push(code.slice(cursor));
      return chunks.join('');
    }
    for (const reference of [...references].reverse()) {
      code = code.slice(0, reference.s) + formatRef(reference) + code.slice(reference.e);
    }
    return code;
  };
  const urls = new Map<string, string>();
  const cssDepsByPath = new Map<string, ReadonlySet<string>>();
  const resolving = new Set<string>();
  const cssFrameStack: Array<{ hitAncestors: Set<string>; deps: Set<string> }> = [];
  const assetUrl = (reference: string, from: string): string => {
    const path = (options.refuseMissingAssets ? resolvePath : locate)(reference, from);
    if (path === null) return reference;
    // As in any browser, one missing picture or stylesheet leaves the rest of the page. The bundle's own address
    // never resolves, so the browser marks the picture and nothing is asked of the Home.
    if (!Object.hasOwn(bundle.files, path)) return virtualUrl(path);
    const suffix = new URL(reference, virtualUrl(from)).hash;
    const asset = bundle.files[path];
    const mime = asset.mime.toLowerCase();
    const parentCssFrame = cssFrameStack.at(-1);
    // Chromium ignores the import back to an ancestor, preserving the rest of
    // each stylesheet. An empty local stylesheet represents that ignored edge.
    if (resolving.has(path)) {
      if (parentCssFrame) {
        parentCssFrame.hitAncestors.add(path);
        parentCssFrame.deps.add(path);
      }
      return `data:${asset.mime};base64,${suffix}`;
    }
    const existing = urls.get(path);
    if (existing !== undefined) {
      if (mime !== 'text/css') return existing + suffix;
      const cachedDeps = cssDepsByPath.get(path);
      let overlapsActiveAncestor = false;
      if (cachedDeps && resolving.size > 0) {
        for (const ancestor of resolving) {
          if (cachedDeps.has(ancestor)) {
            overlapsActiveAncestor = true;
            break;
          }
        }
      }
      if (!overlapsActiveAncestor) {
        if (parentCssFrame) {
          parentCssFrame.deps.add(path);
          if (cachedDeps) for (const dep of cachedDeps) parentCssFrame.deps.add(dep);
        }
        return existing + suffix;
      }
    }
    resolving.add(path);
    let result: string;
    if (mime === 'text/css') {
      const frame = { hitAncestors: new Set<string>(), deps: new Set<string>() };
      cssFrameStack.push(frame);
      const bytes = encodeBase64(textEncoder.encode(rewriteCss(text(path), path)));
      cssFrameStack.pop();
      resolving.delete(path);
      result = `data:${asset.mime};base64,${bytes}`;
      frame.hitAncestors.delete(path);
      // Imported CSS depends on an active ancestor only when a cycle skipped one.
      // Acyclic stylesheets (and cyclic entrypoints whose own cycle closed) cache cleanly.
      if (frame.hitAncestors.size === 0) {
        urls.set(path, result);
        cssDepsByPath.set(path, frame.deps);
      }
      if (parentCssFrame) {
        parentCssFrame.deps.add(path);
        for (const dep of frame.deps) parentCssFrame.deps.add(dep);
        for (const anc of frame.hitAncestors) parentCssFrame.hitAncestors.add(anc);
      }
    } else {
      const bytes = JAVASCRIPT_MIMES.has(mime) ? encodeBase64(textEncoder.encode(rewriteJavaScript(text(path), path))) : asset.contentBase64;
      result = `data:${asset.mime};base64,${bytes}`;
      resolving.delete(path);
      urls.set(path, result);
    }
    return result + suffix;
  };
  const rewriteCss = (css: string, from: string): string => css.replace(
    /\/\*[\s\S]*?(?:\*\/|$)|url\(\s*(?:"([^"]*)"|'([^']*)'|([^\s)]*))\s*\)|@import\s+(?:"([^"]*)"|'([^']*)')|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'/giu,
    (match, doubleUrl: string | undefined, singleUrl: string | undefined, bareUrl: string | undefined,
      doubleImport: string | undefined, singleImport: string | undefined) => {
      const imported = doubleImport ?? singleImport;
      if (imported !== undefined) return `@import url("${assetUrl(imported, from)}")`;
      const url = doubleUrl ?? singleUrl ?? bareUrl;
      return url === undefined ? match : `url("${assetUrl(url, from)}")`;
    },
  );
  // Materialize all files once for runtime resource reads as well as static
  // references. Module identities are virtual URLs; maps preserve cycles.
  for (const path of Object.keys(bundle.files)) assetUrl(virtualUrl(path), bundle.entrypoint);
  for (const element of elements) {
    let scriptNonce: string | undefined;
    // The import map already carries every file. A page module imports that copy: its own data: address would
    // put a large script in the document twice, and run it twice when another module imports it.
    const scriptSource = element.tagName === 'script' && element.namespaceURI === 'http://www.w3.org/1999/xhtml'
      ? attr(element, 'src') : undefined;
    // A page works without a picture but not without its script, so a missing script refuses the page.
    const scriptPath = scriptSource === undefined ? null : resolvePath(scriptSource, bundle.entrypoint);
    const modulePath = attr(element, 'type')?.trim().toLowerCase() === 'module' ? scriptPath : null;
    const importedModule = modulePath !== null && JAVASCRIPT_MIMES.has(bundle.files[modulePath].mime.toLowerCase())
      ? virtualUrl(modulePath) : undefined;
    if (generatedNonce !== undefined) {
      // Authored markup cannot supply execution authority, even if it happens
      // to contain this mount's nonce. Determine provenance before rewriting.
      element.attrs = element.attrs.filter(attribute => attribute.name !== 'nonce');
      // SVG scripts do not use HTML's src attribute, and data: classic scripts
      // lack the server response's nosniff boundary. Preserve both decisions.
      if (scriptPath !== null && JAVASCRIPT_MIMES.has(bundle.files[scriptPath].mime.toLowerCase())) scriptNonce = generatedNonce;
    }
    if (importedModule !== undefined) element.attrs = element.attrs.filter(attribute => attribute.name !== 'src');
    for (const attribute of element.attrs) {
      if (['src', 'poster', 'background'].includes(attribute.name)
        || (attribute.name === 'href' && ['link', 'use', 'image'].includes(element.tagName))) attribute.value = assetUrl(attribute.value, bundle.entrypoint);
      if (attribute.name === 'srcset') {
        // HTML collects the URL up to ASCII whitespace. Only trailing commas
        // delimit a descriptorless URL, so commas inside data URLs survive.
        const urls = /[^,\t\n\f\r ][^\t\n\f\r ]*/gu;
        const descriptors = /(?:[^,(]|\([^)]*(?:\)|$))*/uy;
        const sources: string[] = [];
        for (let match = urls.exec(attribute.value); match; match = urls.exec(attribute.value)) {
          const url = match[0];
          const path = url.replace(/,+$/u, '');
          descriptors.lastIndex = urls.lastIndex;
          const descriptor = path === url ? descriptors.exec(attribute.value)?.[0] ?? '' : '';
          urls.lastIndex += descriptor.length;
          sources.push(assetUrl(path, bundle.entrypoint) + descriptor.trimEnd());
        }
        attribute.value = sources.join(', ');
      }
      if (attribute.name === 'style') attribute.value = rewriteCss(attribute.value, bundle.entrypoint);
    }
    if (scriptNonce !== undefined) element.attrs.push({ name: 'nonce', value: scriptNonce });
    if (importedModule !== undefined) {
      setContent(element, `import ${scriptJson(importedModule)};`);
      continue;
    }
    if (element.tagName === 'style') setContent(element, rewriteCss(content(element), bundle.entrypoint));
    if (element.tagName === 'script' && !attr(element, 'src') && (!attr(element, 'type') || attr(element, 'type')?.toLowerCase() === 'module')) {
      setContent(element, rewriteJavaScript(content(element), bundle.entrypoint).replace(/<\/script/giu, '<\\/script'));
    }
  }
  const html = parsed.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'html')!;
  const head = html.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'head')!;
  // Nonces authorize script requests regardless of their URL, including module
  // descendants. Intersect with the existing no-network policy: its inline
  // allowance cannot bypass the first policy's nonce requirement, while its
  // data-only script source cannot be bypassed by copying the mount nonce.
  // Both policies carry the trusted generated renderer's exact image sources.
  const generatedUrlCeiling = generatedNonce === undefined ? ''
    : `<meta http-equiv="Content-Security-Policy" content="${egressCeiling ? ARTIFACT_HTML_CONTENT_CSP_V1
      : ARTIFACT_HTML_CONTENT_CSP_V1
        .replace("script-src 'unsafe-inline' data:", "script-src 'unsafe-inline' 'wasm-unsafe-eval' data:")
        .replace("worker-src 'none'", `worker-src ${workerSource}`)
        .replace('img-src data:', `img-src ${generatedImageSources}`)}">`;
  // The page may follow the viewer's light or dark theme: one that styles `prefers-color-scheme` does, one that sets its
  // own colours keeps them, and the browser's default ink and controls match the theme. An author's own choice stands.
  const authoredColorScheme = head.childNodes.some(node => 'tagName' in node && node.tagName === 'meta'
    && attr(node, 'name')?.toLowerCase() === 'color-scheme');
  const colorScheme = authoredColorScheme ? '' : '<meta name="color-scheme" content="light dark">';
  const contentPolicy = `<meta http-equiv="Content-Security-Policy" content="${contentCsp}">`;
  const prefix = parseHtml(`${contentPolicy}${generatedUrlCeiling}${colorScheme}<script type="importmap"></script><script></script>`);
  const prefixHtml = prefix.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'html')!;
  const prefixHead = prefixHtml.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'head')!;
  const scripts = prefixHead.childNodes.filter((node): node is Element => 'tagName' in node && node.tagName === 'script');
  const importMap = scripts[0]!;
  const bootstrap = scripts[1]!;
  if (generatedNonce !== undefined) {
    bootstrap.attrs.push({ name: 'nonce', value: generatedNonce });
    importMap.attrs.push({ name: 'nonce', value: generatedNonce });
  }
  const urlMap = Object.fromEntries([...urls].map(([path, url]) => [virtualUrl(path), url]));
  const urlMapJson = scriptJson(urlMap);
  const config = options.bootstrapConfig === undefined ? '' : `Object.defineProperty(globalThis,"__HAPPIER_UI_FRAME_BOOTSTRAP_V1__",{value:Object.freeze(${scriptJson(options.bootstrapConfig)}),writable:false,configurable:false});`;
  const links = options.externalHttpLinks === true ? 'Object.defineProperty(globalThis,"__HAPPIER_UI_FRAME_EXTERNAL_LINKS_V1__",{value:true,writable:false,configurable:false});' : '';
  const guest = options.guestBootstrapScript?.replace(/<\/script/giu, '<\\/script') ?? '';
  setContent(importMap, `{"imports":${urlMapJson}}`);
  // Reuse the adjacent host-written import map for local fetch and XHR.
  // Compile these browser helpers at build time so Hermes-hosted documents
  // receive executable source, just as server- and browser-hosted documents do.
  const admission = egressCeiling ? `${artifactHtmlGuest.admission}();` : '';
  const workerBootstrap = workerPaths.length
    ? `,${scriptJson(workerPaths.map(virtualUrl))},${scriptJson(artifactHtmlGuest.resources)}` : '';
  const resources = `${artifactHtmlGuest.resources}(JSON.parse(document.currentScript.previousElementSibling.textContent).imports,${scriptJson(virtualUrl(bundle.entrypoint))}${workerBootstrap});`;
  setContent(bootstrap, `${config}${links}${admission}${resources}${guest}`);
  for (const node of [...prefixHead.childNodes].reverse()) {
    defaultTreeAdapter.detachNode(node);
    if (head.childNodes[0]) defaultTreeAdapter.insertBefore(head, node, head.childNodes[0]);
    else defaultTreeAdapter.appendChild(head, node);
  }
  return parsed.childNodes.some(node => node.nodeName === '#documentType')
    ? serialize(parsed)
    : '<!doctype html>\n' + serialize(parsed);
}
