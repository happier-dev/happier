import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod/mini';
import { resolveExecutableCommand } from '@happier-dev/cli-common/process';

import { ComputerCaptureGeometryV1Schema, computerTargetKeyV1 } from '@happier-dev/protocol/computer/v1';
import type { ComputerAccessibilityNodeV1, ComputerTargetV1 } from '@happier-dev/protocol';

import type { ComputerDriverCapture, ManagedComputerDriver } from './managedComputerDriver';
import { ComputerDriverError } from './nativeTransport';

const boundsSchema = z.object({ x: z.number(), y: z.number(), width: z.number().check(z.positive()), height: z.number().check(z.positive()) });
const windowSchema = z.object({ id: z.string().check(z.minLength(1)), pid: z.number().check(z.int(), z.positive()),
  title: z.string(), app_name: z.string(), bounds: z.optional(z.nullable(boundsSchema)) });
const displaysSchema = z.array(z.object({ id: z.string(), bounds: boundsSchema, is_primary: z.boolean(), scale: z.number().check(z.positive()) }));
const nodeSchema = z.object({ ref_id: z.optional(z.string()), role: z.string(), name: z.optional(z.string()), value: z.optional(z.string()),
  bounds: z.optional(boundsSchema), states: z.optional(z.array(z.string())), children: z.optional(z.array(z.unknown())) });
const dispositionSchema = z.object({ delivery: z.enum(['unknown', 'not_delivered', 'delivery_uncertain', 'delivered_unverified', 'delivered_verified']),
  retry: z.enum(['unknown', 'safe', 'unsafe']) });
const envelopeSchema = z.object({ version: z.string().check(z.regex(/^2\.\d+$/)), ok: z.boolean(), data: z.optional(z.unknown()),
  error: z.optional(z.object({ code: z.string(), disposition: dispositionSchema })) });
type Envelope = z.infer<typeof envelopeSchema>;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const windowsArraySchema = z.array(windowSchema);
const screenshotImageSchema = z.object({ data: z.string(), format: z.literal('png'), width: z.number().check(z.int(), z.positive()), height: z.number().check(z.int(), z.positive()), scale_factor: z.number().check(z.positive()) });
const snapshotResponseSchema = z.object({ complete: z.boolean(), window: z.object({ id: z.string(), title: z.string() }), tree: z.unknown() });
const inputDispositionDataSchema = z.object({ disposition: dispositionSchema });
const permissionStateSchema = z.object({ state: z.string() });
const permissionsReportSchema = z.object({ accessibility: permissionStateSchema, screen_recording: permissionStateSchema });
const clipboardReadResultSchema = z.object({ type: z.literal('text'), text: z.optional(z.string()), found: z.optional(z.boolean()) });

function refusal(result: Envelope): ComputerDriverError {
  const code = result.error?.code;
  return new ComputerDriverError(code === 'STALE_REF' || code === 'AMBIGUOUS_TARGET' ? 'computer_element_stale'
    : code === 'APP_NOT_FOUND' || code === 'WINDOW_NOT_FOUND' ? 'target_not_found'
      : code === 'PERM_DENIED' ? 'input_permission_denied' : code?.toLowerCase() ?? 'driver_result_invalid');
}

