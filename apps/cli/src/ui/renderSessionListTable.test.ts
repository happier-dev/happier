import { describe, expect, it } from 'vitest';
import stringWidth from 'string-width';

import type { CliSessionRowModel } from '@/cli/output/session/buildCliSessionRowModel';
import { renderSessionListTable } from './renderSessionListTable';
import { resolveSessionSelectorColumnLayout, truncateMiddle } from './sessionTableLayout';

describe('renderSessionListTable', () => {
  it('aligns wide titles and keeps a grapheme intact at the path cut', () => {
    const nowMs = 1_700_000_000_000;
    const rows: CliSessionRowModel[] = [
      {
        id: 'sess_12345678901234567890',
        agentId: 'claude',
        createdAt: nowMs - 10_000,
        updatedAt: nowMs - 1_000,
        active: false,
        activeAt: 0,
        archivedAt: null,
        tag: 'tag',
        title: '日本語のセッション',
        path: '/👩‍💻/project/src/terminal',
        machineId: null,
        host: null,
        isSystem: false,
        systemPurpose: null,
        vendorResume: { eligible: false, reasonCode: 'agent_unsupported' },
        encryptionMode: 'e2ee',
      },
    ];

    const columns = 64;
    const lines = renderSessionListTable({ rows, columns, nowMs });
    for (const line of lines) {
      expect(stringWidth(line)).toBeLessThanOrEqual(columns);
    }
    expect(lines[2]).toContain('/👩‍💻');
  });

  it('keeps the selector path cut on grapheme boundaries', () => {
    const path = '/👩‍💻/日本語/ends';
    const label = truncateMiddle(path, 9);
    expect(label).toBe('/👩‍💻…/ends');
    expect(stringWidth(label)).toBe(9);
  });

  it('allocates enough width for selector column headers to stay on one line', () => {
    const layout = resolveSessionSelectorColumnLayout(120);

    expect(layout).not.toBeNull();
    expect(layout?.updatedWidth).toBeGreaterThanOrEqual('Updated'.length);
  });
});
