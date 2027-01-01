// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkit } from '@happier-dev/plugin-sdk/testing';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { presentActionFailure } from '@happier-dev/plugin-sdk/ui';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { triageTaskWriteInvocationFailureV1 } from '../../actions/taskWriteFailure.js';
import { TriageTaskWriteResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { TaskWriteNotice } from './TaskWriteNotice.js';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const mounted: PluginUiTestkit[] = [];
afterEach(async () => { for (const fixture of mounted.splice(0)) await fixture.dispose(); });

it.each(['refused', 'uncertain'] as const)('discloses a %s write cause and request without losing settlement meaning', async kind => {
  const result = kind === 'refused'
    ? { kind, reason: 'action_forbidden', message: 'Your access to this task changed.', requestId: 'write-request', actionHandlerInvocation: 'notStarted' as const }
    : { kind, message: 'The source connection closed before confirmation.', failure: { class: 'unknown' as const, code: 'outcome_unknown', requestId: 'write-request' } };
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-notice', mountNonce: kind },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskWriteNotice result={result} context={{ sourceName: 'Linear', operation: 'edit' }} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
  });
  mounted.push(fixture);
  expect(document.body.textContent).toContain(kind === 'uncertain' ? 'may have saved' : 'This change is not available');
  expect(document.body.textContent).toContain(result.message);
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain('Code');
  expect(document.body.textContent).toContain(kind === 'refused' ? result.reason : result.failure!.code);
  expect(document.body.textContent).toContain('Request ID');
  expect(document.body.textContent).toContain('write-request');
});


it('presents a transported PluginError refusal through the host, retaining recovery and correlation', async () => {
  const error = new PluginError({ code: 'source_busy', message: 'The source is busy.',
    remediation: { kind: 'retry' }, retryable: true, details: { requestId: 'refused-request', remedy: 'Try later.' } });
  Object.assign(error, { actionHandlerInvocation: 'notStarted' });
  const result = TriageTaskWriteResultV1Schema.parse(triageTaskWriteInvocationFailureV1(error));
  const received: unknown[] = [];
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-host-notice', mountNonce: 'refused' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskWriteNotice result={result} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { presentActionFailure: async ({ failure }) => {
        received.push(failure);
        return { reason: 'Presented source refusal', nextStep: 'Retry from the source', technicalDetails: [] };
      } },
    });
  });
  mounted.push(fixture);
  expect(result).toMatchObject({ message: error.message, details: { remediation: { kind: 'retry' } }, retryable: true });
  expect(received).toEqual([expect.objectContaining({ errorCode: error.code, error: error.message,
    message: error.message, remediation: { kind: 'retry' }, requestId: 'refused-request',
    details: error.details })]);
  expect(document.body.textContent).toContain('Presented source refusal');
  expect(document.body.textContent).toContain('Retry from the source');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain('Code');
  expect(document.body.textContent).toContain('source_busy');
  expect(document.body.textContent).toContain('Request ID');
  expect(document.body.textContent).toContain('refused-request');
});

it.each([
  ['target_unavailable', undefined, 'refused'],
  ['approval_execution_outcome_unknown', undefined, 'uncertain'],
  ['plugin_action_outcome_unknown', undefined, 'uncertain'],
  ['source_disconnected', true, 'uncertain'],
  ['server_unreachable', true, 'uncertain'],
] as const)('presents %s with effectAttempted=%s as %s for a create', async (code, effectAttempted, kind) => {
  const result = TriageTaskWriteResultV1Schema.parse(triageTaskWriteInvocationFailureV1(new PluginError({
    code, details: { requestId: 'create-request' },
    ...(effectAttempted === undefined ? {} : { effectAttempted }),
  })));
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-create-result', mountNonce: code },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskWriteNotice result={result} context={{ sourceName: 'Linear', operation: 'create' }} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
  });
  mounted.push(fixture);
  expect(result.kind).toBe(kind);
  expect(document.body.textContent).toContain(kind === 'uncertain' ? 'may have created' : 'This change is not available');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain(code);
  expect(document.body.textContent).toContain('create-request');
});

