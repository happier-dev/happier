import { describe, expect, it, vi } from 'vitest';
import { ComputerActionResultV1Schema, ComputerControlStatusResponseV1Schema, type MachineLiveStreamFrameV1 } from '@happier-dev/protocol';
import { backgroundTextRefusalResult, native, target, captureResult } from './driver/nativeComputerBoundary.testkit';
import { createComputerCaptureSource } from './source';

// Source, driver, native codec and input recovery stay real beneath the shared stdio boundary.
function observation() {
  const result = captureResult();
  return { ...result, structuredContent: { ...result.structuredContent,
    window_bounds: { x: 0, y: 0, width: 200, height: 100 },
    elements: [{ element_index: 0, role: 'button', label: 'Sign in', frame: { x: 20, y: 10, w: 40, h: 20 } }],
  } };
}
function observationNamed(label: string) {
  const result = observation();
  return { ...result, structuredContent: { ...result.structuredContent,
    elements: result.structuredContent.elements.map(element => ({ ...element, label })) } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(settle => { resolve = settle; });
  return { promise, resolve };
}

describe.skipIf(process.platform !== 'linux')('computer source status projection', () => {
  it('refuses a late picture after Hand Back while the fresh picture and live viewer keep working', async () => {
    const oldEntered = deferred<void>();
    const oldReply = deferred<ReturnType<typeof observation>>();
    const liveEntered = deferred<void>();
    const liveReply = deferred<ReturnType<typeof observation>>();
    const picture = (captureId: string, width: number) => {
      const result = observation();
      const png = Buffer.from(result.content[0]!.data, 'base64');
      png.writeUInt32BE(width, 16);
      return { content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
        structuredContent: { ...result.structuredContent, capture_id: captureId, screenshot_width: width } };
    };
    const first = picture('viewer-first', 180);
    const old = picture('before-hand-back', 100);
    const fresh = picture('after-hand-back', 200);
    const live = picture('viewer-next', 220);
    let agentReads = 0;
    let viewerReads = 0;
    native.call.mockImplementation(async ({ name, arguments: args }, transport) => {
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      if (name !== 'get_window_state') return { structuredContent: { effect: 'unverifiable' } };
      if (transport === native.instances[1]) {
        if (viewerReads++ === 0) return first;
        liveEntered.resolve(undefined);
        return liveReply.promise;
      }
      if (args.display_only !== true && agentReads++ === 0) {
        oldEntered.resolve(undefined);
        return oldReply.promise;
      }
      return fresh;
    });
    const source = createComputerCaptureSource({ sessionId: 'late-picture', target, executablePath: '/managed/cua-driver' });
    const frames: string[] = [];
    const streamId = 'late-picture';
    const viewer = await source.adapter.start({ streamId, streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId, streamFamily: 'screen', sourceId: source.sourceId,
        codecId: 'image.frame.v1', routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame(frame) {
        if (frame.payloadKind === 'image_keyframe') frames.push(frame.payloadBase64);
        return { ok: true };
      }, applyControl: () => ({ ok: true }), emitReceipt() {} });
    if (!viewer.ok) throw new Error(viewer.reasonCode);
    const nextFrame = (eventId: string) => viewer.session.applySidebandControl?.({
      v: 1, streamId, sourceId: source.sourceId, eventId, kind: 'request_keyframe',
    });
    try {
      const late = source.observe().catch((error: unknown) => error);
      await oldEntered.promise;
      await source.interrupt();
      expect(source.handBack()).toBe(true);
      nextFrame('fresh-demand');
      await liveEntered.promise;
      const accepted = await source.observe();
      expect(accepted).toMatchObject({ captureId: 'after-hand-back', geometry: { captureWidth: 200 } });
      expect(frames).toEqual([first.content[0]!.data, fresh.content[0]!.data]);
      nextFrame('live-demand');
      oldReply.resolve(old);
      expect.soft(await late).toMatchObject({ code: 'stale_capture' });
      expect.soft(frames).toEqual([first.content[0]!.data, fresh.content[0]!.data]);
      expect(await source.input(accepted.captureId, { kind: 'press', key: 'Return' }, 'agent'))
        .toMatchObject({ status: 'dispatched' });
      expect(native.tools.filter(tool => tool.name === 'press_key')).toMatchObject([{ arguments: { key: 'Return' } }]);
      liveReply.resolve(live);
      await vi.waitFor(() => expect(frames).toEqual([first.content[0]!.data, fresh.content[0]!.data, live.content[0]!.data]));
    } finally { oldReply.resolve(old); liveReply.resolve(live); await viewer.session.stop(); await source.close(); }
  });

  it.each([
    [1440, 900, { kind: 'click', x: 220, y: 540 }, 'click', { x: 317, y: 485 }],
    [2560, 1440, { kind: 'move', x: 1000, y: 0 }, 'move_cursor', { x: 2559, y: 0 }],
    [200, 100, { kind: 'drag', fromX: 0, fromY: 1000, toX: 500, toY: 0 }, 'drag', { from_x: 0, from_y: 99, to_x: 100, to_y: 0 }],
    [200, 100, { kind: 'wheel', x: 1000, y: 500, deltaX: 0, deltaY: -3 }, 'scroll', { x: 199, y: 50, direction: 'down', amount: 3 }],
  ] as const)('converts Hosted coordinates from the %sx%s capture before native %j', async (width, height, operation, tool, args) => {
    const snapshot = observation();
    const png = Buffer.from(snapshot.content[0]!.data, 'base64');
    png.writeUInt32BE(width, 16);
    png.writeUInt32BE(height, 20);
    const selected = operation.kind === 'move' ? { kind: 'display', displayId: target.displayId } as const : target;
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      if (name === 'get_screen_size') return { structuredContent: { width, height, scale_factor: 1 } };
      if (name === 'get_window_state' || name === 'get_desktop_state') return {
        content: [{ type: 'image', mimeType: 'image/png', data: png.toString('base64') }],
        structuredContent: { ...snapshot.structuredContent, screenshot_width: width, screenshot_height: height,
          ...(name === 'get_desktop_state' ? { display: 'primary', screen_width: width, screen_height: height, scale_factor: 1 } : {}) },
      };
      return { structuredContent: { effect: 'unverifiable' } };
    });
    const source = createComputerCaptureSource({ sessionId: 'hosted-coordinates', target: selected, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      expect(await source.input(capture.captureId, operation, 'agent', undefined, 'normalized_1000'))
        .toMatchObject({ status: 'dispatched' });
      expect(native.tools).toContainEqual({ name: tool, arguments: expect.objectContaining(args) });
    } finally { await source.close(); }
  });

  it.each(['window', 'display', 'legacy', 'at frame limit'] as const)('publishes the %s frame with only its authoritative native geometry', async kind => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const frameLimit = kind === 'at frame limit' ? Buffer.from(png, 'base64').length : undefined;
    const selected = kind === 'display' ? { kind: 'display', displayId: target.displayId } as const : target;
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      return { content: [{ type: 'image', mimeType: 'image/png', data: png }], structuredContent: {
        screenshot_width: 1, screenshot_height: 1, capture_id: 'picture',
        ...(kind === 'display' ? { display: 'primary', screen_width: 800, screen_height: 600, scale_factor: 1.5 }
          : { pid: target.pid, window_id: target.windowId, window_bounds: { x: -40, y: 120, width: 400, height: 300 },
            ...(kind === 'legacy' ? {} : { screenshot_scale: 2 }) }),
      } };
    });
    const source = createComputerCaptureSource({ sessionId: 'native-geometry', target: selected, executablePath: '/managed/cua-driver' });
    const frames: MachineLiveStreamFrameV1[] = [];
    const stream = await source.adapter.start({ streamId: 'native-geometry', streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'native-geometry', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      getFramePayloadByteLimit: frame => frame.payloadKind === 'image_keyframe' ? frameLimit : undefined,
      offerFrame(frame) { frames.push(frame); return { ok: true }; }, applyControl: () => ({ ok: true }), emitReceipt() {} });
    try {
      expect(stream.ok).toBe(true);
      const images = frames.filter(frame => frame.payloadKind === 'image_keyframe');
      expect(images).toHaveLength(1);
      expect(native.tools.filter(tool => tool.name === 'get_window_state' || tool.name === 'get_desktop_state')).toHaveLength(1);
      if (kind === 'legacy' || kind === 'at frame limit') {
        expect(images[0]?.payloadBase64).toBe(png);
      } else {
        const bytes = Buffer.from(images[0]!.payloadBase64, 'base64');
        expect(bytes.toString('ascii', 37, 41)).toBe('hgEO');
        const computer = await import('@happier-dev/protocol/computer/v1');
        expect(computer.readComputerPngNativeGeometry(bytes)).toEqual(kind === 'window'
          ? { kind, bounds: { x: -40, y: 120, width: 400, height: 300 }, scaleFactor: 2 }
          : { kind, bounds: { x: 0, y: 0, width: 800, height: 600 }, scaleFactor: 1.5 });
      }
    } finally { if (stream.ok) await stream.session.stop(); await source.close(); }
  });

  it('base64-encodes a published frame once across multiple viewers and skips identical static frames for fps-capped viewers until changed or resumed', async () => {
    const pngA = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64');
    const pngB = Buffer.from(pngA);
    pngB[pngB.length - 1] = (pngB[pngB.length - 1]! ^ 0xff) & 0xff;
    let currentPng = pngA;
    let now = 1_000;
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      return {
        content: [{ type: 'image', mimeType: 'image/png', data: currentPng.toString('base64') }],
        structuredContent: {
          screenshot_width: 1, screenshot_height: 1, capture_id: `cap-${now}`,
          pid: target.pid, window_id: target.windowId, window_bounds: { x: 0, y: 0, width: 100, height: 100 },
        },
      };
    });
    const source = createComputerCaptureSource({ sessionId: 'shared-encode-static', target, executablePath: '/managed/cua-driver' });
    const framesByViewer: MachineLiveStreamFrameV1[][] = [[], [], []];
    const startViewer = (index: number, maxFramesPerSecond?: number) => source.adapter.start({
      streamId: `viewer-${index}`, streamFamily: 'screen', sourceMachineId: 'machine', targetMachineId: 'machine',
      caps: maxFramesPerSecond ? { maxFramesPerSecond } : {},
      startRequest: { v: 1, streamId: `viewer-${index}`, streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: now, expiresAtMs: 60_000, nowMs: () => now,
      offerFrame(frame) { if (frame.payloadKind === 'image_keyframe') framesByViewer[index]!.push(frame); return { ok: true }; },
      applyControl: () => ({ ok: true }), emitReceipt: () => {},
    });
    const v0 = await startViewer(0, 10);
    const v1 = await startViewer(1, 10);
    const v2 = await startViewer(2, 10);
    if (!v0.ok || !v1.ok || !v2.ok) throw new Error('Expected all three viewers to start');
    try {
      // Advance clock past 1/10s fps window; keep PNG identical -> static frame suppressed (0 new frames, 0 base64 encodes).
      now += 200;
      const beforeStatic = framesByViewer.map((list) => list.length);
      const toStringSpy = vi.spyOn(Buffer.prototype, 'toString');
      try {
        await source.observe();
        expect(framesByViewer.map((list) => list.length)).toEqual(beforeStatic);

        // Change 1 byte -> all 3 viewers receive the updated frame; base64 encodes once per frame + once per status transition
        // (1 mock PNG + 1 shared PNG + 2 shared status = 4, instead of 1 + 3 + 6 = 10).
        now += 200;
        currentPng = pngB;
        toStringSpy.mockClear();
        await source.observe();
        expect(toStringSpy.mock.calls.filter(([enc]) => enc === 'base64')).toHaveLength(4);
        expect(framesByViewer.map((list) => list.length)).toEqual(beforeStatic.map((n) => n + 1));
        expect(framesByViewer[0]!.at(-1)?.payloadBase64).toBe(framesByViewer[1]!.at(-1)?.payloadBase64);
        expect(framesByViewer[1]!.at(-1)?.payloadBase64).toBe(framesByViewer[2]!.at(-1)?.payloadBase64);

        // Explicit keyframe request clears static dedupe for that viewer so it gets an immediate fresh frame even when unchanged.
        now += 200;
        const beforeKeyframe = framesByViewer[0]!.length;
        v0.session.applySidebandControl?.({ v: 1, streamId: 'viewer-0', sourceId: source.sourceId, eventId: 'kf-1', kind: 'request_keyframe' });
        await vi.waitFor(() => expect(framesByViewer[0]!.length).toBe(beforeKeyframe + 1));
      } finally {
        toStringSpy.mockRestore();
      }
    } finally {
      await v0.session.stop();
      await v1.session.stop();
      await v2.session.stop();
      await source.close();
    }
  });

  it('grounds viewer clicks without collecting a discarded accessibility tree', async () => {
    native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? observation()
      : { structuredContent: { effect: 'unverifiable' } });
    const source = createComputerCaptureSource({ sessionId: 'viewer-vision', target, executablePath: '/managed/cua-driver' });
    const stream = await source.adapter.start({ streamId: 'vision', streamFamily: 'screen', sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'vision', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0, offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }), emitReceipt: () => {} });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      stream.session.applySidebandControl?.({ v: 1, streamId: 'vision', sourceId: source.sourceId, eventId: 'click', kind: 'tap', x: 0.5, y: 0.5 });
      await vi.waitFor(() => expect(native.tools.some(tool => tool.name === 'click')).toBe(true));
      expect(native.tools.filter(tool => tool.name === 'get_window_state' && tool.arguments.include_accessibility_tree === true)).toHaveLength(0);
      const agentCapture = await source.observe();
      expect(agentCapture.accessibility.nodes).toHaveLength(1);
      expect(native.tools.filter(tool => tool.name === 'get_window_state' && tool.arguments.include_accessibility_tree === true)).toHaveLength(1);
    } finally { await stream.session.stop(); await source.close(); }
  });

  it('discards a native observation when its request is canceled before the reply', async () => {
    const entered = deferred<void>();
    const reply = deferred<ReturnType<typeof observation>>();
    native.call.mockImplementation(async ({ name }) => {
      if (name !== 'get_window_state') return { structuredContent: { x11: true, xsend_event: true } };
      entered.resolve();
      return reply.promise;
    });
    const source = createComputerCaptureSource({ sessionId: 'live-observation', target, executablePath: '/managed/cua-driver' });
    const controller = new AbortController();
    const reason = new Error('share stopped');
    try {
      const observed = source.observe('agent', controller.signal);
      await entered.promise;
      controller.abort(reason);
      reply.resolve(observation());
      await expect(observed).rejects.toBe(reason);
      const reads = native.tools.filter(tool => tool.name === 'get_window_state').length;
      await expect(source.observe('agent', controller.signal)).rejects.toBe(reason);
      expect(native.tools.filter(tool => tool.name === 'get_window_state')).toHaveLength(reads);
      expect(await source.observe('human')).toMatchObject({ geometry: { captureWidth: 200, captureHeight: 100 } });
    } finally { await source.close(); }
  });

  it('shares one in-flight native frame between viewers and captures fresh after they stop', async () => {
    const entered = deferred<void>();
    const reply = deferred<ReturnType<typeof observation>>();
    native.call.mockImplementation(async ({ name }) => {
      if (name !== 'get_window_state') return { structuredContent: { x11: true, xsend_event: true } };
      entered.resolve();
      return reply.promise;
    });
    const source = createComputerCaptureSource({ sessionId: 'shared-capture', target, executablePath: '/managed/cua-driver' });
    const frames: MachineLiveStreamFrameV1[] = [];
    const start = (streamId: string) => source.adapter.start({ streamId, streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId, streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame(frame) { frames.push(frame); return { ok: true }; }, applyControl: () => ({ ok: true }), emitReceipt() {} });
    const reads = () => native.tools.filter(tool => tool.name === 'get_window_state').length;
    try {
      const first = start('viewer');
      await entered.promise;
      const second = start('observer');
      reply.resolve(observation());
      const viewers = await Promise.all([first, second]);
      try {
        expect(viewers.map(viewer => viewer.ok)).toEqual([true, true]);
        const keyframes = frames.filter(frame => frame.payloadKind === 'image_keyframe');
        expect(keyframes.map(frame => frame.streamId)).toEqual(['viewer', 'observer']);
        expect(keyframes[0]?.payloadBase64).toBe(keyframes[1]?.payloadBase64);
        expect(reads()).toBe(1);
      } finally {
        await Promise.all(viewers.map(viewer => viewer.ok && viewer.session.stop()));
      }

      const reopened = await start('reopened');
      if (!reopened.ok) throw new Error(reopened.reasonCode);
      try {
        expect(frames.filter(frame => frame.streamId === 'reopened' && frame.payloadKind === 'image_keyframe')).toHaveLength(1);
        expect(reads()).toBe(2);
      } finally { await reopened.session.stop(); }
    } finally { await source.close(); }
  });

  it.each(['first', 'subsequent'] as const)('preserves safe native capture refusals and hides unknown errors on the %s frame', async phase => {
    for (const failure of ['capture_permission_denied', 'capture_permission_unknown', 'target_mismatch', 'target_not_found', 'capture_unavailable', 'driver_unavailable', 'driver_result_invalid', 'unknown-code', 'exception']) {
      let failCapture = phase === 'first';
      native.call.mockImplementation(async ({ name }) => {
        if (name !== 'get_window_state') return { structuredContent: { x11: true, xsend_event: true } };
        if (!failCapture) return observation();
        if (failure === 'exception') throw new Error('private native exception');
        return { isError: true, structuredContent: { code: failure, detail: 'private native detail' } };
      });
      const source = createComputerCaptureSource({ sessionId: 'capture-refusal', target, executablePath: '/managed/cua-driver' });
      const receipt = deferred<string>();
      // The real stdio codec classifies a lost native reply as driver_unavailable.
      const expected = failure === 'unknown-code' ? 'capture_source_unavailable'
        : failure === 'exception' ? 'driver_unavailable' : failure;
      const stream = await source.adapter.start({ streamId: 'capture-refusal', streamFamily: 'screen', sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
        startRequest: { v: 1, streamId: 'capture-refusal', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
          routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
        startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0, offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
        emitReceipt(value) { if (value.reasonCode) receipt.resolve(value.reasonCode); } });
      try {
        if (phase === 'first') expect(stream).toMatchObject({ ok: false, reasonCode: expected });
        else {
          if (!stream.ok) throw new Error(stream.reasonCode);
          failCapture = true;
          stream.session.applySidebandControl?.({ v: 1, streamId: 'capture-refusal', sourceId: source.sourceId,
            eventId: 'next-frame', kind: 'request_keyframe' });
          expect(await receipt.promise).toBe(expected);
        }
      } finally {
        if (stream.ok) await stream.session.stop();
        await source.close();
      }
    }
  });
  it.each(['native', 'transport'] as const)('retains a native text refusal cause only when available for an interrupted agent action: %s', async failure => {
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'get_window_state') return observation();
      if (failure === 'transport') throw new Error('Lost native acknowledgement');
      return backgroundTextRefusalResult();
    });
    const source = createComputerCaptureSource({ sessionId: 'agent-text-refusal', target, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      const result = ComputerActionResultV1Schema.parse(await source.input(capture.captureId, { kind: 'type', text: 'a' }, 'agent'));
      expect(result).toMatchObject({ status: 'interrupted', completion: 'unknown' });
      if (failure === 'native') expect(result).toHaveProperty('code', 'background_unavailable');
      else expect(result).not.toHaveProperty('code');
      expect(source.status()).toMatchObject({ uncertain: true });
    } finally { await source.close(); }
  });
  it('retains a native text refusal cause in the human receipt without allowing later input', async () => {
    native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? observation() : backgroundTextRefusalResult());
    const source = createComputerCaptureSource({ sessionId: 'viewer-text-refusal', target, executablePath: '/managed/cua-driver' });
    const first = deferred<string>();
    const later = deferred<string>();
    const failures: string[] = [];
    const stream = await source.adapter.start({ streamId: 'text-refusal', streamFamily: 'screen', sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'text-refusal', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0, offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
      emitReceipt(receipt) {
        if (!receipt.reasonCode) return;
        failures.push(receipt.reasonCode);
        (failures.length === 1 ? first : later).resolve(receipt.reasonCode);
      } });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      await source.observe();
      expect(stream.session.applySidebandControl?.({ v: 1, streamId: 'text-refusal', sourceId: source.sourceId,
        eventId: 'text', kind: 'keyboard_text', text: 'a' })).toEqual({ ok: true });
      expect(await first.promise).toBe('background_unavailable');
      expect(source.status()).toMatchObject({ controller: 'human', uncertain: true });
      expect(stream.session.applySidebandControl?.({ v: 1, streamId: 'text-refusal', sourceId: source.sourceId,
        eventId: 'later-key', kind: 'keyboard_key', key: 'Return' })).toEqual({ ok: true });
      expect(await later.promise).toBe('human_input_interruption_uncertain');
      expect(native.tools.filter(tool => tool.name === 'press_key')).toEqual([]);
    } finally { await stream.session.stop(); await source.close(); }
  });
  it('preserves viewer key modifiers through the real source and pinned native driver', async () => {
    native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? observation()
      : name === 'check_permissions' ? { structuredContent: { x11: true, xsend_event: true } }
        : { structuredContent: { effect: 'unverifiable' } });
    const source = createComputerCaptureSource({ sessionId: 'viewer-modifiers', target, executablePath: '/managed/cua-driver' });
    const stream = await source.adapter.start({ streamId: 'modifiers', streamFamily: 'screen', sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'modifiers', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0, offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }), emitReceipt: () => {} });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      await source.interrupt();
      stream.session.applySidebandControl?.({ v: 1, streamId: 'modifiers', sourceId: source.sourceId, eventId: 'key', kind: 'keyboard_key', key: 'Tab', modifiers: ['control', 'shift'] });
      await vi.waitFor(() => expect(native.tools.find(tool => tool.name === 'press_key')?.arguments)
        .toMatchObject({ key: 'Tab', modifiers: ['control', 'shift'] }));
    } finally { await stream.session.stop(); await source.close(); }
  });
  it('binds an element snapshot to its immutable provider and refuses another snapshot before native input', async () => {
    native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? observation()
      : { structuredContent: { x11: true, xsend_event: true } });
    const source = createComputerCaptureSource({ sessionId: 'provider-snapshot', target, provider: 'cua', executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      expect(source.provider).toBe('cua');
      expect(capture).toMatchObject({ provider: 'cua' });
      const workBefore = native.tools.length;
      expect(await source.input('another-provider-capture', { kind: 'element', elementId: '0', action: 'click' }, 'agent'))
        .toMatchObject({ status: 'failed', code: 'computer_element_stale', provider: 'cua' });
      expect(native.tools.slice(workBefore)).toEqual([]);
    } finally { await source.close(); }
  });

  it('keeps retired status readable without starting a native process or claiming fresh grants', async () => {
    native.call.mockResolvedValue({ structuredContent: { x11: true, xsend_event: true } });
    const source = createComputerCaptureSource({ sessionId: 'retired-status', target, executablePath: '/managed/cua-driver' });
    await source.close();
    expect(await source.readStatus()).toEqual(source.status());
    expect(native.instances).toHaveLength(0);
  });

  it('delivers admitted viewer keys and text without screenshot or accessibility work and still requires a fresh agent observation after hand-back', async () => {
    native.call.mockImplementation(async ({ name }) => name === 'get_window_state' ? observation()
      : name === 'check_permissions' ? { structuredContent: { x11: true, xsend_event: true } }
        : { structuredContent: { effect: 'unverifiable' } });
    const source = createComputerCaptureSource({ sessionId: 'interactive-keyboard', target, executablePath: '/managed/cua-driver' });
    const failures: string[] = [];
    const stream = await source.adapter.start({ streamId: 'keyboard-viewer', streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'keyboard-viewer', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
      emitReceipt(receipt) { if (receipt.reasonCode) failures.push(receipt.reasonCode); },
    });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      const capture = await source.observe();
      const start = native.tools.length;
      for (const event of [{ kind: 'keyboard_text', text: 'hello' }, { kind: 'keyboard_key', key: 'Return' }] as const) {
        expect(stream.session.applySidebandControl?.({ v: 1, streamId: 'keyboard-viewer', sourceId: source.sourceId,
          eventId: event.kind, ...event })).toEqual({ ok: true });
      }
      await vi.waitFor(() => expect(native.tools.some(tool => tool.name === 'press_key')).toBe(true));
      expect(failures).toEqual([]);
      const keyboardWork = native.tools.slice(start);
      expect(keyboardWork.filter(tool => tool.name === 'get_window_state')).toEqual([]);
      expect(keyboardWork.find(tool => tool.name === 'type_text')?.arguments).toMatchObject({ pid: target.pid, window_id: target.windowId, text: 'hello', delivery_mode: 'background' });
      expect(source.status()).toMatchObject({ controller: 'human', uncertain: false });
      await vi.waitFor(() => expect(source.handBack()).toBe(true));
      expect(await source.input(capture.captureId, { kind: 'press', key: 'Return' }, 'agent'))
        .toMatchObject({ status: 'failed', code: 'observation_required' });
      const fresh = await source.observe();
      expect(await source.input(fresh.captureId, { kind: 'press', key: 'Return' }, 'agent')).toMatchObject({ status: 'dispatched' });
    } finally { await stream.session.stop(); await source.close(); }
  });

  it.each(['Hand Back', 'Stop', 'Hand Back with queued input'] as const)(
    'refuses a pending viewer drag after %s and allows a fresh agent edit', async boundary => {
    const entered = deferred<void>();
    const picture = deferred<ReturnType<typeof observation>>();
    let holdPicture = false;
    native.call.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'get_window_state') {
        if (holdPicture && args.include_screenshot) {
          entered.resolve(undefined);
          return picture.promise;
        }
        return observation();
      }
      if (name === 'check_permissions') return { structuredContent: { x11: true, xsend_event: true } };
      return { structuredContent: { effect: 'unverifiable' } };
    });
    const source = createComputerCaptureSource({ sessionId: 'viewer-hand-back', target, executablePath: '/managed/cua-driver' });
    const failures: string[] = [];
    const streamId = 'viewer-hand-back';
    const stream = await source.adapter.start({ streamId, streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId, streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
      emitReceipt(receipt) { if (receipt.reasonCode) failures.push(receipt.reasonCode); },
    });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      holdPicture = true;
      expect(stream.session.applySidebandControl?.({ v: 1, streamId, sourceId: source.sourceId,
        eventId: 'viewer-drag', kind: 'drag', fromX: 0.1, fromY: 0.1, toX: 0.5, toY: 0.5 })).toEqual({ ok: true });
      await entered.promise;
      if (boundary === 'Hand Back with queued input') {
        expect(stream.session.applySidebandControl?.({ v: 1, streamId, sourceId: source.sourceId,
          eventId: 'queued-key', kind: 'keyboard_key', key: 'Return' })).toEqual({ ok: true });
      }
      if (boundary === 'Stop') await stream.session.stop();
      else expect(source.handBack()).toBe(true);
      holdPicture = false;
      picture.resolve(observation());
      // Let the settled capture and the immediate native test transport drain.
      await new Promise<void>(resolve => setImmediate(resolve));
      expect(native.tools.filter(tool => tool.name === 'drag' || tool.name === 'press_key')).toEqual([]);
      if (boundary === 'Stop') {
        expect(failures).toEqual([]);
        // Stopping this viewer does not hand back the Computer.
        expect(source.handBack()).toBe(true);
      } else {
        expect(failures).toEqual(boundary === 'Hand Back' ? ['stale_capture'] : ['stale_capture', 'stale_capture']);
      }
      const fresh = await source.observe();
      expect(await source.input(fresh.captureId, { kind: 'type', text: 'fresh agent edit' }, 'agent'))
        .toMatchObject({ status: 'dispatched' });
      expect(native.tools.filter(tool => tool.name === 'type_text')).toMatchObject([
        { arguments: { text: 'fresh agent edit' } },
      ]);
    } finally {
      picture.resolve(observation());
      await stream.session.stop();
      await source.close();
    }
  });

  it.each(['unknown', 'stale'] as const)('reports the actual %s native viewer input failure without replaying physical input', async kind => {
    let physicalInputs = 0;
    native.call.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'get_window_state') {
        const result = observation();
        // Moving after the fresh viewer observation refuses before the physical effect.
        if (kind === 'stale' && args.display_only === true) result.structuredContent.window_bounds.x = 1;
        return result;
      }
      if (name === 'click') { physicalInputs += 1; throw new Error('Lost native acknowledgement'); }
      throw new Error(`Unexpected native method ${name}`);
    });
    const source = createComputerCaptureSource({ sessionId: 'native-unknown', target, executablePath: '/managed/cua-driver' });
    const failure = deferred<string>();
    const stream = await source.adapter.start({ streamId: 'viewer-input', streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'viewer-input', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame: () => ({ ok: true }), applyControl: () => ({ ok: true }),
      emitReceipt(receipt) { if (receipt.reasonCode) failure.resolve(receipt.reasonCode); },
    });
    if (!stream.ok) throw new Error(stream.reasonCode);
    try {
      expect(stream.session.applySidebandControl?.({ v: 1, streamId: 'viewer-input', sourceId: source.sourceId,
        eventId: 'click-1', kind: 'tap', x: 0.5, y: 0.5 })).toEqual({ ok: true });
      expect(await failure.promise).toBe(kind === 'unknown' ? 'human_input_interruption_uncertain' : 'stale_capture');
      expect(source.status()).toMatchObject({ controller: 'human', uncertain: kind === 'unknown' });
      expect(physicalInputs).toBe(kind === 'unknown' ? 1 : 0);
    } finally {
      await stream.session.stop();
      await source.close();
    }
  });
  it.each([['\uFFFC\uFFFC', undefined], ['\uFFFC Save', 'Save']])('names a clicked target only by the text a person can read', async (label, expected) => {
    const inputEntered = deferred<void>();
    const release = deferred<void>();
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'get_window_state') return observationNamed(label);
      if (name === 'click') { inputEntered.resolve(undefined); await release.promise; return { content: [] }; }
      throw new Error(`Unexpected native method ${name}`);
    });
    const source = createComputerCaptureSource({ sessionId: 'session', target, executablePath: '/managed/cua-driver' });
    try {
      await source.observe();
      const input = source.input('capture-1', { kind: 'click', x: 30, y: 15 }, 'agent').catch(() => undefined);
      await inputEntered.promise;
      expect(source.status().activeTarget).toBeDefined();
      expect(source.status().activeTarget?.label).toBe(expected);
      release.resolve(undefined);
      await input;
    } finally {
      release.resolve(undefined);
      await source.close();
    }
  });
  it('reports takeover before native input without making a native call', async () => {
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'get_window_state') return observation();
      throw new Error(`Unexpected native method ${name}`);
    });
    const source = createComputerCaptureSource({ sessionId: 'before-input', target, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      const clicking = source.input(capture.captureId, { kind: 'click', x: 30, y: 15 }, 'agent');
      const takeover = source.interrupt();
      expect(ComputerActionResultV1Schema.parse(await clicking)).toMatchObject({
        status: 'interrupted', completion: 'known', interruptionCause: 'human_interrupted', inputResult: null,
      });
      await takeover;
      expect(native.tools.filter(tool => tool.name === 'click')).toHaveLength(0);
    } finally { await source.close(); }
  });

  it.each([
    ['during', { effect: 'confirmed', evidence: [{ kind: 'window_change' }] }, { status: 'verified', property: 'window_change' }],
    ['after', { effect: 'unverifiable' }, { status: 'dispatched' }],
    ['during', { effect: 'refused', code: 'capture_expired' }, { status: 'failed', code: 'capture_expired' }],
  ] as const)('retains the native click settlement when takeover arrives %s delivery (%j)', async (timing, reply, expected) => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const source = createComputerCaptureSource({ sessionId: 'settled-input', target, executablePath: '/managed/cua-driver' });
    let takeover: ReturnType<typeof source.interrupt> | undefined;
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'get_window_state') return observation();
      if (name !== 'click') throw new Error(`Unexpected native method ${name}`);
      entered.resolve(undefined);
      await release.promise;
      return { structuredContent: reply };
    });
    try {
      const capture = await source.observe();
      const operation = { kind: 'click', x: 30, y: 15 } as const;
      const clicking = source.input(capture.captureId, operation, 'agent');
      await entered.promise;
      if (timing === 'after') {
        release.resolve(undefined);
        // Let the native boundary return its reply before taking control while the source drains.
        await release.promise;
      }
      takeover = source.interrupt();
      release.resolve(undefined);
      const result = ComputerActionResultV1Schema.parse(await clicking);
      expect(result).toMatchObject({ status: 'interrupted', completion: 'known', interruptionCause: 'human_interrupted', inputResult: expected });
      if (expected.status === 'failed') expect(result).toMatchObject({ code: expected.code });
      await takeover;
      expect(await source.input(capture.captureId, operation, 'agent')).toMatchObject({ status: 'failed', code: 'human_interrupted' });
      expect(native.tools.filter(tool => tool.name === 'click')).toHaveLength(1);
    } finally { release.resolve(undefined); await takeover; await source.close(); }
  });

  it('reports the second native typing settlement and drops the third piece on takeover', async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    const pieces: unknown[] = [];
    native.call.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'get_window_state') return observation();
      if (name !== 'type_text') throw new Error(`Unexpected native method ${name}`);
      pieces.push(args.text);
      if (pieces.length === 2) {
        entered.resolve(undefined);
        await release.promise;
        return { structuredContent: { effect: 'confirmed', evidence: [{ kind: 'value_readback' }] } };
      }
      return { structuredContent: { effect: 'unverifiable' } };
    });
    const source = createComputerCaptureSource({ sessionId: 'interrupted-group', target, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      const first = 'a'.repeat(24);
      const second = 'b'.repeat(24);
      const typing = source.input(capture.captureId, { kind: 'type', text: first + second + 'c' }, 'agent');
      await entered.promise;
      const takeover = source.interrupt();
      release.resolve(undefined);
      expect(ComputerActionResultV1Schema.parse(await typing)).toMatchObject({
        status: 'interrupted', completion: 'known', interruptionCause: 'human_interrupted', code: 'text_partially_typed',
        inputResult: { status: 'verified', property: 'value_readback' },
      });
      await takeover;
      expect(pieces).toEqual([first, second]);
    } finally { release.resolve(undefined); await source.close(); }
  });

  it('retains the input program when a concurrent permission read loses its connection', async () => {
    const permissionRead = Promise.withResolvers<void>();
    const permissionEntered = deferred<void>();
    const clickEntered = deferred<void>();
    const clickReply = deferred<void>();
    const closeEntered = deferred<void>();
    let clicks = 0;
    native.call.mockImplementation(async ({ name }) => {
      if (name === 'check_permissions') {
        permissionEntered.resolve(undefined);
        await permissionRead.promise;
        return { structuredContent: { x11: true, xsend_event: true } };
      }
      if (name === 'click') {
        if (++clicks === 1) {
          clickEntered.resolve(undefined);
          await clickReply.promise;
        }
        return { structuredContent: { effect: 'unverifiable' } };
      }
      return observation();
    });
    const source = createComputerCaptureSource({ sessionId: 'concurrent-permissions', target, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      const oldProgram = native.instances[0]!;
      native.close.mockImplementation(async transport => {
        if (transport === oldProgram) closeEntered.resolve(undefined);
        else transport.onclose?.();
      });
      const permissions = source.readStatus().catch((error: unknown) => error);
      await permissionEntered.promise;
      const click = { kind: 'click', x: 1, y: 1 } as const;
      const clicking = source.input(capture.captureId, click, 'agent');
      await clickEntered.promise;
      permissionRead.reject(new Error('Native connection lost'));
      expect(await permissions).toMatchObject({ code: 'driver_unavailable' });
      expect(await source.interrupt()).toMatchObject({ completion: 'unknown' });
      expect(await clicking).toMatchObject({ status: 'interrupted', completion: 'unknown' });
      expect(source.handBack()).toBe(true);

      const nextPicture = await source.observe().then(
        value => ({ capture: value }),
        (error: unknown) => ({ error }),
      );
      const captureId = 'capture' in nextPicture ? nextPicture.capture.captureId : capture.captureId;
      const nextClick = await source.input(captureId, click, 'agent');
      expect({ programs: native.instances.length, clicks, nextPicture, nextClick }).toMatchObject({
        programs: 1, clicks: 1, nextPicture: { error: { code: 'driver_unavailable' } },
        nextClick: { status: 'failed', code: 'observation_required' },
      });
      expect(oldProgram.close).not.toHaveBeenCalled();

      const retired = vi.fn();
      const closing = source.close().then(retired);
      await closeEntered.promise;
      expect(retired).not.toHaveBeenCalled();
      expect(native.instances).toHaveLength(1);
      clickReply.resolve(undefined);
      oldProgram.onclose?.();
      await closing;
      expect(retired).toHaveBeenCalledWith({ completion: 'unknown' });
    } finally {
      permissionRead.resolve();
      clickReply.resolve(undefined);
      for (const program of native.instances) program.onclose?.();
      await source.close();
    }
  });

  it('starts a new program for the pictures after a click whose end is known', async () => {
    const clickEntered = deferred<void>();
    const clickReply = deferred<void>();
    let failPicture = false;
    native.call.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'click') {
        clickEntered.resolve(undefined);
        await clickReply.promise;
        return { structuredContent: { effect: 'unverifiable' } };
      }
      if (failPicture && !args.display_only) return { isError: true, structuredContent: { code: 'driver_unavailable' } };
      return observation();
    });
    const source = createComputerCaptureSource({ sessionId: 'concurrent-picture', target, executablePath: '/managed/cua-driver' });
    try {
      const capture = await source.observe();
      const oldProgram = native.instances[0]!;
      const click = { kind: 'click', x: 1, y: 1 } as const;
      const clicking = source.input(capture.captureId, click, 'agent');
      await clickEntered.promise;
      failPicture = true;
      await expect(source.observe()).rejects.toMatchObject({ code: 'driver_unavailable' });
      await expect(source.observe()).rejects.toMatchObject({ code: 'driver_unavailable' });
      expect(native.instances).toHaveLength(1);
      expect(oldProgram.close).not.toHaveBeenCalled();
      const interrupt = source.interrupt();
      clickReply.resolve(undefined);
      expect(await interrupt).toEqual({ active: true, completion: 'known' });
      expect(await clicking).toMatchObject({ status: 'interrupted', completion: 'known' });
      expect(source.handBack()).toBe(true);

      native.call.mockImplementation(async ({ name }, program) => name === 'click'
        ? { structuredContent: { effect: 'unverifiable' } }
        : program === oldProgram ? { isError: true, structuredContent: { code: 'driver_unavailable' } }
          : observation());
      // This read notices the ended program; the next one starts the new one.
      await expect(source.observe()).rejects.toMatchObject({ code: 'driver_unavailable' });
      const nextPicture = await source.observe();
      expect(native.instances).toHaveLength(2);
      expect(await source.input(nextPicture.captureId, click, 'agent')).toMatchObject({ status: 'dispatched' });
    } finally {
      clickReply.resolve(undefined);
      await source.close();
    }
  });

  it('streams actual agent activity and takeover settlement without using image cadence', async () => {
    const captured = deferred<ReturnType<typeof observation>>();
    const dispatched = deferred<void>();
    const inputEntered = deferred<void>();
    let physicalInputs = 0;
    native.call.mockImplementation(async ({ name, arguments: args }) => {
      if (name === 'get_window_state') return args.include_accessibility_tree && args.include_screenshot ? captured.promise : observation();
      if (name === 'click') {
        physicalInputs += 1;
        inputEntered.resolve(undefined);
        await dispatched.promise;
        throw new Error('Lost native acknowledgement');
      }
      throw new Error(`Unexpected native method ${name}`);
    });
    const source = createComputerCaptureSource({ sessionId: 'session', target, executablePath: '/managed/cua-driver' });
    const frames: MachineLiveStreamFrameV1[] = [];
    const stream = await source.adapter.start({ streamId: 'stream', streamFamily: 'screen',
      sourceMachineId: 'machine', targetMachineId: 'machine', caps: {},
      startRequest: { v: 1, streamId: 'stream', streamFamily: 'screen', sourceId: source.sourceId, codecId: 'image.frame.v1',
        routeKind: 'loopback_direct', sourceMachineId: 'machine', targetMachineId: 'machine' },
      startedAtMs: 0, expiresAtMs: 60_000, nowMs: () => 0,
      offerFrame(frame) { frames.push(frame); return { ok: true }; }, applyControl: () => ({ ok: true }), emitReceipt() {} });
    if (!stream.ok) throw new Error(stream.reasonCode);
    const statuses = () => frames.filter(frame => frame.payloadKind === 'metadata').map(frame =>
      ComputerControlStatusResponseV1Schema.parse(JSON.parse(Buffer.from(frame.payloadBase64, 'base64').toString('utf8'))));
    const pending: Promise<unknown>[] = [];
    try {
      const capture = source.observe();
      pending.push(capture);
      expect(statuses().at(-1)).toMatchObject({ sourceId: source.sourceId, activity: { kind: 'capture' } });
      captured.resolve(observation());
      await capture;
      expect(statuses().at(-1)?.activity).toBeUndefined();
      const input = source.input('capture-1', { kind: 'click', x: 30, y: 15 }, 'agent');
      pending.push(input);
      expect(statuses().at(-1)).toMatchObject({ controller: 'agent', activity: { kind: 'click', targetLabel: 'Sign in' },
        activeTarget: { x: 0.2, y: 0.2, width: 0.2, height: 0.2, label: 'Sign in' } });
      await inputEntered.promise;
      const interrupt = source.interrupt();
      expect(statuses().at(-1)).toMatchObject({ controller: 'human', stopping: true });
      dispatched.resolve(undefined);
      expect(ComputerActionResultV1Schema.parse(await input)).toMatchObject({ status: 'interrupted', completion: 'unknown' });
      expect(await input).not.toHaveProperty('inputResult');
      await interrupt;
      expect(statuses().at(-1)).toMatchObject({ controller: 'human', stopping: false, uncertain: true });
      expect(statuses().at(-1)?.activity).toBeUndefined();
      // The real driver quarantines unknown physical settlement. An unchanged
      // source cannot claim repair; the reselect journey lives in nativeInputRecovery.test.ts.
      await expect(source.observe('human')).rejects.toThrow('driver_unavailable');
      source.handBack();
      expect(source.status()).toMatchObject({ controller: 'idle', uncertain: true });
      expect(physicalInputs).toBe(1);
      // The viewer never acknowledged the first image; status still advanced through every transition.
      expect(frames.filter(frame => frame.payloadKind === 'image_keyframe')).toHaveLength(1);
    } finally {
      captured.resolve(observation());
      dispatched.resolve(undefined);
      await Promise.allSettled(pending);
      await stream.session.stop();
      await source.close();
    }
  });
});
