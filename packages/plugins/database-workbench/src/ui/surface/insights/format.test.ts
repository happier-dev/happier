import { describe, expect, it } from 'vitest';
import { displayDatabaseStatementShape } from '@happier-dev/plugin-ui/components';
import { formatDuration } from './format.js';

describe('Duration display', () => {
  it('distinguishes measured sub-millisecond durations from zero', () => {
    expect([0.001, 0.21, 0, 1].map(formatDuration)).toEqual(['<0.01 ms', '0.21 ms', '0 ms', '1.0 ms']);
  });

  it('preserves signed measurements and leaves unavailable values absent', () => {
    expect([-0.21, null, undefined, Number.NaN].map(formatDuration)).toEqual(['-0.21 ms', null, null, null]);
  });
});

describe('Statement shape display', () => {
  it('keeps comparison operators together in a normalized shape', () => {
    const shape = 'select a . pid from pg_stat_activity a where a . pid > = ? and a . state < > ? and a . pid < = ? and a . pid ! = ?';
    expect(displayDatabaseStatementShape(shape))
      .toBe('SELECT a.pid FROM pg_stat_activity a WHERE a.pid >= ? AND a.state <> ? AND a.pid <= ? AND a.pid != ?');
  });

  it('keeps SQL punctuation and quoted names readable', () => {
    const shape = 'select a . pid : : text as key , count ( * ) from pg_stat_activity a where a . state in ( ? , ? ) group by a . pid';
    expect(displayDatabaseStatementShape(shape))
      .toBe('SELECT a.pid::text AS key, count(*) FROM pg_stat_activity a WHERE a.state IN (?, ?) GROUP BY a.pid');
    expect(displayDatabaseStatementShape('select "first name" , x . y from t')).toBe('SELECT "first name", x.y FROM t');
  });
});
