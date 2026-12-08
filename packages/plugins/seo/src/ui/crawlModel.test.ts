import { expect, it } from 'vitest';
import { findingSummary } from './crawlModel.js';
import type { SeoIssue } from './model.js';

it('shows crawl graph findings under their Crawl tab categories', () => {
  const issues: SeoIssue[] = [
    'http_error',
    'broken_internal_link',
    'broken_canonical',
    'canonical_conflict',
    'canonical_loop',
    'redirect_chain',
    'redirect_loop',
    'orphan_page',
    'hreflang_not_reciprocal',
    'sitemap_mismatch',
    'csr_empty_shell',
    'noindex',
    'invalid_json_ld',
    'structured_data_fields',
    'no_static_json_ld',
    'retired_schema',
    'duplicate_content',
    'near_duplicate_content',
    'duplicate_title',
    'duplicate_meta_description',
    'missing_title',
  ].map((code) => ({
    id: code,
    code,
    severity: 'Warning',
    title: code,
    reason: null,
    source: null,
    pages: ['https://example.com/'],
  }));

  expect(findingSummary(issues).map(({ group, issues }) => [
    group, issues.map(({ code }) => code),
  ])).toEqual([
    ['links', [
      'http_error', 'broken_internal_link', 'broken_canonical', 'canonical_conflict',
      'canonical_loop', 'redirect_chain', 'redirect_loop', 'orphan_page',
      'hreflang_not_reciprocal', 'sitemap_mismatch',
    ]],
    ['rendering', ['csr_empty_shell', 'noindex']],
    ['structuredData', ['invalid_json_ld', 'structured_data_fields', 'no_static_json_ld', 'retired_schema']],
    ['duplicates', ['duplicate_content', 'near_duplicate_content', 'duplicate_title', 'duplicate_meta_description']],
  ]);
});
