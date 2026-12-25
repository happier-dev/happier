import type { BrowserContext, Page } from '@playwright/test';

/** Only these requests, and of their query only these fields: a red case is uploaded from a public repository. */
const recordedPath = /^\/v[12]\/(?:auth|cursor|changes|session-organization|sessions(?:\/(?:active|query|read-batch|[^/]+|[^/]+\/(?:messages|pending)))?)$/u;
const recordedFields = ['after', 'afterSeq', 'beforeSeq', 'initialTranscript', 'limit', 'scope'];

const ending = (value: unknown) => typeof value === 'string' ? value.slice(-4) : '-';
const shortText = (text: string) => text.replace(/[\w.~+/=%-]{12,}/gu, '*').slice(0, 200);
const shortPath = (pathname: string) => pathname.replace(/[^/]{16,}/gu, (part) => part === 'session-organization' ? part : /^c[a-z0-9]{24}$/u.test(part) ? `*${ending(part)}` : '*');

/** `sequence number:id:role` of every message in an answer, never its content. */
function messageRows(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(messageRows);
  if (!value || typeof value !== 'object') return [];
  const row = value as Record<string, unknown>;
  return typeof row.seq === 'number' && 'content' in row
    ? [`${row.seq}:${ending(row.id)}:${/^[a-z]+$/u.exec(String(row.messageRole))?.[0] ?? '-'}`]
    : Object.values(row).flatMap(messageRows);
}

function longTexts(value: unknown): string[] {
  if (typeof value === 'string') return value.length >= 16 ? [value] : [];
  return value && typeof value === 'object' ? Object.values(value).flatMap(longTexts) : [];
}

/** Records what an App asked its Home, which messages it was given and how many it showed. */
export function createBrowserRecord() {
  const lines: string[] = [];
  const secrets = new Set<string>();

  function watch(client: BrowserContext, page: Page, label: string) {
    const note = (line: string) => { lines.push(`${new Date().toISOString().slice(11, 23)} ${label} ${line}`); };
    note('opened');
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) note(`page ${shortPath(new URL(frame.url()).pathname)}`); });
    page.on('console', (message) => { if (['error', 'warning'].includes(message.type())) note(`console ${message.type()} ${shortText(message.text())}`); });
    page.on('pageerror', (error) => note(`page error ${shortText(error.message)}`));
    page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
      const text = String(payload);
      const type = /"t":"(new-message|message-updated|pending-changed)"/u.exec(text)?.[1];
      if (type) note(`push ${type} ${/"seq":(\d+),"(?:content|localId)"/u.exec(text)?.[1] ?? '-'}:${ending(/"message":\{"id":"(\w+)"/u.exec(text)?.[1])}`);
    }));
    client.on('response', (response) => {
      const request = response.request();
      const { pathname, searchParams } = new URL(response.url());
      const signIn = request.headers().authorization?.split(' ').at(-1);
      if (signIn) secrets.add(signIn);
      if (request.method() === 'OPTIONS' || !recordedPath.test(pathname)) return;
      const asked = new Date(request.timing().startTime).toISOString().slice(11, 23);
      const fields = recordedFields.flatMap((field) => searchParams.has(field) ? [`${field}=${/^[\w-]{1,15}$/u.exec(searchParams.get(field) ?? '')?.[0] ?? '*'}`] : []).join('&');
      void response.json().catch(() => undefined).then((body: unknown) => {
        if (pathname.endsWith('/auth')) longTexts(body).forEach((secret) => secrets.add(secret));
        note(`${request.method()} ${shortPath(pathname)}${fields && `?${fields}`} ${response.status()} asked ${asked} messages [${messageRows(body).join(' ')}]`);
      });
    });
    let shown = -1;
    const timer = setInterval(() => {
      void page.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])').count().then((count) => {
        if (count !== shown) note(`shows ${count} messages`);
        shown = count;
      }, () => {});
    }, 500);
    client.on('close', () => clearInterval(timer));
  }

  /** The record, or an error when any part of a sign-in or key got into it. */
  function read(...furtherSecrets: unknown[]) {
    const record = lines.join('\n');
    for (const secret of [...secrets, ...longTexts(furtherSecrets)]) {
      for (let start = 0; start + 12 <= secret.length; start++) {
        if (record.includes(secret.slice(start, start + 12))) throw new Error('The browser record contains part of a sign-in or key and is not written');
      }
    }
    return record;
  }

  return { watch, read };
}
