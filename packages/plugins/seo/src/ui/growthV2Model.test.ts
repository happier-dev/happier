import { describe, expect, it } from 'vitest';
import {
  measureText,
  measured,
  optionalFailure,
  rate,
  unknown,
} from './sources.js';
import { labDiffRows, labFacts, speedLanes } from './speedModel.js';
import {
  libraryRows,
  type SeoKeywordList,
} from './keywordModel.js';
import { botsByPurpose, inspectionView, receiptLine } from './crawlModel.js';
import type { Site } from '../sites.js';
import { CWV, LAB_RUN, NOW, RUM } from './growthV2Fixtures.testSupport.js';

describe('sources: unknown is never 0', () => {
  it('says a missing plugin, an unconnected source and no data in words, and a measured zero as 0', () => {
    expect(measureText(unknown('analytics', 'notInstalled'))).toBe(
      'Not measured',
    );
    expect(measureText(unknown('gsc', 'notConnected'))).toBe('Connect');
    expect(measureText(measured(null, 'bing'))).toBe('—');
    expect(measureText(measured(0, 'bing'))).toBe('0');
    expect(
      rate(unknown('analytics', 'notInstalled'), measured(100, 'gsc')),
    ).toEqual(unknown('analytics', 'notInstalled'));
  });

  it('reads an absent optional plugin as not installed and keeps any other cause', () => {
    expect(
      optionalFailure({ code: 'plugin_action_unavailable' }),
    ).toMatchObject({ reason: 'notInstalled' });
    expect(optionalFailure({ code: 'events_disabled' })).toMatchObject({
      reason: 'failed',
      code: 'events_disabled',
    });
  });
});

describe('speed: three sources, never blended, no lab INP', () => {
  it.each([[1, '1 visit'], [2, '2 visits']] as const)('shows %i real-user visits', (samples, label) => {
    const [rum] = speedLanes({
      metric: 'inp', rum: { kind: 'ready', value: [{ at: NOW, metric: 'INP', p75: 250, samples }] },
      cwv: { kind: 'ready', value: CWV }, running: null, now: NOW,
    });
    expect(rum?.facts.find(fact => fact.icon === 'globe')?.text).toBe(label);
  });
  it('keeps Real users, Chrome users and Lab runs as separate lanes with their own values', () => {
    const lanes = speedLanes({
      metric: 'inp',
      rum: { kind: 'ready', value: RUM },
      cwv: { kind: 'ready', value: CWV },
      running: null,
      now: NOW,
    });
    expect(
      lanes.map((lane) => [lane.title, lane.source, lane.valueText]),
    ).toEqual([
      ['Real users', 'Happier Analytics', '258 ms'],
      ['Chrome users', 'CrUX', '240 ms'],
      ['Lab runs', 'PageSpeed Insights', '410 ms'],
    ]);
    // The lab lane plots blocking time where the field lanes plot INP.
    expect(lanes[2]!.metric).toBe('tbt');
    expect(lanes[2]!.facts[0]!.text).toBe('Blocking time stands in for INP');
    expect(lanes[0]!.tip).toBe(
      'Needs improvement · p75 between 200 ms and 500 ms',
    );
  });

  it('plots only the runner named on the lab lane of a mixed history', () => {
    const earlierPsi = { ...LAB_RUN, id: 'prior-psi', observedAt: LAB_RUN.observedAt - 2_000 };
    const local = { ...LAB_RUN, id: 'local', source: 'local' as const, observedAt: LAB_RUN.observedAt - 1_000 };
    const [, , lab] = speedLanes({
      metric: 'lcp', rum: { kind: 'ready', value: RUM },
      cwv: { kind: 'ready', value: { ...CWV, lab: [LAB_RUN, local, earlierPsi] } },
      running: null, now: NOW,
    });
    expect(lab).toMatchObject({
      source: 'PageSpeed Insights',
      points: [{ at: earlierPsi.observedAt, value: LAB_RUN.metrics.lcp }, { at: LAB_RUN.observedAt, value: LAB_RUN.metrics.lcp }],
    });
  });

  it('keeps the other lanes when Analytics is not installed, and never shows its value as 0', () => {
    const lanes = speedLanes({
      metric: 'inp',
      rum: {
        kind: 'unavailable',
        reason: 'notInstalled',
        code: 'plugin_action_unavailable',
      },
      cwv: { kind: 'ready', value: CWV },
      running: null,
      now: NOW,
    });
    expect(lanes[0]!.valueText).toBe('—');
    expect(lanes[0]!.unavailable?.action).toBe('Add Analytics with agent');
    expect(lanes[1]!.valueText).toBe('240 ms');
  });

  it('draws the lab grid with TBT and without INP, and compares each metric with the previous deploy', () => {
    expect(labFacts(LAB_RUN).map((fact) => fact.metric)).toEqual([
      'lcp',
      'tbt',
      'cls',
      'fcp',
      'si',
      'ttfb',
    ]);
    expect(labFacts(LAB_RUN).find((fact) => fact.metric === 'si')?.value).toBe(
      '—',
    );
    expect(
      labDiffRows(LAB_RUN).find((row) => row.metric === 'tbt'),
    ).toMatchObject({ before: '230 ms', after: '410 ms', worse: true });
  });
});

