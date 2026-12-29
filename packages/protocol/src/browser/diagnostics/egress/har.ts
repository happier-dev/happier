import { redactCredentialAssignments } from '../../../bugs/reports/redaction.js';
import { isBrowserDiagnosticCredentialName, isBrowserDiagnosticCredentialQueryName } from './classifier.js';
import type { TelemetryHeaders } from './headers.js';

type Body = Readonly<{ mimeType: string; text: string; encoding?: 'base64' }>;
export type BrowserHarExchange = Readonly<{
  url: string;
  method: string;
  startedAtMs: number;
  durationMs: number;
  status: number;
  requestHeaders?: TelemetryHeaders;
  responseHeaders?: TelemetryHeaders;
  requestBody?: Body | 'unavailable';
  responseBody?: Body | 'unavailable';
}>;

// The marker is part of the HAR format consumed by replay.
export const BROWSER_HAR_CREDENTIAL_MASK = 'REDACTED';
const MASK = BROWSER_HAR_CREDENTIAL_MASK;
const utf8 = new TextEncoder();
const utf8Decoder = new TextDecoder();

function headerPairs(headers: TelemetryHeaders | undefined) {
  return Object.entries(headers ?? {}).flatMap(([name, value]) =>
    (typeof value === 'string' ? [value] : value ?? []).map(value => ({ name, value })));
}

function collectHeaderSecrets(headers: TelemetryHeaders | undefined, add: (value: string) => void) {
  for (const { name, value } of headerPairs(headers)) {
    if (!isBrowserDiagnosticCredentialName(name)) continue;
    add(value);
    switch (name.toLowerCase()) {
      case 'authorization':
      case 'proxy-authorization': {
        const credentials = /^(\S+)\s+(.+)$/u.exec(value.trim());
        if (!credentials) break;
        const [, scheme, operand] = credentials;
        add(operand);
        if (scheme.toLowerCase() === 'basic') {
          try {
            const decoded = utf8Decoder.decode(Uint8Array.from(atob(operand), char => char.charCodeAt(0)));
            const separator = decoded.indexOf(':');
            if (separator >= 0) add(decoded.slice(separator + 1));
          } catch { /* Invalid Basic credentials are still removed as a header. */ }
        }
        break;
      }
      case 'cookie':
      case 'set-cookie':
        for (const line of value.split('\n')) {
          const pairs = name.toLowerCase() === 'set-cookie' ? line.split(';', 1) : line.split(';');
          for (const pair of pairs) {
            const separator = pair.indexOf('=');
            if (separator < 0) continue;
            const raw = pair.slice(separator + 1).trim();
            const candidate = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1) : raw;
            // Keep short preference values out of the recording-wide echo vocabulary.
            // Typed passwords and explicitly labeled credentials have no length floor.
            if (candidate.length >= 8) add(candidate);
          }
        }
        break;
    }
  }
}

function collectJsonSecrets(value: unknown, add: (value: string) => void, credential = false): void {
  if (typeof value === 'string') {
    if (credential) add(value);
  } else if (Array.isArray(value)) {
    for (const item of value) collectJsonSecrets(item, add, credential);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      collectJsonSecrets(nested, add, credential || isBrowserDiagnosticCredentialName(key));
    }
  }
}

function collectMultipartSecrets(text: string, mimeType: string, add: (value: string) => void) {
  const boundary = /;\s*boundary\s*=\s*(?:"([^"]+)"|([^\s;]+))/iu.exec(mimeType);
  const marker = boundary?.[1] ?? boundary?.[2];
  if (!marker) return;
  for (const part of ('\r\n' + text).split('\r\n--' + marker).slice(1)) {
    if (!part.startsWith('\r\n')) continue;
    const bodyOffset = part.indexOf('\r\n\r\n', 2);
    if (bodyOffset < 0) continue;
    const disposition = part.slice(2, bodyOffset).split('\r\n')
      .find(line => /^content-disposition:\s*form-data(?:;|$)/iu.test(line));
    const name = disposition && /;\s*name\s*=\s*(?:"([^"]*)"|([^\s;]+))/iu.exec(disposition);
    const field = name?.[1] ?? name?.[2];
    if (field && isBrowserDiagnosticCredentialName(field)) add(part.slice(bodyOffset + 4));
  }
}

