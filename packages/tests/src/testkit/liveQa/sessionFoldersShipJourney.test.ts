import { EventEmitter } from 'node:events';

import type { Page } from '@playwright/test';
import { describe, expect, it } from 'vitest';

import { readFolderWriteAttempts } from './sessionFoldersShipJourney';

describe('R20 Folder refusal network witness', () => {
  const home = 'https://home.example.test';

  function browserBoundary() {
    const events = new EventEmitter();
    const page = {
      on: events.on.bind(events),
      off: events.off.bind(events),
      waitForResponse: async () => { throw new Error('No response arrived'); },
    } as unknown as Page;
    const request = (method: string, url: string) => {
      events.emit('request', { method: () => method, url: () => url });
    };
    return { page, request };
  }

  it('records a Folder write attempt before any response arrives', async () => {
    const { page, request } = browserBoundary();
    const writes = await readFolderWriteAttempts(page, home, async () => {
      request('POST', home + '/v2/session-organization/batch');
    });
    expect(writes).toEqual(['POST /v2/session-organization/batch']);
  });

  it('allows the signed readback and ignores writes to another Home', async () => {
    const { page, request } = browserBoundary();
    const writes = await readFolderWriteAttempts(page, home, async () => {
      request('GET', home + '/v2/session-organization/batch');
      request('POST', 'https://another.example.test/v2/session-organization/batch');
    });
    request('DELETE', home + '/v2/session-organization/folders/next');
    expect(writes).toEqual([]);
  });
});