it.each(['create', 'edit'] as const)('shows only the host Home-offline reason for %s', async operation => {
  const result = TriageTaskWriteResultV1Schema.parse(triageTaskWriteInvocationFailureV1(new PluginError({
    code: 'server_unreachable', details: { requestId: 'offline-task-write' },
  })));
  const reason = 'Can’t reach this Home';
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-offline', mountNonce: operation },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskWriteNotice result={result} context={{ operation }} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: { presentActionFailure: async ({ failure }) => ({
        reason: failure.errorCode === 'server_unreachable' ? reason : 'Unexpected failure', nextStep: null, technicalDetails: [],
      }) },
    });
  });
  mounted.push(fixture);
  expect(document.body.textContent).toContain(reason);
  expect(document.body.textContent).not.toContain('This change is not available');
  expect(document.body.textContent).not.toContain('The source could not save this change');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain('offline-task-write');
});

it.each([
  ['permission', 'github_forbidden', 'GitHub refused this. The account you signed in with isn’t allowed to change it.'],
  ['authentication', 'github_unauthorized', 'GitHub refused this. Your sign-in there no longer works'],
  ['rateLimit', 'github_rate_limited', 'GitHub asks us to wait.'],
  ['transient', 'github_server_error', 'GitHub could not save this change.'],
] as const)('says why the source did not take a change (%s)', async (failureClass, code, sentence) => {
  let fixture!: PluginUiTestkit;
  const result = { kind: 'failed', failure: { class: failureClass, code, requestId: 'refused-by-source' } } as const;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'task-refused', mountNonce: failureClass },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' },
      surface: defineUiSurface(() => <TaskWriteNotice result={result} context={{ sourceName: 'GitHub', operation: 'edit' }} />),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      // The App has no words for a source's own code: the author's sentence, or this.
      handlers: { presentActionFailure: async ({ failure }) => ({ reason: failure.message ?? 'Request failed.', nextStep: null, technicalDetails: [] }) },
    });
  });
  mounted.push(fixture);
  expect(document.body.textContent).toContain(sentence);
  expect(document.body.textContent).not.toContain('Request failed.');
  await act(async () => { await fixture.press(await fixture.getByRole('button', { name: 'Details' })); });
  expect(document.body.textContent).toContain(code);
  expect(document.body.textContent).toContain('refused-by-source');
});

it('keeps the authored message and technical references on a host without failure presentation', async () => {
  let fixture!: PluginUiTestkit;
  await act(async () => {
    fixture = await createPluginUiTestkit({ identity: { instanceId: 'older-task-host', mountNonce: 'fallback' },
      authorPlugin: { id: 'happier.triage', version: '0.0.0' }, surface: defineUiSurface(() => null),
      surfaceContext: createSurfaceContextFixture(), adapter: createPluginUiRnwSemanticSurfaceAdapter(),
    });
  });
  mounted.push(fixture);
  await expect(presentActionFailure(fixture.context.hostApi, { ok: false, errorCode: 'credential_unavailable',
    message: 'Sign in to the source.', requestId: 'older-request' })).resolves.toMatchObject({
      reason: 'Sign in to the source.', technicalDetails: expect.arrayContaining([
        expect.objectContaining({ value: 'credential_unavailable' }), expect.objectContaining({ value: 'older-request' }),
      ]),
    });
});


it('leaves code-only refusals to the host fallback instead of claiming an authored reason', () => {
  const error = new PluginError({ code: 'credential_unavailable' });
  Object.assign(error, { actionHandlerInvocation: 'notStarted' });
  const result = TriageTaskWriteResultV1Schema.parse(triageTaskWriteInvocationFailureV1(error));
  expect(result.kind).toBe('refused');
  expect('message' in result ? result.message : undefined).toBeUndefined();
});
