import { describe, expect, it } from 'vitest';
import type { DatabaseStatsObservationV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginTranslate } from '@happier-dev/plugin-ui';
import { statementByline } from './StatementsView.js';
import { projectStatements, type StatementsObservation } from './statements.js';

const translate: PluginTranslate = (_key, fallback, values) =>
  fallback.replace(/\{(\w+)\}/g, (_match, name: string) =>
    String(values?.[name] ?? ''),
  );

function observation(calls: string): StatementsObservation {
  const read: DatabaseStatsObservationV1 = {
    v: 1,
    observedAtMs: 1,
    engineId: 'postgresql',
    scope: { database: 'billing_dev' },
    intervalBasis: { bindingKey: 'binding', databaseIdentity: 'billing_dev', selectionKey: 'statements' },
    status: 'available',
    group: 'statements',
    coverage: { status: 'complete' },
    completeness: { complete: true },
    data: [
      {
        key: 'q-slow',
        database: 'billing_dev',
        shape: 'select * from invoices where id = ?',
        calls,
        totalTimeMs: 758_904,
        rows: '4236600',
        nativeTimeUnit: 'milliseconds',
      },
    ],
  };
  return read as StatementsObservation;
}

describe('Statement list row byline', () => {
  // A list row (a phone) draws no Calls or Mean column, so its second line carries them (lab dbInsights/statementsp).
  it('says the calls and mean a list row has no columns for', () => {
    const [view] = projectStatements(observation('18420'), null);
    expect(statementByline(view!, translate)).toBe('18,420 calls · 41.2 ms');
  });

  it('names a single call in the singular and keeps what changed since the last look', () => {
    const [view] = projectStatements(observation('1'), {
      status: 'available',
      fromMs: 0,
      toMs: 1,
      missingKeys: [],
      rows: [
        {
          key: 'q-slow',
          calls: '1',
          totalTimeMs: 40_000,
          rows: '1',
          meanTimeMs: 40_000,
        },
      ],
    });
    expect(statementByline(view!, translate)).toBe(
      '1 call · 12 min 39 s · mean 40 s since your last look',
    );
  });
});
