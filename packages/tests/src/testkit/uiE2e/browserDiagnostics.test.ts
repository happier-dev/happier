import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';

import { appendBrowserDiagnostics, collectBrowserDiagnostics } from './browserDiagnostics';

describe('appendBrowserDiagnostics', () => {
  it('preserves the original error and callsite while appending diagnostics', () => {
    const original = new Error('upload did not finish');
    const originalStack = original.stack;

    const decorated = appendBrowserDiagnostics(original, '# Browser diagnostics\n\nrequest failed');

    expect(decorated).toBe(original);
    expect(decorated.message).toContain('upload did not finish');
    expect(decorated.message).toContain('# Browser diagnostics');
    expect(decorated.stack).toContain(originalStack);
    expect(decorated.stack).toContain('request failed');
  });

  it('turns non-Error failures into an Error with diagnostics', () => {
    const decorated = appendBrowserDiagnostics('upload failed', '# Browser diagnostics');

    expect(decorated).toBeInstanceOf(Error);
    expect(decorated.message).toBe('upload failed\n\n# Browser diagnostics');
  });
});

describe('collectBrowserDiagnostics', () => {
  it('keeps actionable network metadata without exposing OAuth values', () => {
    const pageEvents = new EventEmitter();
    // Playwright is the system boundary. The collector reads only the events registered on Page.
    const page = pageEvents as unknown as Page;
    const diagnostics = collectBrowserDiagnostics({ page, metadataOnly: true });

    const privateValue = 'fixture-oauth-value';
    pageEvents.emit('console', { type: () => 'error', text: () => privateValue });
    pageEvents.emit('pageerror', new TypeError(privateValue));
    pageEvents.emit('requestfailed', {
      method: () => 'GET',
      url: () => `http://localhost/oauth/callback?code=${privateValue}`,
      failure: () => ({ errorText: privateValue }),
    });
    pageEvents.emit('response', {
      status: () => 400,
      request: () => ({ method: () => 'POST' }),
      url: () => `http://localhost/oauth/token?state=${privateValue}`,
    });

    const output = diagnostics();
    expect(output).not.toContain(privateValue);
    expect(output).toContain('TypeError');
    expect(output).toContain('GET /oauth/callback');
    expect(output).toContain('400 POST /oauth/token');
  });
});
