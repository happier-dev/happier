// @vitest-environment jsdom
// @vitest-environment-options {"resources":"usable"}
import { act } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { createSurfaceContextFixture } from '@happier-dev/plugin-sdk/testing';
import type { ActionExecutionOptions, PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { ArtifactActionInputSchemasV1, openZipEntriesV1 } from '@happier-dev/plugin-sdk/resources';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { designActions, openDesignWorkRevision } from '../../actions/designActions.js';
import { designExportActions } from '../../actions/designExportActions.js';
import { decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../../artifacts/designPackageV1.js';
import { serializeDesignMarkup } from '../../artifacts/designCode.js';
import { importDesignHtml } from '../../artifacts/designMarkup.js';
import { DesignLayerEditV1Schema, DesignWorkV1Schema, editDesignWorkLayers } from '../../artifacts/designWorkV1.js';
import { runDesignRenderAction, type DesignRenderEffects } from '../../actions/designRenderActions.js';
import {
  createFillTemplate,
  FILL_TEMPLATE_HERO,
  FILL_TEMPLATE_MEDIA,
} from '../../testkit/fillTemplate.js';
import { mountDesignEditor, type DesignEditorMountInput } from '../mountDesignEditor.js';

const emptyDiscussions = {
  v: 1,
  serverId: 'home',
  nextCursor: null,
  incomplete: false,
  discussions: [],
};
const revision = { headerVersion: 1, bodyVersion: 4 };

/** The Studio on the launch kit, with `template/apply` and the page's open-created-Work hook as the host boundary. */
async function mountKit(chrome: 'studio' | 'touch' = 'studio', configure?: (work: ReturnType<typeof createFillTemplate>) => void,
  actions?: { dispatch(id: string, input: JsonValue): Promise<JsonValue>; social?: boolean; templateApply?: boolean;
    initialSelection?: { frameId: string; layerId: string }; artifactId?: string;
    refresh?: Pick<DesignEditorMountInput, 'watchRevision' | 'reopen'> }) {
  const work = createFillTemplate();
  configure?.(work);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const lifetime = new AbortController();
  const { theme } = createSurfaceContextFixture();
  let phone = chrome === 'touch';
  let onAppearance: (() => void) | undefined;
  const applied: unknown[] = [];
  const executeAction = vi.fn(async (id: string, input: unknown) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id === DESIGN_ACTION_IDS.templateApply) {
      applied.push(input);
      if (actions?.templateApply) return actions.dispatch(id, input as JsonValue);
      return {
        works: [
          {
            ref: { serverId: 'home', artifactId: 'created' },
            revision: { headerVersion: 1, bodyVersion: 1 },
            title: 'x',
            frames: [],
          },
        ],
      };
    }
    if (actions) return actions.dispatch(id, input as JsonValue);
    throw new Error(id);
  });
  const onCreatedWork = vi.fn(async () => {});
  const onStatus = vi.fn();
  const openSideChat = vi.fn(async () => {});
  const openSurface = vi.fn(async () => {});
  let detach: (() => void) | undefined;
  onTestFinished(async () => {
    await act(async () => detach?.());
    lifetime.abort();
    host.remove();
    vi.unstubAllGlobals();
  });
  await act(async () => {
    detach = mountDesignEditor({
      element: host,
      executeAction,
      signal: lifetime.signal,
      serverId: 'home',
      chrome,
      appearanceSource: {
        current: () => ({ phone, mode: 'light', theme, sideChatDocked: false }),
        subscribe(listener) { onAppearance = listener; return () => { onAppearance = undefined; }; },
      },
      ...(actions?.initialSelection ? { editorOptions: { initialSelection: actions.initialSelection } } : {}),
      canEdit: true,
      hostApi: { openSideChat, ...(actions?.social ? { openSurface } : {}), publishCurrentUiContext() {} },
      opened: {
        artifactId: actions?.artifactId ?? 'kit',
        revision,
        title: 'Launch kit',
        projectKey: 'launch',
        work,
        media: {
          snapshot: '',
          assets: FILL_TEMPLATE_MEDIA.assets,
          mimeByAssetId: new Map(),
          fontFaces: [],
        },
      },
      onStatus,
      onCreatedWork,
      ...actions?.refresh,
    });
  });
  const press = async (name: string) => {
    const button = [...host.querySelectorAll('button')].find(
      (candidate) =>
        (
          candidate.getAttribute('aria-label') ??
          candidate.textContent ??
          ''
        ).trim() === name,
    );
    if (!button) throw new Error(`No button named ${name}`);
    await act(async () => button.click());
  };
  const type = async (
    element: HTMLInputElement | HTMLTextAreaElement,
    value: string,
  ) => {
    const setter = Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      'value',
    )!.set!;
    await act(async () => {
      setter.call(element, value);
      element.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  /** What each previewed frame draws (the frame renderer paints into an open shadow root). */
  const drawn = () =>
    [
      ...host.querySelectorAll(
        '.dcf-stage .dpc-host, .dcf-swipe .dpc-host, .dcf-strip .dpc-host',
      ),
    ].map((element) => element.shadowRoot?.textContent ?? '');
  return {
    host,
    executeAction,
    applied,
    onCreatedWork,
    onStatus,
    openSideChat,
    openSurface,
    press,
    type,
    drawn,
    resize: (next: boolean) => act(async () => { phone = next; onAppearance?.(); }),
  };
}

const INLINE_HERO = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR1sAAAAASUVORK5CYII=';

function bulkCsv(rows: number, empty?: number) {
  const lines = ['headline,subhead,theme,notes'];
  for (let index = 0; index < rows; index++) {
    lines.push(
      `${index === empty ? '' : `Launch ${index + 1}`},"Faster builds, row ${index + 1}.",${index % 2 ? 'Dark' : 'Light'},n/a`,
    );
  }
  return lines.join('\n');
}

async function chooseBulkFile(kit: Awaited<ReturnType<typeof mountKit>>, name: string) {
  const read = Promise.withResolvers<string>();
  const file = new File([], name, { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: () => read.promise });
  const picker = kit.host.querySelector<HTMLInputElement>('input[aria-label="Choose a rows file"]')!;
  Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
  await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
  return read;
}

describe('Design Fill', () => {
  it.each([
    { kind: 'Single', peer: false },
    { kind: 'Bulk', peer: false },
    { kind: 'Single', peer: true },
  ] as const)('$kind previews, exports and reopens canvas captions from a Home design (peer during save: $peer)', async ({ kind, peer }) => {
    const source = createFillTemplate();
    source.assets = [];
    source.parameters = [
      { kind: 'text', key: 'headline', label: 'Headline', required: true, defaultValue: 'Declared headline' },
      { kind: 'text', key: 'caption', label: 'Caption', defaultValue: 'Declared caption' },
      { kind: 'text', key: 'note', label: 'Note', defaultValue: 'Fallback note' },
    ];
    source.frames.og!.layerTree = importDesignHtml(
      (peer ? '<h1 data-design-param="headline">First headline</h1>'
        : '<h1 data-design-param="headline"><em>First headline</em></h1>')
      + '<p data-design-param="caption">Current caption</p>'
      + '<p data-design-param="caption">Second caption <em>emphasis</em></p><p data-design-param="note"></p>'
      + '<h2 data-design-param="headline"><strong>Other headline</strong><em> continues</em>'
      + '<span data-design-lock="full"> Terms</span><span data-design-param="caption"> Nested caption</span></h2>',
    );
    source.frames.portrait!.layerTree = importDesignHtml(
      '<h1 data-design-param="headline">Portrait headline</h1><p data-design-param="caption">Portrait caption</p>',
    );
    const original = JSON.stringify(source);
    const bodies = new Map([['kit', original]]);
    let current = revision;
    const [headlineId, captionId] = source.frames.og!.layerTree.roots;
    const editLayerId = (peer ? headlineId : captionId)!;
    const expectedCaption = peer ? 'Peer canvas caption' : kind === 'Single' ? 'My canvas caption' : 'Current caption';
    const saveStarted = Promise.withResolvers<void>();
    const acknowledgeSave = Promise.withResolvers<void>();
    const versions = new Map([[revision.bodyVersion, original]]);
    let notify: ((value: typeof revision) => void) | undefined;
    onTestFinished(acknowledgeSave.resolve);
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: {
        async execute(id: string, value: unknown) {
          if (id === 'artifact.get') {
            const read = ArtifactActionInputSchemasV1[id].parse(value);
            const readRevision = read.artifactId === 'kit'
              ? { ...current, bodyVersion: read.revision?.bodyVersion ?? current.bodyVersion } : revision;
            const body = read.artifactId === 'kit' ? versions.get(readRevision.bodyVersion) : bodies.get(read.artifactId);
            return { artifact: { artifactId: read.artifactId, revision: readRevision, access: 'owner', body,
              header: { kind: source.kind, title: 'Launch kit' } } };
          }
          if (id === 'artifact.update') {
            const update = ArtifactActionInputSchemasV1[id].parse(value);
            if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected inline design');
            bodies.set('kit', update.body);
            const saved = { ...current, bodyVersion: current.bodyVersion + 1 };
            versions.set(saved.bodyVersion, update.body);
            current = saved;
            saveStarted.resolve();
            if (peer) await acknowledgeSave.promise;
            return { artifactId: 'kit', revision: saved };
          }
          if (id === 'artifact.create') {
            const { body } = ArtifactActionInputSchemasV1[id].parse(value);
            if (typeof body !== 'string') throw new Error('Expected inline design');
            bodies.set('saved', body);
            return { artifactId: 'saved', revision };
          }
          throw new Error(id);
        },
      } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => Object.assign(work, source), {
      initialSelection: { frameId: 'og', layerId: editLayerId },
      templateApply: true,
      refresh: { watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; } },
      dispatch(id, input) {
        if (id === DESIGN_ACTION_IDS.templateApply || id === DESIGN_ACTION_IDS.edit || id === DESIGN_ACTION_IDS.read) {
          return designActions[id].run(input, context) as Promise<JsonValue>;
        }
        if (id === DESIGN_ACTION_IDS.exportCode) return Promise.resolve(designExportActions[id].run(input, context));
        throw new Error(id);
      },
    });
    if (kind === 'Single') {
      const canvas = kit.host.querySelector('[data-dce-placement^="og:"]');
      const layer = canvas?.shadowRoot?.querySelector<HTMLElement>(`[data-sc-layer="${editLayerId}"]`);
      expect(layer).toBeDefined();
      await act(async () => {
        layer!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, composed: true }));
        expect(layer!.getAttribute('contenteditable')).toBe('plaintext-only');
        layer!.textContent = peer ? 'Local canvas headline' : expectedCaption;
        layer!.dispatchEvent(new FocusEvent('blur'));
      });
      await saveStarted.promise;
      if (peer) {
        const latest = DesignWorkV1Schema.parse(JSON.parse(bodies.get('kit')!));
        const frame = latest.frames.og!;
        const placement = frame.layerTree.nodes[captionId!];
        if (placement?.kind !== 'element') throw new Error('Expected the caption placement');
        const text = frame.layerTree.nodes[placement.children[0]!];
        if (text?.kind !== 'text') throw new Error('Expected a caption');
        text.text = expectedCaption;
        current = { ...current, bodyVersion: current.bodyVersion + 1 };
        frame.frameRevision = current.bodyVersion;
        const body = JSON.stringify(latest);
        bodies.set('kit', body);
        versions.set(current.bodyVersion, body);
        await act(async () => notify!(current));
        await act(async () => acknowledgeSave.resolve());
        await vi.waitFor(() => expect(kit.host.querySelector('[data-dce-placement^="og:"]')
          ?.shadowRoot?.textContent).toContain(expectedCaption));
      }
      expect(bodies.get('kit')).toContain(expectedCaption);
    }
    const beforeFill = bodies.get('kit');
    await kit.press('Fill');
    if (kind === 'Single') {
      expect.soft(kit.host.querySelector<HTMLInputElement>('input[aria-label="Headline"]')?.value).toBe(peer ? 'Local canvas headline' : 'First headline');
      expect.soft(kit.host.querySelector<HTMLInputElement>('input[aria-label="Caption"]')?.value.trim()).toBe(expectedCaption);
      expect.soft(kit.host.querySelector<HTMLInputElement>('input[aria-label="Note"]')?.value).toBe('Fallback note');
      // Answering with exactly the old declaration is an edit.
      await kit.type(kit.host.querySelector<HTMLInputElement>('input[aria-label="Headline"]')!, 'Declared headline');
    } else {
      await kit.press('Bulk');
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!,
        'headline\nDeclared headline');
      await kit.press('Use rows');
    }
    const content = ['Declared headline', expectedCaption, 'Second caption', 'emphasis', 'Fallback note'];
    for (const word of content) expect.soft(kit.drawn().join()).toContain(word);
    await kit.press('Export / Code');
    const code = () => kit.host.querySelector('pre.dce-code')?.textContent ?? '';
    await vi.waitFor(() => expect(code()).toContain('Declared headline'));
    for (const word of content) expect.soft(code()).toContain(word);
    expect.soft(kit.drawn().join()).not.toContain('Other headline');
    expect.soft(code()).not.toContain('Other headline');
    await kit.press('Export / Code');
    await kit.press(kind === 'Single' ? 'Create design' : 'Create 1 slide');
    await vi.waitFor(() => expect(bodies.has('saved')).toBe(true));
    const saved = await openDesignWorkRevision(context, { serverId: 'home', artifactId: 'saved' }, revision);
    const savedFrame = Object.values(saved.work.frames).find(frame => frame.viewportId === 'og');
    for (const word of content) expect.soft(JSON.stringify(savedFrame)).toContain(word);
    const expectedHeadline = peer ? 'Declared headline' : '<em>Declared headline</em>';
    for (const frame of [Object.values(DesignWorkV1Schema.parse(JSON.parse(bodies.get('saved')!)).frames)
      .find(candidate => candidate.viewportId === 'og')!, savedFrame!]) {
      const markup = serializeDesignMarkup(frame.layerTree);
      expect.soft(markup).toContain(`<h1 data-design-param="headline">${expectedHeadline}</h1>`);
      expect.soft(markup).toContain('<strong>Declared headline</strong><em></em><span data-design-lock="full"> Terms</span>'
        + '<span data-design-param="caption"> Nested caption</span>');
    }
    const reopened = await mountKit('studio', work => Object.assign(work, saved.work));
    await reopened.press('Fill');
    expect(reopened.host.querySelector<HTMLInputElement>('input[aria-label="Headline"]')?.value).toBe('Declared headline');
    expect(bodies.get('kit')).toBe(beforeFill);
  });

  it('Bulk: keeps and applies the latest file when an earlier read finishes last', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    const first = await chooseBulkFile(kit, 'first.csv');
    const latest = await chooseBulkFile(kit, 'latest.csv');
    const headline = () => kit.host.querySelector('button[aria-label="Row 1 headline"]')?.textContent;

    await act(async () => latest.resolve('headline\nSpring launch'));
    expect(headline()).toBe('Spring launch');
    await act(async () => first.resolve('headline\nWinter launch'));

    expect(headline()).toBe('Spring launch');
    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [{ title: 'Spring launch', values: { headline: 'Spring launch' } }],
    })]);
  });

  it.each([
    { pendingHeader: 'headline', finish: 'after save' },
    { pendingHeader: 'headline', finish: 'during save' },
    { pendingHeader: 'launchTitle', finish: 'during save' },
    { pendingHeader: 'launchTitle', finish: 'new choice during save' },
  ] as const)('Bulk: reconciles a $pendingHeader file $finish when saving a rename', async ({ pendingHeader, finish }) => {
    let source = createFillTemplate();
    source.assets = [];
    source.parameters = source.parameters?.filter(parameter => parameter.kind !== 'image');
    const headlineLayer = Object.entries(source.frames.og!.layerTree.nodes).find(([, node]) =>
      node.kind === 'element' && node.attributes['data-design-param'] === 'headline')![0];
    let current = revision;
    const saveStarted = Promise.withResolvers<void>();
    const confirmSave = Promise.withResolvers<void>();
    const created: typeof source[] = [];
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          return { artifact: { artifactId: 'kit', access: 'owner', revision: current,
            header: { kind: source.kind, title: 'Launch kit' }, body: JSON.stringify(source) } };
        }
        if (id === 'artifact.update') {
          const update = ArtifactActionInputSchemasV1[id].parse(value);
          expect(update.expectedRevision).toEqual(current);
          if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected a Design snapshot write');
          saveStarted.resolve();
          await confirmSave.promise;
          source = DesignWorkV1Schema.parse(JSON.parse(update.body));
          current = { ...current, bodyVersion: current.bodyVersion + 1 };
          return { artifactId: 'kit', revision: current };
        }
        if (id === 'artifact.create') {
          const copy = ArtifactActionInputSchemasV1[id].parse(value);
          if (!('body' in copy) || typeof copy.body !== 'string') throw new Error('Expected a Design snapshot create');
          created.push(DesignWorkV1Schema.parse(JSON.parse(copy.body)));
          return { artifactId: `saved-${created.length}`, revision };
        }
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => Object.assign(work, source), {
      initialSelection: { frameId: 'og', layerId: headlineLayer },
      templateApply: true,
      async dispatch(id, value) {
        if (id !== DESIGN_ACTION_IDS.edit && id !== DESIGN_ACTION_IDS.templateApply) throw new Error(id);
        return designActions[id].run(value, context);
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    const accepted = await chooseBulkFile(kit, 'accepted.csv');
    await act(async () => accepted.resolve('headline\nKept'));
    const pending = await chooseBulkFile(kit, 'launch.csv');
    await kit.press('Design');
    const layer = (name: string) => [...kit.host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.querySelector('.t')?.textContent === name);
    if (!layer('Headline')) await act(async () => layer('Card')!.querySelector<HTMLElement>('.car')!.click());
    await act(async () => layer('Headline')!.click());
    await kit.type(kit.host.querySelector<HTMLInputElement>('[aria-label="Parameter key"]')!, 'launchTitle');
    await kit.press('Save parameter');
    await saveStarted.promise;
    if (finish !== 'after save') await act(async () => pending.resolve(`${pendingHeader}\nObsolete`));
    let expected = 'Kept';
    if (finish === 'new choice during save') {
      await kit.press('Fill');
      const latest = await chooseBulkFile(kit, 'latest.csv');
      await act(async () => latest.resolve('launchTitle\nChosen while saving'));
      expected = 'Chosen while saving';
    }
    await act(async () => confirmSave.resolve());
    expect(source.parameters).toContainEqual(expect.objectContaining({ key: 'launchTitle' }));
    if (finish === 'after save') await act(async () => pending.resolve(`${pendingHeader}\nObsolete`));
    if (finish !== 'new choice during save') await kit.press('Fill');
    await kit.press('Create 1 slide');

    const fresh = await chooseBulkFile(kit, 'fresh.csv');
    await act(async () => fresh.resolve('launchTitle\nSpring launch'));
    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([
      expect.objectContaining({ rows: [{ title: expected, values: { launchTitle: expected } }] }),
      expect.objectContaining({ rows: [{ title: 'Spring launch', values: { launchTitle: 'Spring launch' } }] }),
    ]);
    expect(created).toHaveLength(2);
    for (const [index, headline] of [expected, 'Spring launch'].entries()) {
      const nodes = Object.values(created[index]!.frames).flatMap(frame => Object.values(frame.layerTree.nodes));
      expect(nodes).toContainEqual(expect.objectContaining({ kind: 'text', text: headline }));
    }
  });

  it('Bulk: withdraws a pending replacement when starting a new batch', async () => {
    const kit = await mountKit('studio', undefined, {
      templateApply: true,
      async dispatch(id) {
        expect(id).toBe(DESIGN_ACTION_IDS.templateApply);
        return { outcomes: [{
          rowIndex: 0, status: 'created', ref: { serverId: 'home', artifactId: 'created' }, revision, title: 'Spring launch',
        }] };
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    const first = await chooseBulkFile(kit, 'first.csv');
    await act(async () => first.resolve('headline\nSpring launch'));
    await kit.press('One design per row');
    await kit.press('Create 1 design');
    const replacement = await chooseBulkFile(kit, 'replacement.csv');
    await kit.press('New batch');
    await act(async () => replacement.resolve('headline\nWinter launch'));

    expect(kit.host.querySelector('.dcf-strip')).toBeNull();
    await kit.press('Choose file');
    const fresh = await chooseBulkFile(kit, 'fresh.csv');
    await act(async () => fresh.resolve('headline\nSummer launch'));
    expect(kit.drawn().join(' ')).toContain('Summer launch');
  });

  const csvRows = 'headline,subhead\nSpring,Spring details\nSummer,Summer details';
  const importedRows = [
    { title: 'Spring', values: { headline: 'Spring', subhead: 'Spring details' } },
    { title: 'Summer', values: { headline: 'Summer', subhead: 'Summer details' } },
  ];
  const manualRows = [{ title: 'Typed by hand', values: { headline: 'Typed by hand' } }];
  const commitCell = (editor: HTMLInputElement) => act(async () =>
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));

  it.each([
    { chrome: 'studio', columns: 'with headline', csv: csvRows },
    { chrome: 'studio', columns: 'without headline', csv: 'subhead\nSpring details\nSummer details' },
    { chrome: 'touch', columns: 'with headline', csv: csvRows },
    { chrome: 'touch', columns: 'without headline', csv: 'subhead\nSpring details\nSummer details' },
  ] as const)('Bulk ($chrome): submits the typed row after a pending file $columns completes', async ({ chrome, csv }) => {
    const kit = await mountKit(chrome);
    await kit.press('Fill');
    await kit.press('Bulk');
    const pending = await chooseBulkFile(kit, 'pending.csv');
    await kit.press('Add row');
    await kit.press(chrome === 'studio' ? 'Row 1 headline' : 'Select row 1');
    const editor = () => kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]');
    await kit.type(editor()!, 'Typed by hand');
    await act(async () => pending.resolve(csv));
    const remaining = editor();
    if (remaining) await commitCell(remaining);

    const create = [...kit.host.querySelectorAll('button')].find(button => /^Create \d+ slides?$/.test(button.textContent!.trim()))!;
    await act(async () => create.click());
    expect(kit.applied).toEqual([expect.objectContaining({ rows: manualRows })]);
  });

  it('Bulk: submits a row committed before a pending file completes', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    const pending = await chooseBulkFile(kit, 'pending.csv');
    await kit.press('Add row');
    await kit.press('Row 1 headline');
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]')!;
    await kit.type(editor, 'Typed by hand');
    await commitCell(editor);
    await act(async () => pending.resolve(csvRows));

    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: manualRows })]);
  });

  it.each(['untouched', 'studio', 'touch'] as const)('Bulk (%s): shows and submits the completed file without typing', async surface => {
    const kit = await mountKit(surface === 'touch' ? 'touch' : 'studio');
    await kit.press('Fill');
    await kit.press('Bulk');
    const pending = await chooseBulkFile(kit, 'pending.csv');
    const cell = () => kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]');
    if (surface !== 'untouched') {
      await kit.press('Add row');
      await kit.press(surface === 'touch' ? 'Select row 1' : 'Row 1 headline');
      expect(cell()?.value).toBe('');
    }
    await act(async () => pending.resolve(csvRows));

    await kit.press(surface === 'touch' ? 'Select row 1' : 'Row 1 headline');
    expect(cell()?.value).toBe('Spring');
    expect(kit.host.textContent).toContain('Summer');
    await kit.press('Create 2 slides');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: importedRows })]);
  });

  it('Bulk: submits a file chosen after typing', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    const pending = await chooseBulkFile(kit, 'pending.csv');
    await kit.press('Add row');
    await kit.press('Row 1 headline');
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]')!;
    await kit.type(editor, 'Typed by hand');
    // Moving to the file picker commits the active cell before the new file is picked.
    const replace = [...kit.host.querySelectorAll('button')].find(button => button.textContent!.trim() === 'Replace file')!;
    await act(async () => replace.focus());
    await kit.press('Replace file');
    const newer = await chooseBulkFile(kit, 'newer.csv');
    await act(async () => newer.resolve(csvRows));
    await act(async () => pending.resolve('headline\nEarlier'));

    await kit.press('Create 2 slides');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: importedRows })]);
  });

  it('Bulk: submits the mapping changed while a replacement file is being read', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    const original = await chooseBulkFile(kit, 'original.csv');
    await act(async () => original.resolve('headline\nReviewed'));
    const pending = await chooseBulkFile(kit, 'pending.csv');
    await kit.press('Parameter for headline');
    const subhead = [...kit.host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      .find(option => option.querySelector('.t')?.textContent === 'Subhead')!;
    await act(async () => subhead.click());
    await act(async () => pending.resolve('headline\nFrom the file'));

    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [{ title: 'Reviewed', values: { subhead: 'Reviewed' } }],
    })]);
  });

  it('Bulk: reports a failed replacement and keeps the reviewed rows until another file is read', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    const reviewed = await chooseBulkFile(kit, 'reviewed.csv');
    await act(async () => reviewed.resolve('headline\nSpring launch'));

    const older = await chooseBulkFile(kit, 'older.csv');
    const latest = await chooseBulkFile(kit, 'unreadable.csv');
    await act(async () => latest.reject(new DOMException('The file is unavailable.', 'NotReadableError')));
    await act(async () => older.resolve('headline\nWinter launch'));

    const problem = () => kit.host.querySelector('.dcf-src [role="alert"]');
    expect(problem()?.textContent?.trim()).toBeTruthy();
    expect(kit.host.querySelector('button[aria-label="Row 1 headline"]')?.textContent).toBe('Spring launch');
    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [{ title: 'Spring launch', values: { headline: 'Spring launch' } }],
    })]);

    await kit.press('Replace file');
    const retry = await chooseBulkFile(kit, 'retry.csv');
    await act(async () => retry.resolve('headline\nSummer launch'));
    expect(problem()).toBeNull();
    expect(kit.host.querySelector('button[aria-label="Row 1 headline"]')?.textContent).toBe('Summer launch');
  });

  it('keeps unsaved Single Fill text through wide, phone and wide Studio', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    const headline = () => kit.host.querySelector<HTMLInputElement>('input[aria-label="Headline"]')!;
    await kit.type(headline(), 'Launch next Tuesday');
    await kit.resize(true);
    expect(headline().value).toBe('Launch next Tuesday');
    await kit.resize(false);
    expect(headline().value).toBe('Launch next Tuesday');
    await kit.press('Create design');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [expect.objectContaining({ values: expect.objectContaining({ headline: 'Launch next Tuesday' }) })],
    })]);
  });
  it('waits for the replacement picture before Create and Send to Social', async () => {
    const captured: unknown[] = [];
    const report = { checks: { contrast: 'passed', safeZone: 'passed', imageResolution: 'passed', altText: 'passed' }, issues: [], summary: { errors: 0, warnings: 0 } };
    const kit = await mountKit('studio', undefined, { social: true, async dispatch(id, value) {
      if (id === DESIGN_ACTION_IDS.lint) return report;
      if (id === DESIGN_ACTION_IDS.screenshot) {
        captured.push(value);
        return { artifactRef: { artifactId: 'picture', revision }, digest: 'c'.repeat(64), byteSize: 64, mime: 'image/png' };
      }
      throw new Error(id);
    } });
    await kit.press('Fill');
    const bytes = Uint8Array.from(atob(INLINE_HERO), character => character.charCodeAt(0));
    const read = Promise.withResolvers<ArrayBuffer>();
    const file = new File([bytes], 'replacement.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: () => read.promise });
    const picker = kit.host.querySelector<HTMLInputElement>('input[type="file"][aria-label="Replace Hero image"]')!;
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    const create = [...kit.host.querySelectorAll('button')].find(button => button.textContent === 'Create design')!;
    const send = [...kit.host.querySelectorAll('button')].find(button => button.textContent === 'Send to Social')!;
    expect([create.disabled, send.disabled]).toEqual([true, true]);
    const field = picker.closest('.dcf-pick')!;
    expect(field.querySelector('[role=status]')?.textContent).toBe('Reading…');

    await act(async () => read.resolve(bytes.buffer));
    expect(field.querySelector('[role=status]')).toBeNull();
    expect(field.textContent).toContain('replacement.png');
    await kit.press('Send to Social');
    await kit.press('Create design');
    const hero = { kind: 'base64', mime: 'image/png', data: INLINE_HERO };
    expect(captured).toHaveLength(3);
    expect(captured).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ filledValues: { hero } })));
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [{ title: 'Acme v0.3 is here', values: { hero } }] })]);
  });

  it('offers Fill | Design only for a parameterised Work and leaves Design mode the editor it was', async () => {
    const kit = await mountKit();
    const modes = kit.host.querySelector(
      '[role=radiogroup][aria-label="Fill or Design"]',
    );
    expect(
      [...modes!.querySelectorAll('[role=radio]')].map((item) => [
        item.textContent,
        item.getAttribute('aria-checked'),
      ]),
    ).toEqual([
      ['Fill', 'false'],
      ['Design', 'true'],
    ]);
    expect(kit.host.querySelector('.dce-rail')).not.toBeNull();
    await kit.press('Fill');
    expect(
      kit.host.querySelector('[aria-label="Fill parameters"]'),
    ).not.toBeNull();
    expect(kit.host.querySelector('.dce-rail')).toBeNull();
    await kit.press('Design');
    expect(kit.host.querySelector('.dce-rail')).not.toBeNull();
  });

  it('opens the colour picker at a typed RGB value and applies black on picker close', async () => {
    const kit = await mountKit('studio', work => {
      const accent = work.parameters?.find(parameter => parameter.key === 'accent');
      if (accent?.kind !== 'color') throw new Error('Expected accent colour');
      delete accent.swatches;
    });
    await kit.press('Fill');
    const field = kit.host.querySelector<HTMLInputElement>('input[aria-label="Accent colour"]')!;
    const well = () => kit.host.querySelector<HTMLInputElement>('input[type="color"]')!;
    await act(async () => field.focus());
    await kit.type(field, 'rgb(255, 0, 0)');
    await act(async () => field.blur());
    expect(well().value).toBe('#ff0000');

    const picker = well();
    await act(async () => {
      picker.value = '#000000';
      picker.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(field.value).toBe('rgb(255, 0, 0)');
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    expect(field.value).toBe('#000000');
    await kit.press('Create design');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [expect.objectContaining({ values: expect.objectContaining({ accent: '#000000' }) })],
    })]);
  });

  it('previews every frame with the typed value, shows the owner’s refusal, and creates the design through template/apply', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    expect(kit.drawn()).toHaveLength(3);
    expect(
      kit.drawn().every((text) => text.includes('Acme v0.3 is here')),
    ).toBe(true);
    const headline = kit.host.querySelector<HTMLInputElement>(
      'input[aria-label="Headline"]',
    )!;
    await kit.type(headline, 'Launch week');
    expect(
      kit
        .drawn()
        .every(
          (text) =>
            text.includes('Launch week') && !text.includes('Acme v0.3 is here'),
        ),
    ).toBe(true);
    await kit.press('Dark');
    await kit.type(headline, ' ');
    expect(kit.host.querySelector('[role=alert]')?.textContent).toBe(
      'Fill in this field.',
    );
    const create = [...kit.host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Create design',
    )!;
    expect(create.disabled).toBe(true);
    // The last good preview stays while the field is refused; nothing flashes empty.
    expect(kit.drawn().every((text) => text.includes('Launch week'))).toBe(
      true,
    );
    await kit.type(headline, 'Launch week');
    await kit.press('Create design');
    expect(kit.applied).toEqual([
      {
        ref: { serverId: 'home', artifactId: 'kit' },
        revision,
        title: 'Launch week',
        projectKey: 'launch',
        rows: [
          {
            title: 'Launch week',
            values: { headline: 'Launch week', theme: 'dark' },
          },
        ],
      },
    ]);
    expect(kit.onCreatedWork).toHaveBeenCalledExactlyOnceWith('created');
  });

  it('Bulk: says what to do about a value a field can’t take', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!, 'headline,accent\nLaunch,not a color');
    await kit.press('Use rows');
    expect(kit.host.querySelector('[role=alert]')?.textContent).toBe('Row 1 · Accent colour: Enter a color, like #1A73E8.');
  });

  it('Bulk: required fields follow the selected format while unbound required fields apply everywhere', async () => {
    const kit = await mountKit('studio', work => {
      work.parameters!.push(
        { key: 'storyCaption', kind: 'text', label: 'Story caption', required: true },
        { key: 'campaign', kind: 'text', label: 'Campaign', required: true },
      );
      const caption = Object.values(work.frames.story!.layerTree.nodes).find(
        node => node.kind === 'element' && node.attributes['data-design-param'] === 'subhead',
      );
      if (caption?.kind !== 'element') throw new Error('Expected the Story subhead');
      caption.attributes['data-design-param'] = 'storyCaption';
    });
    const switchFormat = async (from: string, to: string) => {
      await kit.press(`Format: ${from}`);
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find(button => button.textContent?.includes(to))!.click());
    };
    const rowProblem = () => kit.host.querySelector('[role=alert]')?.textContent;
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!,
      'headline,storyCaption,campaign\nLaunch,,Spring\nFollow-up,Read more,');
    await kit.press('Use rows');
    const starredColumns = () => [...kit.host.querySelectorAll('[role=columnheader]')]
      .filter(header => header.querySelector('[aria-label=required]')).map(header => header.textContent);
    await switchFormat('Open Graph', 'Story / Reel');
    expect(rowProblem()).toContain('Row 1 · Story caption');
    expect(starredColumns()).toContain('storyCaption*');
    await switchFormat('Story / Reel', 'Open Graph');
    expect(rowProblem()).toContain('Row 2 · Campaign');
    expect(starredColumns()).not.toContain('storyCaption*');
    expect(starredColumns()).toContain('campaign*');
    const create = [...kit.host.querySelectorAll('button')].find(button => button.textContent === 'Create 1 slide');
    expect(create?.disabled).toBe(false);
    await switchFormat('Open Graph', 'Story / Reel');
    expect(rowProblem()).toContain('Row 1 · Story caption');
  });

  it.each(['studio', 'touch'] as const)('Bulk (%s): creates and reopens one format for the next Fill', async chrome => {
    const source = createFillTemplate();
    source.assets = [];
    source.frames.og!.layerTree = importDesignHtml('<h1 data-design-param="headline">Before</h1>');
    source.frames.story!.layerTree = importDesignHtml('<p data-design-param="storyCaption" data-design-lock="full">Legal</p>');
    delete source.frames.portrait;
    delete source.nodes.portrait;
    source.nodes.kit!.children = ['og', 'story'];
    source.viewports = source.viewports.filter(viewport => viewport.id !== 'portrait');
    source.parameters = [
      { key: 'headline', kind: 'text', label: 'Headline', required: true },
      { key: 'storyCaption', kind: 'text', label: 'Story caption', required: true },
      { key: 'campaign', kind: 'text', label: 'Campaign', required: true },
    ];
    const bodies = new Map([['kit', JSON.stringify(source)]]);
    const created: string[] = [];
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
          return { artifact: { artifactId, revision, body: bodies.get(artifactId), header: { kind: source.kind, title: 'Launch kit' } } };
        }
        if (id === 'artifact.create') {
          const input = ArtifactActionInputSchemasV1[id].parse(value);
          if (!('body' in input) || typeof input.body !== 'string') throw new Error('Expected a saved Design Work');
          const artifactId = `saved-${created.length + 1}`;
          bodies.set(artifactId, input.body);
          created.push(artifactId);
          return { artifactId, revision };
        }
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const dispatch = (id: string, input: JsonValue) => {
      if (id !== DESIGN_ACTION_IDS.templateApply) throw new Error(id);
      return designActions[id].run(input, context) as Promise<JsonValue>;
    };
    const sourceKit = await mountKit(chrome, draft => Object.assign(draft, source), { templateApply: true, dispatch });
    await sourceKit.press('Fill');
    await sourceKit.press('Bulk');
    await sourceKit.press('Paste rows');
    await sourceKit.type(sourceKit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!,
      'headline,campaign\nToday,Spring');
    await sourceKit.press('Use rows');
    await sourceKit.press('Create 1 slide');
    expect(created).toHaveLength(1);
    const open = async (artifactId: string) => (await openDesignWorkRevision(context, { serverId: 'home', artifactId }, revision)).work;
    const saved = await open(created[0]!);
    const reopened = await mountKit(chrome, draft => Object.assign(draft, saved),
      { artifactId: created[0], templateApply: true, dispatch });
    await reopened.press('Fill');
    await reopened.type(reopened.host.querySelector<HTMLInputElement>('[aria-label="Headline"]')!, 'Tomorrow');
    await reopened.press('Create design');
    expect(created).toHaveLength(2);
    expect(reopened.host.querySelector('[aria-label="Campaign"]')).not.toBeNull();
    expect(reopened.host.querySelector('[aria-label="Story caption"]')).toBeNull();
    const reused = await open(created[1]!);
    expect(Object.values(Object.values(reused.frames)[0]!.layerTree.nodes))
      .toContainEqual({ kind: 'text', text: 'Tomorrow' });
  });

  it('Bulk: 500 rows mount a bounded window, a missing value names its row, an edit reapplies one row, and Create sends every row', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    const paste = kit.host.querySelector<HTMLTextAreaElement>(
      'textarea[aria-label="Rows to paste"]',
    )!;
    await kit.type(paste, bulkCsv(500, 249));
    const started = performance.now();
    await kit.press('Use rows');
    const importMs = performance.now() - started;
    expect(kit.host.textContent).toContain('500 rows · 4 columns');
    expect(kit.host.textContent).toContain('3 of 4 used');
    expect(
      [...kit.host.querySelectorAll('.dcf-map .v')].map(
        (cell) => cell.textContent,
      ),
    ).toEqual(['Headline', 'Subhead', 'Theme', 'Not used']);
    const rows = kit.host.querySelectorAll('.dcf-rows [role=row]');
    const slides = kit.host.querySelectorAll('.dcf-strip .dcf-slide');
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.length).toBeLessThanOrEqual(40);
    expect(slides.length).toBeLessThanOrEqual(40);
    expect(kit.host.querySelector('[role=alert]')?.textContent).toBe(
      'Row 250 · Headline: Fill in this field.',
    );
    const create = [...kit.host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Create 499 slides',
    )!;
    expect(create.disabled).toBe(false);

    // One edit applies one row: each application draws its frames with fresh ids from the platform's randomness.
    const ids = vi.spyOn(globalThis.crypto, 'randomUUID');
    const scroller = kit.host.querySelector<HTMLElement>('.dcf-rows')!;
    Object.defineProperty(scroller, 'scrollTop', {
      configurable: true,
      value: 249 * 42,
    });
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    const cell = kit.host.querySelector<HTMLButtonElement>(
      '[aria-label="Row 250 headline"]',
    )!;
    await act(async () => cell.click());
    const editor = kit.host.querySelector<HTMLInputElement>(
      'input[aria-label="Row 250 headline"]',
    )!;
    await kit.type(editor, 'Launch 250');
    await act(async () =>
      editor.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }),
      ),
    );
    expect(ids).toHaveBeenCalledTimes(1);
    ids.mockClear();
    // Selecting another slide or scrolling does not reapply any row.
    const slide2 = kit.host.querySelector<HTMLButtonElement>(
      'button[aria-label="Slide 2"]',
    );
    if (slide2) await act(async () => slide2.click());
    await act(async () => scroller.dispatchEvent(new Event('scroll')));
    expect(ids).not.toHaveBeenCalled();
    expect(kit.host.querySelector('[role=alert]')).toBeNull();

    expect(kit.applied).toHaveLength(0);
    await kit.press('Create 500 slides');
    expect(kit.applied).toHaveLength(1);
    const [request] = kit.applied as [
      {
        rows: { values: Record<string, unknown> }[];
        frameIds: string[];
        title: string;
      },
    ];
    expect(request.rows).toHaveLength(500);
    expect(request.rows[249]).toEqual({
      title: 'Launch 250',
      values: {
        headline: 'Launch 250',
        subhead: 'Faster builds, row 250.',
        theme: 'dark',
      },
    });
    expect(request.frameIds).toEqual(['og']);
    expect(request.title).toBe('Launch kit copy');
    // R9: the measured cost of validating and previewing 500 pasted rows (recorded, not a gate).
    console.info(`[R9] Bulk import of 500 rows: ${importMs.toFixed(0)} ms`);
  });

  it('Bulk: a row left blank previews its required text empty, beside the values the row does have', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(
      kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!,
      'headline,subhead\nFour times faster,First row.\n,Second row.',
    );
    await kit.press('Use rows');
    const [filled, blank] = [...kit.host.querySelectorAll('.dcf-strip .dcf-slide')];
    expect(blank!.classList.contains('err')).toBe(true);
    const text = (slide: Element) => slide.querySelector('.dpc-host')!.shadowRoot!.textContent;
    expect(text(filled!)).toContain('Four times faster');
    expect(text(blank!)).toContain('Second row.');
    expect(text(blank!)).not.toContain('Acme v0.3 is here');
  });

  it.each([false, true])('offers a required field in a later format (explicit switch: %s)', async (answerSwitch) => {
    let source: ReturnType<typeof createFillTemplate>;
    let saved: ReturnType<typeof createFillTemplate> | undefined;
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: {
        async execute(id: string, value: unknown) {
          if (id === 'artifact.get') {
            const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
            return { artifact: { artifactId, revision, access: 'owner', body: JSON.stringify(source),
              header: { kind: source.kind, title: 'Launch kit' } } };
          }
          if (id === 'artifact.create') {
            const { body } = ArtifactActionInputSchemasV1[id].parse(value);
            if (typeof body !== 'string') throw new Error('Expected inline design');
            saved = DesignWorkV1Schema.parse(JSON.parse(body));
            return { artifactId: 'saved', revision };
          }
          throw new Error(id);
        },
      } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => {
      source = work;
      work.assets = [];
      work.parameters = [
        { key: 'showBadge', kind: 'boolean', label: 'Show badge' },
        { key: 'badge', kind: 'text', label: 'Badge', showWhen: 'showBadge', required: true },
      ];
      work.frames.og!.layerTree = importDesignHtml('<div data-design-param="showBadge" style="display:none">OG badge</div>');
      work.frames.portrait!.layerTree = importDesignHtml('<div data-design-param="showBadge"><span data-design-param="badge"></span></div>');
      work.frames.story!.layerTree = importDesignHtml('<div data-design-param="showBadge" style="display:none">Story badge</div>');
    }, {
      templateApply: true,
      dispatch(id, input) {
        if (id !== DESIGN_ACTION_IDS.templateApply) throw new Error(id);
        return designActions[id].run(input, context) as Promise<JsonValue>;
      },
    });
    await kit.press('Fill');
    const create = [...kit.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Create design');
    expect(create?.disabled).toBe(true);
    const field = kit.host.querySelector<HTMLInputElement>('input[aria-label="Badge"]');
    expect(field).not.toBeNull();
    await kit.type(field!, 'Portrait answer');
    if (answerSwitch) await kit.press('Show badge');
    await kit.press('Create design');
    await vi.waitFor(() => expect(saved).toBeDefined());
    const format = (viewportId: string) => Object.values(saved!.frames).find(frame => frame.viewportId === viewportId)!.layerTree;
    const switchDisplay = (viewportId: string) => {
      const tree = format(viewportId);
      const node = tree.nodes[tree.roots[0]!];
      if (node?.kind !== 'element') throw new Error('Expected a switch placement');
      return node.styles.display;
    };
    expect(switchDisplay('og')).toBe(answerSwitch ? undefined : 'none');
    expect(switchDisplay('portrait')).toBeUndefined();
    expect(switchDisplay('story')).toBe(answerSwitch ? undefined : 'none');
    expect(serializeDesignMarkup(format('portrait'))).toContain('<span data-design-param="badge">Portrait answer</span>');
  });

  it('hides conditional and fully locked fields without blocking creation on their required values', async () => {
    const kit = await mountKit('studio', work => {
      const badge = work.parameters!.find(parameter => parameter.key === 'badge')!;
      Object.assign(badge, { showWhen: 'showBadge', required: true });
      delete (badge as { defaultValue?: unknown }).defaultValue;
      for (const frame of Object.values(work.frames)) {
        const node = Object.values(frame.layerTree.nodes).find(layer =>
          layer.kind === 'element' && layer.attributes['data-design-param'] === 'subhead');
        if (node?.kind === 'element') node.attributes['data-design-lock'] = 'full';
      }
      const subhead = work.parameters!.find(parameter => parameter.key === 'subhead')!;
      Object.assign(subhead, { required: true });
      delete (subhead as { defaultValue?: unknown }).defaultValue;
    });
    await kit.press('Fill');
    expect(kit.host.querySelector('[aria-label="Badge"]')).not.toBeNull();
    expect(kit.host.querySelector('[aria-label="Subhead"]')).toBeNull();
    await kit.press('Show badge');
    expect(kit.host.querySelector('[aria-label="Badge"]')).toBeNull();
    await kit.press('Create design');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [
      expect.objectContaining({ values: { showBadge: false } }),
    ] })]);
  });

  it('appends a row, fills it and creates one Work per row', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!, 'headline\nFirst slide');
    await kit.press('Use rows');
    await kit.press('Add row');
    await kit.press('Row 2 headline');
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 2 headline"]')!;
    await kit.type(editor, 'Final slide');
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await kit.press('One design per row');
    await kit.press('Create 2 designs');
    expect(kit.applied).toEqual([expect.objectContaining({ output: 'per-row', rows: [
      { title: 'First slide', values: { headline: 'First slide' } },
      { title: 'Final slide', values: { headline: 'Final slide' } },
    ] })]);
  });

  it.each(['studio', 'touch'] as const)('Bulk (%s): keeps saved Works, leaves a wrong row out with its reason, and sends only what is still missing', async chrome => {
    const work = createFillTemplate();
    work.assets = [];
    work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
    const attempts: unknown[] = [];
    const saved: unknown[] = [];
    let templateAttempts = 0;
    const kit = await mountKit(chrome, draft => Object.assign(draft, work), {
      templateApply: true,
      async dispatch(id, input) {
        expect(id).toBe(DESIGN_ACTION_IDS.templateApply);
        templateAttempts += 1;
        if (templateAttempts === 2) {
          throw new PluginError({ code: 'approval_canceled', message: 'Approval was withdrawn.', effectAttempted: false });
        }
        return designActions[DESIGN_ACTION_IDS.templateApply].run(input, {
          accountScope: { serverId: 'home', accountId: 'designer' },
          services: { actions: { async execute(action: string, value: unknown) {
            if (action === 'artifact.get') {
              return { artifact: { artifactId: 'kit', revision, body: JSON.stringify(work), header: { kind: work.kind, title: 'Launch kit' } } };
            }
            if (action !== 'artifact.create') throw new Error(action);
            const { header } = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
            attempts.push(header.title);
            if (header.title === 'Refused' && !attempts.slice(0, -1).includes('Refused')) {
              throw new PluginError({ code: 'artifact_blob_stage_unavailable', message: 'Upload expired.', effectAttempted: false });
            }
            saved.push(header.title);
            if (header.title === 'Unconfirmed') throw new PluginError({ code: 'artifact_content_unavailable' });
            return { artifactId: `saved-${saved.length}`, revision };
          } } },
        } as unknown as PluginAccountActionContext) as Promise<JsonValue>;
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!,
      'headline\nSaved\nRefused\n""\nUnconfirmed');
    await kit.press('Use rows');
    await kit.press('One design per row');
    const replacement = await chooseBulkFile(kit, 'replacement.csv');
    await kit.press('Create 3 designs');
    await act(async () => replacement.resolve('headline\nReplacement'));

    expect(saved).toEqual(['Saved', 'Unconfirmed']);
    expect(kit.host.textContent).toContain('1 design created');
    expect(kit.host.textContent).toContain('Row 2');
    expect(kit.host.textContent).toContain('Upload expired.');
    expect(kit.host.textContent).toContain('Row 4');
    expect(kit.host.querySelector('[role=alert]')?.textContent).toBe('Row 3 · Headline: Fill in this field.');
    const pendingRetryFile = await chooseBulkFile(kit, 'retry-replacement.csv');
    await kit.press('Retry 1 failed row');
    await act(async () => pendingRetryFile.resolve('headline\nReplacement during retry'));

    expect(attempts).toEqual(['Saved', 'Refused', 'Unconfirmed']);
    expect(kit.host.textContent).toContain('Approval was withdrawn.');
    expect(kit.host.textContent).toContain('1 design created');
    const resultCell = chrome === 'touch' ? 'Select row 2' : 'Row 2 headline';
    expect(kit.host.querySelector(`[aria-label="${resultCell}"]`)?.textContent).toContain('Refused');
    await kit.press('Retry 1 failed row');
    expect(attempts).toEqual(['Saved', 'Refused', 'Unconfirmed', 'Refused']);
    expect(saved).toEqual(['Saved', 'Unconfirmed', 'Refused']);
    expect(kit.host.textContent).toContain('2 designs created');
    expect(kit.host.textContent).not.toContain('Retry 1 failed row');

    await kit.press(chrome === 'touch' ? 'Select row 3' : 'Row 3 headline');
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 3 headline"]')!;
    await kit.type(editor, 'Fixed');
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await kit.press('Retry 1 failed row');
    expect(saved).toEqual(['Saved', 'Unconfirmed', 'Refused', 'Fixed']);
    expect(kit.host.textContent).toContain('3 designs created');
    expect(kit.host.querySelector('[role=alert]')).toBeNull();
    expect(kit.onCreatedWork).not.toHaveBeenCalled();
  });

  it.each(['studio', 'touch'] as const)('Bulk (%s) keeps the submitted values with the creation result', async chrome => {
    const response = Promise.withResolvers<JsonValue>();
    const kit = await mountKit(chrome, undefined, { templateApply: true, dispatch: () => response.promise });
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!, 'headline\nSubmitted');
    await kit.press('Use rows');
    await kit.press('One design per row');
    if (chrome === 'touch') await kit.press('Select row 1');
    await kit.press('Create 1 design');
    if (chrome === 'studio') await kit.press('Row 1 headline');
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]');
    if (editor && !editor.disabled) {
      await kit.type(editor, 'Unsubmitted');
      await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    }
    await act(async () => response.resolve({ works: [{ ref: { serverId: 'home', artifactId: 'created' }, revision, title: 'Submitted', frames: [] }],
      outcomes: [{ rowIndex: 0, status: 'created', ref: { serverId: 'home', artifactId: 'created' }, revision, title: 'Submitted' }] }));
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [{ title: 'Submitted', values: { headline: 'Submitted' } }] })]);
    expect(kit.host.textContent).toContain('1 design created');
    expect(kit.host.textContent).not.toContain('Unsubmitted');
  });

  it.each(['Single', 'Single with a refused edit', 'Bulk'] as const)('%s Create settles the edit still saving', async flow => {
    const work = createFillTemplate();
    work.assets = [];
    work.parameters = (work.parameters ?? []).filter(parameter => parameter.kind === 'text');
    const frameId = 'og';
    if (flow === 'Bulk') {
      delete work.frames.og!.viewportId;
      work.frames = { og: work.frames.og! };
      delete work.nodes.portrait;
      delete work.nodes.story;
      work.nodes.kit!.children = ['og'];
    }
    const logo = Object.entries(work.frames[frameId]!.layerTree.nodes)
      .find(([, node]) => node.kind === 'element' && node.attributes['data-name'] === 'Logo')!;
    const snapshots = new Map([[revision.bodyVersion, work]]);
    const outputs = new Map<string, ReturnType<typeof createFillTemplate>>();
    let current = revision;
    let refuse = true;
    const editStarted = Promise.withResolvers<void>();
    const finishEdit = Promise.withResolvers<void>();
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, input: unknown) {
        if (id === 'artifact.get') {
          const request = ArtifactActionInputSchemasV1['artifact.get'].parse(input);
          const selected = request.revision ?? current;
          const snapshot = snapshots.get(selected.bodyVersion);
          if (!snapshot) throw new Error('Artifact revision missing');
          return { artifact: { artifactId: 'kit', access: 'owner', revision: selected,
            header: { kind: work.kind, title: 'Launch kit' }, body: JSON.stringify(snapshot) } };
        }
        if (id === 'artifact.update') {
          const update = ArtifactActionInputSchemasV1['artifact.update'].parse(input);
          expect(update.expectedRevision).toEqual(current);
          if (current === revision) {
            editStarted.resolve();
            await finishEdit.promise;
            if (flow === 'Single with a refused edit') {
              throw new PluginError({ code: 'artifact_blob_stage_unavailable', message: 'Upload expired.', effectAttempted: false });
            }
          }
          current = { ...current, bodyVersion: current.bodyVersion + 1 };
          if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected a Design snapshot write');
          snapshots.set(current.bodyVersion, DesignWorkV1Schema.parse(JSON.parse(update.body)));
          return { artifactId: 'kit', revision: current };
        }
        if (id === 'artifact.create') {
          const created = ArtifactActionInputSchemasV1['artifact.create'].parse(input);
          if (created.header.title === 'Retry' && refuse) {
            refuse = false;
            throw new PluginError({ code: 'artifact_blob_stage_unavailable', message: 'Upload expired.', effectAttempted: false });
          }
          expect(outputs.has(created.header.title)).toBe(false);
          if (!('body' in created)) throw new Error('Expected a Design snapshot create');
          outputs.set(created.header.title, DesignWorkV1Schema.parse(JSON.parse(created.body)));
          return { artifactId: created.header.title, revision };
        }
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', draft => Object.assign(draft, work), {
      templateApply: true,
      initialSelection: { frameId, layerId: logo[0] },
      async dispatch(id, input) {
        if (id !== DESIGN_ACTION_IDS.templateApply && id !== DESIGN_ACTION_IDS.edit && id !== DESIGN_ACTION_IDS.read) throw new Error(id);
        return designActions[id].run(input, context) as Promise<JsonValue>;
      },
    });
    const logoCount = (snapshot: ReturnType<typeof createFillTemplate>) => Object.values(snapshot.frames)
      .flatMap(frame => Object.values(frame.layerTree.nodes))
      .filter(node => node.kind === 'text' && node.text === 'Acme').length;

    const layer = (name: string) => [...kit.host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.querySelector('.t')?.textContent === name);
    const selectLogo = async () => {
      if (!layer('Logo')) await act(async () => layer('Card')!.querySelector<HTMLElement>('.car')!.click());
      await act(async () => layer('Logo')!.click());
    };
    await selectLogo();
    const key = (name: string, shiftKey = false) => act(async () => {
      kit.host.querySelector('.dce')!.dispatchEvent(new KeyboardEvent('keydown', {
        key: name, ctrlKey: true, shiftKey, bubbles: true, cancelable: true,
      }));
    });
    const initialLogoCount = logoCount(work);
    await key('d');
    await editStarted.promise;

    await kit.press('Fill');
    if (flow === 'Bulk') {
      await kit.press('Bulk');
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!, 'headline\nSaved\nRetry');
      await kit.press('Use rows');
      await kit.press('Format: Open Graph');
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
        .find(button => button.textContent?.includes('Story / Reel'))!.click());
      await kit.press('One design per row');
      await kit.press('Create 2 designs');
    } else {
      await kit.type(kit.host.querySelector<HTMLInputElement>('input[aria-label="Headline"]')!, 'Saved');
      await kit.press('Create design');
    }
    await act(async () => finishEdit.resolve());

    if (flow === 'Single with a refused edit') {
      expect([...outputs.keys()]).toEqual([]);
      expect(kit.onStatus).toHaveBeenCalledWith('Upload expired.');
      await kit.press('Create design');
      expect([...outputs.values()].map(logoCount)).toEqual([initialLogoCount]);
      return;
    }
    expect([...outputs.keys()]).toEqual(['Saved']);
    if (flow === 'Single') {
      expect(logoCount(outputs.get('Saved')!)).toBe(initialLogoCount + 1);
      return;
    }
    expect(kit.host.textContent).toContain('Upload expired.');
    const initialSelectedLogoCount = logoCount({ ...work, frames: { [frameId]: work.frames[frameId]! } });
    expect(logoCount(outputs.get('Saved')!)).toBe(initialSelectedLogoCount + 1);

    await kit.press('Design');
    await selectLogo();
    await key('d');
    expect(logoCount(snapshots.get(current.bodyVersion)!)).toBe(initialLogoCount + 2);

    await kit.press('Fill');
    await kit.press('Retry 1 failed row');
    expect([...outputs.keys()]).toEqual(['Saved', 'Retry']);
    for (const output of outputs.values()) {
      expect(Object.values(output.frames).map(frame => frame.viewportId)).toEqual([work.viewports[2]!.id]);
    }
    expect(kit.host.textContent).toContain('2 designs created');
    expect(logoCount(outputs.get('Retry')!)).toBe(logoCount(outputs.get('Saved')!));
    expect(logoCount(snapshots.get(current.bodyVersion)!)).toBe(initialLogoCount + 2);

    const readSavedWork = async () => (await openDesignWorkRevision(context, { serverId: 'home', artifactId: 'kit' }, undefined)).work;
    await kit.press('Design');
    await key('z');
    expect(logoCount(await readSavedWork())).toBe(initialLogoCount + 1);
    await key('z', true);
    expect(logoCount(await readSavedWork())).toBe(initialLogoCount + 2);
  });

  it('keeps the Project width source on a Fill copy while the Project can be opened', async () => {
    const work = createFillTemplate();
    work.assets = [];
    delete work.parameters;
    work.viewports = [];
    for (const frame of Object.values(work.frames)) delete frame.viewportId;
    const source = { kind: work.kind, title: 'Launch kit' };
    const created: unknown[] = [];
    let lostProject = false;
    const context = {
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') return { artifact: { artifactId: 'kit', revision, header: source,
          provenance: { projectKey: 'launch', projectSourceId: 'launch-widths' }, body: JSON.stringify(work) } };
        if (id === 'projects.sources.read') return lostProject ? { ok: false, error: 'source_unavailable' } : { ok: true, source: { id: 'launch-widths' } };
        if (id !== 'artifact.create') throw new Error(id);
        const { filing } = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
        created.push(filing);
        return { artifactId: 'copy', revision };
      } } },
    } as unknown as PluginAccountActionContext;
    const apply = designActions[DESIGN_ACTION_IDS.templateApply].run;
    const input = { ref: { artifactId: 'kit', serverId: 'home' }, revision, title: 'Copy', rows: [{ values: {} }] };
    await apply({ ...input, projectKey: 'launch' }, context);
    await apply({ ...input, projectKey: 'other' }, context);
    lostProject = true;
    await apply({ ...input, projectKey: 'launch' }, context);
    expect(created).toEqual([{ projectKey: 'launch', projectSourceId: 'launch-widths' }, { projectKey: 'other' }, undefined]);
  });

  it.each(['file', 'paste'] as const)('Bulk: a phone row editor uses the replacement %s values', async source => {
    const kit = await mountKit('touch');
    const paste = async (rows: string) => {
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, rows);
      await kit.press('Use rows');
    };
    const cell = () => kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 1 headline"]')!;
    const enter = (input: HTMLInputElement) => act(async () =>
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await kit.press('Fill');
    await kit.press('Bulk');
    await paste('headline\nOriginal');
    await kit.press('Select row 1');
    await kit.type(cell(), 'Edited original');
    await enter(cell());
    await paste('[invalid');
    expect(cell().value).toBe('Edited original');
    expect(kit.host.querySelector('.dcf-prow')?.textContent).toContain('Edited original');
    await kit.press('Cancel');
    if (source === 'file') {
      const file = new File(['headline\nReplacement'], 'replacement.csv', { type: 'text/csv' });
      Object.defineProperty(file, 'text', { value: async () => 'headline\nReplacement' });
      const input = kit.host.querySelector<HTMLInputElement>('input[type=file]')!;
      Object.defineProperty(input, 'files', { value: [file] });
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })));
    } else {
      await paste('headline\nReplacement');
    }
    await kit.press('Select row 1');
    const reopened = cell();
    if (source === 'file') await act(async () => { reopened.focus(); reopened.blur(); });
    else await enter(reopened);
    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([expect.objectContaining({
      rows: [{ title: 'Replacement', values: { headline: 'Replacement' } }],
    })]);
  });

  it('starts a manual Bulk draft and hands its parameter keys to Side Chat', async () => {
    const kit = await mountKit();
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Ask agent to fill rows');
    expect(kit.openSideChat).toHaveBeenCalledWith(expect.objectContaining({
      kind: 'seed',
      seed: expect.objectContaining({ currentUiContext: expect.objectContaining({
        detail: expect.objectContaining({ parameters: expect.arrayContaining([
          expect.objectContaining({ key: 'headline', kind: 'text' }),
        ]) }),
      }) }),
    }));
    await kit.press('Add row');
    expect(kit.host.querySelector('[aria-label="Row 1 headline"]')).not.toBeNull();
    expect(kit.applied).toEqual([]);
  });

  it.each(['fixed', 'linked'] as const)('adds a format to a %s editable template', async kind => {
    let source = createFillTemplate();
    let stored = JSON.stringify(source);
    let persistedRevision = revision;
    const header = { kind: source.kind, title: 'Launch kit' };
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') return { artifact: { artifactId: 'kit', header, revision: persistedRevision, body: stored } };
        if (id === 'artifact.update') {
          const write = ArtifactActionInputSchemasV1[id].parse(value);
          expect(write.expectedRevision).toEqual(revision);
          if (!('body' in write)) throw new Error('Expected an inline Work');
          stored = write.body;
          persistedRevision = { ...persistedRevision, bodyVersion: revision.bodyVersion + 1 };
          return { artifactId: 'kit', revision: persistedRevision };
        }
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => {
      work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
      work.assets = [];
      if (kind === 'linked') {
        delete work.frames.og!.viewportId;
        work.frames = { og: work.frames.og! };
        delete work.nodes.portrait;
        delete work.nodes.story;
        work.nodes.kit!.children = ['og'];
      }
      source = work;
      stored = JSON.stringify(work);
    }, {
      dispatch: async (id, value) => {
        if (id === DESIGN_ACTION_IDS.frame || id === DESIGN_ACTION_IDS.viewports) return designActions[id].run(value, context);
        if (id === DESIGN_ACTION_IDS.read) return { header, revision: persistedRevision, work: JSON.parse(stored) };
        throw new Error(id);
      },
    });
    await kit.press('Fill');
    await kit.press('Add a format');
    if (kind === 'linked') {
      expect([...document.querySelectorAll('[role="menuitem"]')].map(item => item.textContent)).not.toContain('Story / Reel');
    }
    await kit.press('Square carousel');
    await act(async () => vi.waitFor(() => expect(kit.drawn()).toHaveLength(4)));
    const saved = DesignWorkV1Schema.parse(JSON.parse(stored));
    if (kind === 'linked') {
      expect(saved.frames).toEqual(source.frames);
      expect(saved.viewports.at(-1)).toEqual({ id: 'social-carousel-square', name: 'Square carousel', width: 1080, height: 1080 });
      return;
    }
    expect(saved.viewports).toEqual([...source.viewports,
      { id: 'social-carousel-square', name: 'Square carousel', width: 1080, height: 1080, frameOnly: true }]);
    expect(Object.values(saved.frames).find(frame => frame.viewportId === 'social-carousel-square')?.layerTree)
      .toEqual(source.frames.og?.layerTree);
    expect(saved.parameters).toEqual(source.parameters);
    expect(kit.applied).toEqual([]);
  });

  it.each(['studio', 'touch'] as const)('%s: uses the selected linked Bulk size for preview and the ordered PNG archive', async (chrome) => {
    let sourcePackage: Uint8Array;
    let savedPackage: Uint8Array | undefined;
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: {
        async execute(id: string, value: unknown, options?: ActionExecutionOptions) {
          if (id === 'artifact.get') {
            const { artifactId } = ArtifactActionInputSchemasV1[id].parse(value);
            expect(artifactId).toBe('kit');
            options?.artifactBinaryTransfer?.opened?.(artifactId, sourcePackage);
            return { artifact: { artifactId, access: 'owner', revision, header: { kind: 'design_work.v1', title: 'Launch kit' },
              body: { mime: DESIGN_PACKAGE_MIME_V1 } } };
          }
          if (id === 'artifact.create') {
            const input = ArtifactActionInputSchemasV1[id].parse(value);
            if (!input.artifactId || !('uploadHandle' in input) || !input.uploadHandle) throw new Error('Expected a packaged Design copy');
            savedPackage = options?.artifactBinaryTransfer?.consume?.({
              artifactId: input.artifactId, uploadHandle: input.uploadHandle, expectedRevision: undefined,
            })?.bytes;
            return { artifactId: input.artifactId, revision };
          }
          throw new Error(id);
        },
      } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit(chrome, work => {
      const { viewportId: _viewportId, ...linked } = work.frames.og!;
      work.frames = { og: linked };
      delete work.nodes.portrait;
      delete work.nodes.story;
      work.nodes.kit!.children = ['og'];
      work.viewports = [work.viewports[0]!, work.viewports[2]!];
      sourcePackage = encodeDesignPackageV1({ snapshot: JSON.stringify(work), assets: [FILL_TEMPLATE_HERO] });
    }, { templateApply: true, dispatch: (id, value) => {
      if (id !== DESIGN_ACTION_IDS.templateApply) throw new Error(id);
      return designActions[id].run(value, context) as Promise<JsonValue>;
    } });
    const scenes: string[] = [];
    const blob = vi.fn<(value: Blob) => string>(() => 'blob:design');
    const previousCreate = URL.createObjectURL;
    const previousRevoke = URL.revokeObjectURL;
    URL.createObjectURL = blob;
    URL.revokeObjectURL = () => undefined;
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = async function () {};
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const canvas = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage(image: HTMLImageElement) { scenes.push(decodeURIComponent(image.src)); }, fillRect() {},
    } as unknown as CanvasRenderingContext2D);
    const png = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, done, mime) {
      const bytes = new TextEncoder().encode(`${this.width}×${this.height}`);
      done(Object.assign(new Blob([bytes], { type: mime }), { arrayBuffer: async () => bytes.buffer }));
    });
    onTestFinished(() => {
      URL.createObjectURL = previousCreate;
      URL.revokeObjectURL = previousRevoke;
      HTMLImageElement.prototype.decode = decode;
      download.mockRestore();
      canvas.mockRestore();
      png.mockRestore();
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, JSON.stringify([
      { headline: 'Launch 1', hero: { kind: 'asset', assetId: FILL_TEMPLATE_HERO.assetId } },
      { headline: '' },
      { headline: 'Launch 3', hero: { kind: 'asset', assetId: FILL_TEMPLATE_HERO.assetId } },
    ]));
    await kit.press('Use rows');
    if (chrome === 'touch') {
      await kit.press('Select row 3');
    }
    const picker = chrome === 'touch'
      ? kit.host.querySelector<HTMLInputElement>('[aria-label="Edit row 3"] input[type="file"]')
      : kit.host.querySelector<HTMLInputElement>('[role="row"]:has([aria-label="Row 3 headline"]) input[type="file"]');
    expect(picker, 'row picture picker').not.toBeNull();
    const file = new File([], 'replacement.png', { type: 'image/png' });
    const read = Promise.withResolvers<ArrayBuffer>();
    Object.defineProperty(file, 'arrayBuffer', { value: () => read.promise });
    Object.defineProperty(picker!, 'files', { value: [file] });
    await act(async () => picker!.dispatchEvent(new Event('change', { bubbles: true })));
    // Only the row whose picture is being read says so.
    expect([...kit.host.querySelectorAll('.dcf-pick [role=status]')].map(status => [status.textContent, status.closest('.dcf-pick')!.contains(picker)]))
      .toEqual([['Reading…', true]]);
    if (chrome === 'studio') await kit.press('Row 3 headline');
    const titleField = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 3 headline"]')!;
    await kit.type(titleField, 'Edited launch 3');
    await act(async () => titleField.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    const createSlides = () => [...kit.host.querySelectorAll('button')].find(button => button.textContent === 'Create 2 slides');
    expect(createSlides()?.disabled).toBe(true);
    await kit.resize(chrome === 'studio');
    expect(createSlides()?.disabled).toBe(true);
    await act(async () => read.resolve(Uint8Array.from(atob(INLINE_HERO), character => character.charCodeAt(0)).buffer));
    expect(createSlides()?.disabled).toBe(false);
    await kit.resize(chrome === 'touch');
    const format = kit.host.querySelector<HTMLButtonElement>('button[aria-label^="Format:"]');
    expect(format).not.toBeNull();
    await act(async () => format!.click());
    const story = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]')]
      .find(button => button.textContent?.includes('Story / Reel'));
    expect(story).toBeDefined();
    await act(async () => story!.click());
    const previewSizes = () => [...kit.host.querySelectorAll('.dcf-strip .dcf-slide .dpc-host')]
      .map(host => host.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]'))
      .map(frame => [parseInt(frame?.style.width ?? ''), parseInt(frame?.style.height ?? '')]);
    await act(async () => vi.waitFor(() => expect(previewSizes()).toEqual([
      [1080, 1920], [1080, 1920], [1080, 1920],
    ])));
    const previewImages = [1, 3].map(index => kit.host.querySelector(`.dcf-strip [aria-label="Slide ${index}"] .dpc-host`)
      ?.shadowRoot?.querySelector('img')?.getAttribute('src'));
    expect(previewImages).toEqual([encodeBase64(FILL_TEMPLATE_HERO.bytes), INLINE_HERO].map(data => `data:image/png;base64,${data}`));
    await kit.press('Download PNGs');
    await act(async () => vi.waitFor(() => expect(download).toHaveBeenCalledOnce()));
    expect(scenes[0]).toContain('Launch 1');
    expect(scenes[1]).toContain('Edited launch 3');
    expect(scenes[0]).toContain(previewImages[0]);
    expect(scenes[1]).toContain(previewImages[1]);
    const zip = blob.mock.calls.at(-1)![0];
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(zip);
    });
    const archive = await openZipEntriesV1(new Uint8Array(bytes));
    try {
      expect(archive.entries.map(entry => entry.path)).toEqual(['1.png', '3.png']);
      for (const path of ['1.png', '3.png']) {
        expect(new TextDecoder().decode(await archive.read(path))).toBe('1080×1920');
      }
    } finally { await archive.close(); }
    expect(kit.applied).toEqual([]);
    await kit.press('Create 2 slides');
    expect(kit.applied).toEqual([expect.objectContaining({ frameIds: ['og'], viewportId: 'story' })]);
    await act(async () => vi.waitFor(() => expect(savedPackage).toBeDefined()));
    const saved = decodeDesignPackageV1(savedPackage!);
    const savedWork = DesignWorkV1Schema.parse(JSON.parse(saved.snapshot));
    const savedImages = Object.values(savedWork.frames).map(frame => {
      const hero = Object.values(frame.layerTree.nodes).find(node => node.kind === 'element' && node.tag === 'img');
      const asset = hero?.kind === 'element' && hero.assetId ? saved.assets.get(hero.assetId) : undefined;
      return asset ? `data:${asset.mime};base64,${encodeBase64(asset.bytes)}` : undefined;
    });
    expect(savedImages).toEqual(previewImages);
  });

  it.each(['studio', 'touch'] as const)('Export (%s) shows and copies the filled design, and in Bulk the selected row', async chrome => {
    const source = createFillTemplate();
    source.assets = [];
    source.parameters = source.parameters?.filter(parameter => parameter.kind !== 'image');
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string) {
        if (id !== 'artifact.get') throw new Error(id);
        return { artifact: { artifactId: 'kit', revision, body: JSON.stringify(source), header: { kind: source.kind, title: 'Launch kit' } } };
      } } },
    } as unknown as PluginAccountActionContext;
    const copied = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText: copied } }));
    const kit = await mountKit(chrome, work => Object.assign(work, source), { dispatch: (id, input) => {
      if (id !== DESIGN_ACTION_IDS.exportCode) throw new Error(id);
      return Promise.resolve(designExportActions[id].run(input, context));
    } });
    const openExport = async () => {
      if (chrome === 'touch') await kit.press('More');
      await kit.press('Export / Code');
    };
    const code = () => kit.host.querySelector('pre.dce-code')?.textContent ?? '';
    const close = async () => {
      if (chrome === 'touch') await kit.press('Close');
      else await kit.press('Export / Code');
    };

    await kit.press('Fill');
    await kit.type(kit.host.querySelector<HTMLInputElement>('[aria-label="Headline"]')!, 'Filled launch week');
    await openExport();
    await vi.waitFor(() => expect(code()).toContain('Filled launch week'));
    expect(code()).not.toContain('Acme v0.3 is here');
    await kit.press('Copy');
    expect(copied.mock.lastCall?.[0]).toContain('Filled launch week');
    // A Machine draws PDF pages from a saved design only.
    await kit.press('Image');
    expect([...kit.host.querySelectorAll('button')].map(button => button.textContent?.trim())).not.toContain('PDF');
    await close();

    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!,
      'headline,subhead\nFirst row,One\nSecond row,Two\n,Three');
    await kit.press('Use rows');
    await kit.press('Slide 2');
    await openExport();
    await vi.waitFor(() => expect(code()).toContain('Second row'));
    await kit.press('Copy');
    expect(copied.mock.lastCall?.[0]).toContain('Second row');
    expect(copied.mock.lastCall?.[0]).not.toContain('First row');
    await close();
    await kit.press('Slide 3');
    if (chrome === 'touch') await kit.press('More');
    expect([...kit.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Export / Code')?.disabled).toBe(true);
    expect(kit.applied).toEqual([]);
  });

  it.each(['checks', 'image saved', 'image refused', 'different options', 'different row'] as const)(
    'reports filled Export results for the originating preview (%s)', async scenario => {
      const source = createFillTemplate();
      const runChecks = scenario === 'checks';
      const refused = scenario === 'image refused';
      const stale = scenario === 'different row' || scenario === 'different options';
      const rendered = Promise.withResolvers<void>();
      const finish = Promise.withResolvers<void>();
      onTestFinished(finish.resolve);
      const effects: DesignRenderEffects = {
        requesterAccountId: 'designer', signal: new AbortController().signal,
        reverse: async () => { throw new Error('Use the filled preview.'); },
        open: async () => ({ artifact: { artifactId: 'kit', header: { kind: source.kind }, revision, body: JSON.stringify(source) } }),
        openRepo: async () => { throw new Error('Use the exact Artifact revision.'); },
        render: async ([frame]) => {
          rendered.resolve();
          await finish.promise;
          if (frame?.operation.kind === 'lint/geometry') return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [
            { nodeId: 'picture', bounds: { x: 30, y: 30, width: 60, height: 60 }, missingAlt: true },
          ] }] };
          if (frame && 'rasterExpression' in frame) {
            expect(frame.rasterExpression).toContain('First row');
            return { ok: true, observations: [{ kind: 'screenshot', pngBase64: INLINE_HERO }] };
          }
          throw new Error('Use the PNG renderer.');
        },
        persist: async () => {
          if (refused) throw new PluginError({ code: 'permission_denied', message: 'Image storage refused the capture.' });
          return { artifactRef: { serverId: 'home', artifactId: 'capture', revision },
            digest: 'c'.repeat(64), byteSize: 64, mime: 'image/png' };
        },
      };
      const kit = await mountKit('studio', work => {
        work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
        work.assets = [];
        work.frames.og!.layerTree = importDesignHtml(
          '<h1 data-design-param="headline">Launch</h1><img data-node-id="picture">', { repo: { issue: () => {}, frameStyles: () => {} } },
        );
        Object.assign(source, work);
      }, { dispatch: (id, value) => {
        if (id === DESIGN_ACTION_IDS.lint || id === DESIGN_ACTION_IDS.screenshot) return runDesignRenderAction(id, value, effects);
        throw new Error(id);
      } });
      await kit.press('Fill');
      await kit.press('Bulk');
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!,
        'headline,subhead\nFirst row,One\nSecond row,Two');
      await kit.press('Use rows');
      await kit.press('Export / Code');
      await kit.press('Image');
      await kit.press(runChecks ? 'Run checks' : 'Save as image');
      await rendered.promise;
      if (scenario === 'different row') await kit.press('Slide 2');
      if (scenario === 'different options') {
        const scale = kit.host.querySelector<HTMLButtonElement>('[aria-label="Image scale"] button[aria-checked="false"]')!;
        await act(async () => scale.click());
        expect(scale.getAttribute('aria-checked')).toBe('true');
      }
      await act(async () => finish.resolve());
      const message = runChecks ? 'Checks complete.' : refused ? 'Image storage refused the capture.' : 'Image saved to Artifacts.';
      if (stale) {
        const save = [...kit.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Save as image');
        expect(save?.disabled).toBe(false);
        expect(kit.host.textContent).not.toContain(message);
      } else {
        expect(kit.host.textContent).toContain(message);
      }
      if (runChecks) {
        expect(kit.host.textContent).toContain('Check again');
        expect(kit.host.textContent).toContain('Image needs non-empty alternative text.');
      }
      expect(kit.applied).toEqual([]);
    },
  );

  it('sends the filled formats in preview order to Social with matching ALT and no new Design Work', async () => {
    const source = createFillTemplate();
    const widthQueries = '@media (min-width: 1150px){.phone{display:none}} @media (max-width: 1149px){.wide{display:none}}';
    const screenshots: Array<{ viewport: { width: number; height: number }; expression: string }> = [];
    const effects: DesignRenderEffects = {
      requesterAccountId: 'designer', signal: new AbortController().signal,
      reverse: async () => { throw new Error('A saved scene cannot stand in for the filled preview.'); },
      open: async () => ({ artifact: { artifactId: 'kit', header: { kind: source.kind }, revision, body: JSON.stringify(source) } }),
      openRepo: async () => { throw new Error('Use the exact Artifact revision.'); },
      render: async ([frame]) => {
        if (frame?.operation.kind === 'lint/geometry') return { ok: true, observations: [{ kind: 'lint/geometry', nodes: [] }] };
        if (frame && 'rasterExpression' in frame) {
          screenshots.push({ viewport: frame.viewport, expression: frame.rasterExpression });
          return { ok: true, observations: [{ kind: 'screenshot', pngBase64: btoa(`capture-${screenshots.length}`) }] };
        }
        throw new Error('Use the PNG renderer.');
      },
      persist: async pngBase64 => ({ artifactRef: { serverId: 'home', artifactId: atob(pngBase64), revision },
        digest: 'c'.repeat(64), byteSize: 64, mime: 'image/png' }),
    };
    const kit = await mountKit('studio', work => {
      work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
      work.assets = [];
      // One linked design is drawn at Landscape and Story. The separate Portrait design remains pinned.
      const { viewportId: _viewportId, ...linked } = work.frames.og!;
      linked.stylesheet = widthQueries;
      linked.layerTree = importDesignHtml('<h1 data-design-param="headline">Launch</h1><p class="wide">In store only</p><p class="phone">Online only</p>');
      work.frames = { og: linked, portrait: work.frames.portrait! };
      delete work.nodes.story;
      work.nodes.kit!.children = ['og', 'portrait'];
      work.viewports = work.viewports.map(view => view.id === 'portrait' ? { ...view, frameOnly: true } : view);
      Object.assign(source, work);
    }, { social: true, dispatch: (id, value) => {
      if (id === DESIGN_ACTION_IDS.lint || id === DESIGN_ACTION_IDS.screenshot) return runDesignRenderAction(id, value, effects);
      throw new Error(id);
    } });
    await kit.press('Fill');
    await kit.type(kit.host.querySelector<HTMLInputElement>('[aria-label="Headline"]')!, 'Filled launch week');
    const sizes = [source.viewports[0]!, source.viewports[2]!, source.viewports[1]!]
      .map(({ width, height }) => ({ width, height }));
    const previewSizes = () => [...kit.host.querySelectorAll('.dcf-frames .dpc-host')]
      .map(host => host.shadowRoot?.querySelector<HTMLElement>('[data-sc-frame]'))
      .map(frame => ({ width: parseInt(frame?.style.width ?? ''), height: parseInt(frame?.style.height ?? '') }));
    expect(previewSizes()).toEqual(sizes);
    // jsdom doesn't evaluate container queries. Chromium QA exercises the actual cascade under the hosted policy.
    const computeStyle = window.getComputedStyle.bind(window);
    const hiddenStyle = document.createElement('span').style;
    hiddenStyle.display = 'none';
    const layout = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const frame = element.closest<HTMLElement>('[data-sc-frame]');
      if (frame) {
        const narrow = parseInt(frame.style.width) < 1150;
        if (element.classList.contains(narrow ? 'wide' : 'phone')) return hiddenStyle;
      }
      return computeStyle(element, pseudo);
    });
    onTestFinished(() => layout.mockRestore());
    await kit.press('Send to Social');
    await vi.waitFor(() => expect(kit.openSurface).toHaveBeenCalledOnce());
    expect(screenshots.map(({ viewport }) => viewport)).toEqual(sizes);
    expect(screenshots.every(({ expression }) => expression.includes('Filled launch week'))).toBe(true);
    expect(screenshots.slice(0, 2).map(({ expression }) => [
      expression.includes('@container (min-width: 1150px)'),
      expression.includes('In store only'),
      expression.includes('Online only'),
    ])).toEqual([[true, true, true], [true, true, true]]);
    const descriptions = ['Filled launch week. In store only', 'Filled launch week. Online only',
      expect.stringContaining('Filled launch week')];
    expect(kit.openSurface).toHaveBeenCalledWith({ pluginId: 'happier.social', localId: 'posts' }, { compose: {
      draftId: expect.any(String),
      media: source.viewports.map((_, index) => expect.objectContaining({ artifactId: `capture-${index + 1}`,
        altText: descriptions[index] })),
    } }, expect.anything());
    expect(kit.applied).toEqual([]);
  });

  it('carries a typed headline through the Inspector rename and Undo, including its picture and Social values', async () => {
    let source = createFillTemplate();
    let saved = revision;
    const headlineLayer = Object.entries(source.frames.og!.layerTree.nodes).find(([, node]) =>
      node.kind === 'element' && node.attributes['data-design-param'] === 'headline')![0];
    const kit = await mountKit('studio', work => { source = work; }, {
      initialSelection: { frameId: 'og', layerId: headlineLayer },
      social: true,
      async dispatch(id, value) {
        if (id === DESIGN_ACTION_IDS.edit) {
          const request = value as { frameId: string; operations: unknown };
          saved = { ...saved, bodyVersion: saved.bodyVersion + 1 };
          const edited = editDesignWorkLayers(source, request.frameId, DesignLayerEditV1Schema.array().parse(request.operations), saved.bodyVersion);
          source = edited.work;
          return { revision: saved, rebased: false, frameRevision: source.frames[request.frameId]!.frameRevision, result: { inverse: edited.inverse } };
        }
        if (id === DESIGN_ACTION_IDS.lint) return { checks: { contrast: 'passed', safeZone: 'passed',
          imageResolution: 'passed', altText: 'passed' }, issues: [], summary: { errors: 0, warnings: 0 } };
        if (id === DESIGN_ACTION_IDS.screenshot) return { artifactRef: { serverId: 'home', artifactId: 'capture', revision: saved },
          digest: 'c'.repeat(64), byteSize: 64, mime: 'image/png' };
        throw new Error(id);
      },
    });
    const field = (label: string) => kit.host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    await kit.press('Fill');
    await kit.type(field('Headline'), 'Draft headline');
    await kit.type(field('Subhead'), 'Keep the subhead');
    const bytes = Uint8Array.from(atob(INLINE_HERO), character => character.charCodeAt(0));
    const file = new File([bytes], 'kept.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
    const picker = field('Replace Hero image');
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));

    await kit.press('Design');
    const layer = (name: string) => [...kit.host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.querySelector('.t')?.textContent === name);
    const rename = async (layerName: string, key: string, nextLabel?: string) => {
      if (!layer(layerName)) await act(async () => layer('Card')!.querySelector<HTMLElement>('.car')!.click());
      await act(async () => layer(layerName)!.click());
      await kit.type(field('Parameter key'), key);
      if (nextLabel) await kit.type(field('Label in Fill'), nextLabel);
      await kit.press('Save parameter');
    };
    await rename('Headline', 'launchTitle', 'Launch title');
    expect(source.parameters).toContainEqual(expect.objectContaining({ key: 'launchTitle' }));
    await kit.press('Fill');
    expect(field('Launch title').value).toBe('Draft headline');
    expect(field('Subhead').value).toBe('Keep the subhead');
    expect(kit.host.textContent).toContain('kept.png');
    await kit.type(field('Launch title'), 'Edited headline');
    await kit.press('Create design');
    await kit.press('Send to Social');

    const hero = { kind: 'base64', mime: 'image/png', data: INLINE_HERO };
    const renamed = { launchTitle: 'Edited headline', subhead: 'Keep the subhead', hero };
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [expect.objectContaining({ values: renamed })] })]);
    const screenshots = kit.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.screenshot).map(([, request]) => request);
    expect(screenshots).toHaveLength(3);
    expect(screenshots).toEqual(Array.from({ length: 3 }, () => expect.objectContaining({ filledValues: renamed })));
    expect(kit.openSurface).toHaveBeenCalledOnce();

    await kit.press('Design');
    await kit.press('Undo');
    await kit.press('Fill');
    expect(field('Headline').value).toBe('Edited headline');
    await kit.press('Create design');
    expect(kit.applied.at(-1)).toEqual(expect.objectContaining({
      rows: [expect.objectContaining({ values: { headline: 'Edited headline', subhead: 'Keep the subhead', hero } })],
    }));

    await kit.press('Design');
    await rename('Headline', 'temporary');
    await rename('Subhead', 'headline');
    await rename('Headline', 'subhead');
    await kit.press('Fill');
    expect(field('Headline').value).toBe('Edited headline');
    expect(field('Subhead').value).toBe('Keep the subhead');
    await kit.press('Create design');
    expect(kit.applied.at(-1)).toEqual(expect.objectContaining({
      rows: [expect.objectContaining({ values: { subhead: 'Edited headline', headline: 'Keep the subhead', hero } })],
    }));
  });

  it.each(['Single', 'Bulk'] as const)('keeps a pending %s picture on its field through a local rename', async mode => {
    let source = createFillTemplate();
    let saved = revision;
    const kit = await mountKit('studio', work => { source = work; }, {
      async dispatch(id, value) {
        if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
        const request = value as { frameId: string; operations: unknown };
        saved = { ...saved, bodyVersion: saved.bodyVersion + 1 };
        const edited = editDesignWorkLayers(source, request.frameId, DesignLayerEditV1Schema.array().parse(request.operations), saved.bodyVersion);
        source = edited.work;
        return { revision: saved, rebased: false, frameRevision: source.frames[request.frameId]!.frameRevision, result: { inverse: edited.inverse } };
      },
    });
    const field = (label: string) => kit.host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    await kit.press('Fill');
    if (mode === 'Bulk') {
      await kit.press('Bulk');
      await kit.press('Paste rows');
      await kit.type(field('Rows to paste'), 'headline,hero\nBulk headline,');
      await kit.press('Use rows');
      await kit.press('Row 1 headline');
      const editor = field('Row 1 headline');
      await kit.type(editor, 'Edited Bulk row');
      await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    }
    const bytes = Uint8Array.from(atob(INLINE_HERO), character => character.charCodeAt(0));
    const buffer = Promise.withResolvers<ArrayBuffer>();
    const file = new File([bytes], 'pending.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: () => buffer.promise });
    const picker = field(mode === 'Bulk' ? 'Replace Row 1 hero' : 'Replace Hero image');
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    await kit.press('Design');
    const layer = (name: string) => [...kit.host.querySelectorAll<HTMLElement>('[role="treeitem"]')]
      .find(row => row.querySelector('.t')?.textContent === name);
    if (!layer('Hero image')) await act(async () => layer('Card')!.querySelector<HTMLElement>('.car')!.click());
    await act(async () => layer('Hero image')!.click());
    await kit.type(field('Parameter key'), 'launchPhoto');
    await kit.press('Save parameter');
    expect(source.parameters).toContainEqual(expect.objectContaining({ key: 'launchPhoto' }));
    await kit.press('Fill');
    await act(async () => buffer.resolve(bytes.buffer));
    if (mode === 'Single') expect(kit.host.textContent).toContain('pending.png');
    await kit.press(mode === 'Bulk' ? 'Create 1 slide' : 'Create design');
    const picture = { kind: 'base64', mime: 'image/png', data: INLINE_HERO };
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [expect.objectContaining({
      values: mode === 'Bulk' ? { headline: 'Edited Bulk row', launchPhoto: picture } : { launchPhoto: picture },
    })] })]);
  });

  it('updates Copy and Download together after a peer edits the Fill source', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    const source = createFillTemplate();
    source.assets = [];
    source.parameters = source.parameters?.filter(parameter => parameter.kind !== 'image');
    source.parameters?.push({ kind: 'text', key: 'footer', label: 'Footer', defaultValue: 'Declared footer' });
    const markup = (footer: string) => importDesignHtml(`<h1 data-design-param="headline">Before</h1><p data-design-param="footer">${footer}</p>`);
    source.frames.og!.layerTree = markup('Before the peer edit');
    const latest = { ...source, frames: { ...source.frames, og: {
      ...source.frames.og!, frameRevision: next.bodyVersion, layerTree: markup('After the peer edit'),
    } } };
    let notify: ((value: typeof revision) => void) | undefined;
    const updatedRead = Promise.withResolvers<void>();
    onTestFinished(updatedRead.resolve);
    let resultBody: string | undefined;
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: {
        async execute(id: string, value: { revision: typeof revision }) {
          if (id === 'artifact.create') {
            const result = ArtifactActionInputSchemasV1[id].parse(value);
            if (typeof result.body !== 'string') throw new Error('Expected inline design');
            resultBody = result.body;
            return { artifactId: 'peer-fill', revision };
          }
          if (id !== 'artifact.get') throw new Error(id);
          const read = ArtifactActionInputSchemasV1[id].parse(value);
          if (read.artifactId === 'peer-fill') {
            return { artifact: { artifactId: 'peer-fill', revision, body: resultBody, access: 'owner',
              header: { kind: source.kind, title: 'Filled headline' } } };
          }
          const fresh = value.revision.bodyVersion === next.bodyVersion;
          if (fresh) await updatedRead.promise;
          return { artifact: { artifactId: 'kit', revision: value.revision, body: JSON.stringify(fresh ? latest : source),
            header: { kind: source.kind, title: 'Launch kit' } } };
        },
      } },
    } as unknown as PluginAccountActionContext;
    const copied = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText: copied } }));
    const savedFile = vi.fn<(blob: Blob) => string>(() => 'blob:design');
    const { createObjectURL, revokeObjectURL } = URL;
    URL.createObjectURL = savedFile;
    URL.revokeObjectURL = () => undefined;
    const download = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    onTestFinished(() => {
      Object.assign(URL, { createObjectURL, revokeObjectURL });
      download.mockRestore();
    });
    const kit = await mountKit('studio', work => Object.assign(work, source), {
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true }),
      },
      templateApply: true,
      dispatch: (id, value) => {
        if (id === DESIGN_ACTION_IDS.templateApply) return Promise.resolve(designActions[id].run(value, context));
        if (id !== DESIGN_ACTION_IDS.exportCode) throw new Error(id);
        return Promise.resolve(designExportActions[id].run(value, context));
      },
    });
    await kit.press('Fill');
    await kit.type(kit.host.querySelector<HTMLInputElement>('[aria-label="Headline"]')!, 'Filled headline');
    await kit.press('Export / Code');
    await kit.press('Export format');
    const html = document.querySelector<HTMLButtonElement>('[role="menuitemradio"][data-format="html-css"]')!;
    await act(async () => html.click());
    const code = () => kit.host.querySelector('pre.dce-code')?.textContent ?? '';
    const footer = () => kit.host.querySelector<HTMLInputElement>('input[aria-label="Footer"]')?.value;
    expect(footer()).toBe('Before the peer edit');
    await vi.waitFor(() => expect(code()).toContain('Before the peer edit'));
    await kit.press('Copy');
    expect(copied.mock.lastCall?.[0]).toContain('Before the peer edit');
    await act(async () => notify!(next));
    expect(kit.drawn().join()).toContain('After the peer edit');
    expect(footer()).toBe('After the peer edit');
    const copy = [...kit.host.querySelectorAll('button')].find(button => button.textContent?.trim() === 'Copy');
    expect(copy?.disabled).toBe(true);
    await act(async () => updatedRead.resolve());
    await vi.waitFor(() => expect(code()).toContain('After the peer edit'));
    expect(code()).toContain('Filled headline');
    await kit.press('Copy');
    expect(copied.mock.lastCall?.[0]).toBe(code());
    await kit.press('Download');
    const standalone = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      .find(button => button.textContent?.includes('Standalone page'))!;
    await act(async () => standalone.click());
    await vi.waitFor(() => expect(download).toHaveBeenCalledOnce());
    const downloaded = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = reject;
      reader.readAsText(savedFile.mock.lastCall![0]);
    });
    expect(downloaded).toBe(code());
    const authored = JSON.stringify(latest);
    await kit.press('Export / Code');
    await kit.press('Create design');
    await vi.waitFor(() => expect(resultBody).toBeDefined());
    const saved = await openDesignWorkRevision(context, { serverId: 'home', artifactId: 'peer-fill' }, revision);
    expect(JSON.stringify(saved.work)).toContain('After the peer edit');
    expect(JSON.stringify(saved.work)).toContain('Filled headline');
    expect(JSON.stringify(latest)).toBe(authored);
  });

  it.each([
    { change: 'a renamed and relabelled field', header: 'headline', kept: true },
    { change: 'a renamed field with the same label', header: 'headline', kept: false },
    { change: 'another field removed', header: 'headline', kept: false },
    { change: 'a field added', header: 'strapline', kept: false },
    { change: 'the same fields', header: 'headline', kept: false },
  ] as const)('Bulk: reconciles a pending file when somebody else saves $change', async ({ change, header, kept }) => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    let notify!: (value: typeof revision) => void;
    let latest = createFillTemplate();
    const created: typeof latest[] = [];
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          return { artifact: { artifactId: 'kit', access: 'owner', revision: next,
            header: { kind: latest.kind, title: 'Launch kit' }, body: JSON.stringify(latest) } };
        }
        if (id === 'artifact.create') {
          const copy = ArtifactActionInputSchemasV1[id].parse(value);
          if (!('body' in copy) || typeof copy.body !== 'string') throw new Error('Expected a Design snapshot create');
          created.push(DesignWorkV1Schema.parse(JSON.parse(copy.body)));
          return { artifactId: `saved-${created.length}`, revision };
        }
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => {
      work.assets = [];
      work.parameters = work.parameters?.filter(parameter => parameter.kind !== 'image');
      latest = DesignWorkV1Schema.parse(structuredClone(work));
      if (change.startsWith('a renamed')) latest = editDesignWorkLayers(latest, 'og', [{ op: 'rename_parameter', from: 'headline', to: 'peerTitle' }], next.bodyVersion).work;
      if (change === 'a renamed and relabelled field') {
        latest.parameters = latest.parameters!.map(parameter => parameter.key === 'peerTitle' ? { ...parameter, label: 'Peer title' } : parameter);
      }
      if (change === 'another field removed') latest.parameters = latest.parameters!.filter(parameter => parameter.key !== 'badge');
      if (change === 'a field added') latest.parameters = [...latest.parameters!, { key: 'strapline', kind: 'text', label: 'Strapline', required: false, defaultValue: '' }];
    }, {
      templateApply: true,
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true }),
      },
      async dispatch(id, value) {
        if (id !== DESIGN_ACTION_IDS.templateApply) throw new Error(id);
        return designActions[id].run(value, context);
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    const accepted = await chooseBulkFile(kit, 'accepted.csv');
    await act(async () => accepted.resolve('headline,subhead\nSpring,Spring details\nSummer,Summer details'));
    const held = await chooseBulkFile(kit, 'replacement.csv');
    await act(async () => notify(next));
    await act(async () => held.resolve(`${header},subhead\nOld,Old details\nOlder,Older details\nOldest,Oldest details`));
    const rows = [...kit.host.querySelectorAll('button[aria-label^="Row "][aria-label$=" subhead"]')]
      .map(cell => cell.textContent);
    expect(rows).toEqual(kept ? ['Spring details', 'Summer details'] : ['Old details', 'Older details', 'Oldest details']);
    const headlines = kept ? ['Spring', 'Summer'] : [];
    // The accepted rows' own column follows the field to its new name.
    if (kept) expect([1, 2].map(row => kit.host.querySelector(`button[aria-label="Row ${row} headline"]`)?.textContent)).toEqual(headlines);
    const problem = () => kit.host.querySelector('.dcf-src [role="alert"]')?.textContent?.trim();
    if (kept) expect(problem()).toContain('Choose the file again.');
    else expect(problem()).toBeUndefined();
    // The file's own name for the field reaches the field it means now.
    if (!kept) expect(kit.host.querySelector(`button[aria-label="Row 1 ${header}"]`)?.textContent).toBe('Old');
    await kit.press(kept ? 'Create 2 slides' : 'Create 3 slides');
    const texts = (work: typeof latest) => Object.values(work.frames).flatMap(frame =>
      Object.values(frame.layerTree.nodes).flatMap(node => node.kind === 'text' ? [node.text] : []));
    expect(created).toHaveLength(1);
    expect(texts(created[0]!)).toEqual(expect.arrayContaining(kept ? [...headlines, ...rows] : header !== 'headline' ? rows : ['Old', 'Older', 'Oldest', ...rows]));
    const fresh = await chooseBulkFile(kit, 'fresh.csv');
    await act(async () => fresh.resolve(`${change.startsWith('a renamed') ? 'peerTitle' : 'headline'}\nChosen after reopening`));
    expect(problem()).toBeUndefined();
    await kit.press('Create 1 slide');
    expect(created).toHaveLength(2);
    expect(texts(created[1]!)).toContain('Chosen after reopening');
  });

  it('carries typed values to a field a peer renamed, and drops a pending picture whose field is gone', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    let notify: ((value: typeof revision) => void) | undefined;
    let latest = createFillTemplate();
    const kit = await mountKit('studio', work => {
      latest = editDesignWorkLayers(work, 'og', [
        { op: 'rename_parameter', from: 'headline', to: 'peerTitle' },
      ], next.bodyVersion).work;
      latest.parameters = latest.parameters!.filter(parameter => parameter.key !== 'hero');
      for (const frame of Object.values(latest.frames)) {
        for (const layer of Object.values(frame.layerTree.nodes)) {
          if (layer.kind === 'element' && layer.attributes['data-design-param'] === 'hero') {
            delete layer.attributes['data-design-param'];
          }
        }
      }
      latest = DesignWorkV1Schema.parse(latest);
    }, {
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true,
          media: { snapshot: '', assets: FILL_TEMPLATE_MEDIA.assets, mimeByAssetId: new Map(), fontFaces: [] } }),
      },
      async dispatch(id) { throw new Error(id); },
    });
    const field = (label: string) => kit.host.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[aria-label="${label}"]`)!;
    await kit.press('Fill');
    await kit.type(field('Headline'), 'Old key value');
    await kit.type(field('Subhead'), 'Still here');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(field('Rows to paste'), 'headline,subhead\nOld header,Keep the Bulk cell');
    await kit.press('Use rows');
    await kit.press('Single');
    const bytes = Uint8Array.from(atob(INLINE_HERO), character => character.charCodeAt(0));
    const buffer = Promise.withResolvers<ArrayBuffer>();
    const file = new File([bytes], 'retired.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: () => buffer.promise });
    const picker = field('Replace Hero image');
    Object.defineProperty(picker, 'files', { value: [file] });
    await act(async () => picker.dispatchEvent(new Event('change', { bubbles: true })));
    await act(async () => notify!(next));
    expect(field('Headline').value).toBe('Old key value');
    await kit.press('Create design');
    await act(async () => buffer.resolve(bytes.buffer));
    await kit.type(field('Headline'), 'Peer key value');
    await kit.press('Create design');
    await kit.press('Bulk');
    await kit.press('Create 1 slide');
    expect(kit.applied).toEqual([
      expect.objectContaining({ rows: [expect.objectContaining({ values: { peerTitle: 'Old key value', subhead: 'Still here' } })] }),
      expect.objectContaining({ rows: [expect.objectContaining({ values: { peerTitle: 'Peer key value', subhead: 'Still here' } })] }),
      expect.objectContaining({ rows: [expect.objectContaining({ values: { peerTitle: 'Old header', subhead: 'Keep the Bulk cell' } })] }),
    ]);
  });

  it('lets the person finish an omitted Bulk row against the submitted revision after a peer deletes its required field', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    let attempts = 0;
    let notify: ((value: typeof revision) => void) | undefined;
    let latest = createFillTemplate();
    const kit = await mountKit('studio', work => {
      work.parameters = work.parameters!.map(parameter => {
        if (parameter.kind !== 'text' || parameter.key !== 'badge') return parameter;
        return { kind: 'text', label: parameter.label, key: 'badge', required: true, showWhen: 'showBadge' };
      });
      for (const frame of Object.values(work.frames)) {
        const nodes = frame.layerTree.nodes;
        for (const layer of Object.values(nodes)) {
          if (layer.kind === 'element' && layer.attributes['data-design-param'] === 'badge') {
            for (const child of layer.children) delete nodes[child];
            layer.children = [];
          }
        }
      }
      latest = structuredClone(work);
      latest.parameters = latest.parameters!.filter(parameter => parameter.key !== 'badge');
      for (const frame of Object.values(latest.frames)) {
        for (const layer of Object.values(frame.layerTree.nodes)) {
          if (layer.kind === 'element' && layer.attributes['data-design-param'] === 'badge') {
            delete layer.attributes['data-design-param'];
          }
        }
      }
      latest = DesignWorkV1Schema.parse(latest);
    }, {
      templateApply: true,
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true,
          media: { snapshot: '', assets: FILL_TEMPLATE_MEDIA.assets, mimeByAssetId: new Map(), fontFaces: [] } }),
      },
      async dispatch(id) {
        expect(id).toBe(DESIGN_ACTION_IDS.templateApply);
        return { outcomes: [{
          rowIndex: 0, status: 'created', ref: { serverId: 'home', artifactId: 'created' }, revision, title: ++attempts === 1 ? 'Ready' : 'Needs badge',
        }] };
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!,
      'headline,showBadge\nReady,false\nNeeds badge,true');
    await kit.press('Use rows');
    await kit.press('One design per row');
    expect(kit.host.querySelector('[role=alert]')?.textContent).toContain('Row 2');
    await kit.press('Create 1 design');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [{
      title: 'Ready', values: { headline: 'Ready', showBadge: false },
    }] })]);
    await act(async () => notify!(next));
    expect(kit.host.querySelector('[role=alert]')?.textContent).toContain('Row 2 · Badge');
    expect(kit.host.textContent).not.toContain('Retry 1 failed row');

    await kit.press('Row 2 badge');
    const badge = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 2 badge"]')!;
    await kit.type(badge, 'In stock');
    await act(async () => badge.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(kit.host.querySelector('[role=alert]')).toBeNull();
    await kit.press('Retry 1 failed row');
    expect(kit.applied[1]).toEqual(expect.objectContaining({ revision, rows: [{
      title: 'Needs badge', values: { headline: 'Needs badge', showBadge: true, badge: 'In stock' },
    }] }));
    expect(kit.host.textContent).toContain('2 designs created');
    expect(kit.host.textContent).not.toContain('Retry 1 failed row');
  });

  it('previews and exports the same saved source used to retry a refused Bulk row', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    const source = createFillTemplate();
    source.assets = [];
    source.parameters = source.parameters?.filter(parameter => parameter.kind !== 'image');
    const markup = (footer: string) => importDesignHtml(`<h1 data-design-param="headline">A heading</h1><p>${footer}</p>`);
    source.frames.og!.layerTree = markup('Original footer');
    const renamed = editDesignWorkLayers(source, 'og', [
      { op: 'rename_parameter', from: 'headline', to: 'peerTitle' },
    ], next.bodyVersion).work;
    const latest = { ...renamed, frames: { ...renamed.frames, og: {
      ...renamed.frames.og!, layerTree: importDesignHtml('<h1 data-design-param="peerTitle">Peer default</h1><p>Peer footer</p>'),
    } } };
    let notify: ((value: typeof revision) => void) | undefined;
    let current = revision;
    const saved = new Map<string, { artifactId: string; revision: typeof revision; body: string; header: { kind: string; title: string } }>();
    const refused = vi.fn();
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: {
        async execute(id: string, value: unknown) {
          if (id === 'artifact.get') {
            const request = ArtifactActionInputSchemasV1[id].parse(value);
            if (request.artifactId !== 'kit') return { artifact: { ...saved.get(request.artifactId), access: 'owner' } };
            const selected = request.revision ?? current;
            const snapshot = selected.bodyVersion === next.bodyVersion ? latest : source;
            return { artifact: { artifactId: 'kit', access: 'owner', revision: selected, body: JSON.stringify(snapshot),
              header: { kind: snapshot.kind, title: 'Launch kit' } } };
          }
          if (id === 'artifact.create') {
            const request = ArtifactActionInputSchemasV1[id].parse(value);
            const title = request.header.title;
            if (title === 'Refused' && !refused.mock.calls.length) {
              refused();
              throw new PluginError({ code: 'artifact_blob_stage_unavailable', message: 'Upload expired.', effectAttempted: false });
            }
            expect(saved.has(title)).toBe(false);
            if (!('body' in request) || typeof request.body !== 'string') throw new Error('Expected a Design snapshot write');
            saved.set(title, { artifactId: title, revision, body: request.body, header: request.header });
            return { artifactId: title, revision };
          }
          throw new Error(id);
        },
      } },
    } as unknown as PluginAccountActionContext;
    const kit = await mountKit('studio', work => Object.assign(work, source), {
      templateApply: true,
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true }),
      },
      dispatch: (id, value) => {
        if (id === DESIGN_ACTION_IDS.exportCode) return Promise.resolve(designExportActions[id].run(value, context));
        if (id === DESIGN_ACTION_IDS.templateApply) return Promise.resolve(designActions[id].run(value, context));
        throw new Error(id);
      },
    });
    const paste = async (rows: string) => {
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, rows);
      await kit.press('Use rows');
    };
    await kit.press('Fill');
    await kit.press('Bulk');
    await paste('headline\nKept\nRefused');
    await kit.press('One design per row');
    await kit.press('Create 2 designs');
    expect([...saved.keys()]).toEqual(['Kept']);

    await act(async () => {
      current = next;
      await notify!(next);
    });
    const row = kit.host.querySelector<HTMLSpanElement>('.dcf-tr:nth-child(2) .n')!;
    expect(row.textContent).toBe('2');
    await act(async () => row.click());
    expect.soft(kit.drawn().join()).toContain('Original footer');
    expect.soft(kit.drawn().join()).not.toContain('Peer footer');
    await kit.press('Export / Code');
    const code = () => kit.host.querySelector('pre.dce-code')?.textContent ?? '';
    await vi.waitFor(() => expect(code()).toContain('Refused'));
    expect.soft(code()).toContain('Original footer');
    expect.soft(code()).not.toContain('Peer footer');
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    await kit.press('Retry 1 failed row');
    expect([...saved.keys()]).toEqual(['Kept', 'Refused']);
    const reopened = await designActions[DESIGN_ACTION_IDS.read].run({ ref: { serverId: 'home', artifactId: 'Refused' } }, context);
    expect(JSON.stringify(reopened)).toContain('Original footer');
    await paste('peerTitle\nPasted headline');
    expect(kit.drawn().join()).toContain('Peer footer');
    expect(kit.drawn().join()).toContain('Pasted headline');
    await kit.press('Create 1 design');
    expect([...saved.keys()]).toEqual(['Kept', 'Refused', 'Pasted headline']);
    const nextDesign = await designActions[DESIGN_ACTION_IDS.read].run({ ref: { serverId: 'home', artifactId: 'Pasted headline' } }, context);
    expect(JSON.stringify(nextDesign)).toContain('Pasted headline');
  });

  it('keeps the result of a running Bulk retry when a peer rename changes the draft mapping', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    const retry = Promise.withResolvers<JsonValue>();
    let notify: ((value: typeof revision) => void) | undefined;
    let latest = createFillTemplate();
    let attempts = 0;
    const kit = await mountKit('studio', work => {
      latest = editDesignWorkLayers(work, 'og', [
        { op: 'rename_parameter', from: 'headline', to: 'peerTitle' },
      ], next.bodyVersion).work;
    }, {
      templateApply: true,
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => ({ artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true,
          media: { snapshot: '', assets: FILL_TEMPLATE_MEDIA.assets, mimeByAssetId: new Map(), fontFaces: [] } }),
      },
      async dispatch(id) {
        expect(id).toBe(DESIGN_ACTION_IDS.templateApply);
        if (++attempts === 2) return retry.promise;
        return { outcomes: [{
          rowIndex: 0, status: 'failed', failure: { code: 'artifact_blob_stage_unavailable' }, title: 'Ready',
        }] };
      },
    });
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, 'headline\nReady');
    await kit.press('Use rows');
    await kit.press('One design per row');
    await kit.press('Create 1 design');
    await kit.press('Retry 1 failed row');
    expect(kit.applied[1]).toEqual(expect.objectContaining({
      revision, rows: [{ title: 'Ready', values: { headline: 'Ready' } }],
    }));
    await kit.press('Paste rows');
    const input = () => kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]');
    await kit.type(input()!, 'peerTitle\nNext draft');
    await kit.press('Use rows');
    await act(async () => notify!(next));
    await act(async () => retry.resolve({ outcomes: [{
      rowIndex: 0, status: 'created', ref: { serverId: 'home', artifactId: 'created' }, revision, title: 'Ready',
    }] }));
    expect(kit.host.textContent).toContain('1 design created');
    expect(kit.host.textContent).not.toContain('Retry 1 failed row');
    expect(input()?.value).toBe('peerTitle\nNext draft');
    await kit.press('Use rows');
    expect(input()).toBeNull();
    expect(kit.drawn().join()).toContain('Next draft');
  });

  it('keeps a pending Social send and its refusal after reopening Fill', async () => {
    const started = Promise.withResolvers<void>();
    const capture = Promise.withResolvers<never>();
    const kit = await mountKit('studio', undefined, {
      social: true,
      async dispatch(id) {
        if (id === DESIGN_ACTION_IDS.lint) return { checks: { contrast: 'passed', safeZone: 'passed',
          imageResolution: 'passed', altText: 'passed' }, issues: [], summary: { errors: 0, warnings: 0 } };
        if (id === DESIGN_ACTION_IDS.screenshot) {
          started.resolve();
          return capture.promise;
        }
        throw new Error(id);
      },
    });
    await kit.press('Fill');
    await kit.press('Send to Social');
    await started.promise;
    await kit.press('Design');
    await kit.press('Fill');
    const send = () => [...kit.host.querySelectorAll('button')]
      .find(button => ['Send to Social', 'Preparing formats…'].includes(button.textContent!.trim()));
    expect.soft(send()?.disabled).toBe(true);
    await act(async () => capture.reject(new Error('The Social capture failed.')));
    expect(kit.host.querySelector('[role="alert"]')?.textContent ?? '').toContain('The Social capture failed.');
    expect(send()?.disabled).toBe(false);
    expect(kit.openSurface).not.toHaveBeenCalled();
  });

  it('refuses to send Fill descriptions from before a queued peer refresh', async () => {
    const next = { ...revision, bodyVersion: revision.bodyVersion + 1 };
    const refreshing = Promise.withResolvers<void>();
    const resumed = Promise.withResolvers<void>();
    let notify: ((value: typeof revision) => void) | undefined;
    let latest = createFillTemplate();
    const kit = await mountKit('studio', work => {
      latest = structuredClone(work);
      latest.frames.og!.frameRevision++;
      latest.frames.og!.layerTree = importDesignHtml('<h1 data-design-param="headline">Launch</h1><p>Peer headline</p>');
    }, {
      social: true,
      refresh: {
        watchRevision: async (_id, listener) => { notify = listener; return { dispose() {} }; },
        reopen: async () => {
          refreshing.resolve();
          await resumed.promise;
          return { artifactId: 'kit', revision: next, title: 'Launch kit', work: latest, canEdit: true,
            media: { snapshot: '', assets: FILL_TEMPLATE_MEDIA.assets, mimeByAssetId: new Map(), fontFaces: [] } };
        },
      },
      async dispatch(id, value) {
        if (id === DESIGN_ACTION_IDS.lint) return { checks: { contrast: 'passed', safeZone: 'passed',
          imageResolution: 'passed', altText: 'passed' }, issues: [], summary: { errors: 0, warnings: 0 } };
        if (id === DESIGN_ACTION_IDS.screenshot) return { artifactRef: { serverId: 'home', artifactId: 'capture', revision: next },
          digest: 'c'.repeat(64), byteSize: 64, mime: 'image/png',
          ...(value as Record<string, JsonValue>) };
        throw new Error(id);
      },
    });
    await kit.press('Fill');
    await act(async () => { notify!(next); await refreshing.promise; });
    await kit.press('Send to Social');
    await act(async () => { resumed.resolve(); });
    expect(kit.executeAction.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.screenshot)).toEqual([]);
    expect(kit.openSurface).not.toHaveBeenCalled();
    await kit.press('Send to Social');
    await vi.waitFor(() => expect(kit.openSurface).toHaveBeenCalledOnce());
    expect(kit.openSurface).toHaveBeenCalledWith({ pluginId: 'happier.social', localId: 'posts' }, { compose: {
      draftId: expect.any(String), media: expect.arrayContaining([
        expect.objectContaining({ altText: expect.stringContaining('Peer headline') }),
      ]),
    } }, expect.anything());
  });

  it.each(['studio', 'touch'] as const)('Bulk (%s): resolves each visible row’s images from its own applied media', async chrome => {
    const kit = await mountKit(chrome);
    const templateData = encodeBase64(FILL_TEMPLATE_HERO.bytes);
    const second = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADUlEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    const image = (data: string) => ({ kind: 'base64', mime: 'image/png', data });
    const rows = [
      { headline: 'Template image' },
      { headline: 'First inline image', hero: image(INLINE_HERO) },
      { headline: '', hero: image(second) },
      ...Array.from({ length: 20 }, (_, index) => ({ headline: `Slide ${index + 4}` })),
    ];
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, JSON.stringify(rows));
    await kit.press('Use rows');
    const strip = kit.host.querySelector<HTMLElement>('.dcf-strip')!;
    const images = () => [1, 2, 3].map(index => strip.querySelector(`[aria-label="Slide ${index}"] .dpc-host`)
      ?.shadowRoot?.querySelector('img')?.getAttribute('src'));
    const expected = [templateData, INLINE_HERO, second].map(data => `data:image/png;base64,${data}`);
    expect(images()).toEqual(expected);
    const scroll = (left: number) => act(async () => {
      strip.scrollLeft = left;
      strip.dispatchEvent(new Event('scroll', { bubbles: true }));
    });
    await scroll(2500);
    expect(images()).toEqual([undefined, undefined, undefined]);
    await scroll(0);
    expect(images()).toEqual(expected);
  });

  it('mounts newly visible Bulk slides when the strip widens without scrolling', async () => {
    let width = 216;
    const callbacks = new Map<Element, () => void>();
    vi.stubGlobal('ResizeObserver', class {
      constructor(private readonly callback: () => void) {}
      observe(target: Element) { callbacks.set(target, this.callback); }
      disconnect() {}
    });
    const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth')!.get!;
    const size = vi.spyOn(Element.prototype, 'clientWidth', 'get').mockImplementation(function (this: Element) {
      return this.classList.contains('dcf-strip') ? width : clientWidth.call(this);
    });
    try {
      const kit = await mountKit('studio');
      await kit.press('Fill');
      await kit.press('Bulk');
      await kit.press('Paste rows');
      await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, bulkCsv(60));
      await kit.press('Use rows');
      const strip = kit.host.querySelector('.dcf-strip')!;
      const slide = (index: number) => strip.querySelector(`[aria-label="Slide ${index}"]`);
      // With the first slide aligned to the viewport, a 2808px strip would still fit within the overscan.
      // Keep the viewport between slide edges, where the newly exposed slide can fall beyond the old window.
      Object.defineProperty(strip, 'scrollLeft', { configurable: true, value: 216 * 5 });
      await act(async () => strip.dispatchEvent(new Event('scroll')));
      expect(slide(6)).not.toBeNull();
      expect(slide(18)).toBeNull();
      width = 216 * 13;
      await act(async () => callbacks.get(strip)?.());
      expect(slide(19)).not.toBeNull();
      expect(slide(60)).toBeNull();
    } finally {
      size.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('Fill (phone): Back, the surface switch and More stand in one row, and the whole Bulk form can be scrolled', async () => {
    const kit = await mountKit('touch');
    await kit.press('Fill');
    await kit.press('Bulk');
    // jsdom loads no linked stylesheet: give it the ones this page asks for.
    for (const link of kit.host.querySelectorAll<HTMLLinkElement>('link[rel=stylesheet]')) {
      const style = document.createElement('style');
      style.textContent = decodeURIComponent(link.href.slice(link.href.indexOf(',') + 1));
      kit.host.append(style);
    }
    const bar = kit.host.querySelector('.dce-ttop')!;
    expect([...bar.children].map(child => getComputedStyle(child).position)).toEqual(['relative', 'relative', 'relative']);
    const form = kit.host.querySelector('.dce-sheet[aria-label="Rows"] .dcf-body')!;
    expect(getComputedStyle(form).overflowY).toBe('auto');
  });

  it('Bulk (phone): loaded rows leave room for the drawing, and source and output open on request', async () => {
    const kit = await mountKit('touch');
    await kit.press('Fill');
    await kit.press('Bulk');
    const sheet = () => kit.host.querySelector<HTMLElement>('.dce-sheet[aria-label="Rows"]')!;
    expect(sheet().classList.contains('large')).toBe(true);
    await kit.press('Paste rows');
    await kit.type(kit.host.querySelector<HTMLTextAreaElement>('[aria-label="Rows to paste"]')!, 'headline\nFirst slide\nSecond slide');
    await kit.press('Use rows');
    expect(sheet().classList.contains('medium')).toBe(true);
    const setup = sheet().querySelector('details')!;
    expect(setup.open).toBe(false);
    expect(setup.querySelector('.dcf-prows')).toBeNull();
    await act(async () => setup.querySelector('summary')!.click());
    await vi.waitFor(() => expect(sheet().classList.contains('large')).toBe(true));
    expect(setup.open).toBe(true);
    await kit.press('Create 2 slides');
    expect(kit.applied).toHaveLength(1);
  });

  it('phone: each format has a named pager control above the Fill form', async () => {
    const kit = await mountKit('touch');
    await kit.press('Fill');
    const sheet = kit.host.querySelector(
      '.dce-sheet[aria-label="Fill parameters"]',
    );
    expect(sheet).not.toBeNull();
    expect(sheet!.querySelector('input[aria-label="Headline"]')).not.toBeNull();
    expect(kit.drawn()).toHaveLength(3);
    const pager = kit.host.querySelector('[aria-label="Format previews"]');
    expect(Array.from(pager?.querySelectorAll('button') ?? [], button => button.getAttribute('aria-label')))
      .toEqual(['Open Graph', 'Instagram Portrait', 'Story / Reel']);
    expect(pager?.querySelector('[aria-current="true"]')?.getAttribute('aria-label')).toBe('Open Graph');
    expect(
      [...sheet!.querySelectorAll('button')].some(
        (button) => button.textContent === 'Create design',
      ),
    ).toBe(true);
  });

  it.each(['studio', 'touch'] as const)('Bulk (%s): keeps an explicit empty CSV row and includes it once it is corrected', async chrome => {
    const kit = await mountKit(chrome);
    await kit.press('Fill');
    await kit.press('Bulk');
    await kit.press('Paste rows');
    const paste = kit.host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Rows to paste"]')!;
    await kit.type(paste, 'headline\r\nFirst slide\r\n""\r\n\r\nLast slide');
    await kit.press('Use rows');

    expect(kit.host.querySelector('[role=alert]')?.textContent).toEqual(expect.stringContaining('Row 2 · Headline'));
    const create = [...kit.host.querySelectorAll('button')].find(button => button.textContent === 'Create 2 slides')!;
    expect(create.disabled).toBe(false);
    expect(kit.applied).toEqual([]);

    if (chrome === 'touch') {
      expect(kit.host.querySelector('.dcf-prows')?.textContent).toContain('Headline missing');
      await kit.press('Select row 2');
    } else {
      await kit.press('Row 2 headline');
    }
    const editor = kit.host.querySelector<HTMLInputElement>('input[aria-label="Row 2 headline"]')!;
    await kit.type(editor, 'Middle slide');
    await act(async () => editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    await kit.press('Create 3 slides');
    expect(kit.applied).toEqual([expect.objectContaining({ rows: [
      { title: 'First slide', values: { headline: 'First slide' } },
      { title: 'Middle slide', values: { headline: 'Middle slide' } },
      { title: 'Last slide', values: { headline: 'Last slide' } },
    ] })]);
  });
});
