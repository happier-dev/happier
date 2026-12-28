// @vitest-environment jsdom
import { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { describe, expect, it, vi } from 'vitest';
import { createPricingWork } from '../testkit/pricingWork.js';
import { mountDesignEditor, type DesignArtifactEditorOpened } from './mountDesignEditor.js';
import { runSessionInputHandoffV1, SessionInputHandoffInputV1Schema } from '@happier-dev/plugin-sdk/sessions';
import { designFramePlacements } from './editor/designWorkProjection.js';
import type { ActionExecuteResult } from '@happier-dev/plugin-sdk/actions';
import { readDesignHandoff } from './designMessages.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { DesignLayerEditBatchV1Schema, editDesignWorkLayers } from '../artifacts/designWorkV1.js';

// Action transport and the browser's image decoder/encoder are genuine boundaries.
// Real Work parsing, page placement, SVG compilation and Draw interaction remain live.
describe('Draw → Send', () => {
  it.each(['handoff', 'saved edit', 'peer frame insert', 'rejected', 'canceled', 'executed', 'legacy'] as const)('keeps Draw until Clear through Studio reopen and %s', async decision => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    let lifetime = new AbortController();
    const work = createPricingWork();
    work.themeModes = work.themeModes.map(mode => ({ ...mode,
      tokens: { ...mode.tokens, '--sc-ink': mode.id === 'light' ? '#123456' : '#fedcba' },
    }));
    work.frames['pricing-page'] = { ...work.frames['pricing-page']!, modeId: 'light' };
    work.frames.checkout = { ...work.frames.checkout!, modeId: 'dark' };
    const opened: DesignArtifactEditorOpened = { artifactId: 'work-markup', revision: { headerVersion: 1, bodyVersion: 7 },
      title: 'Pricing review', work, canEdit: true };
    const peerInsert = decision === 'peer frame insert';
    const pendingEdit = decision === 'saved edit' || peerInsert;
    let head = opened;
    const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
    const previousDecode = image.decode;
    image.decode = async () => undefined;
    const drawn: HTMLImageElement[] = [];
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: () => {}, drawImage: (value: HTMLImageElement) => drawn.push(value),
    } as unknown as CanvasRenderingContext2D);
    const pngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
    const png = Uint8Array.from(atob(pngBase64), character => character.charCodeAt(0));
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (done, mime) {
      done(Object.assign(new Blob([png], { type: mime }), { arrayBuffer: async () => png.buffer }));
    });
    const requests: unknown[] = [];
    const commit = Promise.withResolvers<void>();
    const editStarted = vi.fn();
    const onStatus = vi.fn<(message: string) => void>();
    const existing = { serverId: 'home', sessionId: 'existing' };
    let redesignSessionId: string | undefined;
    let answer: unknown = { kind: 'failed', phase: 'compose', failure: { ok: false, errorCode: 'permission_denied', error: 'Choose a writable Session.' } };
    let detach: (() => void) | undefined;
    type ApprovalObservation = { settled: boolean; result: ActionExecuteResult };
    const pendingResults = new Map<string, {
      signal: AbortSignal;
      settle: (result: ApprovalObservation) => void;
      refuse: (error: Error) => void;
    }>();
    const waitForMarkupApproval = (approval: { artifactId: string }, signal: AbortSignal) =>
      new Promise<ApprovalObservation>((settle, refuse) => {
        pendingResults.set(approval.artifactId, { signal, settle, refuse });
      });
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(
      item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name,
    );
    const drawHandoff = () => button('Tell the agent') ?? button('Send to session');
    const stored = new Map<string, JsonValue>();
    const deviceState: NonNullable<PluginUiHostApi['deviceState']> = async request => {
      if (request.operation === 'read') return { status: 'ready', value: structuredClone(stored.get(request.key) ?? null) };
      if (request.operation === 'remove') stored.delete(request.key);
      if (request.operation === 'write') stored.set(request.key, structuredClone(request.value));
      if (request.operation === 'update') {
        const previous = stored.get(request.key) as Record<string, JsonValue> | undefined;
        const next = { ...(previous ?? request.initial), ...request.set };
        if (request.append) {
          const { field, items } = request.append;
          const values = next[field];
          next[field] = [...(Array.isArray(values) ? values : []), ...items];
        }
        stored.set(request.key, structuredClone(next));
      }
      return { status: 'ready', value: null };
    };
    const mount = async () => {
      await act(async () => { detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', chrome: 'studio',
        opened, reopen: async () => head, onStatus, waitForMarkupApproval,
        hostApi: { deviceState, openSideChat: async () => { throw new Error('Unexpected Side Chat'); },
          publishCurrentUiContext() {},
          watchCurrentUiAction: async () => ({ dispose() {} }) },
        async executeAction(id, value) {
          if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
          if (id === DESIGN_ACTION_IDS.edit && pendingEdit) {
            editStarted(value);
            await commit.promise;
            const revision = { headerVersion: 1, bodyVersion: 8 };
            if (peerInsert) {
              const next = editDesignWorkLayers(work, 'pricing-page',
                DesignLayerEditBatchV1Schema.parse((value as { operations: unknown }).operations), 8).work;
              next.nodes.pricing = { ...next.nodes.pricing!, children: ['peer-page', ...next.nodes.pricing!.children] };
              next.nodes['peer-page'] = { kind: 'frame', title: 'Peer page', children: [] };
              next.frames['peer-page'] = { ...next.frames.connect!, frameId: 'peer-page' };
              head = { ...opened, work: next, revision };
            }
            return { artifactId: 'work-markup', revision, frameRevision: 8, rebased: peerInsert };
          }
          if (id === DESIGN_ACTION_IDS.settings) return { preferences: { redesignSessionId } };
          if (id === 'session.input.handoff') {
            requests.push(value);
            if (answer !== undefined) return answer;
            return runSessionInputHandoffV1(SessionInputHandoffInputV1Schema.parse(value), {
              send: async () => { throw new Error('Draw stages media in a composer.'); },
              prepareMedia: async () => ({ receipt: {} }),
              author: async () => ({ ok: true, result: { kind: 'opened', draftId: 'markup-draft', destination: 'newSession' } }),
              compose: async () => ({ ok: true, result: 'composed' }),
            }, { resolvedSession: redesignSessionId ? existing : undefined });
          }
          throw new Error(id);
        },
      }); });
    };
    const remount = async () => {
      await act(async () => { lifetime.abort(); detach?.(); });
      lifetime = new AbortController();
      await mount();
    };
    try {
      await mount();
      if (pendingEdit) {
        const heading = host.querySelector('[data-dce-placement]')?.shadowRoot?.querySelector('h1')!;
        await act(async () => {
          heading.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
          expect(heading.getAttribute('contenteditable')).toBe('plaintext-only');
          heading.textContent = 'Saved pricing headline';
          heading.dispatchEvent(new FocusEvent('blur'));
        });
        expect(editStarted).toHaveBeenCalledOnce();
      }
      await act(async () => button('Draw')!.click());
      const svg = host.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
      Object.defineProperty(svg, 'setPointerCapture', { configurable: true, value: () => {} });
      const placement = designFramePlacements(opened.work, 'pricing');
      const first = placement[0]!;
      const second = placement.find(value => value.frameId !== first.frameId)!;
      // Read the real paint transform so pointer input marks two distinct frame placements, at any camera fit.
      const transform = svg.querySelector('g')!.getAttribute('transform')!;
      const camera = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/u.exec(transform)!;
      const [tx, ty, zoom] = camera.slice(1).map(Number) as [number, number, number];
      if (decision === 'handoff' || pendingEdit) {
        await act(async () => {
          for (const [type, wx, wy] of [['pointerdown', first.x + 10, first.y + 20],
            ['pointermove', second.x + 80, second.y + 60], ['pointerup', second.x + 80, second.y + 60]] as const) {
            const x = tx + wx * zoom;
            const y = ty + wy * zoom;
            const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 });
            Object.defineProperty(event, 'pointerId', { value: 1 });
            svg.dispatchEvent(event);
          }
        });
        const note = host.querySelector<HTMLInputElement>('.dce-markbar input')!;
        await act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(note, 'Give this more room');
          note.dispatchEvent(new Event('input', { bubbles: true }));
        });
        // The same coordinates on another page/variant must never inherit these marks or their note.
        const page = (name: string) => Array.from(host.querySelectorAll<HTMLButtonElement>('.dce-pg')).find(b => b.querySelector('.t')?.textContent === name)!;
        await act(async () => page('Onboarding').click());
        expect(host.querySelector('.dce-markbar')).toBeNull();
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
        await act(async () => page('Pricing').click());
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
        await act(async () => drawHandoff()!.click());
        if (pendingEdit) {
          expect.soft(drawn).toHaveLength(0);
          expect.soft(requests).toHaveLength(0);
          await act(async () => commit.resolve());
          await vi.waitFor(() => expect(requests).toHaveLength(1));
          expect(requests[0]).toMatchObject({
            defaults: { destination: { seed: { currentUiContext: { detail: { revision: 8,
              frames: expect.arrayContaining([expect.objectContaining({ frameId: first.frameId, frameRevision: 8 }),
                expect.objectContaining({ frameId: second.frameId })]),
            } } } } },
            input: { mediaSource: { name: expect.stringMatching(/^Pricing review .* revision 8\.png$/u) } },
          });
          expect(requests[0]).not.toMatchObject({
            defaults: { destination: { seed: { currentUiContext: { detail: {
              frames: expect.arrayContaining([expect.objectContaining({ frameId: 'peer-page' })]),
            } } } } },
          });
          expect(decodeURIComponent(drawn[0]!.src)).toContain('Saved pricing headline');
          return;
        }
        await vi.waitFor(() => expect(requests).toHaveLength(1));
        expect(SessionInputHandoffInputV1Schema.safeParse(requests[0]).success).toBe(true);
        expect(requests[0]).toMatchObject({ defaults: { destination: { kind: 'new', seed: { currentUiContext: { entity: { reference: { artifactId: 'work-markup' } },
          detail: { revision: 7, frames: expect.arrayContaining([expect.objectContaining({ frameId: first.frameId }), expect.objectContaining({ frameId: second.frameId })]) } } } }, delivery: 'compose' },
          input: { mediaSource: { kind: 'suppliedImage', pngBase64, name: expect.stringContaining('Pricing review') } } });
        expect(requests[0]).not.toMatchObject({ input: { text: expect.stringContaining('work-markup') } });
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
        expect(host.querySelector('.dce-markbar')?.textContent).toContain('1 mark');
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('Choose a writable Session.');
        expect(drawn).toHaveLength(1);
        const compiled = decodeURIComponent(drawn[0]!.src);
        expect(compiled.match(/foreignObject/g)?.length).toBeGreaterThanOrEqual(4);
        expect(compiled).toContain('stroke-linecap="round"');
        expect(compiled).not.toContain('Connect a machine');
        const captured = new DOMParser().parseFromString(compiled.slice(compiled.indexOf(',') + 1), 'image/svg+xml').documentElement;
        const crop = captured.getAttribute('viewBox')!.split(' ').map(Number);
        expect(crop[0]).toBeLessThan(first.x + 10);
        expect(crop[0]! + crop[2]!).toBeGreaterThan(second.x + 80);
        expect(crop[2]).toBeLessThan(second.x + second.viewport.width);
        const frameInk = (frame: typeof first) => host.querySelector(`[data-dce-placement="${frame.key}"]`)?.shadowRoot
          ?.querySelector<HTMLElement>('[data-sc-frame]')?.style.getPropertyValue('--sc-ink');
        const captureInk = (image: HTMLImageElement) => {
          const svg = new DOMParser().parseFromString(decodeURIComponent(image.src.slice(image.src.indexOf(',') + 1)), 'image/svg+xml');
          return [first, second].map(frame => svg.querySelector(`svg[x="${frame.x}"][y="${frame.y}"] [data-sc-frame]`)
            ?.getAttribute('style')?.match(/--sc-ink:\s*(#[0-9a-f]{6})/u)?.[1]);
        };
        expect([frameInk(first), frameInk(second)]).toEqual(['#123456', '#fedcba']);
        expect(captureInk(drawn[0]!)).toEqual(['#123456', '#fedcba']);

        await act(async () => button('Light')!.click());
        expect([frameInk(first), frameInk(second)]).toEqual(['#123456', '#123456']);
        await act(async () => button('Retry')!.click());
        expect(captureInk(drawn.at(-1)!)).toEqual(['#123456', '#123456']);

        for (const refused of [
          { kind: 'unavailable', reason: 'configuredDestinationUnavailable' },
          { kind: 'selectionRequired', fields: ['delivery'] },
          { kind: 'cancelled' },
          { kind: 'sendResult', session: existing, result: { status: 'rejected', code: 'session_input_target_unavailable' } },
          { kind: 'sendResult', session: existing, result: { status: 'outcomeUnknown', localId: 'uncertain-markup', code: 'session_input_target_unavailable' } },
          { kind: 'failed', phase: 'compose', failure: { ok: false, errorCode: 'attachment_too_large', error: 'attachment_too_large' } },
        ]) {
          answer = refused;
          await act(async () => button('Retry')!.click());
          expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');
          expect(host.querySelector('.dce-markbar')?.textContent).toContain('1 mark');
          if (refused.kind === 'failed') {
            expect(host.querySelector('[role="alert"]')?.textContent).toContain('attachment size limit');
            expect(readDesignHandoff(refused)).toMatchObject({ delivered: false, failure: { errorCode: 'attachment_too_large' } });
          }
        }
        await remount();
        expect(host.querySelector<HTMLInputElement>('.dce-markbar input')?.value).toBe('Give this more room');
        expect(host.querySelector('.dce-markbar')?.textContent).toContain('1 mark');
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
        expect(host.querySelector('[role="alert"]')?.textContent).toContain('attachment size limit');
        expect(button('Retry')).toBeDefined();
        answer = undefined;
        await act(async () => button('Retry')!.click());
        expect(onStatus).toHaveBeenLastCalledWith('Opened for you to finish and send.');
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');

        redesignSessionId = existing.sessionId;
        await act(async () => drawHandoff()!.click());
        expect(requests.at(-1)).toMatchObject({
          defaults: { destination: { kind: 'existing', session: redesignSessionId }, delivery: 'compose' },
          input: { text: expect.stringContaining('Give this more room') },
        });
        expect(onStatus).toHaveBeenLastCalledWith('Ready in the composer; send it when you are.');
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Give this more room');

        await act(async () => button('Clear')!.click());
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
        expect(host.querySelector('.dce-markbar')).toBeNull();
        await remount();
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
        expect(host.querySelector('.dce-markbar')).toBeNull();
        return;
      }
      const approval = { kind: 'approval_request_created', artifactId: `markup-${decision}`, actionId: 'session.input.handoff' };
      const pending = decision === 'rejected' ? approval : { kind: 'approvalPending', phase: 'compose', result: approval };
      await act(async () => {
        for (const type of ['pointerdown', 'pointermove', 'pointerup']) {
          const event = new MouseEvent(type, { bubbles: true, clientX: tx + (first.x + 30) * zoom,
            clientY: ty + (first.y + 40) * zoom, button: 0 });
          Object.defineProperty(event, 'pointerId', { value: 9 }); svg.dispatchEvent(event);
        }
      });
      await act(async () => {
        const field = host.querySelector<HTMLInputElement>('.dce-markbar input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Keep this decision note');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      answer = pending;
      await act(async () => drawHandoff()!.click());
      const count = requests.length;
      expect(host.querySelector('.dce-markbar [role="status"]')?.textContent ?? '').toContain('Waiting for approval');
      const waiting = button('Waiting for approval')!;
      expect(waiting.disabled).toBe(true);
      await act(async () => waiting.click());
      expect(requests).toHaveLength(count);
      if (decision === 'legacy') {
        // Old devices wrote only a boolean; the exact approval cannot be recovered from it.
        for (const [key, draft] of stored) {
          if (draft && typeof draft === 'object' && !Array.isArray(draft) && draft.approvalPending) {
            stored.set(key, { ...draft, approvalPending: true });
          }
        }
        await remount();
        expect(button('Waiting for approval')).toBeUndefined();
        expect(host.querySelector('.dce-markbar [role="alert"]')?.textContent).toContain('Inbox');
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Keep this decision note');
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
        expect(requests).toHaveLength(count);
        return;
      }
      const firstMount = pendingResults.get(approval.artifactId);
      await remount();
      expect(button('Waiting for approval')?.disabled).toBe(true);
      if (decision !== 'executed') {
        const observation = pendingResults.get(approval.artifactId);
        expect(observation).toBeDefined();
        await act(async () => {
          if (decision === 'rejected') observation!.refuse(new Error('Read interrupted'));
          else observation!.settle({ settled: false, result: { ok: false, errorCode: 'approval_binding_mismatch', error: 'Binding mismatch' } });
        });
        expect(host.querySelector('.dce-markbar [role="alert"]')?.textContent ?? '').toContain('Inbox');
        expect(button('Waiting for approval')?.disabled).toBe(true);
        expect(button('Retry')).toBeUndefined();
        expect(requests).toHaveLength(count);
        expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Keep this decision note');
        expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
        await remount();
      }
      const reopened = pendingResults.get(approval.artifactId);
      await act(async () => reopened?.settle({ settled: true, result: decision === 'executed'
        ? { ok: true, result: { kind: 'composed', destination: { kind: 'existing', session: existing } } }
        : { ok: false, errorCode: `approval_${decision}`, error: `approval_${decision}` } }));
      expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Keep this decision note');
      expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
      if (decision === 'executed') {
        expect(button('Tell the agent')?.disabled).toBe(false);
        expect(button('Retry')).toBeUndefined();
      } else {
        expect(button('Retry')?.disabled).toBe(false);
        answer = undefined;
        await act(async () => button('Retry')!.click());
        expect(requests.at(-1)).toMatchObject({ input: {
          text: expect.stringContaining('Keep this decision note'), mediaSource: { pngBase64 },
        } });
      }
      expect(firstMount?.signal.aborted).toBe(true);
      expect(reopened).toBeDefined();
      await act(async () => button('Clear')!.click());
      expect(host.querySelector('.dce-markbar')).toBeNull();
    } finally {
      await act(async () => detach?.());
      lifetime.abort(); host.remove();
      if (previousDecode) image.decode = previousDecode; else delete image.decode;
      context.mockRestore(); encode.mockRestore(); vi.unstubAllGlobals();
    }
  }, 60_000);

  it('takes a drawing on a fixed revision in Details to the composer of the Session it is open in', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const host = document.createElement('div');
    document.body.append(host);
    const lifetime = new AbortController();
    const image = HTMLImageElement.prototype as { decode?: () => Promise<void> };
    const previousDecode = image.decode;
    image.decode = async () => undefined;
    const context = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: () => {}, drawImage: () => {},
    } as unknown as CanvasRenderingContext2D);
    const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (done, mime) {
      done(Object.assign(new Blob([new Uint8Array([1])], { type: mime }), { arrayBuffer: async () => new Uint8Array([1]).buffer }));
    });
    const requests: unknown[] = [];
    const button = (name: string) => Array.from(host.querySelectorAll('button')).find(
      item => (item.getAttribute('aria-label') ?? item.textContent?.trim()) === name,
    );
    let detach: (() => void) | undefined;
    try {
      const drafts = new Map<string, JsonValue>();
      const open = async (bodyVersion: number) => {
        await act(async () => detach?.());
        await act(async () => {
          detach = mountDesignEditor({ element: host, signal: lifetime.signal, serverId: 'home', sessionId: 'open-session',
            chrome: 'details', readOnly: true, onStatus: () => {},
            opened: { artifactId: 'work-markup', revision: { headerVersion: 1, bodyVersion }, title: 'Pricing review', work: createPricingWork(), canEdit: true },
            hostApi: { openSideChat: async () => { throw new Error('Unexpected Side Chat'); },
              async deviceState(request) {
                const previous = drafts.get(request.key) as Record<string, JsonValue> | undefined;
                if (request.operation === 'read') return { status: 'ready', value: structuredClone(previous ?? null) };
                if (request.operation === 'remove') drafts.delete(request.key);
                if (request.operation === 'update') {
                  const next = { ...(previous ?? request.initial), ...request.set };
                  if (request.append) {
                    const { field, items } = request.append;
                    const current = next[field];
                    next[field] = [...(Array.isArray(current) ? current : []), ...items];
                  }
                  drafts.set(request.key, structuredClone(next));
                }
                return { status: 'ready', value: null };
              },
              publishCurrentUiContext() {}, watchCurrentUiAction: async () => ({ dispose() {} }) },
            async executeAction(id, value) {
              if (id === 'discussion.list') return { v: 1, serverId: 'home', nextCursor: null, incomplete: false, discussions: [] };
              if (id === DESIGN_ACTION_IDS.settings) return { preferences: { redesignSessionId: 'another-session' } };
              if (id !== 'session.input.handoff') throw new Error(id);
              requests.push(value);
              return { kind: 'composed', destination: { kind: 'existing', session: { serverId: 'home', sessionId: 'open-session' } } };
            },
          });
        });
      };
      await open(7);
      await act(async () => button('Draw')!.click());
      const svg = host.querySelector<SVGSVGElement>('svg[aria-label="Markup"]')!;
      Object.defineProperty(svg, 'setPointerCapture', { configurable: true, value: () => {} });
      const transform = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([-\d.]+)\)/u.exec(svg.querySelector('g')!.getAttribute('transform')!)!;
      const [tx, ty, zoom] = transform.slice(1).map(Number) as [number, number, number];
      const placement = designFramePlacements(createPricingWork(), 'pricing')[0]!;
      await act(async () => {
        for (const [type, dx] of [['pointerdown', 10], ['pointermove', 80], ['pointerup', 80]] as const) {
          const event = new MouseEvent(type, { bubbles: true, clientX: tx + (placement.x + dx) * zoom, clientY: ty + (placement.y + dx) * zoom, button: 0 });
          Object.defineProperty(event, 'pointerId', { value: 1 });
          svg.dispatchEvent(event);
        }
      });
      await act(async () => {
        const field = host.querySelector<HTMLInputElement>('.dce-markbar input')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Which option reads better?');
        field.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await open(8);
      expect(host.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
      expect(host.querySelector('.dce-markbar')).toBeNull();
      await open(7);
      expect(host.querySelector('svg[aria-label="Markup"] path.mark')).not.toBeNull();
      expect(host.querySelector('.dce-markbar input')).toHaveProperty('value', 'Which option reads better?');
      expect(button('Tell the agent')?.disabled).toBe(false);
      await act(async () => button('Tell the agent')!.click());
      await vi.waitFor(() => expect(requests).toHaveLength(1));
      expect(requests[0]).toMatchObject({ defaults: { destination: { kind: 'existing', session: 'open-session' }, delivery: 'compose' },
        input: { text: expect.stringContaining('Which option reads better?') },
      });
      await act(async () => button('Clear')!.click());
      await open(7);
      expect(host.querySelector('svg[aria-label="Markup"] path.mark')).toBeNull();
      expect(host.querySelector('.dce-markbar')).toBeNull();
    } finally {
      await act(async () => detach?.());
      lifetime.abort(); host.remove();
      if (previousDecode) image.decode = previousDecode; else delete image.decode;
      context.mockRestore(); encode.mockRestore(); vi.unstubAllGlobals();
    }
  }, 60_000);
});