describe('keywords: Account library', () => {
  const before: SeoKeywordList = {
    id: 'core',
    name: 'Core product',
    terms: [{ id: 't1', keyword: 'code search', priority: 3, source: 'gsc' }],
  };
  const after: SeoKeywordList = {
    ...before,
    terms: [
      ...before.terms,
      {
        id: 't2',
        keyword: 'semantic code search',
        cluster: 'Semantic',
        priority: 2,
        source: 'agent',
      },
      {
        id: 't3',
        keyword: 'code search api',
        cluster: 'API',
        priority: 1,
        source: 'agent',
      },
    ],
  };

  it("reads each list's site attachments from the site, with that site's target pages", () => {
    const site = {
      id: 's1',
      displayName: 'fathom.dev',
      keywordAttachments: [
        {
          listId: 'core',
          targets: [{ termId: 't2', targetUrl: 'https://fathom.dev/docs' }],
        },
      ],
    } as unknown as Site;
    const [row] = libraryRows([after], [site]);
    expect(row!.attachments).toEqual([
      { kind: 'site', id: 's1', name: 'fathom.dev', targets: 1, unassigned: 2 },
    ]);
  });
});

describe('crawl: purposes, inspection and receipts', () => {
  it('shows all four crawler purposes, each crawler with its vendor', () => {
    const groups = botsByPurpose([
      { agent: 'Googlebot', purpose: 'traditional_search', allowed: true },
      { agent: 'Claude-SearchBot', purpose: 'ai_search', allowed: false },
      { agent: 'ChatGPT-User', purpose: 'user_retrieval', allowed: true },
      { agent: 'CCBot', purpose: 'training', allowed: false },
    ]);
    expect(
      groups.map((group) => [
        group.purpose,
        group.rows.map((row) => row.vendor),
      ]),
    ).toEqual([
      ['traditional_search', ['Google']],
      ['ai_search', ['Anthropic']],
      ['user_retrieval', ['OpenAI']],
      ['training', ['Common Crawl']],
    ]);
  });

  it('reads URL Inspection canonicals and flags a Google-selected canonical that differs', () => {
    const view = inspectionView({
      indexStatusResult: {
        verdict: 'PASS',
        userCanonical: 'https://fathom.dev/pricing',
        googleCanonical: 'https://fathom.dev/plans',
        lastCrawlTime: '2026-12-02T06:14:00Z',
        sitemap: [],
      },
    });
    expect(view).toMatchObject({
      shown: true,
      answer: 'Google can show this page',
      canonicalDiffers: true,
    });
    expect(
      view.facts.find((fact) => fact.label === 'Found in sitemap')?.value,
    ).toBe('No');
  });

  it.each([
    [{ verdict: 'NEUTRAL', coverageState: 'Excluded by ‘noindex’ tag' }, false, 'Google doesn’t show this page'],
    [{ verdict: 'FAIL', robotsTxtState: 'DISALLOWED' }, false, 'Google doesn’t show this page'],
    [{ verdict: 'VERDICT_UNSPECIFIED' }, null, 'Google hasn’t said whether it shows this page'],
  ])('answers whether Google can show the page: %j', (indexStatusResult, shown, answer) => {
    const view = inspectionView({ indexStatusResult });
    expect(view).toMatchObject({ shown, answer });
    if (shown === false) expect(view.reason).toBeTruthy();
  });

  it('offers Retry for a 429 and never calls a 202 indexed', () => {
    expect(
      receiptLine({
        host: 'fathom.dev',
        status: 'rate_limited',
        submitted: 0,
        total: 9,
        httpStatus: 429,
      }),
    ).toEqual({ text: '429 · try again later', tone: 'warning', retry: true });
    expect(
      receiptLine({
        host: 'fathom.dev',
        status: 'accepted',
        submitted: 23,
        total: 23,
      }),
    ).toMatchObject({
      text: '23 pages · Accepted for processing',
      retry: false,
    });
  });
});
