import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { DatabaseCaptureEndpointV1, DatabaseCaptureSummaryV1 } from '@happier-dev/plugin-sdk/database';
import { CaptureEndpoints, CaptureLogs, CaptureQueries, CaptureQueryDetail, CaptureTraces, requestLabelOf } from '@happier-dev/plugin-ui/components';

import { HappierUiPlatformProvider } from '../../environment/context.js';
import { HAPPIER_SPACE_STEPS } from '../../environment/spacing.js';
import { HAPPIER_PAGE_METRICS } from '../../presentation/layout/pageMetrics.js';
import { readHitAreaReach } from '../../presentation/interaction/hitArea.testSupport.js';
import { CapturedLogLines } from './CapturedLogLines.js';
import { PluginUiProvider } from '../PluginUiProvider.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createHostApiStub, createSurfaceContext } from '../../surfaceFixture.testSupport.js';

describe('the public capture renderers', () => {
  it.each([
    ['Endpoints', 'No grouped endpoints'],
    ['Traces', 'No requests in this window'],
    ['Logs', 'No log lines in this window'],
  ])('starts the empty line of %s on the sheet edge, where the tabs above it start', (list, words) => {
    const context = createSurfaceContext();
    const none = { items: [], loading: false, locale: 'en-GB' };
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        {list === 'Endpoints' ? <CaptureEndpoints {...none} onOpen={() => {}} />
          : list === 'Traces' ? <CaptureTraces {...none} onOpen={() => {}} />
            : <CaptureLogs {...none} readBody={async () => ({ text: '', secretMaskingIncomplete: false })} />}
      </PluginUiProvider>,
    );
    try {
      let node = [...view.container.querySelectorAll<HTMLElement>('*')]
        .filter(element => element.textContent?.startsWith(words)).at(-1) ?? null;
      expect(node).not.toBeNull();
      let startPx = 0;
      for (; node && node !== view.container; node = node.parentElement) {
        const style = getComputedStyle(node);
        startPx += (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.marginLeft) || 0);
      }
      expect(startPx).toBe(HAPPIER_PAGE_METRICS.sheetInsetPx);
    } finally { view.unmount(); }
  });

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

  it('shows a statement\'s masked parameters and error without a read, and says plainly when nothing was captured', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureQueryDetail detail={{ sql: 'select $1', parameters: ['[masked]'], error: { code: '42703' } }} />
        <CaptureQueryDetail detail={null} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('[masked]');
      expect(view.container.textContent).toContain('42703');
      expect(view.container.textContent).toContain('Not captured');
      expect(view.container.textContent).not.toContain('Transaction outcome');
    } finally { view.unmount(); }
  });

  it('shows a transaction only its outcome: it has no statement text, parameters or error to report', () => {
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureQueryDetail detail={{ executionIds: ['a', 'b'], transactionOutcome: 'rollback' }} />
      </PluginUiProvider>,
    );
    try {
      expect(view.container.textContent).toContain('Transaction outcome');
      expect(view.container.textContent).toContain('rollback');
      for (const absent of ['Masked parameters', 'Error', 'Not captured']) expect(view.container.textContent).not.toContain(absent);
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
      expect(view.container.textContent).toContain('SELECT ?::integer AS id');
      expect(query.shape).toBe('select ? : : integer as id');
      expect(view.container.textContent).toContain('Statement');
    } finally {
      view.unmount();
    }
  });

  it.each([
    ['select ? : : integer as id , count ( * )', 'SELECT ?::integer AS id, count(*)'],
    ['select ? : : integer where id in ( ? : : integer , ? : : integer )', 'SELECT ?::integer WHERE id IN (?::integer, ?::integer)'],
  ])('formats the retained database span shape in waterfall labels', (shape, label) => {
    expect(requestLabelOf({ id: 'database-span', worktree: 'worktree', kind: 'query', source: 'otlp', at: 0, shape }))
      .toBe(label);
  });

  it('opens the trace a captured log line belongs to beside its own cut-line control, and only for a line that has one', () => {
    const traced = { id: 'traced', worktree: 'worktree', kind: 'log', source: 'otlp', at: 0, serviceName: 'api',
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736', bodyPrefix: 'Charge declined', bodyPrefixTruncated: true } satisfies DatabaseCaptureSummaryV1;
    const plain = { id: 'plain', worktree: 'worktree', kind: 'log', source: 'otlp', at: 1, serviceName: 'api',
      bodyPrefix: 'Worker started', bodyPrefixTruncated: false } satisfies DatabaseCaptureSummaryV1;
    const openTrace = vi.fn();
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureLogs items={[traced, plain]} loading={false} locale="en-GB" onOpenTrace={openTrace}
          readBody={async () => ({ text: 'Charge declined by the issuer', secretMaskingIncomplete: false })} />
      </PluginUiProvider>,
    );
    try {
      const find = (id: string) => view.container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
      const link = find('telemetry.capture.log.traced.trace');
      expect(link).toBeTruthy();
      expect(link!.textContent).toContain('4bf9');
      expect(find('telemetry.capture.log.plain.trace')).toBeNull();
      // The cut line's own press stays its body; the trace control is a sibling, never nested in it.
      expect(find('telemetry.capture.log.traced.open')!.contains(link)).toBe(false);
      act(() => { link!.click(); });
      expect(openTrace).toHaveBeenCalledExactlyOnceWith(traced);
    } finally {
      view.unmount();
    }
  });

  it('keeps each trace link\'s hit area inside its own line, so a tap never lands on the neighbouring line\'s trace', () => {
    const lines = ['a', 'b', 'c'].map((id, at) => ({ id, worktree: 'worktree', kind: 'log', source: 'otlp', at, serviceName: 'api',
      traceId: `${at}bf92f3577b34da6a3ce929d0e0e4736`, bodyPrefix: `Line ${id}`, bodyPrefixTruncated: false } satisfies DatabaseCaptureSummaryV1));
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <HappierUiPlatformProvider platform={{ platform: 'ios', colorScheme: 'light' }}>
          <CaptureLogs items={lines} loading={false} locale="en-GB" onOpenTrace={vi.fn()} readBody={async () => ({ text: '', secretMaskingIncomplete: false })} />
        </HappierUiPlatformProvider>
      </PluginUiProvider>,
    );
    try {
      for (const line of lines) {
        const link = view.container.querySelector<HTMLElement>(`[data-testid="telemetry.capture.log.${line.id}.trace"]`)!;
        // The browser measures the drawn link (jsdom has no layout), so the hit area reaches for the touch target.
        const measure = Reflect.get(link, '__reactLayoutHandler') as (event: unknown) => void;
        act(() => measure({ nativeEvent: { layout: { x: 0, y: 0, width: 64, height: 16 } } }));
        // Lines stack at the log row's own rhythm, so a link may take half of it on each side and no more.
        const reach = readHitAreaReach(link);
        expect(reach, 'a finger gets a hit area on this link').not.toBeNull();
        expect(reach!.top).toBeLessThanOrEqual(HAPPIER_SPACE_STEPS.s2);
        expect(reach!.bottom).toBeLessThanOrEqual(HAPPIER_SPACE_STEPS.s2);
      }
    } finally {
      view.unmount();
    }
  });

  it.each(['environment', 'request'] as const)('exposes the full %s log outside its disclosure button', async (surface) => {
    const log = {
      id: 'log', worktree: 'worktree', kind: 'log', source: 'otlp', at: 0,
      serviceName: 'reports', bodyPrefix: 'Request paused', bodyPrefixTruncated: true,
    } satisfies DatabaseCaptureSummaryV1;
    const readBody = vi.fn(async () => ({ text: 'Request paused while draining', secretMaskingIncomplete: false }));
    const context = createSurfaceContext();
    const prefix = surface === 'environment' ? 'telemetry.capture' : 'request';
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        {surface === 'environment'
          ? <CaptureLogs items={[log]} loading={false} locale="en-GB" readBody={readBody} />
          : <CapturedLogLines logs={[log]} locale="en-GB" readBody={readBody} testIDPrefix={prefix} />}
      </PluginUiProvider>,
    );
    try {
      const row = view.container.querySelector(`[data-testid="${prefix}.log.log"]`)!;
      const button = row.querySelector<HTMLElement>('[role="button"]')!;
      expect(button.getAttribute('aria-label')).toContain('Request paused…');
      await act(async () => button.click());
      expect(button.getAttribute('aria-expanded')).toBe('true');
      const message = row.querySelector(`[data-testid="${prefix}.log.log.message"]`)!;
      expect(message.textContent).toBe('Request paused while draining');
      expect(message.closest('[role="button"], [aria-hidden="true"]')).toBeNull();
      expect(row.textContent?.match(/draining/g)).toHaveLength(1);
      expect(button.getAttribute('aria-label')).not.toContain('draining');
      act(() => button.click());
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(row.textContent).not.toContain('draining');
      act(() => button.click());
      expect(row.textContent?.match(/draining/g)).toHaveLength(1);
      expect(readBody).toHaveBeenCalledOnce();
    } finally { view.unmount(); }
  });

  it('keeps a truncated log prefix and exposes the refused body read’s diagnostics', async () => {
    const log = {
      id: 'log', worktree: 'worktree', kind: 'log', source: 'otlp', at: 0,
      bodyPrefix: 'Request paused', bodyPrefixTruncated: true,
    } satisfies DatabaseCaptureSummaryV1;
    const failure = createActionExecuteFailureError({
      ok: false, error: 'Body read refused', errorCode: 'unavailable', requestId: 'capture-read-1',
      failureCause: { phase: 'dispatch', errorClass: 'Error', errorCode: 'collector_unavailable', httpStatus: null },
    });
    const context = createSurfaceContext();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureLogs items={[log]} loading={false} locale="en-GB" readBody={async () => { throw failure; }} />
      </PluginUiProvider>,
    );
    try {
      const row = view.container.querySelector('[data-testid="telemetry.capture.log.log"]')!;
      await act(async () => row.querySelector<HTMLElement>('[role="button"]')!.click());
      expect(row.textContent).toContain('Request paused…');
      const details = [...row.querySelectorAll<HTMLElement>('[role="button"]')].find(button => button.textContent === 'Details')!;
      await act(async () => details.click());
      expect(row.textContent).toContain('unavailable\ndispatch\ncollector_unavailable\ncapture-read-1');
    } finally { view.unmount(); }
  });

  it('identifies matching endpoint routes by service in the compact list', () => {
    const endpoint = {
      method: 'GET', route: '/report', serviceName: 'reports', requestCount: 4,
      errorCount: 0, errorRate: 0, totalDurationMs: 60, databaseTimeMs: 12,
    } satisfies DatabaseCaptureEndpointV1;
    const items = [endpoint, { ...endpoint, serviceName: 'billing' }];
    const context = createSurfaceContext();
    const onOpen = vi.fn();
    const view = mountThroughReactNativeWeb(
      <PluginUiProvider hostApi={createHostApiStub(context)} context={context}>
        <CaptureEndpoints items={items} loading={false} locale="en-GB" onOpen={onOpen} />
      </PluginUiProvider>,
    );
    try {
      const rows = [...view.container.querySelectorAll<HTMLElement>('[data-testid="telemetry.capture.endpoint.GET /report"]')];
      expect(rows).toHaveLength(2);
      for (const [index, row] of rows.entries()) {
        expect(row.textContent).toContain(items[index]!.serviceName);
        expect(row.getAttribute('aria-label')).toContain(items[index]!.serviceName);
        act(() => row.click());
      }
      expect(onOpen.mock.calls).toEqual(items.map(item => [item]));
    } finally { view.unmount(); }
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