function redactTextCredentials(text: string, mime: string, add: (value: string) => void): string {
  const assignments = redactCredentialAssignments(text, {
    isCredentialKey: isBrowserDiagnosticCredentialName,
    replaceValue: (value, quote) => {
      if (!value || (!quote && /^(?:true|false|null)$/u.test(value))) return value;
      if (quote?.quote === '"' && quote.depth === 0) {
        try {
          const decoded: string = JSON.parse('"' + value + '"');
          add(decoded);
        } catch { /* A truncated or non-JSON value is still masked below. */ }
      }
      if (quote || !/^[+-]?\d+(?:\.\d+)?$/u.test(value)) add(value);
      return quote ? MASK : '"' + MASK + '"';
    },
  });
  if (mime !== 'text/html') return assignments;
  return assignments.replace(/<input\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/giu, (tag) => {
    const attributes = [...tag.slice(6, -1).matchAll(
      /(?:^|\s)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/gu,
    )];
    const name = attributes.find(attribute => attribute[1].toLowerCase() === 'name');
    const field = name?.[2] ?? name?.[3] ?? name?.[4];
    if (!field || !isBrowserDiagnosticCredentialName(field)) return tag;
    return attributes.reduceRight((masked, attribute) => {
      const value = attribute[2] ?? attribute[3] ?? attribute[4];
      if (attribute[1].toLowerCase() !== 'value' || !value) return masked;
      add(value);
      const end = 6 + attribute.index + attribute[0].length - (attribute[4] === undefined ? 1 : 0);
      return masked.slice(0, end - value.length) + MASK + masked.slice(end);
    }, tag);
  });
}

function decodeBody(body: Body) {
  if (body.encoding !== 'base64') return { text: body.text, binary: false };
  try {
    const bytes = Uint8Array.from(atob(body.text), char => char.charCodeAt(0));
    const text = utf8Decoder.decode(bytes);
    const binary = !/^(?:text\/|[^;]+(?:\+json|\/json|\/x-www-form-urlencoded|\/(?:x-ndjson|javascript))(?:$|;))/iu.test(body.mimeType)
      || text.includes('\uFFFD');
    return { text, binary };
  } catch {
    return null;
  }
}

function inspectBody(body: Body | 'unavailable' | undefined, add: (value: string) => void) {
  if (body === undefined) return { kind: 'absent' } as const;
  if (body === 'unavailable') return { kind: 'unavailable' } as const;
  const decoded = decodeBody(body);
  if (!decoded) return { kind: 'unavailable' } as const;
  const mime = body.mimeType.split(';', 1)[0].trim().toLowerCase();
  if (mime === 'multipart/form-data') {
    collectMultipartSecrets(decoded.text, body.mimeType, add);
    return { kind: 'multipart' } as const;
  }
  if (decoded.binary) return { kind: 'binary', body, decoded: decoded.text } as const;
  const { text } = decoded;
  if (mime === 'application/x-www-form-urlencoded') {
    const form = new URLSearchParams(text);
    for (const [name, value] of form) if (isBrowserDiagnosticCredentialName(name)) add(value);
    return { kind: 'form', form, body } as const;
  }
  try {
    const json: unknown = JSON.parse(text);
    collectJsonSecrets(json, add);
    return { kind: 'json', json, body } as const;
  } catch {
    if (mime.endsWith('/json') || mime.endsWith('+json')) return { kind: 'unavailable' } as const;
    return { kind: 'text', text: redactTextCredentials(text, mime, add), body } as const;
  }
}

