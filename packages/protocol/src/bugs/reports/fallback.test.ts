import { describe, expect, it } from 'vitest';

import { buildBugReportFallbackIssueUrl, formatBugReportFallbackIssueBody } from './fallback.js';
import { BUG_REPORT_FALLBACK_BODY_TRUNCATION_SUFFIX, BUG_REPORT_FALLBACK_ISSUE_URL_MAX_LENGTH } from './types.js';

describe('bug report fallback body formatting', () => {
  it('preserves supplied report content, reproduction steps and environment in the fallback body', () => {
    const body = formatBugReportFallbackIssueBody({
      summary: 'Sessions list flickers between online and inactive.',
      currentBehavior: 'List rapidly changes state on refresh.',
      expectedBehavior: 'List remains stable.',
      reproductionSteps: ['Open Sessions', 'Pull to refresh'],
      frequency: 'often',
      severity: 'medium',
      whatChangedRecently: 'Updated from 0.12.2 → 0.12.3.',
      diagnosticsIncluded: false,
      environment: {
        appVersion: '0.12.5',
        platform: 'ios',
        osVersion: '18.2',
        deviceModel: 'iPhone16,2',
        deploymentType: 'cloud',
        serverUrl: 'https://api.happier.dev',
        serverVersion: '0.12.4',
      },
    });

    expect(body).toContain('Sessions list flickers between online and inactive.');
    expect(body).toContain('List rapidly changes state on refresh.');
    expect(body).toContain('List remains stable.');
    expect(body).toContain('1. Open Sessions\n2. Pull to refresh');
    expect(body).toContain('often');
    expect(body).toContain('medium');
    expect(body).toContain('0.12.5');
    expect(body).toContain('ios');
    expect(body).toContain('18.2');
    expect(body).toContain('iPhone16,2');
    expect(body).toContain('0.12.4');
    expect(body).toContain('cloud');
    expect(body).toContain('Diagnostics: not included');
    expect(body).toContain('Updated from 0.12.2 → 0.12.3.');
  });
});


describe('bug report fallback links', () => {
  const repository = { owner: 'happier-dev', repo: 'happier' };

  it('keeps the title prefix when the limit falls inside a character', () => {
    const prefix = 'a'.repeat(199);
    const url = new URL(buildBugReportFallbackIssueUrl({ ...repository, title: `${prefix}🌻`, body: 'Summary' }));
    expect(url.searchParams.get('title')).toBe(prefix);
    expect(url.searchParams.get('body')).toBe('Summary');
  });

  it('keeps the longest complete body prefix within the link budget', () => {
    const body = '🌻'.repeat(1001);
    const url = buildBugReportFallbackIssueUrl({ ...repository, title: 'Report', body });
    const boundedBody = new URL(url).searchParams.get('body')!;
    expect(url.length).toBeLessThanOrEqual(BUG_REPORT_FALLBACK_ISSUE_URL_MAX_LENGTH);
    const prefix = boundedBody.slice(0, -BUG_REPORT_FALLBACK_BODY_TRUNCATION_SUFFIX.length);
    expect(boundedBody).toBe(prefix + BUG_REPORT_FALLBACK_BODY_TRUNCATION_SUFFIX);
    expect(prefix).toMatch(/^(?:🌻)+$/u);
    expect(body.startsWith(prefix)).toBe(true);
    expect(url.length + encodeURIComponent('🌻').length).toBeGreaterThan(BUG_REPORT_FALLBACK_ISSUE_URL_MAX_LENGTH);
  });
});
