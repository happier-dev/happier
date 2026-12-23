import { describe, expect, it } from 'vitest';

import { parseOpenCodeSessionExportRecords } from './exportRecords.js';

describe('parseOpenCodeSessionExportRecords', () => {
  it('includes the root export object and nested messages from OpenCode handoff JSON', () => {
    expect(parseOpenCodeSessionExportRecords(JSON.stringify({
      id: 'oc-session-1',
      messages: [
        { id: 'message-1' },
        { id: 'message-2' },
      ],
    }))).toEqual([
      {
        id: 'oc-session-1',
        messages: [
          { id: 'message-1' },
          { id: 'message-2' },
        ],
      },
      { id: 'message-1' },
      { id: 'message-2' },
    ]);
  });

  it('returns arrays directly and fails closed for malformed payloads', () => {
    expect(parseOpenCodeSessionExportRecords(JSON.stringify([{ id: 'message-1' }]))).toEqual([{ id: 'message-1' }]);
    expect(parseOpenCodeSessionExportRecords('not json')).toEqual([]);
  });
});
