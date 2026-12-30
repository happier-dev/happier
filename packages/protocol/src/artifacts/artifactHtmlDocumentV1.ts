import { parse as parseHtml, serialize, defaultTreeAdapter, type DefaultTreeAdapterTypes } from 'parse5';
import { parse as parseModule } from 'es-module-lexer/js';

import { decodeBase64, encodeBase64 } from '../crypto/base64.js';
import type { ArtifactHtmlDeferredResourceV1 } from './artifactHtmlDeferredResourcesV1.js';
import { isArtifactHtmlNetworkHintRelV1 } from './artifactHtmlFrameAdmissionV1.js';
import artifactHtmlGuest from './artifactHtmlGuest.generated.json' with { type: 'json' };
import { artifactHtmlBundleFromBodyV1, ArtifactHtmlBundleV1Schema, GeneratedArtifactHtmlBundleV1Schema, type ArtifactHtmlBundleV1 } from './artifactHtmlV1.js';
import { declaresSessionWork, SESSION_WORK_OUTSIDE_SESSION_MESSAGE } from '../plugins/ui/sessionWorkResource.js';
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
/** A text or background colour a page sets itself, in a stylesheet or a style attribute. */
const OWN_COLOR = /(?:^|[;{\s/])(?:color|background(?:-color|-image)?)\s*:(?!\s*(?:inherit|initial|unset|revert|revert-layer|transparent|none|currentcolor)\b)/iu;
/** What a page says about light and dark: its scheme, a query for the viewer's, or the viewer's own theme colours. */
const LIGHT_AND_DARK = /color-scheme|light-dark\(|--happier-|<happier-/iu;
const BOTH_SCHEMES = /\b(?:light\s+dark|dark\s+light)\b/iu;
/** WebKit takes `light dark` from the system, not from the frame the App themes; only its media queries follow the frame.
 *  So a page that follows is told which of the two it is, and its own `color-scheme: light dark` takes that answer.
 *  A data: stylesheet is within every content policy, and `:where` lets any rule of the page win. */
const FOLLOW_VIEWER_THEME = `<link rel="stylesheet" href="data:text/css,${encodeURIComponent(
  ':where(:root){--happier-color-scheme:light;color-scheme:var(--happier-color-scheme);color:var(--happier-plugin-color-text,CanvasText)}'
    + '@media(prefers-color-scheme:dark){:where(:root){--happier-color-scheme:dark}}',
)}">`;
const JAVASCRIPT_MIMES = new Set(['text/javascript', 'application/javascript', 'application/ecmascript', 'text/ecmascript']);
export function isArtifactHtmlGeneratedWorkerPathV1(path: string): boolean {
  return /\.worker-[A-Z0-9]+\.js$/u.test(path);
}

type Element = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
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

type ArtifactHtmlDocumentOptionsV1 = Readonly<{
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
  /** Browser-only runtime resources served by this verified document's channel. */
  deferredResources?: Readonly<Record<string, string>>;
}>;

/**
 * A generated page's own small script imports at run time for its modules. A module here is a data URL of its whole
 * text. When a large one imports anything itself, Chromium hangs on the slashes in that address and ends the page.
 */
const PAGE_IMPORT = '__HAPPIER_HTML_BUNDLE_IMPORT_V1__';

type DeferredDependencyDiscovery = Readonly<{
  candidates: ReadonlySet<string>;
  required: Set<string>;
}>;

/** Find resources required by native HTML, CSS, or module loading. */
export function findStaticArtifactHtmlDependenciesV1(
  bundle: ArtifactHtmlBundleV1,
  candidates: ReadonlySet<string>,
): ReadonlySet<string> {
  const required = new Set<string>();
  inspectArtifactHtmlDocumentV1(bundle, { generatedArtifactNonce: 'dependency-discovery', pluginAuthored: true }, { candidates, required });
  return required;
}

/**
 * The single portable bundle resolver and document/CSP owner. Parsing happens
 * without a DOM so native, authenticated and public consumers share the same
 * decisions. Module import maps use data URLs: opaque-origin browser tests
 * prove cycles work, while relative imports from a data/blob URL do not.
 */
export function buildArtifactHtmlDocumentV1(bundle: ArtifactHtmlBundleV1, options: ArtifactHtmlDocumentOptionsV1 = {}): string {
  return inspectArtifactHtmlDocumentV1(bundle, options);
}

function inspectArtifactHtmlDocumentV1(
  bundleInput: ArtifactHtmlBundleV1,
  options: ArtifactHtmlDocumentOptionsV1,
  discovery?: DeferredDependencyDiscovery,
): string {
  const generatedNonce = options.generatedArtifactNonce;
  const egressCeiling = options.pluginAuthored !== true;
  if (generatedNonce !== undefined && !/^[A-Za-z0-9+/_-]+={0,2}$/u.test(generatedNonce)) {
    throw new Error('Invalid generated Artifact nonce');
  }
  const bundle = discovery ? bundleInput
    : (generatedNonce === undefined ? ArtifactHtmlBundleV1Schema : GeneratedArtifactHtmlBundleV1Schema).parse(bundleInput);
  if (bundle.inert) return discovery ? '' : buildInertArtifactHtmlDocumentV1(bundle);
  if (!discovery && options.bootstrapConfig === undefined && !options.refuseMissingAssets
    && declaresSessionWork(options.requestedCapabilities?.resources ?? bundle.requestedCapabilities?.resources)) {
    return snapshotDocument('<meta name="color-scheme" content="light dark">'
      + '<style>body{margin:24px;font:15px/1.5 system-ui,sans-serif}</style>'
      + `<p>${SESSION_WORK_OUTSIDE_SESSION_MESSAGE}</p>`, true);
  }
  // The trusted generated document gets blob-worker capability when it ships
  // a worker entry. The list resolves local URLs to the verified graph.
  const deferred = generatedNonce !== undefined && !egressCeiling && options.deferredResources
    && Object.keys(options.deferredResources).length > 0 ? options.deferredResources : undefined;
  const workerPaths = generatedNonce === undefined || egressCeiling ? [] : [
    ...Object.keys(bundle.files).filter(path =>
      isArtifactHtmlGeneratedWorkerPathV1(path) && JAVASCRIPT_MIMES.has(bundle.files[path]!.mime.toLowerCase())),
    ...Object.keys(deferred ?? {}).filter(isArtifactHtmlGeneratedWorkerPathV1),
  ];
  const connectSources = deferred ? 'data: blob:' : 'data:';
  const workerSource = workerPaths.length ? 'blob:' : "'none'";
  const styleSources = egressCeiling ? 'data:' : "'unsafe-inline' data:";
  const generatedImageOrigins = generatedNonce !== undefined && !egressCeiling && options.networkOff !== true
    ? normalizeUiSurfaceCapabilityRequestV1(options.requestedCapabilities)?.networkOrigins ?? []
    : [];
  // Hosted renderers create blob URLs for images decoded from their open file.
  const generatedImageSources = egressCeiling ? 'data:' : ['data:', 'blob:', ...generatedImageOrigins].join(' ');
  // Local resource data URLs represent the verified archive. Script permission
  // is narrower: only the host bootstrap/import map and resolved archive srcs.
  const contentCsp = !egressCeiling && generatedNonce === undefined ? "worker-src 'none'" : generatedNonce === undefined
    ? buildArtifactHtmlContentCspV1(options.networkOff === true ? { network: 'none' }
      : options.requestedCapabilities ?? bundle.requestedCapabilities)
    // Trusted plugin UI may compile WebAssembly (e.g. terminal players); script
    // execution stays bound to the verified archive nonce, and eval stays off.
    : `default-src 'none'; script-src 'nonce-${generatedNonce}'${egressCeiling ? '' : " 'wasm-unsafe-eval'"}; style-src ${styleSources}; img-src ${generatedImageSources}; font-src data:; media-src 'none'; connect-src ${connectSources}; frame-src 'none'; worker-src ${workerSource}; object-src 'none'; base-uri 'none'; form-action 'none'`;
  const textDecoder = new TextDecoder('utf-8', { fatal: true });
  const textEncoder = new TextEncoder();
  const encodeText = (value: string): string => discovery ? '' : encodeBase64(textEncoder.encode(value));
  let ownColors = false;
  let supportsBothSchemes = false;
  const text = (path: string): string => {
    const file = bundle.files[path];
    const decoded = textDecoder.decode(decodeBase64(file.contentBase64));
    if (file.mime.toLowerCase() === 'text/css') ownColors ||= OWN_COLOR.test(decoded);
    supportsBothSchemes ||= LIGHT_AND_DARK.test(decoded);
    return decoded;
  };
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
  const recordDeferredDependency = (path: string): boolean => {
    if (!discovery?.candidates.has(path)) return false;
    discovery.required.add(path);
    return true;
  };
  const resolvePath = (reference: string, from: string): string | null => {
    const path = locate(reference, from);
    if (path === null || Object.hasOwn(bundle.files, path)) return path;
    if (recordDeferredDependency(path)) return null;
    throw new Error('HTML bundle asset is missing: ' + path);
  };
  const parsed = parseHtml(text(bundle.entrypoint));
  const elements = collectFrameElements(parsed, egressCeiling);
  const attr = (element: Element, name: string): string | undefined => element.attrs.find(value => value.name === name)?.value;
  const preload = new Set<string>();
  if (deferred) {
    const paths = Object.keys(deferred);
    for (const element of elements) {
      if (element.tagName !== 'meta' || attr(element, 'name') !== 'happier-deferred-preload') continue;
      const hint = element.attrs.find(value => value.name === 'content');
      const path = hint === undefined ? null : locate(hint.value, bundle.entrypoint);
      if (hint === undefined || path === null) continue;
      // The hosted builder adds content hashes to emitted file names. A hint
      // may select a unique asset by its build-time name.
      const matches = Object.hasOwn(deferred, path) ? [path]
        : paths.filter(candidate => candidate.replace(/-[A-Z0-9]+(?=\.[^.\/]+$)/u, '') === path);
      if (matches.length !== 1) continue;
      preload.add(matches[0]!);
      // The page can wait for the file by the address its hint carries.
      hint.value = virtualUrl(matches[0]!);
    }
  }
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
  const resolveModule = (reference: string, from: string, dynamic: boolean): string => {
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
      // Browser dependencies may guard optional Node imports at runtime.
      // Let the browser reject an unmapped import if that branch runs.
      if (matchedKey === undefined && dynamic && generatedNonce !== undefined && !egressCeiling) return reference;
      if (matchedKey === undefined || matchedTarget === null || matchedTarget === undefined) {
        throw new Error('Unresolved HTML bundle module: ' + reference);
      }
      reference = matchedTarget + reference.slice(matchedKey.length);
      from = bundle.entrypoint;
    }
    const path = resolvePath(reference, from);
    return path === null ? reference : virtualUrl(path);
  };
  let pageImports = false;
  const rewriteJavaScript = (code: string, from: string): string => {
    const [references] = parseModule(code);
    if (references.length === 0) return code;
    if (discovery) {
      for (const reference of references) {
        if (reference.n !== undefined) resolveModule(reference.n, from, reference.d >= 0);
      }
      return code;
    }
    const fromUrl = virtualUrl(from);
    let fromUrlJson: string | undefined;
    const edits: { start: number; end: number; text: string }[] = [];
    for (const reference of references) {
      const { s: start, e: end, n: name, d: dynamic } = reference;
      const importedByPage = dynamic >= 0 && reference.t === 2 && reference.a < 0 && generatedNonce !== undefined && !workerPaths.includes(from);
      if (importedByPage) {
        pageImports = true;
        edits.push({ start: reference.ss, end: start, text: `globalThis.${PAGE_IMPORT}(` });
      }
      if (name !== undefined) {
        const target = resolveModule(name, from, dynamic >= 0);
        edits.push({ start, end, text: dynamic === -1
          ? target.replaceAll('\\', '\\\\').replaceAll("'", "\\'").replaceAll('"', '\\"') : scriptJson(target) });
        if (importedByPage) edits.push({ start: end, end, text: `,${fromUrlJson ??= scriptJson(fromUrl)}` });
        continue;
      }
      fromUrlJson ??= scriptJson(fromUrl);
      if (dynamic === -2) {
        edits.push({ start, end, text: `({url:${fromUrlJson}})` });
        continue;
      }
      // An import by a computed name. The name can hold further references, so only the text around it changes.
      if (!importedByPage) edits.push({ start, end: start, text: 'globalThis.__HAPPIER_HTML_BUNDLE_RESOLVE_V1__(' });
      edits.push({ start: end, end, text: `,${fromUrlJson}${importedByPage ? '' : ')'}` });
    }
    const chunks: string[] = [];
    let cursor = 0;
    for (const edit of edits.sort((left, right) => left.start - right.start)) {
      chunks.push(code.slice(cursor, edit.start), edit.text);
      cursor = edit.end;
    }
    return chunks.join('') + code.slice(cursor);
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
    if (!Object.hasOwn(bundle.files, path)) {
      recordDeferredDependency(path);
      return virtualUrl(path);
    }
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
      const bytes = encodeText(rewriteCss(text(path), path));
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
      // The browser keeps a script's name in every call stack it records, once per function. Without one of its own that
      // is the whole data URL: some megabytes each time, until the page ends. Authored scripts keep their exact bytes.
      const scriptName = generatedNonce === undefined ? '' : `\n//# sourceURL=${virtualUrl(path)}`;
      const bytes = JAVASCRIPT_MIMES.has(mime) ? encodeText(rewriteJavaScript(text(path), path) + scriptName) : discovery ? '' : asset.contentBase64;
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
  ).replace(/(color-scheme\s*:\s*)(?:light\s+dark|dark\s+light)\b/giu, '$1var(--happier-color-scheme,light dark)');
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
      if (attribute.name === 'style') {
        ownColors ||= OWN_COLOR.test(attribute.value);
        attribute.value = rewriteCss(attribute.value, bundle.entrypoint);
      }
    }
    if (scriptNonce !== undefined) element.attrs.push({ name: 'nonce', value: scriptNonce });
    if (importedModule !== undefined) {
      setContent(element, `import ${scriptJson(importedModule)};`);
      continue;
    }
    if (element.tagName === 'style') {
      ownColors ||= OWN_COLOR.test(content(element));
      setContent(element, rewriteCss(content(element), bundle.entrypoint));
    }
    if (element.tagName === 'script' && !attr(element, 'src') && (!attr(element, 'type') || attr(element, 'type')?.toLowerCase() === 'module')) {
      setContent(element, rewriteJavaScript(content(element), bundle.entrypoint).replace(/<\/script/giu, '<\\/script'));
    }
  }
  if (discovery) return '';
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
        .replace('img-src data:', `img-src ${generatedImageSources}`)
        .replace('connect-src data:', `connect-src ${connectSources}`)}">`;
  // A page without colours of its own follows the viewer's light or dark theme. One that sets colours and says nothing
  // about light and dark is a light page, on white paper, as its author saw it. An author's own choice stands.
  const authored = head.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === 'meta'
    && attr(node, 'name')?.toLowerCase() === 'color-scheme');
  const light = ownColors && !supportsBothSchemes;
  const colorScheme = authored ? (BOTH_SCHEMES.test(attr(authored, 'content') ?? '') ? FOLLOW_VIEWER_THEME : '')
    : light ? '<meta name="color-scheme" content="light">'
      : '<meta name="color-scheme" content="light dark">' + FOLLOW_VIEWER_THEME;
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
  const workerBootstrap = workerPaths.length || deferred
    ? `,${scriptJson(workerPaths.map(virtualUrl))},${scriptJson(artifactHtmlGuest.resources)}` : '';
  const deferredBootstrap = deferred === undefined ? '' : ',' + scriptJson(Object.fromEntries(
    Object.entries(deferred).map(([path, mime]) => [virtualUrl(path), { path, mime } satisfies ArtifactHtmlDeferredResourceV1]),
  ));
  const preloadBootstrap = preload.size === 0 ? '' : `,false,${scriptJson([...preload])}`;
  const resources = `${artifactHtmlGuest.resources}(JSON.parse(document.currentScript.previousElementSibling.textContent).imports,${scriptJson(virtualUrl(bundle.entrypoint))}${workerBootstrap}${deferredBootstrap}${preloadBootstrap});`;
  const pageImport = pageImports
    ? `Object.defineProperty(globalThis,"${PAGE_IMPORT}",{value:async(name,from)=>import(__HAPPIER_HTML_BUNDLE_RESOLVE_V1__(name,from))});` : '';
  setContent(bootstrap, `${config}${links}${admission}${resources}${pageImport}${guest}`);
  for (const node of [...prefixHead.childNodes].reverse()) {
    defaultTreeAdapter.detachNode(node);
    if (head.childNodes[0]) defaultTreeAdapter.insertBefore(head, node, head.childNodes[0]);
    else defaultTreeAdapter.appendChild(head, node);
  }
  return parsed.childNodes.some(node => node.nodeName === '#documentType')
    ? serialize(parsed)
    : '<!doctype html>\n' + serialize(parsed);
}

