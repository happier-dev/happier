import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseCaptureEndpointV1, DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';
import { CaptureEndpoints, CaptureLogs, CaptureQueries, CaptureQueryDetail, CaptureTraces, requestLabelOf } from '@happier-dev/plugin-ui/components';

import { PluginUiProvider } from '../PluginUiProvider.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../../surfaceFixture.testSupport.js';

describe('the public capture renderers', () => {
  it.each([
    ['commit', 'Transaction · committed'],
    ['rollback', 'Transaction · rolled back'],
    ['incomplete', 'Transaction · incomplete'],
    [null, 'Transaction'],
  ])('names a captured transaction by its projected outcome %s', (outcome, label) => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureQueries items={[{ id: 'transaction', worktree: 'worktree', kind: 'transaction',
          source: 'wire', at: 0, outcome }]} loading={false} locale="en-GB" />
      </PluginUiProvider>,
    );
    try {
      const row = view.container.querySelector('[data-testid="telemetry.capture.query.transaction"]');
      expect(row?.textContent).toContain(label);
      expect(row?.textContent).not.toContain('Statement');
    } finally { view.unmount(); }
  });

  it('shows the captured masked parameters, error and transaction outcome without a read', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureQueryDetail detail={{ sql: 'select $1', parameters: ['[masked]'], error: { code: '42703' }, transactionOutcome: 'rollback' }} />
        <CaptureQueryDetail detail={null} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('[masked]');
      expect(view.container.textContent).toContain('42703');
      expect(view.container.textContent).toContain('rollback');
      expect(view.container.textContent).toContain('Not captured');
    } finally { view.unmount(); }
  });

  it('renders PostgreSQL casts in query names without rewriting the stored shape', () => {
    const query = {
      id: 'cast', worktree: 'worktree', kind: 'query', source: 'wire', at: 0,
      shape: 'select ? : : integer as id',
    } satisfies DatabaseCaptureSummaryV1;
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureQueries items={[query, { ...query, id: 'unnamed', shape: null }]} loading={false} locale="en-GB" />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('select ?::integer as id');
      expect(query.shape).toBe('select ? : : integer as id');
      expect(view.container.textContent).toContain('Statement');
    } finally {
      view.unmount();
    }
  });

  it.each([
    ['select ? : : integer as id , count ( * )', 'select ?::integer as id, count(*)'],
    ['select ? : : integer where id in ( ? : : integer , ? : : integer )', 'select ?::integer where id in (?::integer, ?::integer)'],
  ])('formats the retained database span shape in waterfall labels', (shape, label) => {
    expect(requestLabelOf({ id: 'database-span', worktree: 'worktree', kind: 'query', source: 'otlp', at: 0, shape }))
      .toBe(label);
  });

  it('renders selected endpoint and trace evidence and reads a truncated log body on demand', async () => {
    const endpoint = {
      method: 'GET', route: '/report', serviceName: 'reports', requestCount: 4,
      errorCount: 1, errorRate: 0.25, totalDurationMs: 60, databaseTimeMs: 12,
    } satisfies DatabaseCaptureEndpointV1;
    const trace = {
      id: 'trace', worktree: 'worktree', kind: 'span', source: 'otlp', at: 0,
      endpointMethod: 'POST', endpointRoute: '/submit', durationMs: 60, httpStatusCode: 503,
    } satisfies DatabaseCaptureSummaryV1;
    const log = {
      id: 'log', worktree: 'worktree', kind: 'log', source: 'otlp', at: 0,
      bodyPrefix: 'Request paused', bodyPrefixTruncated: true,
    } satisfies DatabaseCaptureSummaryV1;
    const readBody = vi.fn(async () => ({ text: 'Request paused while draining', secretMaskingIncomplete: false }));
    const showOlder = vi.fn();
    const openTrace = vi.fn();
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureEndpoints items={[endpoint]} loading={false} locale="en-GB" />
        <CaptureTraces items={[trace]} loading={false} locale="en-GB"
          detail={{ openId: null, onOpenChange: openTrace, render: () => <></> }}
          more={{ onPress: showOlder, busy: false }} />
        <CaptureLogs items={[log]} loading={false} locale="en-GB" readBody={readBody} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('/report');
      expect(view.container.textContent).toContain('503');
      const stage = view.container.querySelector('[data-testid="telemetry.capture.traces:stage"]');
      const pager = stage?.querySelector<HTMLElement>('[data-testid="telemetry.capture.traces.older"]');
      expect(pager).toBeTruthy();
      act(() => { pager!.click(); });
      expect(showOlder).toHaveBeenCalledOnce();
      act(() => { view.container.querySelector<HTMLElement>('[data-testid="telemetry.capture.trace.trace"]')!.click(); });
      expect(openTrace).toHaveBeenCalledWith(trace.id);
      expect(readBody).not.toHaveBeenCalled();
      await act(async () => {
        view.container.querySelector<HTMLElement>('[data-testid="telemetry.capture.log.log.open"]')!.click();
      });
      expect(readBody).toHaveBeenCalledExactlyOnceWith('log');
      expect(view.container.textContent).toContain('Request paused while draining');
    } finally {
      view.unmount();
    }
  });
});