/** CLI JSON 2.x boundary. Each command validates its payload; the CLI owns ref identity and native delivery. */
export async function createAgentDesktopComputerDriver(params: Readonly<{ displayId: string; executablePath: string;
  environment?: Readonly<Record<string, string>> }>): Promise<ManagedComputerDriver> {
  if (!isAbsolute(params.executablePath)) throw new ComputerDriverError('driver_executable_invalid');
  // Ref stores contain accessibility content. Each selected source gets its own private,
  // ephemeral native namespace, rather than sharing the person's ~/.agent-desktop store.
  const stateRoot = await mkdtemp(join(tmpdir(), 'happier-agent-desktop-'));
  const environment: NodeJS.ProcessEnv = { ...process.env, ...params.environment, AGENT_DESKTOP_HOME: stateRoot };
  if (process.platform === 'linux') {
    if (params.displayId.startsWith(':')) { environment.DISPLAY = params.displayId; delete environment.WAYLAND_DISPLAY; }
    else { environment.WAYLAND_DISPLAY = params.displayId; delete environment.DISPLAY; }
  }
  let closing = false;
  let closePromise: Promise<void> | undefined;
  const pending = new Set<Promise<Readonly<{ output: Buffer; code: number | null }>>>();
  let binding: Parameters<ManagedComputerDriver['bindCapture']>[0] | undefined;

  function execute(executablePath: string, args: readonly string[], input?: string) {
    if (closing) return Promise.reject(new ComputerDriverError('driver_unavailable'));
    const operation = new Promise<Readonly<{ output: Buffer; code: number | null }>>((resolve, reject) => {
      const child = spawn(executablePath, [...args], { env: environment,
        stdio: input === undefined ? ['ignore', 'pipe', 'ignore'] : ['pipe', 'ignore', 'ignore'], windowsHide: true });
      const output: Buffer[] = [];
      let inputFailed = false;
      child.stdout?.on('data', (chunk: Buffer) => output.push(chunk));
      child.once('error', () => reject(new ComputerDriverError('driver_unavailable')));
      child.once('close', code => inputFailed ? reject(new ComputerDriverError('driver_refused'))
        : resolve({ output: Buffer.concat(output), code }));
      if (input !== undefined) {
        child.stdin?.once('error', () => { inputFailed = true; });
        child.stdin?.end(input, 'utf8');
      }
    });
    pending.add(operation);
    void operation.then(() => pending.delete(operation), () => pending.delete(operation));
    return operation;
  }
  async function run(args: readonly string[]): Promise<Envelope> {
    const { output } = await execute(params.executablePath, args);
    try {
      const parsed = envelopeSchema.safeParse(JSON.parse(output.toString('utf8')));
      if (!parsed.success || (!parsed.data.ok && !parsed.data.error)) throw new ComputerDriverError('driver_result_invalid');
      return parsed.data;
    } catch { throw new ComputerDriverError('driver_result_invalid'); }
  }
  const read = async (args: readonly string[], signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const result = await run(args);
    signal?.throwIfAborted();
    if (!result.ok) throw refusal(result);
    return result.data;
  };
  const assertTarget = (target: ComputerTargetV1) => {
    if (closing) throw new ComputerDriverError('driver_unavailable');
    if (target.displayId !== params.displayId) throw new ComputerDriverError('target_mismatch');
    if (target.kind === 'window' && typeof target.windowId !== 'string') throw new ComputerDriverError('target_unsupported');
  };
  const windows = async (signal?: AbortSignal) => windowsArraySchema.parse(await read(['list-windows'], signal));
  const targetBounds = async (target: ComputerTargetV1, signal?: AbortSignal) => {
    assertTarget(target);
    if (target.kind === 'window') {
      const window = (await windows(signal)).find(entry => entry.id === target.windowId && entry.pid === target.pid);
      return window?.bounds;
    }
    const displays = displaysSchema.parse(await read(['list-displays'], signal));
    // Match the existing logical primary-desktop contract. Other physical displays
    // are not invented as new Happier display connections.
    const primary = displays.find(display => display.is_primary) ?? displays[0];
    if (!primary) throw new ComputerDriverError('capture_unavailable');
    return primary.bounds;
  };
  const readScreenshot = async (target: ComputerTargetV1, signal?: AbortSignal) => {
    assertTarget(target);
    const image = screenshotImageSchema.parse(
      await read(target.kind === 'window' ? ['screenshot', '--window-id', String(target.windowId)] : ['screenshot', '--screen', '0'], signal));
    const png = Buffer.from(image.data, 'base64');
    if (png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)
      || png.readUInt32BE(16) !== image.width || png.readUInt32BE(20) !== image.height) throw new ComputerDriverError('driver_result_invalid');
    return { png, width: image.width, height: image.height };
  };
  const screenshotAtBounds = async (target: ComputerTargetV1, bounds: z.infer<typeof boundsSchema> | null | undefined,
    maxImageDimension?: number, signal?: AbortSignal) => {
    // Capture can confirm loss even when the inventory supplied no geometry.
    let { png, width, height } = await readScreenshot(target, signal);
    if (!bounds) throw new ComputerDriverError('capture_unavailable');
    if (maxImageDimension && Math.max(width, height) > maxImageDimension) {
      const sharp = (await import('sharp')).default;
      const resized = await sharp(png).resize({ width: maxImageDimension, height: maxImageDimension, fit: 'inside', withoutEnlargement: true }).png().toBuffer({ resolveWithObject: true });
      png = resized.data;
      width = resized.info.width;
      height = resized.info.height;
    }
    const geometry = ComputerCaptureGeometryV1Schema.parse({ captureWidth: width, captureHeight: height,
      nativeWidth: bounds.width, nativeHeight: bounds.height, originX: bounds.x, originY: bounds.y,
      scaleX: bounds.width / width, scaleY: bounds.height / height,
      crop: { x: 0, y: 0, width: bounds.width, height: bounds.height } });
    return { png, geometry };
  };
  const screenshot = async (target: ComputerTargetV1, maxImageDimension?: number, signal?: AbortSignal) =>
    screenshotAtBounds(target, await targetBounds(target, signal), maxImageDimension, signal);
  const snapshot = async (target: ComputerTargetV1, signal?: AbortSignal) => {
    const data = snapshotResponseSchema.parse(await read([
      'snapshot', ...(target.kind === 'window' ? ['--window-id', String(target.windowId)] : ['--surface', 'focused']), '--include-bounds',
    ], signal));
    if (target.kind === 'window' && data.window.id !== target.windowId) throw new ComputerDriverError('target_mismatch');
    const nodes: ComputerAccessibilityNodeV1[] = [];
    const refs: string[] = [];
    let focusedRef: string | undefined;
    const visit = (value: unknown): void => {
      const node = nodeSchema.parse(value);
      if (node.ref_id || node.name || node.value) {
        // Like Cua observations, text without a ref has neither clickable bounds nor an input token.
        nodes.push({ id: node.ref_id || `observation:${nodes.length}`, role: node.role,
          ...(node.name !== undefined ? { name: node.name } : {}), ...(node.value !== undefined ? { value: node.value } : {}),
          ...(node.ref_id && node.bounds ? { bounds: node.bounds } : {}) });
        if (node.ref_id) {
          refs.push(node.ref_id);
          if (node.states?.includes('focused')) focusedRef = node.ref_id;
        }
      }
      for (const child of node.children ?? []) visit(child);
    };
    visit(data.tree);
    return { nodes, complete: data.complete, focusedRef, elementTokens: Object.fromEntries(refs.map(ref => [ref, ref])) };
  };
  const prepareCapture: ManagedComputerDriver['prepareCapture'] = async (target, options) => {
    const signal = options?.signal;
    signal?.throwIfAborted();
    assertTarget(target);
    const frame = await screenshot(target, undefined, signal);
    // A failed AX observation keeps usable vision with an explicit degraded reason.
    let accessibility: ComputerDriverCapture['accessibility'] = { nodes: [], complete: false };
    let focusedRef: string | undefined;
    let elementTokens: Record<string, string> = {};
    if (options?.includeAccessibility !== false) {
      try {
        const tree = await snapshot(target, signal);
        focusedRef = tree.focusedRef;
        elementTokens = tree.elementTokens;
        accessibility = { nodes: tree.nodes, complete: tree.complete };
      } catch (error) {
        if (!(error instanceof ComputerDriverError) || error.code === 'driver_unavailable' || error.code === 'driver_result_invalid' || error.code === 'target_mismatch') throw error;
        accessibility = { nodes: [], complete: false, degradedReason: error.code };
      }
    }
    signal?.throwIfAborted();
    const captureId = randomUUID();
    return { capture: { ...frame, captureId, accessibility }, binding: {
      captureId, target, geometry: frame.geometry, elementTokens,
      ...(focusedRef ? { focusedRef } : {}),
    } };
  };
  const bindCapture: ManagedComputerDriver['bindCapture'] = accepted => { binding = accepted; };
  const capture: ManagedComputerDriver['capture'] = async (target, options) => {
    options?.signal?.throwIfAborted();
    assertTarget(target);
    const previousBinding = binding;
    try {
      const prepared = await prepareCapture(target, options);
      options?.signal?.throwIfAborted();
      bindCapture(prepared.binding);
      return prepared.capture;
    } catch (error) {
      options?.signal?.throwIfAborted();
      if (binding === previousBinding) binding = undefined;
      throw error;
    }
  };
  const input: ManagedComputerDriver['input'] = async (target, captureId, operation, context) => {
    if (context?.signal?.aborted) return { status: 'interrupted', completion: 'known', inputResult: null };
    const stale = operation.kind === 'element' ? 'computer_element_stale' : 'stale_capture';
    let admitted = false;
    try {
      assertTarget(target);
      if ((operation.kind === 'press' || operation.kind === 'click') && operation.modifiers?.includes('fn')) {
        return { status: 'failed', code: 'input_not_supported' };
      }
      const observed = captureId === null ? undefined : binding;
      const grounded = operation.kind !== 'press' && operation.kind !== 'type';
      if ((captureId !== null || grounded) && (!observed || observed.captureId !== captureId
        || computerTargetKeyV1(observed.target) !== computerTargetKeyV1(target))) return { status: 'failed', code: stale };
      if (operation.kind === 'element' && (!observed || !Object.hasOwn(observed.elementTokens, operation.elementId))) return { status: 'failed', code: 'computer_element_stale' };
      const point = (x: number, y: number) => {
        if (!observed || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0
          || x >= observed.geometry.captureWidth || y >= observed.geometry.captureHeight) throw new ComputerDriverError('point_outside_capture');
        return { x: observed.geometry.originX + x * observed.geometry.scaleX, y: observed.geometry.originY + y * observed.geometry.scaleY };
      };
      let args: string[];
      switch (operation.kind) {
        case 'move': { const p = point(operation.x, operation.y); args = ['--headed', 'mouse-move', `--xy=${p.x},${p.y}`]; break; }
        case 'element': args = operation.action === 'click' ? ['click', operation.elementId]
          : ['set-value', operation.elementId, '--', operation.value]; break;
        case 'press': args = [...(target.kind === 'display' ? ['--headed'] : []), 'press',
          [...(operation.modifiers ?? []).map(modifier => modifier === 'control' ? 'ctrl' : modifier),
            operation.key.replace(/^Arrow(Left|Right|Up|Down)$/, '$1')].join('+'),
          ...(target.kind === 'window' ? ['--window-id', String(target.windowId)] : [])]; break;
        case 'type': {
          const ref = observed?.focusedRef ?? (await snapshot(target)).focusedRef;
          if (!ref) return { status: 'failed', code: 'computer_element_stale' };
          args = ['type', ref, '--', operation.text]; break;
        }
        case 'click': { const p = point(operation.x, operation.y); args = ['--headed', 'mouse-click', `--xy=${p.x},${p.y}`, '--button', operation.button ?? 'left',
          ...(operation.clickCount ? ['--count', String(operation.clickCount)] : []),
          ...(operation.modifiers ?? []).flatMap(modifier => ['--modifiers', modifier === 'control' ? 'ctrl' : modifier])]; break; }
        case 'drag': { const from = point(operation.fromX, operation.fromY); const to = point(operation.toX, operation.toY);
          args = ['--headed', 'drag', `--from-xy=${from.x},${from.y}`, `--to-xy=${to.x},${to.y}`]; break; }
        case 'wheel': { const p = point(operation.x, operation.y); args = ['--headed', 'mouse-wheel', `--x=${p.x}`, `--y=${p.y}`,
          `--dx=${operation.deltaX}`, `--dy=${operation.deltaY}`]; break; }
      }
      if (operation.kind === 'move' || operation.kind === 'click' || operation.kind === 'drag' || operation.kind === 'wheel') {
        const current = await targetBounds(target);
        if (!current) return { status: 'failed', code: 'capture_unavailable' };
        const geometry = observed!.geometry;
        if (current.x !== geometry.originX || current.y !== geometry.originY || current.width !== geometry.nativeWidth || current.height !== geometry.nativeHeight)
          return { status: 'failed', code: 'stale_capture' };
      }
      if (context?.signal?.aborted) return { status: 'interrupted', completion: 'known', inputResult: null };
      binding = undefined;
      admitted = true;
      const result = await run(args);
      if (!result.ok) return result.error?.disposition.delivery === 'not_delivered'
        ? { status: 'failed', code: refusal(result).code } : { status: 'interrupted', completion: 'unknown' };
      const data = inputDispositionDataSchema.safeParse(result.data);
      if (!data.success) return { status: 'interrupted', completion: 'unknown' };
      const delivery = data.data.disposition.delivery;
      if (delivery === 'unknown' || delivery === 'delivery_uncertain') return { status: 'interrupted', completion: 'unknown' };
      // Native delivered_verified describes its own readback, not application persistence.
      return { status: 'dispatched' };
    } catch (error) {
      return admitted ? { status: 'interrupted', completion: 'unknown' }
        : { status: 'failed', code: error instanceof ComputerDriverError ? error.code : 'driver_result_invalid' };
    }
  };
  return {
    async listTargets(options) {
      const listedWindows = await windows();
      const entries = listedWindows.map(window => ({ target: { kind: 'window' as const, displayId: params.displayId, pid: window.pid, windowId: window.id },
        title: window.title, appName: window.app_name }));
      const displays = displaysSchema.parse(await read(['list-displays']));
      const primary = displays.find(display => display.is_primary) ?? displays[0];
      const targets: Awaited<ReturnType<ManagedComputerDriver['listTargets']>>[number][] = [...entries,
        ...(primary ? [{ target: { kind: 'display' as const, displayId: params.displayId }, title: 'Main display', label: 'Main display',
          width: primary.bounds.width, height: primary.bounds.height }] : [])];
      if (!options?.includeThumbnails) return targets;
      return await Promise.all(targets.map(async (entry, index) => {
        // This finite batch already owns the geometry. Native capture still refuses vanished windows;
        // active captures use screenshot above to read current geometry on every frame.
        const bounds = entry.target.kind === 'window' ? listedWindows[index]!.bounds : primary?.bounds;
        if (!bounds) return entry;
        try { const frame = await screenshotAtBounds(entry.target, bounds, 256); return { ...entry, thumbnail: { mimeType: 'image/png' as const,
          base64: frame.png.toString('base64'), width: frame.geometry.captureWidth, height: frame.geometry.captureHeight } }; }
        catch (error) { if (error instanceof ComputerDriverError && error.code !== 'driver_unavailable' && error.code !== 'driver_result_invalid') return entry; throw error; }
      }));
    },
    async checkPermissions() {
      const report = permissionsReportSchema.parse(await read(['permissions']));
      const grant = (state: string) => state === 'granted' || state === 'not_required' ? 'granted' as const : state === 'denied' ? 'denied' as const : 'unknown' as const;
      return { capture: grant(report.screen_recording.state), input: grant(report.accessibility.state) };
    },
    capture,
    prepareCapture,
    bindCapture,
    captureFrame: (target, options) => screenshot(target, options?.maxImageDimension),
    async probeWindow(target) { await readScreenshot(target); },
    input,
    async clipboard(target, operation, context) {
      try {
        assertTarget(target);
        if (context?.signal?.aborted) return { ok: false, code: 'user_canceled' };
        if (operation.kind === 'read') {
          const result = clipboardReadResultSchema.safeParse(await read(['clipboard-get', '--format', 'text']));
          if (!result.success) return { ok: false, code: 'driver_result_invalid' };
          return result.data.text === undefined ? { ok: false, code: 'clipboard_text_unavailable' } : { ok: true, text: result.data.text };
        }
        // Write over stdin on the selected desktop using its existing native tool.
        const command = process.platform === 'darwin' ? 'pbcopy'
          : process.platform === 'linux' ? (params.displayId.startsWith(':') ? 'xclip' : 'wl-copy') : undefined;
        const executablePath = command && resolveExecutableCommand(command, { env: environment });
        if (!executablePath) return { ok: false, code: 'input_not_supported' };
        const args = command === 'xclip' ? ['-selection', 'clipboard', '-in']
          : command === 'wl-copy' ? ['--type', 'text/plain;charset=utf-8'] : [];
        const result = await execute(executablePath, args, operation.text);
        return result.code === 0 ? { ok: true } : { ok: false, code: 'driver_refused' };
      } catch (error) {
        return { ok: false, code: error instanceof ComputerDriverError ? error.code : 'driver_result_invalid' };
      }
    },
    close() {
      return closePromise ??= (async () => { closing = true; await Promise.allSettled([...pending]); binding = undefined; await rm(stateRoot, { recursive: true, force: true }); })();
    },
  };
}