function redactJson(value: unknown, mask: (value: string) => string, credential = false): unknown {
  if (Array.isArray(value)) return value.map(item => redactJson(item, mask, credential));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, nested]) =>
    [key, redactJson(nested, mask, credential || isBrowserDiagnosticCredentialName(key))]));
  if (typeof value === 'string') return credential && value ? MASK : mask(value);
  return credential && typeof value === 'number' ? MASK : value;
}

/** Pass one discovers secrets, including later exchanges. Pass two is the only egress. */
export function createMaskedBrowserHar(exchanges: readonly BrowserHarExchange[], partial = false) {
  const secrets = new Set<string>();
  const add = (value: string) => { if (value) secrets.add(value); };
  const collectUrlSecrets = (url: URL) => {
    for (const value of [url.username, url.password]) {
      add(value);
      try { add(decodeURIComponent(value)); } catch { /* malformed URL user info */ }
    }
    for (const [name, value] of url.searchParams) {
      if (isBrowserDiagnosticCredentialQueryName(name, url.searchParams, value)) add(value);
    }
  };
  const inspected = exchanges.map(exchange => {
    const url = new URL(exchange.url);
    collectUrlSecrets(url);
    for (const { name, value } of headerPairs(exchange.responseHeaders)) {
      if (name.toLowerCase() !== 'location') continue;
      try { collectUrlSecrets(new URL(value, url)); } catch { /* a non-URL header has no URL credentials */ }
    }
    collectHeaderSecrets(exchange.requestHeaders, add);
    collectHeaderSecrets(exchange.responseHeaders, add);
    return {
      exchange, url,
      requestBody: inspectBody(exchange.requestBody, add),
      responseBody: inspectBody(exchange.responseBody, add),
    };
  });

  // Longest match first so an overlapping credential cannot leave a suffix behind.
  const variants = new Set(secrets);
  for (const secret of secrets) {
    variants.add(JSON.stringify(secret).slice(1, -1));
    variants.add(new URLSearchParams([['', secret]]).toString().slice(1));
    try { variants.add(encodeURIComponent(secret)); } catch { /* ill-formed UTF-16 has no URI encoding */ }
  }
  const alternatives = [...variants].sort((a, b) => b.length - a.length)
    .map(secret => secret.replace(/[.*+?^\$\{\}()|[\]\\]/gu, '\\$&')).join('|');
  const bounded = '(?<![\\p{L}\\p{M}\\p{N}_-])(?:' + alternatives + ')(?![\\p{L}\\p{M}\\p{N}_-])';
  const matcher = alternatives ? new RegExp(bounded, 'gu') : null;
  const binaryMatcher = alternatives ? new RegExp(alternatives, 'u') : null;
  // A quoted property name inside an event-stream, JSON Lines or JSONP record
  // is structural, just like a key in a parsed JSON body.
  const textMatcher = alternatives
    ? new RegExp(/"(?:\\.|[^"\\])*"(?=\s*:)/u.source + '|(' + bounded + ')', 'gu')
    : null;
  const mask = (value: string) => matcher ? value.replace(matcher, MASK) : value;
  const maskText = (value: string) => textMatcher
    ? value.replace(textMatcher, (match: string, echo: string | undefined) => echo === undefined ? match : MASK)
    : value;
  const maskPairs = (pairs: URLSearchParams, isCredential: (name: string, value: string) => boolean) =>
    [...pairs].map(([name, value]) => ({ name, value: value && isCredential(name, value) ? MASK : mask(value) }));
  const maskUrl = (url: URL) => {
    const queryString = maskPairs(url.searchParams, (name, value) => isBrowserDiagnosticCredentialQueryName(name, url.searchParams, value));
    const query = new URLSearchParams(queryString.map(({ name, value }) => [name, value])).toString();
    const origin = variants.has(url.hostname)
      ? url.protocol + '//' + MASK.toLowerCase() + (url.port ? ':' + url.port : '')
      : url.origin;
    const pathname = url.pathname.split('/').map(segment => {
      if (variants.has(segment)) return MASK;
      try { return secrets.has(decodeURIComponent(segment)) ? MASK : segment; }
      catch { return segment; }
    }).join('/');
    return { address: origin + pathname + (query ? '?' + query : ''), queryString };
  };
  const maskHeaders = (headers: TelemetryHeaders | undefined, requestUrl: URL) => headerPairs(headers)
    .filter(({ name }) => !isBrowserDiagnosticCredentialName(name))
    .map(({ name, value }) => {
      if (name.toLowerCase() === 'location') {
        try {
          const url = new URL(value, requestUrl);
          const { address } = maskUrl(url);
          const fragment = mask(url.hash);
          if (!url.username && !url.password && fragment === url.hash
            && address === url.origin + url.pathname + url.search) {
            return { name, value };
          }
          return { name, value: address + fragment };
        } catch { /* Fall back to text masking for a malformed Location. */ }
      }
      return { name, value: mask(value) };
    });
  function renderBody(input: ReturnType<typeof inspectBody>, request: boolean): Body | 'unavailable' | 'binary_contains_credential' | 'unclassified_request_body' | undefined {
    if (input.kind === 'absent') return;
    if (input.kind === 'unavailable') return 'unavailable';
    if (input.kind === 'multipart') return request ? 'unclassified_request_body' : 'unavailable';
    const { mimeType } = input.body;
    if (input.kind === 'binary') {
      if (binaryMatcher?.test(input.decoded) || binaryMatcher?.test(input.body.text)) return 'binary_contains_credential';
      return request ? 'unclassified_request_body' : { ...input.body, mimeType };
    }
    if (input.kind === 'json') return { mimeType, text: JSON.stringify(redactJson(input.json, mask)) };
    if (input.kind === 'form') return { mimeType, text: new URLSearchParams(maskPairs(input.form, isBrowserDiagnosticCredentialName)
      .map(({ name, value }) => [name, value])).toString() };
    return request ? 'unclassified_request_body' : { mimeType, text: maskText(input.text) };
  }

  const entries = inspected.map(({ exchange, url, requestBody, responseBody }) => {
    const { address, queryString } = maskUrl(url);
    const post = renderBody(requestBody, true);
    const answer = renderBody(responseBody, false);
    const omitted = {
      ...(typeof post === 'string' ? { requestBody: post } : {}),
      ...(typeof answer === 'string' ? { responseBody: answer } : {}),
    };
    const requestHeaders = maskHeaders(exchange.requestHeaders, url);
    const responseHeaders = maskHeaders(exchange.responseHeaders, url);
    return {
      startedDateTime: new Date(exchange.startedAtMs).toISOString(),
      time: exchange.durationMs,
      request: {
        method: exchange.method, url: address, queryString,
        httpVersion: '', cookies: [], headers: requestHeaders, headersSize: -1,
        bodySize: post && typeof post !== 'string' ? utf8.encode(post.text).length : post ? -1 : 0,
        ...(post && typeof post !== 'string' ? { postData: post } : {}),
      },
      response: {
        status: exchange.status, statusText: '', httpVersion: '', cookies: [], headers: responseHeaders,
        redirectURL: responseHeaders.find(({ name }) => name.toLowerCase() === 'location')?.value ?? '',
        headersSize: -1, bodySize: -1,
        content: answer && typeof answer !== 'string'
          ? { size: answer.encoding ? atob(answer.text).length : utf8.encode(answer.text).length, ...answer }
          : { size: 0, mimeType: '' },
      },
      cache: {},
      timings: { send: 0, wait: exchange.durationMs, receive: 0 },
      ...(Object.keys(omitted).length ? { _omitted: omitted } : {}),
    };
  });
  return { log: { version: '1.2' as const, creator: { name: 'Happier', version: '1' }, entries,
    _partial: partial || entries.some(entry => entry._omitted !== undefined) } };
}
