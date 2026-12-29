import { PassThrough } from 'node:stream';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { getHappierTempDirOwnerPath, readHappierTempDirOwner } from '@happier-dev/cli-common/tempDirs';
import { createStorageCategoryCatalog } from '@/storage/categoryCatalog';
import { BrowserInteractionStateV1Schema } from '@happier-dev/protocol';
import { createBrowserSidecarCdpControlAdapterFactory } from './controlAdapterFactory';
import type { BrowserSidecarCdpEventSubscriber } from './controlAdapter';

describe('managed browser human interactions', () => {
  it.each(['first open', 'replacement'])('delivers a loading dialog to the bound view during %s', async mode => {
    const view = { browserSessionId: 'browser', viewId: 'view' };
    const original = { targetId: 'original', sessionId: 'original-page' };
    const candidate = { targetId: 'candidate', sessionId: 'candidate-page' };
    let nextPage = mode === 'replacement' ? original : candidate;
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const closedTargets: unknown[] = [];
    let startReadiness!: () => void;
    let finishReadiness!: (response: unknown) => void;
    const readinessStarted = new Promise<void>(resolve => { startReadiness = resolve; });
    const readiness = new Promise(resolve => { finishReadiness = resolve; });
    const transport = {
      openPage: async () => nextPage,
      async dispatchPageCommand(command: { method: string; sessionId?: string; params?: Record<string, unknown> }) {
        if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
          id: 'main', loaderId: `document-${command.sessionId}`, url: 'https://example.test/',
        } } };
        if (command.sessionId === candidate.sessionId && command.method === 'Runtime.evaluate') {
          startReadiness();
          return readiness;
        }
        if (command.sessionId === candidate.sessionId && command.method === 'Page.handleJavaScriptDialog' && command.params?.accept) {
          finishReadiness({ result: { value: 'complete' } });
        }
        return {};
      },
      async dispatchBrowserCommand(command: { method: string; params?: Record<string, unknown> }) {
        if (command.method === 'Target.closeTarget') closedTargets.push(command.params?.targetId);
        return { success: true };
      },
      subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber) {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    };
    const factory = createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: view.browserSessionId, sidecarId: 'sidecar',
      pipe: { readable: new PassThrough(), writable: new PassThrough() }, connectTransport: async () => ({ transport }),
    });
    const result = await factory({ machineId: 'machine' });
    if (!result.ok || !result.contextCapture?.interactions) throw new Error('Missing Browser interactions');
    const capture = result.contextCapture;
    const interactions = capture.interactions!;
    const open = (commandId: string) => result.adapter.dispatchCommand({
      ...view, kind: 'openView', commandId, platform: 'web', focus: false,
      target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' },
    });
    let opening: ReturnType<typeof open> | undefined;
    const updates: unknown[] = [];
    const unsubscribe = interactions.subscribe(changed => updates.push(interactions.getState(changed)?.dialog));
    try {
      if (mode === 'replacement') {
        expect(await open('original')).toMatchObject({ status: 'dispatched' });
        nextPage = candidate;
      }
      opening = open('candidate');
      await readinessStarted;
      expect(capture.resolvePageHandle(view)).toEqual(candidate);
      expect(closedTargets).toEqual(mode === 'replacement' ? [original.targetId] : []);
      for (const listener of [...listeners]) listener({
        method: 'Page.javascriptDialogOpening', sessionId: candidate.sessionId, params: {
          frameId: 'main', url: 'https://example.test/', hasBrowserHandler: false, type: 'alert', message: 'Loading dialog',
        },
      });
      const dialog = interactions.getState(view)?.dialog;
      expect(updates).toContainEqual(expect.objectContaining({ type: 'alert', message: 'Loading dialog' }));
      expect(await interactions.execute({ ...view, actionKind: 'answerDialog', payload: { dialogId: dialog?.dialogId, accept: true } }))
        .toMatchObject({ ok: true });
      expect(await opening).toMatchObject({ status: 'dispatched' });
      expect(interactions.getState(view)?.dialog).toBeNull();
    } finally {
      unsubscribe();
      finishReadiness({});
      await opening;
      await result.dispose?.();
    }
  });

  it('cuts only an editable unmasked selection and retains the surrounding value', async () => {
    const field = { type: 'text', tagName: 'INPUT', value: 'before selected after', selectionStart: 7, selectionEnd: 15,
      closest: () => null, masked: false, readOnly: false, disabled: false };
    const factory = createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: 'browser', sidecarId: 'sidecar',
      pipe: { readable: new PassThrough(), writable: new PassThrough() },
      connectTransport: async () => ({ transport: {
        openPage: async () => ({ targetId: 'target', sessionId: 'page' }), dispatchBrowserCommand: async () => ({}),
        dispatchPageCommand: async command => command.method === 'Runtime.evaluate' ? { result: { value: runInNewContext(String(command.params?.expression), {
          document: { activeElement: field, execCommand: (command: string) => {
            if (command !== 'delete') throw new Error('unexpected edit');
            field.value = field.value.slice(0, field.selectionStart) + field.value.slice(field.selectionEnd); return true;
          } }, window: { getSelection: () => null }, getComputedStyle: () => ({ webkitTextSecurity: field.masked ? 'disc' : 'none' }),
        }) } } : {},
      } }),
    });
    const result = await factory({ machineId: 'machine' });
    if (!result.ok) throw new Error('browser unavailable');
    try {
      const view = { browserSessionId: 'browser', viewId: 'view' };
      await result.adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', platform: 'web', focus: true,
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } });
      const cut = () => result.contextCapture?.interactions?.execute({ ...view, actionKind: 'clipboardCut', payload: {} });
      for (const protection of ['password', 'masked', 'readOnly', 'disabled'] as const) {
        field.type = protection === 'password' ? 'password' : 'text'; field.masked = protection === 'masked';
        field.readOnly = protection === 'readOnly'; field.disabled = protection === 'disabled';
        expect(await cut()).toMatchObject({ ok: true, interactionResult: { text: protection === 'password' || protection === 'masked' ? '' : 'selected' } });
        expect(field.value).toBe('before selected after');
      }
      field.disabled = false;
      expect(await cut()).toMatchObject({ ok: true, interactionResult: { text: 'selected' } });
      expect(field.value).toBe('before  after');
    } finally { await result.dispose?.(); }
  });
  it('publishes setup failures as unavailable instead of silently advertising dead capabilities', async () => {
    const factory = createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: 'browser', sidecarId: 'sidecar',
      pipe: { readable: new PassThrough(), writable: new PassThrough() },
      connectTransport: async () => ({ transport: {
        openPage: async () => ({ targetId: 'target', sessionId: 'page' }),
        dispatchPageCommand: async (command) => {
          if (command.method === 'Page.setInterceptFileChooserDialog') throw new Error('CDP setup refused');
          return {};
        },
        dispatchBrowserCommand: async (command) => {
          if (command.method === 'Browser.setDownloadBehavior' && command.params?.behavior !== 'default') throw new Error('CDP setup refused');
          return {};
        },
        subscribeCdpEvents: () => () => {},
      } }),
    });
    const result = await factory({ machineId: 'machine' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      const view = { browserSessionId: 'browser', viewId: 'view' };
      await result.adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', platform: 'web', focus: true,
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } });
      const owner = result.contextCapture?.interactions;
      await vi.waitFor(() => expect(owner?.getState(view)).toMatchObject({ unavailable: {
        fileChooser: 'runtime_unavailable', download: 'runtime_unavailable',
      } }));
      expect(await owner?.execute({ ...view, actionKind: 'download', payload: { downloadId: 'download', offset: 0, byteLength: 1 } }))
        .toEqual({ ok: false, errorCode: 'runtime_unavailable' });
      expect(await owner?.execute({ ...view, actionKind: 'upload', payload: { chooserId: 'chooser', files: [] } }))
        .toEqual({ ok: false, errorCode: 'runtime_unavailable' });
    } finally { await result.dispose?.(); }
  });
  it('suppresses password and CSS masked selections without reading their values, including masked range interiors', async () => {
    const input = { type: 'text', tagName: 'INPUT', selectionStart: 0, selectionEnd: 6,
      nodeType: 1, closest: () => null, masked: false };
    const value = vi.fn(() => 'secret');
    Object.defineProperty(input, 'value', { get: value });
    const masked = { nodeType: 1, closest: () => null, masked: true, children: [] };
    const safe = { nodeType: 1, closest: () => null, masked: false, children: [] };
    const root = { nodeType: 1, closest: () => null, masked: false, children: [safe, masked, safe] };
    let active: unknown = input;
    let selection: unknown = null;
    const factory = createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: 'browser', sidecarId: 'sidecar',
      pipe: { readable: new PassThrough(), writable: new PassThrough() },
      connectTransport: async () => ({ transport: {
        openPage: async () => ({ targetId: 'target', sessionId: 'page' }),
        dispatchBrowserCommand: async () => ({}),
        dispatchPageCommand: async (command) => command.method === 'Runtime.evaluate'
          ? { result: { value: runInNewContext(String(command.params?.expression), {
            document: { activeElement: active }, window: { getSelection: () => selection }, Node: { ELEMENT_NODE: 1 },
            getComputedStyle: (element: { masked: boolean }) => ({ webkitTextSecurity: element.masked ? 'disc' : 'none' }),
          }) } } : {},
      } }),
    });
    const result = await factory({ machineId: 'machine' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      const view = { browserSessionId: 'browser', viewId: 'view' };
      await result.adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', platform: 'web', focus: true,
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } });
      const read = () => result.contextCapture?.interactions?.execute({ ...view, actionKind: 'clipboardRead', payload: {} });
      input.type = 'password';
      expect(await read()).toMatchObject({ ok: true, interactionResult: { text: '' } });
      input.type = 'text'; input.masked = true;
      expect(await read()).toMatchObject({ ok: true, interactionResult: { text: '' } });
      expect(value).not.toHaveBeenCalled();
      input.masked = false;
      expect(await read()).toMatchObject({ ok: true, interactionResult: { text: 'secret' } });
      active = null;
      selection = { anchorNode: safe, focusNode: safe, rangeCount: 1,
        getRangeAt: () => ({ commonAncestorContainer: root, intersectsNode: () => true }), toString: () => 'public secret public' };
      expect(await read()).toMatchObject({ ok: true, interactionResult: { text: '' } });
      selection = { anchorNode: safe, focusNode: safe, rangeCount: 1,
        getRangeAt: () => ({ commonAncestorContainer: root, intersectsNode: (element: unknown) => element !== masked }), toString: () => 'public' };
      expect(await read()).toMatchObject({ ok: true, interactionResult: { text: 'public' } });
    } finally { await result.dispose?.(); }
  });
  it('relays chooser bytes, dialog answers, selected clipboard text and download ranges through the live view only', async () => {
    const listeners = new Set<BrowserSidecarCdpEventSubscriber>();
    const commands: Array<{ method: string; sessionId?: string; params?: Record<string, unknown> }> = [];
    let downloadPath = '';
    let uploaded = Buffer.alloc(0);
    let opens = 0;
    const intercepting = new Set<string>();
    const transport = {
      openPage: async () => ++opens === 1
        ? { targetId: 'target', sessionId: 'page' }
        : { targetId: 'replacement-target', sessionId: 'replacement-page' },
      async dispatchPageCommand(command: (typeof commands)[number]) {
        commands.push(command);
        if (command.method === 'DOM.setFileInputFiles') {
          const files = command.params?.files;
          if (Array.isArray(files) && typeof files[0] === 'string') uploaded = await readFile(files[0]);
        }
        if (command.method === 'Page.setInterceptFileChooserDialog' && command.sessionId && command.params?.enabled) {
          intercepting.add(command.sessionId);
        }
        if (command.method === 'Page.getFrameTree') return { frameTree: { frame: {
          id: command.sessionId === 'replacement-page' ? 'replacement-frame' : 'frame', url: 'https://example.test/',
        } } };
        if (command.method === 'Runtime.evaluate') return { result: { value: 'selected text' } };
        return {};
      },
      async dispatchBrowserCommand(command: (typeof commands)[number]) {
        commands.push(command);
        if (command.method === 'Browser.setDownloadBehavior' && typeof command.params?.downloadPath === 'string') {
          downloadPath = command.params.downloadPath;
        }
        return { success: true };
      },
      subscribeCdpEvents(listener: BrowserSidecarCdpEventSubscriber) {
        listeners.add(listener); return () => { listeners.delete(listener); };
      },
    };
    const factory = createBrowserSidecarCdpControlAdapterFactory({ browserSessionId: 'browser', sidecarId: 'sidecar',
      pipe: { readable: new PassThrough(), writable: new PassThrough() },
      connectTransport: async () => ({ transport }),
    });
    const result = await factory({ machineId: 'machine' });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    try {
      const owner = result.contextCapture?.interactions;
      expect(owner).toBeDefined();
      if (!owner) return;
      expect(listeners.size).toBe(0);
      const view = { browserSessionId: 'browser', viewId: 'view' };
      await result.adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'open', platform: 'web', focus: true,
        target: { kind: 'externalUrl', targetId: 'external', url: 'https://example.test/' } });
      await vi.waitFor(() => expect(downloadPath).not.toBe(''));
      const emit = (method: string, params: Record<string, unknown>, sessionId = 'page') => {
        for (const listener of [...listeners]) listener({ method, params, sessionId });
      };
      emit('Page.fileChooserOpened', { backendNodeId: 44, mode: 'selectSingle' }, 'another-page');
      expect(owner.getState(view)?.fileChooser).toBeNull();
      expect(await owner.execute({ ...view, actionKind: 'upload', payload: {
        x: 120, y: 80, files: [{ name: 'dropped.bin', dataBase64: 'AP+A' }],
      } })).toMatchObject({ ok: true });
      const drops = commands.filter(command => command.method === 'Input.dispatchDragEvent');
      expect(drops.map(command => command.params?.type)).toEqual(['dragEnter', 'dragOver', 'drop']);
      const data = drops.at(-1)?.params?.data as { files: string[] };
      expect(await readFile(data.files[0])).toEqual(Buffer.from([0, 255, 128]));
      const uploadRoot = dirname(dirname(data.files[0]));
      const catalog = createStorageCategoryCatalog({ happyHomeDir: uploadRoot, activeServerDir: uploadRoot,
        tempRoot: dirname(dirname(downloadPath)) });
      const classify = async (path: string) => (await catalog.discover()).find(item => item.path === path);
      expect(await classify(downloadPath)).toMatchObject({ categoryId: 'temporary', verdict: 'keep', reason: { code: 'in_use' } });
      expect(await classify(uploadRoot)).toMatchObject({ categoryId: 'temporary', verdict: 'keep', reason: { code: 'in_use' } });
      expect(drops.at(-1)?.params).toMatchObject({ x: 120, y: 80 });
      emit('Page.fileChooserOpened', { backendNodeId: 44, mode: 'selectSingle' });
      const chooserId = owner.getState(view)?.fileChooser?.chooserId;
      expect(chooserId).toEqual(expect.any(String));
      expect(await owner.execute({ ...view, actionKind: 'upload', payload: { chooserId,
        files: [{ name: 'binary.dat', dataBase64: 'AP+A' }] } })).toMatchObject({ ok: true });
      expect(uploaded).toEqual(Buffer.from([0, 255, 128]));
      expect(owner.getState(view)?.fileChooser).toBeNull();
      expect(await owner.execute({ ...view, actionKind: 'upload', payload: { chooserId, files: [] } }))
        .toMatchObject({ ok: false });
      emit('Page.fileChooserOpened', { backendNodeId: 45, mode: 'selectSingle' });
      const previousChooser = owner.getState(view)?.fileChooser?.chooserId;
      emit('Page.frameNavigated', { frame: { id: 'frame', url: 'https://example.test/next' } });
      expect(owner.getState(view)?.fileChooser).toBeNull();
      expect(await owner.execute({ ...view, actionKind: 'upload', payload: { chooserId: previousChooser, files: [] } }))
        .toMatchObject({ ok: false });
      emit('Page.javascriptDialogOpening', { type: 'prompt', message: 'Your name?', defaultPrompt: 'guest' });
      const dialogId = owner.getState(view)?.dialog?.dialogId;
      expect(await owner.execute({ ...view, actionKind: 'answerDialog', payload: { dialogId, accept: true, promptText: 'Alice' } }))
        .toMatchObject({ ok: true });
      expect(commands).toContainEqual(expect.objectContaining({ method: 'Page.handleJavaScriptDialog', params: { accept: true, promptText: 'Alice' } }));
      expect(await owner.execute({ ...view, actionKind: 'clipboardRead', payload: {} }))
        .toMatchObject({ ok: true, interactionResult: { kind: 'clipboard', text: 'selected text' } });
      expect(await owner.execute({ ...view, actionKind: 'clipboardWrite', payload: { text: 'paste' } })).toMatchObject({ ok: true });
      const changed = vi.fn();
      const unsubscribe = owner.subscribe(changed);
      emit('Browser.downloadWillBegin', { frameId: 'unknown', guid: 'ignored', suggestedFilename: 'private' });
      emit('Browser.downloadWillBegin', { frameId: 'frame', guid: '../private', suggestedFilename: 'private' });
      expect(changed).not.toHaveBeenCalled();
      for (const listener of [...listeners]) listener({ method: 'Browser.downloadWillBegin', params: { frameId: 'frame', guid: 'download', suggestedFilename: 'report.bin' } });
      await writeFile(join(downloadPath, 'download'), Buffer.from([0, 255, 128, 65]));
      emit('Browser.downloadProgress', { guid: 'download', state: 'completed', receivedBytes: 4, totalBytes: 4 });
      emit('Browser.downloadProgress', { guid: 'download', state: 'completed', receivedBytes: 4, totalBytes: 4 });
      expect(changed).toHaveBeenCalledTimes(2);
      unsubscribe();
      expect(await owner.execute({ ...view, actionKind: 'download', payload: { downloadId: 'download', offset: 1, byteLength: 2 } }))
        .toMatchObject({ ok: true, interactionResult: { kind: 'download', dataBase64: '/4A=', eof: false, offset: 1 } });
      expect(await owner.execute({ ...view, actionKind: 'download', payload: { downloadId: '../private', offset: 0, byteLength: 4 } }))
        .toMatchObject({ ok: false });
      expect(BrowserInteractionStateV1Schema.safeParse(owner.getState(view)).success).toBe(true);
      emit('Page.fileChooserOpened', { backendNodeId: 46, mode: 'selectSingle' });
      emit('Page.javascriptDialogOpening', { type: 'alert', message: 'Previous page' });
      expect(await result.adapter.dispatchCommand({ ...view, kind: 'openView', commandId: 'replace', platform: 'web', focus: true,
        target: { kind: 'externalUrl', targetId: 'replacement', url: 'https://example.test/replacement' } }))
        .toMatchObject({ status: 'dispatched' });
      expect.soft(owner.getState(view)).toMatchObject({ dialog: null, fileChooser: null });
      emit('Browser.downloadWillBegin', { frameId: 'replacement-frame', guid: 'replacement-download', suggestedFilename: 'next.bin' });
      expect.soft(owner.getState(view)?.downloads.map(item => item.downloadId)).toEqual(['download', 'replacement-download']);
      if (intercepting.has('replacement-page')) {
        emit('Page.fileChooserOpened', { backendNodeId: 47, mode: 'selectSingle' }, 'replacement-page');
      }
      const replacementChooser = owner.getState(view)?.fileChooser?.chooserId;
      expect(await owner.execute({ ...view, actionKind: 'upload', payload: { chooserId: replacementChooser,
        files: [{ name: 'replacement.bin', dataBase64: 'AQID' }] } })).toMatchObject({ ok: true });
      expect(uploaded).toEqual(Buffer.from([1, 2, 3]));
      await result.adapter.dispatchCommand({ ...view, kind: 'closeView', commandId: 'close' });
      expect(listeners.size).toBe(0);
      expect(owner.getState(view)).toBeNull();
      expect(commands).toContainEqual(expect.objectContaining({ method: 'Browser.setDownloadBehavior', params: { behavior: 'default', eventsEnabled: false } }));
      const holder = readHappierTempDirOwner(downloadPath);
      expect(holder).toBeTruthy();
      await writeFile(getHappierTempDirOwnerPath(downloadPath), JSON.stringify({
        ...holder, processInstanceFingerprint: 'exited-connection-owner',
      }));
      expect(await classify(downloadPath)).toMatchObject({ categoryId: 'temporary', verdict: 'safe', reason: { code: 'stopped' } });
      const count = commands.length;
      emit('Page.javascriptDialogOpening', { type: 'alert', message: 'stale' });
      expect(commands).toHaveLength(count);
    } finally { await result.dispose?.(); }
  });
});
