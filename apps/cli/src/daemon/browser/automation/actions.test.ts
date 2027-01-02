import {
  BrowserAutomationActionResultV1Schema,
  BrowserAutomationTimelineEntryV1Schema,
  type BrowserAutomationActionRequestV1,
} from '@happier-dev/protocol';
import { describe, expect, it, vi } from 'vitest';

import { executeBrowserAutomationAction, readBrowserAutomationReviewInput } from './actions';
import type { BrowserAutomationAdapter } from './adapters/types';

function adapter(
  result: Awaited<ReturnType<BrowserAutomationAdapter['execute']>>,
): BrowserAutomationAdapter {
  return {
    adapterKind: 'chromiumSidecar',
    execute: vi.fn(async () => result),
  };
}

function request(
  overrides: Partial<BrowserAutomationActionRequestV1> = {},
): BrowserAutomationActionRequestV1 {
  return {
    v: 1,
    automationRequestId: 'req_1',
    browserSessionId: 'browser_session_1',
    viewId: 'view_1',
    navigationGeneration: 2,
    requestedBy: 'agent',
    requesterRef: { kind: 'agent', id: 'agent_1' },
    actionKind: 'snapshot',
    payload: {},
    timeoutMs: 5_000,
    ...overrides,
  } as BrowserAutomationActionRequestV1;
}

