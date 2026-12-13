import { describe, expect, it } from 'vitest';
import { captureSeverityTone, displayDatabaseStatementShape, projectCaptureEndpoints } from './capturePresentation.js';

const route = (path: string, requestCount: number, errorCount: number, totalDurationMs: number, databaseTimeMs: number) => ({
  serviceName: 'web', method: 'GET', route: path, requestCount, errorCount,
  errorRate: requestCount > 0 ? errorCount / requestCount : null, totalDurationMs, databaseTimeMs,
});

describe('capture endpoint rows', () => {
  it('leads with failing routes and never states an error rate for a route with no requests', () => {
    const views = projectCaptureEndpoints([
      route('/', 210, 0, 6510, 0),
      route('/api/invoices', 38, 9, 836, 200),
      route('/idle', 0, 0, 0, 0),
    ]);
    expect(views[0]).toMatchObject({ endpoint: { route: '/api/invoices' } });
    expect(views[0]!.errorRate).toBeCloseTo(9 / 38);
    expect(views.find((view) => view.endpoint.route === '/idle')).toMatchObject({ errorRate: null, meanMs: null, databaseShare: null });
  });

  // DESIGN-1118-B M2: an error line reads as one; warn is amber; everything else stays quiet.
  it('tones a log level by its severity', () => {
    expect([17, 21, 13, 9, 1, null].map(captureSeverityTone)).toEqual(['danger', 'danger', 'warning', 'secondary', 'secondary', 'secondary']);
  });
});

describe('statement shape text', () => {
  it('reads a lowercased fingerprint as SQL: keywords in capitals, names and quoted names as written (lab dbInsights)', () => {
    expect(displayDatabaseStatementShape('select * from invoice_lines where invoice_id = ?'))
      .toBe('SELECT * FROM invoice_lines WHERE invoice_id = ?');
    expect(displayDatabaseStatementShape('update subscriptions set seats = ? , updated_at = now ( ) where id = ?'))
      .toBe('UPDATE subscriptions SET seats = ?, updated_at = now() WHERE id = ?');
    expect(displayDatabaseStatementShape('select count ( * ) from "Order" o left join "select" s on s.id = o.id order by o.at desc limit ?'))
      .toBe('SELECT count(*) FROM "Order" o LEFT JOIN "select" s ON s.id = o.id ORDER BY o.at DESC LIMIT ?');
  });
});