const SNAPSHOT_CSP = "default-src 'none'; script-src 'none'; connect-src 'none'; style-src 'unsafe-inline'; "
  + "img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const SNAPSHOT_LINK = 'data-happier-snapshot-href';
const ACTIVE_ELEMENTS = new Set([
  'animate', 'animatemotion', 'animatetransform', 'base', 'discard', 'embed', 'frame', 'frameset', 'iframe',
  'link', 'object', 'portal', 'script', 'set', 'template',
]);
const ACTIVE_ATTRIBUTES = new Set([
  'action', 'autofocus', 'contenteditable', 'download', 'formaction', 'manifest', 'ping', 'srcdoc', 'srcset', 'target',
]);
const WORD_BREAK_ELEMENTS = new Set([
  'address', 'article', 'aside', 'blockquote', 'br', 'caption', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure',
  'footer', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'p', 'pre', 'section', 'summary', 'text', 'tr',
]);
const NON_WORD_ELEMENTS = new Set(['datalist', 'desc', 'head', 'noscript', 'rt', 'rp', 'style', 'title']);
const READONLY_INPUT_TYPES = new Set([
  'date', 'datetime-local', 'email', 'month', 'number', 'password', 'search', 'tel', 'text', 'time', 'url', 'week',
]);
const NON_WORD_INPUT_TYPES = new Set(['checkbox', 'hidden', 'image', 'password', 'radio']);