describe('browser automation action runtime', () => {
  it('keeps reset link secrets and typed passwords out of saved Review evidence', () => {
    const navigationInput = readBrowserAutomationReviewInput(request({
      actionKind: 'navigate',
      payload: { url: 'https://example.test/reset/bluebird?token=redkite', targetLabel: 'Temporary password bluebird' },
    }));
    const passwordInput = readBrowserAutomationReviewInput(request({
      actionKind: 'type', payload: { locator: '#password', text: 'password-for-this-fixture' },
    }));
    expect(navigationInput).toEqual({ url: 'https://example.test' });
    expect(passwordInput).toBeUndefined();
  });

  it('keeps what a saved test repeats and leaves out a choice or a locator with a private address', () => {
    const tap = request({ actionKind: 'tap', payload: { locator: '#save-filter' } });
    expect(readBrowserAutomationReviewInput(tap)).toEqual(tap);
    expect(readBrowserAutomationReviewInput(request({ actionKind: 'navigate',
      payload: { kind: 'url', url: 'http://127.0.0.1:39430/' } }))).toMatchObject({ actionKind: 'navigate', payload: { url: 'http://127.0.0.1:39430/' } });
    expect(readBrowserAutomationReviewInput(request({ actionKind: 'select', payload: { locator: '#status', value: 'paid' } }))).toBeUndefined();
    expect(readBrowserAutomationReviewInput(request({ actionKind: 'tap',
      payload: { locator: 'a[href="https://example.test/reset?token=redkite"]' } }))).toBeUndefined();
    expect(readBrowserAutomationReviewInput(request({ actionKind: 'tap', payload: { locator: '#send', reviewForm: true } })))
      .toMatchObject({ payload: { locator: '#send' } });
  });

  it.each([
    ['click', { reviewedClick: { locator: 'text=Send', field: { locator: '#name', value: 'bluebird' } } }],
    ['click', { reviewedClick: { locator: 'text=Send', form: { destination: 'https://app.test/login', control: 'Send',
      fields: [{ label: 'Name', value: 'bluebird' }] }, formReviewId: 'form' } }],
    ['tap', { locator: '#a', value: 'bluebird' }],
    ['waitFor', { locator: '#a', text: 'bluebird' }],
    ['tap', { locator: { selector: '#a', value: 'bluebird' } }],
    ['tap', { locator: '#a', expect: { kind: 'value', value: 'bluebird' } }],
    ['scroll', { deltaY: 'bluebird' }],
    ['press', { key: 'bluebird' }],
  ] as const)('keeps what was entered out of Review evidence, wherever a %s carries it', (actionKind, payload) => {
    expect(JSON.stringify(readBrowserAutomationReviewInput(request({ actionKind, payload })) ?? null)).not.toContain('bluebird');
  });

  it('keeps no digit pressed with a modifier the page driver does not know', () => {
    for (const modifiers of ['shift', null, ['Shift']]) {
      expect(readBrowserAutomationReviewInput(request({ actionKind: 'press', payload: { key: '7', modifiers } }))).toBeUndefined();
    }
  });

  it('returns complete page results and keeps executable selectors out of the timeline', async () => {
    const visibleText = 'Readable page content '.repeat(100);
    const selector = `[data-testid="${'long-id'.repeat(100)}"]`;
    const details = { visibleText, visibleTextTruncated: false, interactiveElements: Array.from({ length: 40 }, () => ({ role: 'button', selector })), interactiveElementsTruncated: false };
    const { result, timelineEntry } = await executeBrowserAutomationAction({
      request: request(), adapter: adapter({ status: 'succeeded', fidelity: 'cdp', trustedInput: true, resultSummary: details }),
      controlEpoch: 1, navigationGenerationBefore: 0, generateTimelineEntryId: () => 'timeline_full',
    });
    expect(result.resultSummary).toEqual(details);
    expect(timelineEntry.resultSummary).toEqual({
      ...details,
      interactiveElements: details.interactiveElements.map(({ role }) => ({ role, selectorAvailable: true })),
    });
  });
  it('produces a schema-valid result and timeline entry for a succeeded read-only action', async () => {
    let clock = 1_000;
    const { result, timelineEntry } = await executeBrowserAutomationAction({
      request: request(),
      adapter: adapter({
        status: 'succeeded',
        fidelity: 'cdp',
        trustedInput: true,
        resultSummary: { nodes: 4 },
      }),
      controlEpoch: 7,
      navigationGenerationBefore: 2,
      now: () => {
        const value = clock;
        clock += 25;
        return value;
      },
      generateTimelineEntryId: () => 'timeline_1',
    });

    expect(BrowserAutomationActionResultV1Schema.safeParse(result).success).toBe(true);
    expect(BrowserAutomationTimelineEntryV1Schema.safeParse(timelineEntry).success).toBe(true);
    expect(result.status).toBe('succeeded');
    expect(result.adapterKind).toBe('chromiumSidecar');
    expect(result.controlEpochBefore).toBe(7);
    expect(result.controlEpochAfter).toBe(7);
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
    expect(timelineEntry.timelineEntryId).toBe('timeline_1');
    expect(timelineEntry.actionKind).toBe('snapshot');
    expect(timelineEntry.requesterKind).toBe('agent');
  });

  it('advances navigation generation accounting for a mutating navigate action', async () => {
    const { result, timelineEntry } = await executeBrowserAutomationAction({
      request: request({ actionKind: 'navigate', payload: { url: 'https://x.test/' } }),
      adapter: adapter({ status: 'succeeded', fidelity: 'cdp', trustedInput: false }),
      controlEpoch: 3,
      navigationGenerationBefore: 5,
      navigationGenerationAfter: 6,
      now: () => 1_000,
      generateTimelineEntryId: () => 'timeline_2',
    });

    expect(result.navigationGenerationBefore).toBe(5);
    expect(result.navigationGenerationAfter).toBe(6);
    expect(timelineEntry.navigationGenerationAfter).toBe(6);
    expect(result.trustedInput).toBe(false);
  });

  it('carries the adapter error code into a failed result and timeline reason', async () => {
    const { result, timelineEntry } = await executeBrowserAutomationAction({
      request: request({ actionKind: 'snapshot' }),
      adapter: adapter({
        status: 'failed',
        fidelity: 'cdp',
        trustedInput: true,
        errorCode: 'runtime_unavailable',
      }),
      controlEpoch: 1,
      navigationGenerationBefore: 0,
      now: () => 1_000,
      generateTimelineEntryId: () => 'timeline_3',
    });

    expect(result.status).toBe('failed');
    expect(result.errorCode).toBe('runtime_unavailable');
    expect(timelineEntry.status).toBe('failed');
    expect(timelineEntry.reasonCode).toBe('runtime_unavailable');
  });

  it.each([
    ['tap', 'uncertain', { completion: 'uncertain' }],
    ['tap', 'stopped', {}],
    ['snapshot', 'uncertain', {}],
  ] as const)('says when a failed %s may have had its effect (%s)', async (actionKind, interruptionCompletion, expected) => {
    const { result, timelineEntry } = await executeBrowserAutomationAction({
      request: request({ actionKind, payload: actionKind === 'tap' ? { locator: '#save' } : {} } as Partial<BrowserAutomationActionRequestV1>),
      adapter: adapter({ status: 'failed', fidelity: 'cdp', trustedInput: true, errorCode: 'runtime_unavailable', interruptionCompletion }),
      controlEpoch: 1,
      navigationGenerationBefore: 2,
      now: () => 1_000,
      generateTimelineEntryId: () => 'timeline_uncertain',
    });

    expect(result).toMatchObject({ status: 'failed', errorCode: 'runtime_unavailable' });
    expect(result.resultSummary).toEqual(expected);
    expect(timelineEntry.resultSummary).toEqual(expected);
  });

  it('redacts unsafe keys from adapter result summaries before they reach the timeline', async () => {
    const { result } = await executeBrowserAutomationAction({
      request: request(),
      adapter: adapter({
        status: 'succeeded',
        fidelity: 'cdp',
        trustedInput: true,
        resultSummary: { authorization: 'Bearer secret', safeCount: 3 },
      }),
      controlEpoch: 1,
      navigationGenerationBefore: 0,
      now: () => 1_000,
      generateTimelineEntryId: () => 'timeline_4',
    });

    expect(BrowserAutomationActionResultV1Schema.safeParse(result).success).toBe(true);
    expect(JSON.stringify(result.resultSummary ?? {})).not.toContain('secret');
  });
});
