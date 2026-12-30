// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, onTestFinished, vi } from 'vitest';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import { SESSION_INPUT_HANDOFF_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/actions';
import { SessionInputHandoffInputV1Schema, type SessionInputHandoffResultV1 } from '@happier-dev/plugin-sdk/sessions';
import { createPluginUiTestkit, createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';

import { DESIGN_PLUGIN_ID } from '../actions/designActionIds.js';
import { DESIGN_MIX_ATTACHMENT } from '../actions/designMixActions.js';
import { createFillTemplate } from '../testkit/fillTemplate.js';
import { DesignFeedbackSheet, designCanvasNodeRef, tellDesignAgent } from './designFeedback.js';

it('writes feedback in the person’s words and carries the design, revision and layer beside the text', async () => {
  const work = createFillTemplate();
  const frame = work.frames.og!;
  const nodeId = Object.entries(frame.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.attributes['data-name'] === 'Logo')![0];
  const ref = { kind: 'artifact' as const, serverId: 'home', artifactId: 'work-1' };
  const target = designCanvasNodeRef(work, { ref, revision: { headerVersion: 1, bodyVersion: 3 } }, { frameId: 'og', nodeId });
  const executeAction = vi.fn(async (_id: string, _input: unknown) => ({ kind: 'cancelled' }));
  const feedback = { serverId: 'home', title: 'Untitled design', work, target, note: 'Too small' };
  const options = { signal: new AbortController().signal };
  await tellDesignAgent(executeAction, feedback, options);
  await tellDesignAgent(executeAction, { ...feedback, sessionId: 'session-1' }, options);
  const [draft, sent] = executeAction.mock.calls.map(([, input]) => SessionInputHandoffInputV1Schema.parse(input));
  for (const handoff of [draft!, sent!]) expect(handoff.input.text).toBe('Feedback on "Untitled design", Logo: Too small');
  expect(draft!.newSession?.seed.currentUiContext).toMatchObject({
    navigation: { title: 'Untitled design · version 3' }, entity: { label: 'Untitled design', reference: ref }, detail: { target },
  });
  // A Session that is already running reads the same facts from the design selection.
  expect(DESIGN_MIX_ATTACHMENT.value.parse(sent!.input.attachments?.[0]?.value.value)).toMatchObject({
    ref, expectedRevision: { bodyVersion: 3 }, frameId: 'og', nodeIds: [nodeId],
  });
});

it.each([{ label: 'without details', details: undefined }, { label: 'with empty details', details: {} }])(
  'shows the host’s reason for refused card feedback $label and preserves the draft',
  async ({ details }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    onTestFinished(() => vi.unstubAllGlobals());
    const reason = 'Sending messages is disabled in this Session.';
    const nextStep = 'Open a Session that allows sending messages.';
    const surface = createSurfaceContextFixture({ locale: 'en-US', platform: 'web', reducedMotion: true });
    let savedDraft: Record<string, JsonValue> | null = null;
    const ui = await createPluginUiTestkit({
      identity: { instanceId: 'design-feedback', mountNonce: 'card' },
      authorPlugin: { id: DESIGN_PLUGIN_ID, version: '0.0.0' },
      surface: () => null,
      surfaceContext: surface,
      adapter: createPluginUiRnwSemanticSurfaceAdapter(),
      handlers: {
        deviceState: request => {
          if (request.operation === 'update') savedDraft = { ...(savedDraft ?? request.initial), ...request.set };
          return { status: 'ready', value: savedDraft };
        },
        presentActionFailure: ({ failure }) => {
          expect(failure.errorCode).toBe('action_disabled');
          return { reason, nextStep, technicalDetails: [] };
        },
      },
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    onTestFinished(async () => {
      await act(async () => root.unmount());
      await ui.dispose();
      container.remove();
    });
    const work = createFillTemplate();
    await act(async () => {
      root.render(createElement(DesignFeedbackSheet, {
        presentation: { hostApi: ui.context.hostApi, surface: ui.context.surface, expressionHost: {} },
        subject: { work, frameId: 'og', title: 'Launch kit', ref: { kind: 'artifact', serverId: 'home', artifactId: 'work-1' },
          revision: { headerVersion: 1, bodyVersion: 3 } },
        sessionId: 'session-1',
        signal: ui.context.signal,
        executeAction: async (id, input) => {
          expect(id).toBe(SESSION_INPUT_HANDOFF_ACTION_ID_V1);
          expect(SessionInputHandoffInputV1Schema.parse(input).delivery).toBe('send');
          return {
            kind: 'failed', phase: 'send',
            failure: { ok: false, errorCode: 'action_disabled', error: 'action_disabled', ...(details === undefined ? {} : { details }) },
          } satisfies SessionInputHandoffResultV1;
        },
        onClose() {},
      }));
    });

    const note = 'Increase the spacing on the phone.';
    const field = container.querySelector<HTMLTextAreaElement>('textarea[aria-label="Feedback for the agent"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, note);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const send = container.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
    expect(send.disabled).toBe(false);
    await act(async () => { send.click(); });

    expect(field.value).toBe(note);
    expect(savedDraft).toMatchObject({ text: note });
    expect(send.disabled).toBe(false);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(reason);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(nextStep);
  },
);