function findElement(parent: ParentNode, tagName: string): Element {
  return parent.childNodes.find((node): node is Element => 'tagName' in node && node.tagName === tagName)!;
}

function readAttribute(element: Element, name: string): string | undefined {
  return element.attrs.find(attribute => attribute.name === name)?.value;
}

function readHttpLink(value: string | undefined): string | undefined {
  const url = value?.trim();
  if (!url || !/^https?:\/\//iu.test(url)) return undefined;
  try {
    return new URL(url).href;
  } catch {
    return undefined;
  }
}

function isPageDescription(element: Element): boolean {
  return element.tagName === 'meta' && readAttribute(element, 'name')?.toLowerCase() === 'description';
}

function isInlineImage(value: string): boolean {
  return /^data:image\/[a-z\d.+-]+[;,]/iu.test(value);
}

function sanitizeSnapshotChildren(parent: ParentNode, saved: boolean): void {
  for (const child of [...parent.childNodes]) {
    if (!('tagName' in child)) continue;
    const tag = child.tagName.toLowerCase();
    if (ACTIVE_ELEMENTS.has(tag) || (tag === 'meta' && (
      readAttribute(child, 'http-equiv') !== undefined || readAttribute(child, 'charset') !== undefined
      // What the live page says about itself isn't true of a copy that stays as it is.
      || (!saved && isPageDescription(child))
    ))) {
      defaultTreeAdapter.detachNode(child);
      continue;
    }
    const href = tag === 'a' || tag === 'area' ? readHttpLink(readAttribute(child, saved ? SNAPSHOT_LINK : 'href')) : undefined;
    const password = tag === 'input' && readAttribute(child, 'type')?.toLowerCase() === 'password';
    child.attrs = child.attrs.filter(({ name, value }) => {
      if (/^on/iu.test(name) || ACTIVE_ATTRIBUTES.has(name) || name === SNAPSHOT_LINK) return false;
      if (name === 'href') {
        return child.namespaceURI === 'http://www.w3.org/2000/svg' && tag !== 'a'
          && (value.startsWith('#') || (tag === 'image' && isInlineImage(value)));
      }
      if (name === 'src') return (tag === 'img' || tag === 'input') && isInlineImage(value);
      if (name === 'poster' || name === 'background') return isInlineImage(value);
      if (password && name === 'value') return /^\u2022*$/u.test(value);
      return true;
    });
    if (href) child.attrs.push({ name: SNAPSHOT_LINK, value: href });
    if (child.namespaceURI === 'http://www.w3.org/1999/xhtml') {
      let freezeAttribute: 'readonly' | 'disabled' | undefined;
      if (tag === 'textarea') freezeAttribute = 'readonly';
      if (tag === 'button' || tag === 'select') freezeAttribute = 'disabled';
      if (tag === 'input') {
        const type = readAttribute(child, 'type')?.toLowerCase() || 'text';
        freezeAttribute = READONLY_INPUT_TYPES.has(type) ? 'readonly' : 'disabled';
      }
      if (freezeAttribute && readAttribute(child, freezeAttribute) === undefined) {
        child.attrs.push({ name: freezeAttribute, value: '' });
      }
    }
    sanitizeSnapshotChildren(child, saved);
  }
}

function snapshotDocument(html: string, saved: boolean): string {
  const document = parseHtml(html);
  sanitizeSnapshotChildren(document, saved);
  const head = findElement(findElement(document, 'html'), 'head');
  const prependMeta = (attributes: Element['attrs']) => {
    const meta = defaultTreeAdapter.createElement('meta', head.namespaceURI, attributes);
    if (head.childNodes[0]) defaultTreeAdapter.insertBefore(head, meta, head.childNodes[0]);
    else defaultTreeAdapter.appendChild(head, meta);
  };
  prependMeta([{ name: 'http-equiv', value: 'Content-Security-Policy' }, { name: 'content', value: SNAPSHOT_CSP }]);
  prependMeta([{ name: 'charset', value: 'utf-8' }]);
  return document.childNodes.some(node => node.nodeName === '#documentType')
    ? serialize(document)
    : '<!DOCTYPE html>' + serialize(document);
}

/** Store only the by-value, powerless document, including the policy used when the HTML is exported. */
export function prepareArtifactVisualSnapshotV1(html: string): ArtifactHtmlBundleV1 {
  return {
    ...artifactHtmlBundleFromBodyV1(snapshotDocument(html, false)),
    requestedCapabilities: { network: 'none' },
    inert: true,
  };
}

function readSnapshotHtml(bundle: ArtifactHtmlBundleV1): string {
  return new TextDecoder('utf-8', { fatal: true }).decode(decodeBase64(bundle.files[bundle.entrypoint].contentBase64));
}

/** The stored declaration narrows authority; it never grants trust to the saved markup. */
function buildInertArtifactHtmlDocumentV1(bundle: ArtifactHtmlBundleV1): string {
  return snapshotDocument(readSnapshotHtml(bundle), true);
}

function collapseWords(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

/** Characters that turn the direction of the text around them. */
const DIRECTION_CONTROLS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/** What a page says about itself (`<meta name="description">`), as one plain line; null when it says nothing. */
export function readArtifactHtmlDescriptionV1(bundle: ArtifactHtmlBundleV1): string | null {
  const head = findElement(findElement(parseHtml(readSnapshotHtml(bundle)), 'html'), 'head');
  for (const node of head.childNodes) {
    if (!defaultTreeAdapter.isElementNode(node) || !isPageDescription(node)) continue;
    const line = collapseWords((readAttribute(node, 'content') ?? '').replace(DIRECTION_CONTROLS, '').replace(/\p{Cc}/gu, ' '));
    if (line) return line;
  }
  return null;
}

/** Derive words and explicit link destinations from the same document the person previews. */
export function projectArtifactVisualSnapshotWordsV1(bundle: ArtifactHtmlBundleV1): {
  text: string;
  links: readonly { label: string; href: string }[];
} {
  const document = parseHtml(readSnapshotHtml(bundle));
  const words: string[] = [];
  const links: { label: string; href: string }[] = [];

  const visit = (parent: ParentNode): void => {
    for (const node of parent.childNodes) {
      if (defaultTreeAdapter.isTextNode(node)) {
        words.push(node.value.replace(/\s+/gu, ' '));
        continue;
      }
      if (!('tagName' in node) || ACTIVE_ELEMENTS.has(node.tagName) || NON_WORD_ELEMENTS.has(node.tagName)
        || readAttribute(node, 'hidden') !== undefined || readAttribute(node, 'aria-hidden') === 'true'
        || (node.tagName === 'option' && readAttribute(node, 'selected') === undefined)) continue;

      const hardBreak = WORD_BREAK_ELEMENTS.has(node.tagName);
      if (hardBreak) words.push('\n');
      const start = words.length;
      const image = node.tagName === 'img' || node.tagName === 'image' || node.tagName === 'area';
      if (image) words.push(' ', readAttribute(node, 'alt') ?? readAttribute(node, 'aria-label') ?? '', ' ');
      else if (node.tagName === 'input') {
        if (!NON_WORD_INPUT_TYPES.has(readAttribute(node, 'type')?.toLowerCase() ?? 'text')) {
          words.push(' ', readAttribute(node, 'value') ?? '', ' ');
        }
      } else if (readAttribute(node, 'role') === 'img') {
        words.push(' ');
        visit(node);
        if (words.length === start + 1) words.push(readAttribute(node, 'aria-label') ?? '');
        words.push(' ');
      } else {
        visit(node);
      }
      if (node.tagName === 'a' || node.tagName === 'area') {
        const href = readHttpLink(readAttribute(node, SNAPSHOT_LINK));
        if (href) links.push({ label: collapseWords(words.slice(start).join('')) || href, href });
      }
      if (node.tagName === 'td' || node.tagName === 'th') words.push('\t');
      if (hardBreak) words.push('\n');
    }
  };

  visit(findElement(findElement(document, 'html'), 'body'));
  return {
    text: words.join('').replace(/[ ]*\t[ ]*/gu, '\t').replace(/[ \t]*\n[ \t]*/gu, '\n')
      .replace(/\n+/gu, '\n').replace(/ {2,}/gu, ' ').trim(),
    links,
  };
}
