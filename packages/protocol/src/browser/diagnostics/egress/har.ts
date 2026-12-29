import { isBrowserDiagnosticCredentialName } from './classifier.js';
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

const MASK = 'REDACTED';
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
        const operand = value.trim().match(/^\S+\s+(.+)$/u)?.[1];
        if (operand) add(operand);
        break;
      }
      case 'cookie':
      case 'set-cookie':
        for (const line of value.split('\n')) {
          const pairs = name.toLowerCase() === 'set-cookie' ? line.split(';', 1) : line.split(';');
          for (const pair of pairs) {
            const separator = pair.indexOf('=');
            if (separator < 0) continue;
            const candidate = pair.slice(separator + 1).trim();
            add(candidate);
            if (candidate.startsWith('"') && candidate.endsWith('"')) add(candidate.slice(1, -1));
          }
        }
        break;
    }
  }
}

function collectJsonSecrets(value: unknown, add: (value: string) => void, credential = false): void {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    if (credential) add(String(value));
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

function decodeBody(body: Body) {
  if (body.encoding !== 'base64') return { text: body.text, binary: false };
  try {
    const bytes = Uint8Array.from(atob(body.text), char => char.charCodeAt(0));
    const text = utf8Decoder.decode(bytes);
    const binary = !/^(?:text\/|[^;]+(?:\+json|\/json|\/x-www-form-urlencoded)(?:$|;))/iu.test(body.mimeType)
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
    return { kind: 'text', text, body } as const;
  }
}

function redactJson(value: unknown, mask: (value: string) => string, credential = false): unknown {
  if (Array.isArray(value)) return value.map(item => redactJson(item, mask, credential));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, nested]) =>
    [mask(key), redactJson(nested, mask, credential || isBrowserDiagnosticCredentialName(key))]));
  if (credential && value !== null) return MASK;
  if (typeof value === 'string') return mask(value);
  return value !== null && mask(String(value)) !== String(value) ? MASK : value;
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
    for (const [name, value] of url.searchParams) if (isBrowserDiagnosticCredentialName(name)) add(value);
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
  const matcher = variants.size
    ? new RegExp([...variants].sort((a, b) => b.length - a.length)
        .map(secret => secret.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('|'), 'gu')
    : null;
  const mask = (value: string) => matcher ? value.replace(matcher, MASK) : value;
  const maskPairs = (pairs: Iterable<[string, string]>) => [...pairs].map(([name, value]) => ({
    name: mask(name), value: isBrowserDiagnosticCredentialName(name) ? MASK : mask(value),
  }));
  const maskHeaders = (headers: TelemetryHeaders | undefined) => headerPairs(headers)
    .filter(({ name }) => !isBrowserDiagnosticCredentialName(name))
    .map(({ name, value }) => ({ name: mask(name), value: mask(value) }));
  function renderBody(input: ReturnType<typeof inspectBody>, request: boolean): Body | 'unavailable' | 'binary_contains_credential' | 'unclassified_request_body' | undefined {
    if (input.kind === 'absent') return;
    if (input.kind === 'unavailable') return 'unavailable';
    if (input.kind === 'multipart') return request ? 'unclassified_request_body' : 'unavailable';
    const mimeType = mask(input.body.mimeType);
    if (input.kind === 'binary') {
      if (mask(input.decoded) !== input.decoded || mask(input.body.text) !== input.body.text) return 'binary_contains_credential';
      return request ? 'unclassified_request_body' : { ...input.body, mimeType };
    }
    if (input.kind === 'json') return { mimeType, text: JSON.stringify(redactJson(input.json, mask)) };
    if (input.kind === 'form') return { mimeType, text: new URLSearchParams(maskPairs(input.form)
      .map(({ name, value }) => [name, value])).toString() };
    return request ? 'unclassified_request_body' : { mimeType, text: mask(input.text) };
  }

  const entries = inspected.map(({ exchange, url, requestBody, responseBody }) => {
    const queryString = maskPairs(url.searchParams);
    const query = new URLSearchParams(queryString.map(({ name, value }) => [name, value])).toString();
    const post = renderBody(requestBody, true);
    const answer = renderBody(responseBody, false);
    const omitted = {
      ...(typeof post === 'string' ? { requestBody: post } : {}),
      ...(typeof answer === 'string' ? { responseBody: answer } : {}),
    };
    const requestHeaders = maskHeaders(exchange.requestHeaders);
    const responseHeaders = maskHeaders(exchange.responseHeaders);
    return {
      startedDateTime: new Date(exchange.startedAtMs).toISOString(),
      time: exchange.durationMs,
      request: {
        method: mask(exchange.method), url: `${mask(url.origin)}${mask(url.pathname)}${query ? `?${query}` : ''}`, queryString,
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
