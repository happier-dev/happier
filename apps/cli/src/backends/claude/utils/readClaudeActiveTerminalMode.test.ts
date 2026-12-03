import { describe, expect, it } from 'vitest';

import { readClaudeActiveUnifiedTerminalHost } from './readClaudeActiveTerminalMode';

describe('readClaudeActiveUnifiedTerminalHost', () => {
  it.each(['herdr', 'agent_manager'] as const)('recognizes the persisted %s host during unified controller recovery', (host) => {
    expect(readClaudeActiveUnifiedTerminalHost({
      metadata: { terminal: { mode: host } },
    })).toBe(host);
  });
});
