// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import { createPluginUiTestkit, createSurfaceContextFixture, type PluginUiTestkitHostHandlers } from '@happier-dev/plugin-sdk/testing';
import { createPluginUiRnwSemanticSurfaceAdapter } from '@happier-dev/plugin-ui/testing';
import { ARTIFACT_LIST_PAGE_MAX_ITEMS_V1, ArtifactActionInputSchemasV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';

import {
  DESIGN_ACTION_IDS,
  DESIGN_BLOCK_ACTION_IDS,
} from '../actions/designActionIds.js';
import { designActions } from '../actions/designActions.js';
import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { createDesignPackageAssetV1, decodeDesignPackageV1, encodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1 } from '../artifacts/designPackageV1.js';
import { designBlockActions } from '../actions/designBlockActions.js';
import { manifest } from '../manifest.js';
import { placeDesignBlock, readDesignBlockProvenance, stampDesignBlockProvenance } from '../artifacts/designBlocks.js';
import { applyDesignParameters, planDesignPlacementParameterEdit, projectDesignPlacementParameters } from '../artifacts/designParameters.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import type { DesignPackageAssetV1 } from '../artifacts/designPackageV1.js';
import { designPlacementScopedKey, DesignLayerEditBatchV1Schema, DesignWorkV1Schema, editDesignWorkLayers, restoreDesignWork, type DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { insertChoice, openInsertPanel } from '../testkit/insertPanel.js';
import { FILL_TEMPLATE_HERO } from '../testkit/fillTemplate.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { createDesignMixFixture } from '../../testkit/designMixFixture.js';
import { readDesignWorkDocument } from './designArtifactReads.js';
import { DESIGN_PAGE_LAYOUT, designFramePlacements } from './editor/designWorkProjection.js';
import { mountDesignEditor, type DesignOperationProgressV1 } from './mountDesignEditor.js';
import { watchDesignAppearance } from './designAppearance.js';

const emptyDiscussions = {
  v: 1,
  serverId: 'home',
  nextCursor: null,
  incomplete: false,
  discussions: [],
};
const frameId = 'pricing-page';
const home = (artifactId: string) => ({ serverId: 'home', artifactId });

function placed(
  work: DesignWorkV1,
  nodeId: string,
  revision: number,
  frameRevision = 1,
): DesignWorkV1 {
  const frame = work.frames[frameId]!;
  const stamped = stampDesignBlockProvenance(
    { roots: [nodeId], nodes: { [nodeId]: frame.layerTree.nodes[nodeId]! } },
    { systemId: 'acme', blockId: 'cta', revision },
  );
  return {
    ...work,
    frames: {
      ...work.frames,
      [frameId]: {
        ...frame,
        frameRevision,
        layerTree: {
          ...frame.layerTree,
          nodes: { ...frame.layerTree.nodes, [nodeId]: stamped.nodes[nodeId]! },
        },
      },
    },
  };
}

async function mount(
  work: DesignWorkV1,
  executeAction: (id: string, input: unknown, options?: { signal: AbortSignal; requestId?: string }) => Promise<unknown>,
  extra?: Partial<Parameters<typeof mountDesignEditor>[0]>,
  handlers?: PluginUiTestkitHostHandlers,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  // A desktop Studio window: the docked Insert panel, the Inspector and the canvas tools fit side by side.
  vi.stubGlobal('innerWidth', 1440);
  const host = document.createElement('div');
  document.body.append(host);
  const lifetime = new AbortController();
  const statuses: string[] = [];
  const ui = await createPluginUiTestkit({
    identity: { instanceId: 'studio', mountNonce: 'library' },
    authorPlugin: { id: manifest.id, version: manifest.version },
    surface: () => null,
    surfaceContext: createSurfaceContextFixture(),
    handlers,
    adapter: createPluginUiRnwSemanticSurfaceAdapter(),
  });
  let detach: (() => void) | undefined;
  onTestFinished(async () => {
    await act(async () => detach?.());
    lifetime.abort();
    await ui.dispose();
    host.remove();
    vi.unstubAllGlobals();
  });
  await act(async () => {
    detach = mountDesignEditor({
      element: host,
      executeAction: vi.fn(executeAction) as never,
      signal: lifetime.signal,
      serverId: 'home',
      chrome: 'studio',
      libraryPresentation: ui.context,
      appearanceSource: watchDesignAppearance({ ...ui.context, signal: lifetime.signal }),
      opened: {
        artifactId: 'work',
        revision: { headerVersion: 1, bodyVersion: 1 },
        title: 'Pricing',
        work,
      },
      canEdit: true,
      onStatus: (status) => {
        statuses.push(status);
      },
      ...extra,
    });
  });
  return { host, statuses, signal: lifetime.signal, detachEditor() {
    detach?.();
    detach = undefined;
  } };
}

const librarySheet = '[data-testid=design-save-to-library]';
const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button,[role=button]')].find(
    (element) => element.textContent?.trim() === text || element.getAttribute('aria-label') === text,
  );

it('only lists confirmed unfiled Designs the person owns under Yours', async () => {
  const work = createPricingWork();
  const header = (title: string) => ({ title, kind: DESIGN_WORK_ARTIFACT_KIND_V1 });
  const { host } = await mount(work, async id => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id !== 'artifact.list') throw new Error(id);
    return { items: [
      { artifactId: 'project', access: 'owner', filing: { projectKey: 'launch' }, header: header('Project plan') },
      { artifactId: 'personal', access: 'owner', filing: {}, header: header('Personal plan') },
      { artifactId: 'unknown', access: 'owner', header: header('Unknown filing') },
    ], nextCursor: null };
  }, {
    opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work, projectKey: 'launch' },
    readTemplate: async () => ({ work, revision: { headerVersion: 1, bodyVersion: 1 } }),
  });
  const panel = await openInsertPanel(host, 'templates');
  await vi.waitFor(() => expect(panel.textContent).toContain('Project plan'));
  await act(async () => button(panel, 'Yours')!.click());
  expect(panel.textContent).toContain('Personal plan');
  expect(panel.textContent).not.toContain('Unknown filing');
});

it.each(['all frames', 'one frame'] as const)('inserts %s from the Work that Studio previewed', async choice => {
  const fixture = await createDesignMixFixture();
  onTestFinished(() => fixture.dispose());
  fixture.titles.set('first', 'Launch kit');
  fixture.titles.set('destination', 'Destination');
  const source = fixture.rows.get('first')!;
  const secondId = 'opening';
  source.roots.push(secondId);
  source.nodes[secondId] = { kind: 'frame', title: 'Opening', children: [] };
  source.frames[secondId] = { ...source.frames.frame!, frameId: secondId };
  const signal = new AbortController().signal;
  const read = async (id: string, readSignal = signal) => {
    const opened = await readDesignWorkDocument((action, input) => fixture.executeNative(action, input), undefined, id, {}, { signal: readSignal });
    return { ...opened, artifactId: id, title: fixture.titles.get(id) ?? id, revision: opened.artifact.revision };
  };
  const opened = await read('destination');
  const { host } = await mount(opened.work, async (id, value) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id === 'artifact.list') return { items: [{ artifactId: 'first', access: 'owner', filing: {},
      header: { title: 'Launch kit', kind: DESIGN_WORK_ARTIFACT_KIND_V1 } }], nextCursor: null };
    return fixture.invoke(id, value as Parameters<typeof fixture.invoke>[1]);
  }, { opened, reopen: () => read('destination'), readTemplate: read });
  const panel = await openInsertPanel(host, 'templates');
  const tile = await vi.waitFor(() => {
    const found = insertChoice(panel, 'Launch kit');
    expect(found.disabled).toBe(false);
    return found;
  });
  await act(async () => tile.click());
  const press = choice === 'all frames' ? button(panel, 'Insert all 2')! : insertChoice(panel, 'Opening');
  const revised = structuredClone(source);
  revised.nodes.opening!.title = 'Revised opening';
  fixture.advance('first', revised);
  await act(async () => press.click());
  const saved = fixture.rows.get('destination')!;
  expect(Object.values(saved.nodes).map(node => node.title)).toEqual(
    choice === 'all frames' ? ['Main', 'Main', 'Opening'] : ['Main', 'Opening']);
});

it('fills a second inserted copy with its own headline after the first copy was edited in Studio', async () => {
  const fixture = await createDesignMixFixture();
  onTestFinished(() => fixture.dispose());
  fixture.titles.set('first', 'Launch kit');
  fixture.titles.set('destination', 'Destination');
  const template = fixture.rows.get('first')!;
  const placement = placeDesignBlock({
    id: 'hero', revision: 1, title: 'Hero',
    layerTree: importDesignHtml('<h1 data-design-param="headline">Original headline</h1>'),
    parameters: [{ key: 'headline', kind: 'text', label: 'Headline', defaultValue: 'Original headline' }],
  }, 'acme', id => id);
  template.parameters = placement.parameters;
  template.frames.frame!.layerTree = placement.layerTree;
  const signal = new AbortController().signal;
  const read = async (id: string, readSignal = signal) => {
    const opened = await readDesignWorkDocument((action, input) => fixture.executeNative(action, input), undefined, id, {}, { signal: readSignal });
    return { ...opened, artifactId: id, title: fixture.titles.get(id) ?? id, revision: opened.artifact.revision };
  };
  const reopen = () => read('destination');
  const run = async (id: string, value: unknown) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id === 'artifact.list') return { items: [{ artifactId: 'first', access: 'owner', filing: {},
      header: { title: 'Launch kit', kind: DESIGN_WORK_ARTIFACT_KIND_V1 } }], nextCursor: null };
    if (id === DESIGN_BLOCK_ACTION_IDS.list) return { blocks: [], revision: { headerVersion: 1, bodyVersion: 1 } };
    return fixture.invoke(id, value as Parameters<typeof fixture.invoke>[1]);
  };
  const initial = await reopen();
  const editor = await mount(initial.work, run, { opened: initial, reopen, readTemplate: read });
  const panel = await openInsertPanel(editor.host, 'templates');
  const launch = await vi.waitFor(() => {
    const tile = insertChoice(panel, 'Launch kit');
    expect(tile.disabled).toBe(false);
    return tile;
  });
  await act(async () => launch.click());
  await vi.waitFor(async () => expect(Object.keys((await reopen()).work.frames)).toHaveLength(2));
  await act(async () => insertChoice(panel, 'Launch kit').click());
  await vi.waitFor(async () => expect(Object.keys((await reopen()).work.frames)).toHaveLength(3));
  await act(async () => editor.detachEditor());

  const before = await reopen();
  const [first, second] = Object.keys(before.work.frames).filter(id => id !== 'frame');
  const { host } = await mount(before.work, run, {
    opened: before, reopen,
    editorOptions: { initialSelection: { frameId: first!, layerId: before.work.frames[first!]!.layerTree.roots[0] } },
  });
  const field = await vi.waitFor(() => {
    const input = host.querySelector<HTMLInputElement>('.dce-libparams input[aria-label="Headline"]');
    expect(input).not.toBeNull();
    return input!;
  });
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Edited headline');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  const text = (work: DesignWorkV1, id: string) => Object.values(work.frames[id]!.layerTree.nodes)
    .flatMap(layer => layer.kind === 'text' ? [layer.text] : []).join(' ');
  await vi.waitFor(async () => expect(text((await reopen()).work, first!)).toBe('Edited headline'));
  const saved = await reopen();
  expect(text(saved.work, second!)).toBe('Original headline');
  const result = await run(DESIGN_ACTION_IDS.templateApply, {
    ref: home('destination'), revision: saved.revision, frameIds: [second], title: 'Fill second', rows: [{ values: {} }],
  }) as { works: { ref: { artifactId: string }; frames: { frameId: string }[] }[] };
  const [created] = result.works;
  expect(text((await read(created!.ref.artifactId)).work, created!.frames[0]!.frameId)).toBe('Original headline');
});

it.each(['same field', 'another layer', 'newer choice'] as const)('settles a slow Library picture after a change to %s', async change => {
  const picture = (encoded: string) => createDesignPackageAssetV1('image/png',
    Uint8Array.from(atob(encoded), char => char.charCodeAt(0)));
  const original = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII=');
  const peer = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==');
  const local = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
  const fixture = await createDesignMixFixture({ pictures: [original, peer, local] });
  onTestFinished(() => fixture.dispose());
  const placement = placeDesignBlock({
    id: 'hero', revision: 1, title: 'Hero',
    layerTree: importDesignHtml('<img data-design-param="photo" alt="Photo">'),
    parameters: [{ key: 'photo', kind: 'image', label: 'Photo', required: false }],
  }, 'acme', id => 'placed-' + id);
  const layerId = placement.layerTree.roots[0]!;
  const placedImage = placement.layerTree.nodes[layerId]!;
  if (placedImage.kind !== 'element') throw new Error('Expected the placed picture.');
  placedImage.assetId = original.assetId;
  const start = fixture.rows.get('destination')!;
  const tree = start.frames.frame!.layerTree;
  tree.roots.push(layerId);
  Object.assign(tree.nodes, placement.layerTree.nodes);
  start.parameters = placement.parameters;
  start.assets = [original.assetId];
  const signal = new AbortController().signal;
  const reopen = async () => {
    const opened = await readDesignWorkDocument((action, input) => fixture.executeNative(action, input), {
      async read({ artifactId, revision }) { return fixture.storedBodyAt(artifactId, revision).bytes!; },
      async releaseRead() {},
      async readDesignCover() { throw new Error('Unexpected cover read'); },
      async saveDesignCover() { throw new Error('Unexpected cover write'); },
    }, 'destination', {}, { signal });
    return { ...opened, artifactId: 'destination', title: 'Destination', revision: opened.artifact.revision };
  };
  const initial = await reopen();
  let announce!: Parameters<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchRevision']>>[1];
  let localWrite: Promise<unknown> | undefined;
  const { host } = await mount(initial.work, async (id, value) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id === DESIGN_BLOCK_ACTION_IDS.list) return { blocks: [], revision: { headerVersion: 1, bodyVersion: 1 } };
    const result = fixture.invoke(id, value as Parameters<typeof fixture.invoke>[1]);
    if (id === DESIGN_ACTION_IDS.edit) localWrite = result;
    return result;
  }, {
    opened: initial, reopen,
    editorOptions: { initialSelection: { frameId: 'frame', layerId } },
    watchRevision: async (_id, changed) => { announce = changed; return { dispose() {} }; },
  });
  const slow = Promise.withResolvers<ArrayBuffer>();
  const started = Promise.withResolvers<void>();
  onTestFinished(() => slow.resolve(local.bytes.slice().buffer));
  async function pick(asset: DesignPackageAssetV1, read: () => Promise<ArrayBuffer>) {
    const picker = host.querySelector<HTMLInputElement>('.dce-libparams input[type=file]');
    expect(picker, host.querySelector('.dce-ins')?.textContent ?? '').not.toBeNull();
    const file = new File([asset.bytes.slice()], 'photo.png', { type: 'image/png' });
    Object.defineProperty(file, 'arrayBuffer', { value: read });
    Object.defineProperty(picker!, 'files', { configurable: true, value: [file] });
    await act(async () => { picker!.dispatchEvent(new Event('change', { bubbles: true })); });
  }
  await pick(local, () => { started.resolve(); return slow.promise; });
  await started.promise;
  const savedLayer = async () => (await reopen()).work.frames.frame!.layerTree.nodes[layerId];
  if (change === 'newer choice') {
    await pick(peer, async () => peer.bytes.slice().buffer);
    await vi.waitFor(async () => expect(await savedLayer()).toMatchObject({ assetId: peer.assetId }));
    localWrite = undefined;
  } else {
    await fixture.invoke(DESIGN_ACTION_IDS.edit, {
      ref: home('destination'), frameId: 'frame', expectedRevision: initial.revision,
      expectedFrameRevision: initial.work.frames.frame!.frameRevision, mutationId: 'peer-library-field',
      ...(change === 'same field'
        ? { operations: [{ op: 'set_asset', nodeId: layerId, assetId: peer.assetId }],
            image: { mime: peer.mime, data: btoa(String.fromCharCode(...peer.bytes)) } }
        : { operations: [{ op: 'set_text', nodeId: 'copy', text: 'Peer copy' }] }),
    });
    const current = await reopen();
    await act(async () => announce(current.revision));
  }
  const canvas = () => [...host.querySelectorAll('[data-dce-placement^="frame:"]')].map(entry => entry.shadowRoot);
  await vi.waitFor(() => {
    if (change === 'another layer') expect(canvas().some(root => root?.textContent?.includes('Peer copy'))).toBe(true);
    else expect(canvas().some(root => root?.querySelector('img')?.src === 'data:image/png;base64,' + btoa(String.fromCharCode(...peer.bytes)))).toBe(true);
  });
  await act(async () => slow.resolve(local.bytes.slice().buffer));
  await vi.waitFor(() => expect(localWrite || host.querySelector('.dce-libparams [role=alert]')).toBeTruthy());
  if (localWrite) await act(async () => { await localWrite; });
  const expected = change === 'another layer' ? local : peer;
  const saved = await reopen();
  expect(saved.work.frames.frame!.layerTree.nodes[layerId]).toMatchObject({ assetId: expected.assetId });
  expect(saved.media?.assets.get(expected.assetId)?.bytes).toEqual(expected.bytes);
  if (change === 'another layer') expect(saved.work.frames.frame!.layerTree.nodes.copy).toMatchObject({ text: 'Peer copy' });
  else expect(localWrite).toBeUndefined();
});

it.each(['text', 'choice', 'toggle', 'picture', 'Reset'].flatMap(field => [false, true].map(peer => ({ field, peer }))))(
  'settles a second Library $field gesture while the first saves (peer: $peer)', async ({ field, peer }) => {
    const picture = (encoded: string) => createDesignPackageAssetV1('image/png',
      Uint8Array.from(atob(encoded), char => char.charCodeAt(0)));
    const original = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aezQAAAAASUVORK5CYII=');
    const first = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLttAAAAABJRU5ErkJggg==');
    const second = picture('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC');
    const fixture = await createDesignMixFixture({ pictures: [original, first, second] });
    onTestFinished(() => fixture.dispose());
    const html = importDesignHtml('<article><h2 data-design-param="title">Original</h2><p data-design-param="choice">Original</p><p data-design-param="toggle">Badge</p><img data-design-param="photo" alt="Photo"></article>');
    const image = Object.values(html.nodes).find(layer => layer.kind === 'element' && layer.tag === 'img');
    if (image?.kind !== 'element') throw new Error('Expected the photo.');
    image.assetId = original.assetId;
    const placement = placeDesignBlock({
      id: 'hero', revision: 1, title: 'Hero', layerTree: html,
      parameters: DesignWorkV1Schema.shape.parameters.unwrap().parse([
        { key: 'title', label: 'Title', kind: 'text', defaultValue: 'Original' },
        { key: 'choice', label: 'Choice', kind: 'enum', options: ['Original', 'A', 'B', 'Peer'] },
        { key: 'toggle', label: 'Badge', kind: 'boolean', defaultValue: true },
        { key: 'photo', label: 'Photo', kind: 'image', defaultAssetId: original.assetId },
      ]),
    }, 'acme', id => 'placed-' + id);
    const rootId = placement.layerTree.roots[0]!;
    const start = fixture.rows.get('destination')!;
    const tree = start.frames.frame!.layerTree;
    tree.roots.push(rootId);
    Object.assign(tree.nodes, placement.layerTree.nodes);
    start.parameters = placement.parameters;
    start.assets = [original.assetId];
    const placementRoot = tree.nodes[rootId];
    if (placementRoot?.kind !== 'element' || !placementRoot.children[0]) throw new Error('Expected the heading.');
    const selectedId = placementRoot.children[0];
    const signal = new AbortController().signal;
    const reopen = async () => {
      const opened = await readDesignWorkDocument((action, input) => fixture.executeNative(action, input), {
        async read({ artifactId, revision }) { return fixture.storedBodyAt(artifactId, revision).bytes!; },
        async releaseRead() {},
        async readDesignCover() { throw new Error('Unexpected cover read'); },
        async saveDesignCover() { throw new Error('Unexpected cover write'); },
      }, 'destination', {}, { signal });
      return { ...opened, artifactId: 'destination', title: 'Destination', revision: opened.artifact.revision };
    };
    const initial = await reopen();
    const firstSaved = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    onTestFinished(release.resolve);
    let writes = 0;
    const status = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const statuses = () => status.mock.calls.map(([message]) => message).filter(Boolean);
    const { host } = await mount(initial.work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { blocks: [], revision: { headerVersion: 1, bodyVersion: 1 } };
      const held = id === DESIGN_ACTION_IDS.edit && ++writes === 1;
      const result = await fixture.invoke(id, value as Parameters<typeof fixture.invoke>[1]);
      if (held) {
        firstSaved.resolve();
        await release.promise;
      }
      return result;
    }, { opened: initial, reopen, onStatus: status, editorOptions: { initialSelection: { frameId: 'frame', layerId: selectedId } } });

    const key = designPlacementScopedKey(field === 'choice' || field === 'toggle' ? field : field === 'picture' ? 'photo' : 'title', rootId);
    const valueOf = (work: DesignWorkV1) => {
      const value = projectDesignPlacementParameters(work, 'frame', rootId)
        .find(({ parameter }) => parameter.key === key)?.value;
      return typeof value === 'object' && value?.kind === 'asset' ? value.assetId : value;
    };
    const originalValue = valueOf(initial.work);
    const a = field === 'toggle' ? false : field === 'picture' ? first.assetId : 'A';
    const b = field === 'toggle' ? true : field === 'picture' ? second.assetId : field === 'Reset' ? originalValue : 'B';
    const peerValue = field === 'toggle' ? true : field === 'picture' ? original.assetId : 'Peer';
    const row = () => host.querySelector<HTMLElement>(`[data-library-parameter="${key}"]`)!;
    const press = async (gesture: 'A' | 'B') => {
      if (field === 'choice') {
        button(row(), gesture)!.click();
      } else if (field === 'toggle') {
        row().querySelector<HTMLButtonElement>('[role=switch]')!.click();
      } else if (field === 'picture') {
        const asset = gesture === 'A' ? first : second;
        const picker = row().querySelector<HTMLInputElement>('input[type=file]')!;
        const file = new File([asset.bytes.slice()], 'photo.png', { type: 'image/png' });
        Object.defineProperty(file, 'arrayBuffer', { value: async () => asset.bytes.slice().buffer });
        Object.defineProperty(picker, 'files', { configurable: true, value: [file] });
        picker.dispatchEvent(new Event('change', { bubbles: true }));
      } else if (field === 'Reset' && gesture === 'B') {
        const reset = button(row(), 'Reset Title');
        expect(reset, 'Reset is available for the pending local override').toBeDefined();
        reset!.click();
      } else {
        const input = row().querySelector<HTMLInputElement>('input[aria-label=Title]')!;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, gesture);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
      }
    };
    const canvasPicture = () => host.querySelector('[data-dce-placement^="frame:"]')
      ?.shadowRoot?.querySelector('img')?.getAttribute('src');
    const pictureUrl = (asset: DesignPackageAssetV1) => 'data:image/png;base64,' + btoa(String.fromCharCode(...asset.bytes));
    await act(() => press('A'));
    await firstSaved.promise;
    const savedA = await reopen();
    expect(valueOf(savedA.work)).toEqual(a);
    if (field === 'picture') expect.soft(canvasPicture(), 'the first pending Library picture').toBe(pictureUrl(first));

    if (peer) {
      const { operations, asset } = planDesignPlacementParameterEdit(savedA.work, 'frame', rootId, key,
        field === 'picture' ? { kind: 'base64', mime: original.mime, data: btoa(String.fromCharCode(...original.bytes)) } : peerValue, savedA.media);
      await fixture.invoke(DESIGN_ACTION_IDS.edit, {
        ref: home('destination'), frameId: 'frame', expectedRevision: savedA.revision,
        expectedFrameRevision: savedA.work.frames.frame!.frameRevision, mutationId: 'peer-between-library-edits',
        operations,
        ...(asset ? { image: { mime: asset.mime, data: btoa(String.fromCharCode(...asset.bytes)) } } : {}),
      });
      expect(valueOf((await reopen()).work)).toEqual(peerValue);
    }
    await act(() => press('B'));
    if (field === 'picture') expect.soft(canvasPicture(), 'the second pending Library picture').toBe(pictureUrl(second));
    expect(writes).toBe(1);
    await act(async () => release.resolve());

    if (peer) {
      await vi.waitFor(() => expect(host.querySelector('.dce-libparams [role=alert]') ?? statuses()[0]).toBeTruthy());
      const saved = await reopen();
      expect(valueOf(saved.work)).toEqual(peerValue);
      expect(saved.revision.bodyVersion).toBe(savedA.revision.bodyVersion + 1);
      if (field === 'picture') {
        expect(canvasPicture()).toBe(pictureUrl(original));
        expect(saved.media?.assets.get(original.assetId)?.bytes).toEqual(original.bytes);
        const retry = status.mock.lastCall?.[1];
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        const retried = await reopen();
        expect(valueOf(retried.work)).toBe(second.assetId);
        expect(retried.media?.assets.get(second.assetId)?.bytes).toEqual(second.bytes);
        expect(canvasPicture()).toBe(pictureUrl(second));
      }
      return;
    }
    await vi.waitFor(async () => expect(valueOf((await reopen()).work)).toEqual(b));
    expect((await reopen()).revision.bodyVersion).toBe(savedA.revision.bodyVersion + 1);
    expect(host.querySelector('.dce-libparams [role=alert]')).toBeNull();
    expect(statuses()).toEqual([]);
    for (const previous of [a, originalValue]) {
      await act(async () => {
        const undo = button(host, 'Undo')!;
        expect(undo.disabled).toBe(false);
        undo.click();
      });
      await vi.waitFor(async () => expect(valueOf((await reopen()).work)).toEqual(previous));
    }
  },
);

describe('A template put into the design', () => {
  it('goes back and forth with Undo and Redo like the layers added around it', async () => {
    const start = createPricingWork();
    const versions: DesignWorkV1[] = [start];
    const head = () => ({ headerVersion: 1, bodyVersion: versions.length });
    const saved = (work: DesignWorkV1) => { versions.push(work); return { artifactId: 'work', revision: head() }; };
    const { host, statuses } = await mount(start, async (id, value) => {
      const request = value as { bodyVersion: number; frameId: string; operations: unknown };
      const current = versions.at(-1)!;
      const next = versions.length + 1;
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'launch', access: 'owner', filing: {},
        header: { title: 'Launch kit', kind: DESIGN_WORK_ARTIFACT_KIND_V1 } }], nextCursor: null };
      if (id === DESIGN_ACTION_IDS.restore) return saved(restoreDesignWork(current, versions[request.bodyVersion - 1]!, next));
      if (id === DESIGN_ACTION_IDS.frame) {
        const page = current.nodes[frameId]!;
        return { ...saved({ ...current, roots: [...current.roots, 'launch-page'], nodes: { ...current.nodes, 'launch-page': { ...page, children: [] } },
          frames: { ...current.frames, 'launch-page': { ...current.frames[frameId]!, frameId: 'launch-page', frameRevision: next } } }), frameIds: ['launch-page'] };
      }
      if (id === DESIGN_ACTION_IDS.edit) {
        const edited = editDesignWorkLayers(current, request.frameId, DesignLayerEditBatchV1Schema.parse(request.operations), next);
        return { ...saved(edited.work), rebased: false, frameRevision: edited.work.frames[request.frameId]!.frameRevision, result: { inverse: edited.inverse } };
      }
      throw new Error(id);
    }, {
      readTemplate: async () => ({ work: start, revision: { headerVersion: 1, bodyVersion: 1 } }),
      reopen: async () => ({ artifactId: 'work', revision: head(), title: 'Pricing', work: versions.at(-1)! }),
    });
    const layers = () => Object.keys(versions.at(-1)!.frames[frameId]!.layerTree.nodes).length;
    const templateIn = () => 'launch-page' in versions.at(-1)!.frames;
    const press = (name: 'Undo' | 'Redo') => act(async () => {
      const control = host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
      expect(control.disabled).toBe(false);
      control.click();
    });
    const before = layers();
    await act(async () => insertChoice(await openInsertPanel(host, 'icons'), 'Rectangle').click());
    expect(layers()).toBe(before + 1);
    const panel = await openInsertPanel(host, 'templates');
    const launch = await vi.waitFor(() => {
      const tile = insertChoice(panel, 'Launch kit');
      expect(tile.disabled).toBe(false);
      return tile;
    });
    await act(async () => launch.click());
    const every = button(panel, `Insert all ${Object.keys(start.frames).length}`);
    if (every) await act(async () => every.click());
    expect(templateIn()).toBe(true);
    expect(panel.querySelector('[role=status]')?.textContent).toContain('Added Launch kit.');

    await press('Undo');
    expect(templateIn()).toBe(false);
    expect(panel.querySelector('[role=status]')?.textContent).toBe('');
    expect(statuses.at(-1)).toBe('');
    await press('Undo');
    expect(layers()).toBe(before);
    await press('Redo');
    expect(layers()).toBe(before + 1);
    await press('Redo');
    expect(templateIn()).toBe(true);
  });
});

it('places a picture dropped on a frame where it was dropped', async () => {
  const work = createPricingWork();
  const edits: unknown[] = [];
  const { host } = await mount(work, async (id, value) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id !== DESIGN_ACTION_IDS.edit) throw new Error(id);
    edits.push(value);
    return new Promise(() => {});
  });
  const canvas = host.querySelector('.dce-canvas')!;
  const [x, y, zoom] = /translate(?:3d)?\(([-\d.]+)px, ?([-\d.]+)px.*scale\(([-\d.]+)\)/u
    .exec(host.querySelector<HTMLElement>('.dce-world')!.style.transform)!.slice(1).map(Number) as [number, number, number];
  const at = designFramePlacements(work, work.roots.find(id => work.nodes[id]!.children.includes(frameId)) ?? null).find(placement => placement.frameId === frameId)!;
  const drag = async (type: string, types: string[], files: File[]) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x + (at.x + 30) * zoom, clientY: y + (at.y + 50) * zoom });
    Object.defineProperty(event, 'dataTransfer', { value: { types, files, dropEffect: 'none' } });
    await act(async () => { canvas.dispatchEvent(event); });
    return event.defaultPrevented;
  };
  // A layer dragged from the Layers list is not a file.
  expect(await drag('dragover', ['text/plain'], [])).toBe(false);
  expect(await drag('dragover', ['Files'], [])).toBe(true);
  await drag('drop', ['Files'], [new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGO4MSXiSJ4TQ56T4pIYcwAqkQVBjz5ZkAAAAABJRU5ErkJggg==', 'base64')], 'poster.png', { type: 'image/png' })]);
  await vi.waitFor(() => expect(edits).toHaveLength(1));
  const [insert] = DesignLayerEditBatchV1Schema.parse((edits[0] as { operations: unknown }).operations);
  if (insert?.op !== 'insert_layers') throw new Error('Expected an insert');
  expect(insert.parentId).toBeNull();
  expect(insert.layerTree.nodes[insert.layerTree.roots[0]!]).toMatchObject({ tag: 'img', styles: { position: 'absolute', left: '30px', top: '50px' } });
});

const landscape = 'iVBORw0KGgoAAAANSUhEUgAAACgAAAAeCAIAAADRv8uKAAAAKUlEQVR4nO3NoQ0AAAwCMP5/ensBh2lS31wysVnFYrFYLBaLxWKxWFx5Pp2rjeB5c/4AAAAASUVORK5CYII=';
const portrait = 'iVBORw0KGgoAAAANSUhEUgAAABkAAAA8CAIAAAAc6oaxAAAALUlEQVR4nO3MoQ0AAAwCMP5/ersAh2xS3VyyMotcLpfL5XK5XC6Xy+VyuVzVAyTQ1nAamfWGAAAAAElFTkSuQmCC';
const photo = (name: string, png: string) => new File([Buffer.from(png, 'base64')], name, { type: 'image/png' });

async function dropBesideFrames(host: HTMLElement, files: File[]) {
  const event = new MouseEvent('drop', { bubbles: true, cancelable: true, clientX: -5000, clientY: -5000 });
  Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files } });
  await act(async () => { host.querySelector('.dce-canvas')!.dispatchEvent(event); });
}

it('saves dropped pictures as ordered, independently sized frames and undoes them together after reopening', async () => {
  // JSDOM cannot decode images. Read PNG dimensions at the browser decoding boundary.
  class DecodedImage {
    src = '';
    naturalWidth = 0;
    naturalHeight = 0;
    async decode() {
      const png = Buffer.from(this.src.split(',')[1]!, 'base64');
      if (png.toString('ascii', 1, 4) !== 'PNG') throw new Error('Image decode failed');
      this.naturalWidth = png.readUInt32BE(16);
      this.naturalHeight = png.readUInt32BE(20);
    }
  }
  vi.stubGlobal('Image', DecodedImage);
  const fixture = await createDesignMixFixture();
  onTestFinished(() => fixture.dispose());
  const id = 'destination';
  const reopen = async () => {
    const revision = fixture.revisions.get(id)!;
    const saved = fixture.storedBodyAt(id, revision);
    const media = saved.bytes ? decodeDesignPackageV1(saved.bytes) : undefined;
    return { artifactId: id, title: 'Destination', revision, media,
      work: DesignWorkV1Schema.parse(JSON.parse(media?.snapshot ?? String(saved.body))) };
  };
  const initial = await reopen();
  const execute = async (actionId: string, input: unknown) => actionId === 'discussion.list' ? emptyDiscussions
    : fixture.invoke(actionId, input as Parameters<typeof fixture.invoke>[1]);
  const editor = await mount(initial.work, execute, { opened: initial, reopen, canEdit: true });
  const expected = ['beach.png', 'trees.png'];
  await dropBesideFrames(editor.host, [photo(expected[0]!, landscape), photo('broken.png', ''), photo(expected[1]!, portrait)]);
  await vi.waitFor(async () => expect(Object.values((await reopen()).work.nodes).map(node => node.title)).toEqual(['Main', ...expected]));
  await vi.waitFor(() => expect(editor.statuses.at(-1)).toContain('broken.png'));
  const saved = await reopen();
  expect(saved.revision.bodyVersion).toBe(initial.revision.bodyVersion + 1);
  const placements = designFramePlacements(saved.work, saved.work.roots[0]!).filter(placement => expected.includes(placement.title));
  expect(placements.map(({ title, viewport, y }) => [title, viewport.width, viewport.height, y]))
    .toEqual([[expected[0], 40, 30, 0], [expected[1], 25, 60, 0]]);
  expect(placements[1]!.x - placements[0]!.x - 40).toBe(DESIGN_PAGE_LAYOUT.sceneGap);
  for (const [index, placement] of placements.entries()) {
    const tree = saved.work.frames[placement.frameId]!.layerTree;
    expect(Object.values(tree.nodes)).toMatchObject([{ tag: 'img', children: [], attributes: { alt: expected[index] } }]);
    expect(tree.roots).toEqual(Object.keys(tree.nodes));
  }
  expect(saved.media?.assets.size).toBe(2);

  const press = (label: 'Undo' | 'Redo') => act(async () => {
    const control = button(editor.host, label) as HTMLButtonElement;
    expect(control.disabled).toBe(false);
    control.click();
  });
  await press('Undo');
  expect(Object.keys((await reopen()).work.frames)).toEqual(Object.keys(initial.work.frames));
  await press('Redo');
  await act(async () => editor.detachEditor());

  const reopened = await reopen();
  const remounted = await mount(reopened.work, execute, { opened: reopened, reopen });
  const reopenedPictures = [...remounted.host.querySelectorAll('[data-dce-placement]')]
    .flatMap(placement => [...(placement.shadowRoot?.querySelectorAll('img') ?? [])]);
  expect(reopenedPictures.map(img => img.alt)).toEqual(expected);
  expect(reopenedPictures.every(img => img.getAttribute('src')?.startsWith('data:image/png;base64,'))).toBe(true);
});

it('still places several pictures in a frame of a checkout', async () => {
  const work = createPricingWork();
  const writes: string[] = [];
  const { host } = await mount(work, async id => {
    if (id === 'discussion.list') return emptyDiscussions;
    writes.push(id);
    throw new Error('Unexpected checkout edit');
  }, { opened: {
    ref: { kind: 'repo', machineId: 'machine', workspaceId: 'workspace', path: '.happier/designs/pricing/work.json' },
    title: 'Pricing', work, canEdit: true, diagnostics: [], breakpointProjection: { breakpoints: [], personalBreakpoints: [] },
    repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
  } });
  await dropBesideFrames(host, [photo('beach.png', landscape), photo('trees.png', portrait)]);
  await vi.waitFor(() => expect(writes).toContain(DESIGN_ACTION_IDS.edit));
  expect(writes).not.toContain(DESIGN_ACTION_IDS.frame);
});

describe('Studio component library', () => {
  it('lazily creates and then finds the Personal library for a Project with no attached System', async () => {
    const pricing = createPricingWork();
    const nodeId = layerIdByName(pricing, frameId, 'Hero');
    const frame = pricing.frames[frameId]!;
    const hero = frame.layerTree.nodes[nodeId];
    if (hero?.kind !== 'element') throw new Error('Hero fixture must be an element');
    const parameter = { kind: 'text', label: 'Hero title', key: 'headline' } as const;
    const subheadId = layerIdByName(pricing, frameId, 'Subhead');
    const subhead = frame.layerTree.nodes[subheadId];
    if (subhead?.kind !== 'element') throw new Error('Subhead fixture must be an element');
    const linkedHero = { ...hero, attributes: { ...hero.attributes, 'data-design-param': ' headline ' } };
    const linkedSubhead = { ...subhead, attributes: { ...subhead.attributes, 'data-design-param': 'subheading' } };
    const linkedTree = { ...frame.layerTree, nodes: { ...frame.layerTree.nodes, [nodeId]: linkedHero, [subheadId]: linkedSubhead } };
    const work: DesignWorkV1 = {
      ...pricing,
      parameters: [parameter, { kind: 'text', label: 'Hero subtitle', key: 'subheading' }],
      frames: { ...pricing.frames, [frameId]: { ...frame, layerTree: linkedTree } },
    };
    const revision = { headerVersion: 1, bodyVersion: 1 };
    let personalHeader: Record<string, unknown> | undefined;
    let folderAttempts = 0;
    let placedFolder: string | null = null;
    const status = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const filed = vi.fn();
    const create = vi.fn((value: unknown) => {
      const created = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
      expect(created.header).toMatchObject({ kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Personal library' });
      if (!('body' in created)) throw new Error('Expected the inline System body');
      const [saved] = JSON.parse(created.body).blocks;
      expect(saved).toMatchObject({ title: 'Hero', parameters: [parameter] });
      expect(saved.layerTree.nodes[subheadId].attributes).toEqual(subhead.attributes);
      personalHeader = { ...created.header, title: 'My saved components' };
      return { artifactId: 'personal', revision };
    });
    const context = {
      signal: new AbortController().signal,
      accountScope: { serverId: 'home', accountId: 'designer' },
      services: { actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          expect(value).toEqual({ artifactId: 'work', revision });
          return { artifact: { artifactId: 'work', revision, body: JSON.stringify(work),
            header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' } } };
        }
        if (id === 'artifact.create') return create(value);
        throw new Error(id);
      } } },
    } as unknown as PluginAccountActionContext;
    const { host } = await mount(work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [{ id: 'hero', revision: 1, title: 'Hero' }] };
      if (id === 'artifact.list') return {
        items: [
          { artifactId: 'other', access: 'owner', header: { title: 'Unrelated System' } },
          ...(personalHeader ? [{ artifactId: 'personal', access: 'owner', filing: {}, header: personalHeader }] : []),
        ],
        nextCursor: null,
      };
      if (id === DESIGN_BLOCK_ACTION_IDS.put) {
        expect(value).toMatchObject({
          createSystem: { title: 'Personal library' },
          title: 'Hero',
          fromWork: { ref: home('work'), frameId, nodeId },
        });
        return designBlockActions[DESIGN_BLOCK_ACTION_IDS.put].run(value as Parameters<typeof designBlockActions[typeof DESIGN_BLOCK_ACTION_IDS.put]['run']>[0], context);
      }
      throw new Error(id);
    }, { readProjectLibrary: async () => undefined, onStatus: status }, {
      selectActionInput: ({ request }) => {
        expect(request).toMatchObject({ hostAction: { action: 'artifact.folder.set', projection: 'artifactFolder' } });
        return { kind: 'artifactFolder', folderId: 'components' };
      },
      executeAction: ({ action, input }) => {
        if (action === 'artifact.access.grants.list') throw new PluginError({ code: 'permission_denied', message: 'Access unavailable' });
        if (action === 'artifact.folders.list') return { status: 'ready', revision: 5 + folderAttempts, coverage: 'complete',
          items: [{ id: 'launch', name: 'Launch', parentId: null }, { id: 'components', name: 'Components', parentId: 'launch' }],
          placements: [], nextCursor: null };
        if (action !== 'artifact.folder.set') throw new Error(String(action));
        const filing = input as { artifactId: string; folderId: string; expectedRevision: number };
        filed(filing);
        if (folderAttempts++ === 0) return { status: 'conflict' };
        placedFolder = filing.folderId;
        return { status: 'updated', revision: 7 };
      },
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const dialog = host.querySelector(librarySheet)!;
    const exclude = dialog.querySelector<HTMLElement>('[role=switch][aria-label="Hero subtitle"]');
    expect(exclude?.getAttribute('aria-checked')).toBe('true');
    await act(async () => exclude!.click());
    const save = button(dialog, 'Save to library')!;
    expect(create).not.toHaveBeenCalled();
    expect(dialog.querySelector('button[aria-label="Save to: Personal library"]')).not.toBeNull();
    expect(dialog.textContent).toContain('Only you see how you file');
    expect(dialog.textContent).toContain('AccessOnly you');
    await act(async () => [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter(control => control.textContent?.trim() === 'None').at(-1)!.click());
    expect(dialog.textContent).toContain('Launch / Components');
    expect(save.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => save.click());
    expect(status.mock.lastCall?.[0]).toContain('It was saved, but the folders changed');
    expect(create).toHaveBeenCalledOnce();
    expect(placedFolder).toBeNull();
    await act(async () => status.mock.lastCall?.[1]?.run());
    expect(placedFolder).toBe('components');
    expect(filed.mock.calls).toEqual([
      [{ artifactId: 'personal', folderId: 'components', expectedRevision: 5 }],
      [{ artifactId: 'personal', folderId: 'components', expectedRevision: 6 }],
    ]);
    expect(status.mock.lastCall?.[0]).toBe('Saved Hero to Personal library.');
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    expect(host.querySelector('button[aria-label="Save to: My saved components"]')).not.toBeNull();
    expect(host.querySelector(librarySheet)?.textContent).not.toContain('AccessUnknown');
    expect(create).toHaveBeenCalledOnce();
  });

  it('keeps the Library Save destination and entered names across both editor widths', async () => {
    const { host } = await mount(createPricingWork(), async id => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [
        { artifactId: 'first', access: 'owner', header: { title: 'First library' } },
        { artifactId: 'second', access: 'owner', header: { title: 'Second library' } },
      ], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision: { headerVersion: 1, bodyVersion: 1 }, blocks: [
        { id: 'hero', revision: 1, title: 'Hero card', category: 'Marketing' },
        { id: 'badge', revision: 1, title: 'Badge', category: 'Product' },
      ] };
      throw new Error(id);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const sheet = () => host.querySelector(librarySheet)!;
    const field = (label: string) => sheet().querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const enter = (label: string, value: string) => act(async () => {
      const input = field(label);
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const resize = (width: number) => act(async () => {
      vi.stubGlobal('innerWidth', width);
      window.dispatchEvent(new Event('resize'));
    });
    await act(async () => sheet().querySelector<HTMLButtonElement>('button[aria-label^="Save to:"]')!.click());
    await act(async () => [...sheet().querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find(row => row.textContent?.includes('Second library'))!.click());
    const pickCategory = async () => {
      const field = sheet().querySelector<HTMLButtonElement>('[aria-label^="Category:"]');
      expect(field, 'Category opens the shared choice field').not.toBeNull();
      await act(async () => field!.click());
    };
    await enter('Name', 'Launch card');
    await pickCategory();
    await enter('Search categories', 'market');
    expect(sheet().querySelector('[role="radio"][aria-label="Product"]')).toBeNull();
    await act(async () => sheet().querySelector<HTMLElement>('[role="radio"][aria-label="Marketing"]')!.click());
    expect(sheet().querySelector('[aria-label="Category: Marketing"]')).not.toBeNull();
    await pickCategory();
    await act(async () => button(sheet(), 'New category')!.click());
    await enter('New category', 'Campaign');
    await act(async () => button(sheet(), 'Apply')!.click());
    await resize(390);
    expect(host.querySelector('.dce-touch')).not.toBeNull();
    expect(sheet().querySelector('button[aria-label="Save to: Second library"]')).not.toBeNull();
    expect(field('Name').value).toBe('Launch card');
    expect(sheet().querySelector('[aria-label="Category: Campaign"]')).not.toBeNull();

    await act(async () => sheet().querySelector<HTMLButtonElement>('button[aria-label^="Save to:"]')!.click());
    await act(async () => button(sheet(), 'New library')!.click());
    await enter('Library name', 'Launch assets');
    await resize(1440);
    expect(host.querySelector('.dce-studio')).not.toBeNull();
    expect(field('Library name').value).toBe('Launch assets');
    expect(field('Name').value).toBe('Launch card');
    expect(sheet().querySelector('[aria-label="Category: Campaign"]')).not.toBeNull();
    await act(async () => button(sheet(), 'Use existing library')!.click());
    expect(sheet().querySelector('button[aria-label="Save to: Second library"]')).not.toBeNull();
  });

  it('saves a layer from the sandboxed Studio without native form submission', async () => {
    const work = createPricingWork();
    const savedBlock = vi.fn(async () => ({
      artifactId: 'new-library',
      revision: { headerVersion: 1, bodyVersion: 1 },
      block: { id: 'hero', revision: 1, title: 'Hero' },
    }));
    const { host } = await mount(work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.put) {
        expect(value).toMatchObject({ title: 'Hero', createSystem: { title: 'Personal library' } });
        return savedBlock();
      }
      throw new Error(id);
    }, { readProjectLibrary: async () => undefined });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const dialog = host.querySelector(librarySheet)!;
    const save = button(dialog, 'Save to library');
    expect(save?.getAttribute('aria-disabled')).not.toBe('true');
    await act(async () => save!.click());
    expect(savedBlock).toHaveBeenCalledOnce();
  });

  it.each(['approval', 'failure'] as const)('Insert never announces a library block added after %s', async outcome => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const { host } = await mount(createPricingWork(), async id => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', header: { title: 'Acme' } }], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [{ id: 'hero', revision: 1, title: 'Hero card' }] };
      if (id === DESIGN_BLOCK_ACTION_IDS.insert) {
        if (outcome === 'failure') throw new Error('Write unavailable');
        return { kind: 'approval_request_created', artifactId: 'approval', actionId: id };
      }
      throw new Error(id);
    }, { reopen: async () => ({ artifactId: 'work', revision, title: 'Pricing', work: createPricingWork() }) });
    const panel = await openInsertPanel(host, 'components');
    await act(async () => insertChoice(panel, 'Hero card').click());
    expect(host.textContent).not.toContain('Added Hero card.');
    expect(host.querySelector('.dci')).not.toBeNull();
  });

  it('searches writable library destinations by name and scope', async () => {
    const work = createPricingWork();
    const systems = [
      { artifactId: 'private', access: 'owner', header: { title: 'Release kit' } },
      { artifactId: 'comments', access: 'comment', header: { title: 'Partner feedback' } },
      { artifactId: 'shared', access: 'edit', sharedWithTeamScope: 'team', header: { title: 'Launch assets' } },
    ];
    const { host } = await mount(work, async (id) => {
      if (id === 'discussion.list' || id === 'comments/list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: systems, nextCursor: null };
      throw new Error(id);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const dialog = host.querySelector(librarySheet)!;
    const destination = dialog.querySelector<HTMLButtonElement>('button[aria-label^="Save to:"]')!;
    await act(async () => destination.click());
    expect(dialog.textContent).not.toContain('Partner feedback');
    const search = dialog.querySelector<HTMLInputElement>('input[aria-label="Search libraries"]');
    expect(search).not.toBeNull();
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, 'team');
      search!.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const options = [...dialog.querySelectorAll('[role=menuitemradio], [role=radio]')].map(option => option.textContent);
    expect(options).toEqual([expect.stringContaining('Launch assets')]);
  });

  it.each([
    { option: 'New library', forkFrom: undefined },
    { option: 'Fork a library', forkFrom: { serverId: 'home', artifactId: 'partner' } },
  ])('saves a layer to a named System via $option', async ({ option, forkFrom }) => {
    const put = vi.fn(async (_value: unknown) => ({ artifactId: 'new-library',
      revision: { headerVersion: 1, bodyVersion: 1 }, block: { id: 'hero', revision: 1, title: 'Hero' } }));
    const { host, statuses } = await mount(createPricingWork(), async (id, value) => {
      if (id === 'discussion.list' || id === 'comments/list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [
        { artifactId: 'partner', access: 'view', header: { title: 'Partner library' } },
      ], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.put) return put(value);
      throw new Error(id);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const dialog = host.querySelector(librarySheet)!;
    await act(async () => dialog.querySelector<HTMLButtonElement>('button[aria-label^="Save to:"]')!.click());
    const choice = button(dialog, option);
    expect(choice).toBeDefined();
    await act(async () => choice!.click());
    const name = dialog.querySelector<HTMLInputElement>('input[aria-label="Library name"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, 'Campaigns');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });
    if (forkFrom) {
      const library = dialog.querySelector<HTMLSelectElement>('select[aria-label="Library to fork"]')!;
      await act(async () => {
        library.value = 'partner';
        library.dispatchEvent(new Event('change', { bubbles: true }));
      });
    }
    await act(async () => button(dialog, 'Save to library')!.click());
    expect(put).toHaveBeenCalledWith(expect.objectContaining({ createSystem: {
      title: 'Campaigns', ...(forkFrom ? { forkFrom } : {}),
    }, title: 'Hero' }));
    expect(statuses.at(-1)).toBe('Saved Hero to Campaigns.');
  });

  it('inserts a categorized Library block in the Work through the block writer', async () => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const placedWork = placed(work, nodeId, 3, 2);
    const systems = [
      { artifactId: 'personal', header: { title: 'Personal library' } },
      { artifactId: 'acme', header: { title: 'Acme', kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 } },
    ];
    const insert = vi.fn(async (_input: unknown) => ({
      artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 },
      frameRevision: 2, insertedRootIds: [nodeId], inverse: [{ op: 'delete', nodeId }],
    }));
    const catalog = Promise.withResolvers<{ items: typeof systems; nextCursor: null }>();
    const readProjectLibrary = vi.fn(async () => 'acme');
    const { host } = await mount(work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') {
        if (ArtifactActionInputSchemasV1['artifact.list'].parse(value).artifactIds) {
          const result = await catalog.promise;
          return { ...result, items: result.items.filter(row => row.artifactId === 'acme') };
        }
        return catalog.promise;
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [{ id: 'cta', title: 'Hero CTA', revision: 3, category: 'Marketing' }] };
      if (id === DESIGN_BLOCK_ACTION_IDS.insert) return insert(value);
      throw new Error(id);
    }, {
      readProjectLibrary,
      reopen: async () => ({
        artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work: placedWork,
      }),
    });
    const panel = await openInsertPanel(host, 'components');
    const projectReadsBeforeCatalog = readProjectLibrary.mock.calls.length;
    await act(async () => catalog.resolve({ items: systems, nextCursor: null }));
    expect(projectReadsBeforeCatalog).toBe(1);
    await act(async () => button(panel, 'Show more libraries')!.click());
    expect([...panel.querySelectorAll('[role="radiogroup"][aria-label="Library"] [role="radio"]')]
      .map(item => item.textContent)).toEqual(['Acme', 'Personal library']);
    expect(panel.querySelector('section[aria-label=Marketing]')?.textContent).toContain('Hero CTA');
    await act(async () => insertChoice(panel, 'Hero CTA').click());
    expect(insert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      ref: home('work'), expectedRevision: revision, frameId, systemRef: home('acme'), blockId: 'cta',
    }));
    expect(panel.querySelector('[role=status]')?.textContent).toContain('Added Hero CTA.');
    // The placed block is what the person works on next: it can cover a layer that was already there.
    expect(host.querySelector('[role=region][aria-label="Library block"]')?.textContent).toContain('Hero CTA · v3');
    expect(host.querySelector('.dce-ih')?.textContent).toContain('HeroLibrary component · v3');
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Undo"]')?.disabled).toBe(false);
  });

  it.each(['public link and direct grant', 'folder access and direct grant', 'public link and Team', 'direct grant as editor'] as const)(
    'describes a library shared by %s as Shared', async scenario => {
      const work = createPricingWork();
      const nodeId = layerIdByName(work, frameId, 'Hero');
      const team = scenario === 'public link and Team';
      const publicLink = scenario === 'public link and direct grant' || scenario === 'public link and Team';
      const accessLevel = scenario === 'direct grant as editor' ? 'edit' : 'owner';
      const owner = team ? { kind: 'team', teamId: 'studio' } : { kind: 'account', accountId: 'designer' };
      const roster = Promise.withResolvers<unknown>();
      const { host } = await mount(placed(work, nodeId, 3), async id => {
        if (id === 'discussion.list') return emptyDiscussions;
        if (id === 'artifact.list') return { items: [
          { artifactId: 'acme', owner, access: accessLevel, publicAudience: publicLink ? 'retained' : 'none', header: { title: 'Acme' } },
        ], nextCursor: null };
        if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision: { headerVersion: 1, bodyVersion: 3 },
          blocks: [{ id: 'cta', title: 'Hero CTA', revision: 3 }] };
        throw new Error(id);
      }, {}, {
        executeAction: ({ action }) => {
          if (action !== 'artifact.access.grants.list') throw new Error(String(action));
          return roster.promise;
        },
      });
      await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
      await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
      const sheet = host.querySelector(librarySheet)!;
      const access = () => /Access(Shared with Team|Shared|Anna|Only you)/.exec(sheet.textContent ?? '')?.[1];
      expect(button(sheet, 'Publish update')).toBeDefined();
      if (publicLink) expect(access()).toBe('Shared');
      await act(async () => roster.resolve({
        artifactId: 'acme', owner, access: accessLevel,
        ...(scenario === 'folder access and direct grant' ? { inheritedAudienceAccess: 'view' } : {}),
        grants: [{ principal: { kind: 'account', accountId: 'anna' }, accessLevel: 'view',
          createdByAccountId: 'designer', createdAt: 1, display: { name: 'Anna' } }],
      }));
      expect(access()).toBe('Shared');
    },
  );

  it.each(['first read', 'Retry'] as const)('publishes a placed copy and links it on %s', async reopening => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    let blockRevision = 3;
    const block = () => ({ id: 'cta', title: 'Hero CTA', revision: blockRevision, category: 'Marketing' });
    const calls: Array<readonly [string, unknown]> = [];
    const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const reopen = vi.fn(async () => ({
      artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work: placed(work, nodeId, 4, 2),
    }));
    if (reopening === 'Retry') reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
    const { host } = await mount(placed(work, nodeId, 3), async (id, value) => {
      calls.push([id, value]);
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [
        { artifactId: 'other', access: 'owner', header: { title: 'Other library' } },
        { artifactId: 'acme', access: 'owner', publicAudience: 'none', header: { title: 'Acme' } },
      ], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision: { headerVersion: 1, bodyVersion: blockRevision },
        blocks: home('acme').artifactId === (value as { ref: { artifactId: string } }).ref.artifactId ? [block()] : [] };
      if (id === DESIGN_BLOCK_ACTION_IDS.put) {
        blockRevision = 4;
        return { artifactId: 'acme', revision: { headerVersion: 1, bodyVersion: 4 }, block: block() };
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.refresh) return { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 },
        frames: [{ frameId, frameRevision: 2, inverse: [] }], localChangesKept: 0, droppedSlots: [] };
      throw new Error(id);
    }, { reopen, onStatus }, {
      executeAction: ({ action, input }) => {
        if (action !== 'artifact.access.grants.list') throw new Error(String(action));
        // A hosted read can list the roster, but an audience review requires higher authority.
        if (Object.hasOwn(input as object, 'requestedAudience')) throw new PluginError({ code: 'permission_denied' });
        return { artifactId: 'acme', owner: { kind: 'account', accountId: 'designer' }, access: 'owner', grants: [] };
      },
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const sheet = host.querySelector(librarySheet)!;
    expect(sheet.querySelector('button[aria-label="Save to: Acme"]')).not.toBeNull();
    const component = sheet.querySelector<HTMLSelectElement>('select[aria-label="Component"]')!;
    expect([...component.options].map(option => option.textContent)).toEqual(['New component', 'Hero CTA · Marketing']);
    expect(component.value).toBe('cta');
    expect(sheet.querySelector<HTMLInputElement>('input[aria-label="Name"]')!.value).toBe('Hero CTA');
    expect(sheet.textContent).toContain('AccessOnly you');
    await act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Save to: Acme"]')!.click());
    await act(async () => [...sheet.querySelectorAll<HTMLButtonElement>('[role=radio]')]
      .find(row => row.textContent?.includes('Acme'))!.click());
    expect(sheet.textContent).toContain('AccessOnly you');
    await act(async () => button(sheet, 'Publish update')!.click());
    if (reopening === 'Retry') {
      const retry = onStatus.mock.lastCall?.[1];
      expect(retry?.label).toBe('Retry');
      await act(async () => retry!.run());
      expect(reopen).toHaveBeenCalledTimes(2);
    }
    expect(onStatus.mock.lastCall?.[0]).toBe('Updated Hero CTA in Acme. Designs that use it can take the update.');
    expect(calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.put)).toHaveLength(1);
    expect(calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.refresh)).toHaveLength(1);
    expect(calls.find(([id]) => id === DESIGN_BLOCK_ACTION_IDS.put)?.[1]).toMatchObject({
      ref: home('acme'), blockId: 'cta', title: 'Hero CTA', category: 'Marketing', fromWork: { ref: home('work'), frameId, nodeId },
    });
    expect(calls.find(([id]) => id === DESIGN_BLOCK_ACTION_IDS.refresh)?.[1]).toMatchObject({
      placements: [{ frameId, nodeId, systemRef: home('acme') }],
    });
    expect(host.querySelector('button[aria-label$="from your libraries"]')).toBeNull();
  });

  it.each(['changed', 'deleted'] as const)('keeps a publish draft when a collaborator %s the component after the sheet opens', async (change) => {
    const source = createPricingWork();
    const nodeId = layerIdByName(source, frameId, 'Hero');
    const work = placed(source, nodeId, 3);
    const layerTree = importDesignHtml('<p>Original component</p>');
    let body = JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '',
      tokenModes: [], provenance: [], specimens: [], assets: [],
      blocks: [{ id: 'cta', title: 'Original component', revision: 3, layerTree }] });
    let head = { headerVersion: 1, bodyVersion: 3 };
    const header = { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Acme' };
    const actor = (accountId: string) => ({
      signal: new AbortController().signal, accountScope: { serverId: 'home', accountId },
      services: { actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          const { artifactId } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
          return { artifact: { artifactId, ownerAccountId: 'designer', access: 'owner', publicAudience: 'none',
            seq: 1, createdAt: 1, updatedAt: 1, ...(artifactId === 'acme'
              ? { revision: head, header, body }
              : { revision: { headerVersion: 1, bodyVersion: 1 },
                header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' }, body: JSON.stringify(work) }) } };
        }
        if (id !== 'artifact.update') throw new Error(id);
        const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
        expect(update.artifactId).toBe('acme');
        expect(update.expectedRevision).toEqual(head);
        if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected inline System');
        body = update.body;
        head = { ...head, bodyVersion: head.bodyVersion + 1 };
        return { artifactId: 'acme', revision: head };
      } } },
    }) as unknown as PluginAccountActionContext;
    const designer = actor('designer');
    const collaborator = actor('collaborator');
    const { host } = await mount(work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', access: 'owner', header }], nextCursor: null };
      const action = designBlockActions[id as keyof typeof designBlockActions];
      if (!action) throw new Error(id);
      return action.run(value as never, designer);
    });
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    const sheet = host.querySelector(librarySheet)!;
    expect(sheet.querySelector<HTMLSelectElement>('select[aria-label="Component"]')?.value).toBe('cta');
    await act(async () => {
      if (change === 'deleted') await designBlockActions[DESIGN_BLOCK_ACTION_IDS.delete].run({
        ref: home('acme'), expectedRevision: head, blockId: 'cta',
      }, collaborator);
      else await designBlockActions[DESIGN_BLOCK_ACTION_IDS.put].run({
        ref: home('acme'), expectedRevision: head, blockId: 'cta', title: 'Collaborator component', layerTree,
      }, collaborator);
    });
    const theirSave = body;
    await act(async () => button(sheet, 'Publish update')!.click());
    expect(body).toBe(theirSave);
    expect(host.querySelector(librarySheet)).toBe(sheet);
    expect(sheet.querySelector<HTMLInputElement>('input[aria-label="Name"]')?.value).toBe('Original component');
    if (change === 'deleted') {
      expect(button(sheet, 'Publish update')).toBeUndefined();
      expect(button(sheet, 'Save to library')?.disabled).toBe(false);
      await act(async () => button(sheet, 'Save to library')!.click());
      expect(JSON.parse(body).blocks).toMatchObject([{ title: 'Original component' }]);
      expect(JSON.parse(body).blocks[0].id).not.toBe('cta');
    } else {
      expect(sheet.querySelector('select[aria-label="Component"]')?.textContent).toContain('Collaborator component');
    }
  });

  /** A Home that keeps every version, behind the real library Actions. */
  function versionedHome(
    work: DesignWorkV1,
    systems: Readonly<Record<string, readonly { title: string; html: string; revision: number }[]>>,
    tokenModes: DesignWorkV1['themeModes'] = [],
  ) {
    const system = (blocks: readonly { title: string; html: string; revision: number }[]) => JSON.stringify({
      v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes, provenance: [], specimens: [], assets: [],
      blocks: blocks.map(({ title, html, revision }) => ({ id: 'cta', title, revision, layerTree: importDesignHtml(html) })),
    });
    const bodies = new Map([['work', [JSON.stringify(work)]],
      ...Object.entries(systems).map(([id, blocks]) => [id, [system(blocks)]] as const)] as [string, string[]][]);
    const head = (artifactId: string) => ({ headerVersion: 1, bodyVersion: bodies.get(artifactId)!.length });
    const header = (artifactId: string) => artifactId === 'work'
      ? { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' } : { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: artifactId };
    let savedBy: { kind: 'person'; accountId: string } | undefined;
    const actor = (accountId: string) => ({
      signal: new AbortController().signal, accountScope: { serverId: 'home', accountId },
      services: { actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') {
          const { artifactId, revision } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
          const bodyVersion = revision?.bodyVersion ?? head(artifactId).bodyVersion;
          return { artifact: { artifactId, ownerAccountId: 'designer', access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
            revision: { headerVersion: 1, bodyVersion }, header: header(artifactId), body: bodies.get(artifactId)![bodyVersion - 1] } };
        }
        if (id !== 'artifact.update') throw new Error(id);
        const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
        expect(update.expectedRevision).toEqual(head(update.artifactId));
        if (!('body' in update) || typeof update.body !== 'string') throw new Error('Expected an inline body');
        bodies.get(update.artifactId)!.push(update.body);
        if (update.artifactId === 'work') savedBy = { kind: 'person', accountId };
        return { artifactId: update.artifactId, revision: head(update.artifactId) };
      } } },
    }) as unknown as PluginAccountActionContext;
    const executeAs = (accountId: string) => {
      const context = actor(accountId);
      return async (id: string, value: unknown) => {
        if (id === 'discussion.list') return emptyDiscussions;
        if (id === 'artifact.list') return { items: Object.keys(systems).map(artifactId => ({ artifactId, access: 'owner', header: header(artifactId) })), nextCursor: null };
        if (id === DESIGN_ACTION_IDS.edit || id === DESIGN_ACTION_IDS.viewports || id === DESIGN_ACTION_IDS.restore) return designActions[id].run(value as never, context);
        const action = designBlockActions[id as keyof typeof designBlockActions];
        if (!action) throw new Error(id);
        return action.run(value as never, context);
      };
    };
    return {
      bodies, head,
      blocks: (artifactId: string) => JSON.parse(bodies.get(artifactId)!.at(-1)!).blocks as { title: string; layerTree: unknown }[],
      execute: executeAs('designer'),
      executeAs,
      reopen: async () => ({ artifactId: 'work', revision: head('work'), title: 'Pricing', work: JSON.parse(bodies.get('work')!.at(-1)!) as DesignWorkV1, savedBy }),
    };
  }

  it.each([
    ['Insert', 'no later save'],
    ['Insert', 'collaborator save received'],
    ['Insert', 'collaborator save notification pending'],
    ['Update all', 'no later save'],
    ['Update all', 'collaborator save received'],
    ['Update all', 'collaborator save notification pending'],
  ] as const)('handles Undo after a Library %s that brings a token with %s', async (operation, timing) => {
    const library = 'acme';
    const layerName = 'Library card';
    const token = '--sc-undo-brand';
    const tokenValue = '#0e7490';
    const withToken = `<section data-name="${layerName}" style="color: var(${token})">Library card</section>`;
    const grouped = operation === 'Update all';
    const frames = grouped ? [frameId, 'checkout'] : [frameId];
    const server = versionedHome(createPricingWork(), {
      [library]: [{ title: 'Card', html: grouped ? `<section data-name="${layerName}">Library card</section>` : withToken, revision: 1 }],
    }, [{ id: 'light', name: 'Light', kind: 'light', tokens: { [token]: tokenValue } }]);

    if (grouped) {
      for (const target of frames) {
        await server.execute(DESIGN_BLOCK_ACTION_IDS.insert, {
          ref: home('work'), expectedRevision: server.head('work'), frameId: target, systemRef: home(library), blockId: 'cta',
        });
      }
      await server.execute(DESIGN_BLOCK_ACTION_IDS.put, {
        ref: home(library), expectedRevision: server.head(library), blockId: 'cta', title: 'Card', layerTree: importDesignHtml(withToken),
      });
    }
    const opened = await server.reopen();
    expect(opened.work.themeModes[0]!.tokens[token]).toBeUndefined();
    const reopen = vi.fn(server.reopen);
    const status = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    let notifyRevision: Parameters<NonNullable<Parameters<typeof mountDesignEditor>[0]['watchRevision']>>[1];
    const { host } = await mount(opened.work, server.execute, {
      opened, reopen, selfAccountId: 'designer', onStatus: status,
      watchRevision: async (_artifactId, listener) => {
        notifyRevision = listener;
        return { dispose() {} };
      },
      editorOptions: grouped ? { initialSelection: { frameId, layerId: layerIdByName(opened.work, frameId, layerName) } } : undefined,
    });

    if (grouped) {
      const updates = await vi.waitFor(() => {
        const menu = button(host, '2 updates from your libraries');
        expect(menu).toBeDefined();
        return menu!;
      });
      await act(async () => updates.click());
      const popover = host.querySelector('[role="dialog"][aria-label="Library updates"]')!;
      await act(async () => button(popover, 'Update all')!.click());
    } else {
      const panel = await openInsertPanel(host, 'components');
      await act(async () => insertChoice(panel, 'Card').click());
    }
    const saved = await server.reopen();
    expect(saved.revision.bodyVersion).toBe(opened.revision.bodyVersion + 1);
    expect(saved.work.themeModes[0]!.tokens[token]).toBe(tokenValue);
    for (const target of frames) {
      const layerId = layerIdByName(saved.work, target, layerName);
      expect(readDesignBlockProvenance(saved.work.frames[target]!.layerTree.nodes[layerId])?.revision).toBe(grouped ? 2 : 1);
    }

    if (timing !== 'no later save') {
      const peerFrame = 'welcome';
      await server.executeAs('collaborator')(DESIGN_ACTION_IDS.edit, {
        ref: home('work'), expectedRevision: saved.revision, mutationId: 'peer-change', frameId: peerFrame,
        expectedFrameRevision: saved.work.frames[peerFrame]!.frameRevision,
        operations: [{ op: 'set_stylesheet', stylesheet: '.peer { color: red; }' }],
      });
      if (timing === 'collaborator save received') {
        await act(async () => notifyRevision(server.head('work')));
        expect(reopen).toHaveBeenCalledTimes(2);
      }
    }

    const beforeUndo = await server.reopen();
    const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    const afterUndo = await server.reopen();
    if (timing !== 'no later save') {
      expect(afterUndo.work.frames.welcome!.stylesheet).toBe('.peer { color: red; }');
      expect(afterUndo.revision).toEqual(beforeUndo.revision);
      expect(afterUndo.work.themeModes[0]!.tokens[token]).toBe(tokenValue);
      expect(status).toHaveBeenLastCalledWith('This step can no longer be undone, because that would also take out newer changes.');
      return;
    }
    expect(afterUndo.revision.bodyVersion).toBe(saved.revision.bodyVersion + 1);
    expect(afterUndo.work.themeModes).toEqual(opened.work.themeModes);
    for (const target of frames) {
      expect(afterUndo.work.frames[target]!.layerTree).toEqual(opened.work.frames[target]!.layerTree);
    }
  });

  it.each(['Retry', 'reconnect', 'refused write', 'peer edits another frame', 'peer edits the inserted frame'] as const)(
    'reopens a Library insert after %s without saving a second copy', async recovery => {
      const library = 'acme';
      const work = createPricingWork();
      const server = versionedHome(work, {
        [library]: [{ title: 'Hero CTA', html: '<article data-name="Library CTA">Call to action</article>', revision: 1 }],
      });
      const reopen = vi.fn(server.reopen);
      const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
      const { host } = await mount(work, server.execute, { reopen, onStatus });
      const panel = await openInsertPanel(host, 'components');
      const roots = async () => {
        const { work } = await server.reopen();
        const { roots, nodes } = work.frames[frameId]!.layerTree;
        return roots.filter(id => readDesignBlockProvenance(nodes[id])?.systemId === library);
      };
      const peerFrame = recovery === 'peer edits the inserted frame' ? frameId : 'checkout';
      const peerStylesheet = '.peer { color: red; }';
      const savePeerChange = async () => {
        const { work, revision } = await server.reopen();
        await server.execute(DESIGN_ACTION_IDS.edit, {
          ref: home('work'), expectedRevision: revision, mutationId: 'peer-change', frameId: peerFrame,
          expectedFrameRevision: work.frames[peerFrame]!.frameRevision,
          operations: [{ op: 'set_stylesheet', stylesheet: peerStylesheet }],
        });
      };

      if (recovery === 'refused write') await savePeerChange();
      else reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
      await act(async () => insertChoice(panel, 'Hero CTA').click());
      expect(server.head('work').bodyVersion).toBe(2);
      const firstRoots = await roots();
      expect(firstRoots).toHaveLength(recovery === 'refused write' ? 0 : 1);
      expect(reopen).toHaveBeenCalledTimes(1);
      const retry = onStatus.mock.lastCall?.[1];
      expect(retry?.label).toBe('Retry');
      if (recovery === 'peer edits another frame' || recovery === 'peer edits the inserted frame') await savePeerChange();
      const beforeRecovery = server.head('work').bodyVersion;
      if (recovery === 'reconnect') {
        await act(async () => { window.dispatchEvent(new Event('online')); });
      } else {
        await act(async () => retry!.run());
      }

      expect(reopen).toHaveBeenCalledTimes(2);
      const reopenedRoots = await roots();
      expect.soft(reopenedRoots).toHaveLength(1);
      if (firstRoots.length) expect.soft(reopenedRoots).toEqual(firstRoots);
      const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
      if (recovery === 'peer edits the inserted frame') {
        expect(undo.disabled).toBe(true);
        expect(server.head('work').bodyVersion).toBe(beforeRecovery);
        expect((await server.reopen()).work.frames[peerFrame]!.stylesheet).toBe(peerStylesheet);
        return;
      }

      expect(undo.disabled).toBe(false);
      await act(async () => undo.click());
      expect(await roots()).toHaveLength(0);
      expect(server.head('work').bodyVersion).toBe(beforeRecovery + (recovery === 'refused write' ? 2 : 1));
      if (recovery === 'refused write' || recovery === 'peer edits another frame') {
        expect((await server.reopen()).work.frames[peerFrame]!.stylesheet).toBe(peerStylesheet);
      }
    },
  );

  it.each(['first reopen', 'Retry'] as const)(
    'keeps a peer field fillable and an earlier frame edit undoable after Library insert and %s', async reopening => {
      const library = 'acme';
      const peerFrame = 'checkout';
      const work = createPricingWork();
      const hero = layerIdByName(work, frameId, 'Hero');
      const finePrint = layerIdByName(work, peerFrame, 'Fine print');
      const server = versionedHome(work, { [library]: [] });
      await server.execute(DESIGN_BLOCK_ACTION_IDS.put, {
        ref: home(library), expectedRevision: server.head(library), blockId: 'cta', title: 'Caption card',
        layerTree: importDesignHtml('<article><p data-design-param="caption">Card caption</p></article>'),
        parameters: [{ key: 'caption', kind: 'text', label: 'Caption' }],
      });
      const savePeerField = async () => {
        const saved = await server.reopen();
        await server.execute(DESIGN_ACTION_IDS.edit, {
          ref: home('work'), expectedRevision: saved.revision, mutationId: 'peer-field',
          frameId: peerFrame, expectedFrameRevision: saved.work.frames[peerFrame]!.frameRevision,
          operations: [
            { op: 'set_parameters', parameters: [...(saved.work.parameters ?? []), { key: 'copy', kind: 'text', label: 'Copy' }] },
            { op: 'set_attributes', nodeId: finePrint, attributes: { 'data-design-param': 'copy' } },
          ],
        });
      };
      const reopen = vi.fn(server.reopen);
      const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
      const { host } = await mount(work, async (id, value) => {
        const result = await server.execute(id, value);
        if (id === DESIGN_BLOCK_ACTION_IDS.insert && reopening === 'first reopen') await savePeerField();
        return result;
      }, { reopen, onStatus });
      const heroRow = host.querySelector('button[aria-label="Actions for Hero"]')!.closest('[role=treeitem]')!;
      await act(async () => heroRow.querySelector<HTMLButtonElement>('button[aria-label="Hide layer"]')!.click());
      const panel = await openInsertPanel(host, 'components');
      if (reopening === 'Retry') reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
      await act(async () => insertChoice(panel, 'Caption card').click());
      if (reopening === 'Retry') {
        const retry = onStatus.mock.lastCall?.[1];
        expect(retry?.label).toBe('Retry');
        await savePeerField();
        await act(async () => retry!.run());
      }

      const saved = await server.reopen();
      expect(saved.revision.bodyVersion).toBe(4);
      expect(saved.work.parameters?.some(field => field.label === 'Caption')).toBe(true);
      const fillText = (source: DesignWorkV1) => {
        const [filled] = applyDesignParameters(DesignWorkV1Schema.parse(source), undefined, {
          frameIds: [peerFrame], rows: [{ values: { copy: 'New checkout copy' } }],
        });
        return Object.values(filled!.work.frames[filled!.frames[0]!.frameId]!.layerTree.nodes)
          .some(node => node.kind === 'text' && node.text === 'New checkout copy');
      };
      expect(fillText(saved.work)).toBe(true);
      const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
      expect(undo.disabled).toBe(false);
      await act(async () => undo.click());

      const undone = await server.reopen();
      expect(fillText(undone.work)).toBe(true);
      expect(undone.work.parameters).toEqual(saved.work.parameters);
      const heroAfter = undone.work.frames[frameId]!.layerTree.nodes[hero];
      expect(heroAfter?.kind === 'element' && heroAfter.styles.visibility).toBeUndefined();
      expect(undo.disabled).toBe(true);
    },
  );

  it('keeps the inverse of a Library Update whose reopening read failed', async () => {
    const library = 'acme';
    const layerName = 'Library CTA';
    const server = versionedHome(createPricingWork(), {
      [library]: [{ title: 'Hero CTA', html: `<article data-name="${layerName}">Original</article>`, revision: 1 }],
    });
    await server.execute(DESIGN_BLOCK_ACTION_IDS.insert, {
      ref: home('work'), expectedRevision: server.head('work'), frameId, systemRef: home(library), blockId: 'cta',
    });
    const opened = await server.reopen();
    const placedNode = layerIdByName(opened.work, frameId, layerName);
    await server.execute(DESIGN_BLOCK_ACTION_IDS.put, {
      ref: home(library), expectedRevision: server.head(library), blockId: 'cta', title: 'Hero CTA',
      layerTree: importDesignHtml(`<article data-name="${layerName}">Updated</article>`),
    });
    const reopen = vi.fn(server.reopen);
    const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const { host } = await mount(opened.work, server.execute, {
      opened, reopen, onStatus, editorOptions: { initialSelection: { frameId, layerId: placedNode } },
    });
    await vi.waitFor(() => expect(host.querySelector('[aria-label="Library update available"]')).not.toBeNull());
    reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
    await act(async () => button(host, 'Update')!.click());
    const updated = await server.reopen();
    expect(updated.revision.bodyVersion).toBe(opened.revision.bodyVersion + 1);
    const retry = onStatus.mock.lastCall?.[1];
    expect(retry?.label).toBe('Retry');
    await act(async () => retry!.run());
    expect(server.head('work')).toEqual(updated.revision);
    const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    const restored = await server.reopen();
    expect(restored.revision.bodyVersion).toBe(updated.revision.bodyVersion + 1);
    const layers = restored.work.frames[frameId]!.layerTree;
    expect(layers.roots.filter(id => readDesignBlockProvenance(layers.nodes[id])?.systemId === library)).toHaveLength(1);
    expect(layers.nodes).toEqual(opened.work.frames[frameId]!.layerTree.nodes);
  });

  it.each(['single placement', 'grouped placements', 'locked placements', 'competing save', 'group conflict', 'reopening Undo', 'reopening Redo'] as const)(
    'preserves separate Hide and Library Update history for %s', async scenario => {
      const library = 'acme';
      const otherFrame = 'checkout';
      const layerName = 'Library card';
      const server = versionedHome(createPricingWork(), {
        [library]: [{ title: 'Card', html: `<section data-name="${layerName}">Library one</section>`, revision: 1 }],
      });
      const locked = scenario === 'locked placements';
      const grouped = scenario !== 'single placement' && scenario !== 'competing save';
      const frames = grouped ? [frameId, otherFrame] : [frameId];
      for (const target of frames) {
        await server.execute(DESIGN_BLOCK_ACTION_IDS.insert, {
          ref: home('work'), expectedRevision: server.head('work'), frameId: target, systemRef: home(library), blockId: 'cta',
        });
      }
      const opened = await server.reopen();
      const placedNode = layerIdByName(opened.work, frameId, layerName);
      await server.execute(DESIGN_BLOCK_ACTION_IDS.put, {
        ref: home(library), expectedRevision: server.head(library), blockId: 'cta', title: 'Card',
        layerTree: importDesignHtml(`<section data-name="${layerName}"${locked ? ' data-design-lock="full"' : ''}>Library two</section>`),
      });

      const peerStylesheet = '.peer { color: red; }';
      const status = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
      const reopen = vi.fn(server.reopen);
      const { host } = await mount(opened.work, async (id, value) => {
        const result = await server.execute(id, value);
        if (id === DESIGN_BLOCK_ACTION_IDS.refresh && scenario === 'competing save') {
          const saved = await server.reopen();
          await server.execute(DESIGN_ACTION_IDS.edit, {
            ref: home('work'), expectedRevision: saved.revision, mutationId: 'peer-change', frameId,
            expectedFrameRevision: saved.work.frames[frameId]!.frameRevision,
            operations: [{ op: 'set_stylesheet', stylesheet: peerStylesheet }],
          });
        }
        return result;
      }, { opened, reopen, onStatus: status, editorOptions: { initialSelection: { frameId, layerId: placedNode } } });
      const historyButton = (direction: 'Undo' | 'Redo') =>
        host.querySelector<HTMLButtonElement>(`.dce-band button[aria-label="${direction}"]`)!;
      const press = async (direction: 'Undo' | 'Redo') => {
        expect(historyButton(direction).disabled).toBe(false);
        await act(async () => historyButton(direction).click());
      };
      const expectSaved = async (step: number, version: number, hidden: boolean) => {
        const { work, revision } = await server.reopen();
        expect(revision.bodyVersion).toBe(opened.revision.bodyVersion + step);
        for (const target of frames) {
          const node = work.frames[target]!.layerTree.nodes[layerIdByName(work, target, layerName)];
          expect(readDesignBlockProvenance(node)?.revision).toBe(version);
          expect(node?.kind === 'element' && node.styles.visibility === 'hidden').toBe(target === frameId && hidden);
          if (locked) expect(node?.kind === 'element' && node.attributes['data-design-lock']).toBe(version === 2 ? 'full' : undefined);
        }
      };
      await vi.waitFor(() => expect(host.querySelector('[aria-label="Library update available"]')).not.toBeNull());
      if (!locked) {
        const layerRow = host.querySelector(`button[aria-label="Actions for ${layerName}"]`)!.closest('[role=treeitem]')!;
        await act(async () => layerRow.querySelector<HTMLButtonElement>('button[aria-label="Hide layer"]')!.click());
        await expectSaved(1, 1, true);
        expect(historyButton('Undo').disabled).toBe(false);
      }

      if (grouped) {
        await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="2 updates from your libraries"]')!.click());
        const popover = host.querySelector('[role="dialog"][aria-label="Library updates"]')!;
        await act(async () => button(popover, 'Update all')!.click());
      } else {
        const update = button(host, 'Update')!;
        expect(update.disabled).toBe(false);
        await act(async () => update.click());
      }
      if (locked) {
        await expectSaved(1, 2, false);
        const saved = await server.reopen();
        await expect(server.execute(DESIGN_ACTION_IDS.edit, {
          ref: home('work'), expectedRevision: saved.revision, mutationId: 'delete-locked-placements',
          edits: frames.map(frameId => ({
            frameId, operations: [{ op: 'delete', nodeId: layerIdByName(saved.work, frameId, layerName) }],
          })),
        })).rejects.toMatchObject({ code: 'design_layer_locked' });
        await press('Undo');
        await expectSaved(2, 1, false);
        await press('Redo');
        await expectSaved(3, 2, false);
        return;
      }
      if (scenario === 'competing save') {
        await expectSaved(3, 2, true);
        expect((await server.reopen()).work.frames[frameId]!.stylesheet).toBe(peerStylesheet);
        expect(historyButton('Undo').disabled).toBe(true);
        expect(historyButton('Redo').disabled).toBe(true);
        return;
      }

      await expectSaved(2, 2, true);
      if (scenario === 'group conflict') {
        const saved = await server.reopen();
        await server.execute(DESIGN_ACTION_IDS.edit, {
          ref: home('work'), expectedRevision: saved.revision, mutationId: 'peer-change', frameId: otherFrame,
          expectedFrameRevision: saved.work.frames[otherFrame]!.frameRevision,
          operations: [{ op: 'set_stylesheet', stylesheet: peerStylesheet }],
        });
        await press('Undo');
        await expectSaved(3, 2, true);
        const retry = status.mock.lastCall?.[1] as { label: string; run: () => Promise<void> } | undefined;
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        await expectSaved(3, 2, true);
        expect((await server.reopen()).work.frames[otherFrame]!.stylesheet).toBe(peerStylesheet);
        expect(status).toHaveBeenLastCalledWith('This Design version is unavailable.');
        return;
      }
      const replayGroup = async (direction: 'Undo' | 'Redo', step: number, version: number) => {
        const failRead = scenario === `reopening ${direction}`;
        if (failRead) reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error' }));
        await press(direction);
        await expectSaved(step, version, true);
        if (!failRead) return;
        const beforeRetry = server.head('work');
        const retry = status.mock.lastCall?.[1];
        expect(retry?.label).toBe('Retry');
        await act(async () => retry!.run());
        expect(server.head('work')).toEqual(beforeRetry);
        await expectSaved(step, version, true);
      };
      await replayGroup('Undo', 3, 1);
      await press('Undo');
      await expectSaved(4, 1, false);
      expect(historyButton('Undo').disabled).toBe(true);
      await press('Redo');
      await expectSaved(5, 1, true);
      await replayGroup('Redo', 6, 2);
      expect(historyButton('Redo').disabled).toBe(true);
      if (scenario === 'reopening Redo') {
        await press('Undo');
        await expectSaved(7, 1, true);
      }
      if (scenario === 'reopening Undo' || scenario === 'reopening Redo') {
        const saved = await server.reopen();
        const remounted = await mount(saved.work, server.execute, { opened: saved, reopen: server.reopen });
        const placed = [...remounted.host.querySelectorAll('[data-dce-placement]')]
          .map(placement => placement.shadowRoot?.querySelector(`[data-sc-layer="${layerIdByName(saved.work, frameId, layerName)}"]`))
          .find(Boolean);
        expect(placed?.textContent).toBe(scenario === 'reopening Undo' ? 'Library two' : 'Library one');
      }
    },
  );

  it.each(['Swap', 'Reset', 'Detach', 'Insert'] as const)(
    'preserves the prior Hide step after Library %s', async operation => {
      const library = 'acme';
      const cardName = 'Library card';
      const cardTitle = 'Original card';
      const server = versionedHome(createPricingWork(), {
        [library]: [{
          title: cardTitle,
          html: `<section data-name="${cardName}" style="color: blue">Original card</section>`,
          revision: 1,
        }],
      });

      let placedNode: string | undefined;
      if (operation !== 'Insert') {
        await server.execute(DESIGN_BLOCK_ACTION_IDS.insert, {
          ref: home('work'), expectedRevision: server.head('work'), frameId, systemRef: home(library), blockId: 'cta',
        });
        const saved = await server.reopen();
        placedNode = layerIdByName(saved.work, frameId, cardName);
        if (operation === 'Reset') {
          await server.execute(DESIGN_ACTION_IDS.edit, {
            ref: home('work'), expectedRevision: saved.revision, mutationId: 'override-card', frameId,
            expectedFrameRevision: saved.work.frames[frameId]!.frameRevision,
            operations: [{ op: 'set_styles', nodeId: placedNode, styles: { color: 'red' } }],
          });
        }
      }
      if (operation === 'Swap') {
        await server.execute(DESIGN_BLOCK_ACTION_IDS.put, {
          ref: home(library), expectedRevision: server.head(library), blockId: 'alt', title: 'Alternate card',
          layerTree: importDesignHtml(`<section data-name="${cardName}">Alternate card</section>`),
        });
      }

      const opened = await server.reopen();
      const hero = layerIdByName(opened.work, frameId, 'Hero');
      const { host } = await mount(opened.work, server.execute, {
        opened, reopen: server.reopen, readProjectLibrary: async () => library,
        editorOptions: { initialSelection: { frameId, layerId: placedNode ?? layerIdByName(opened.work, frameId, 'Nav') } },
      });
      const readSaved = async (step: number) => {
        const { work, revision } = await server.reopen();
        expect(revision.bodyVersion).toBe(opened.revision.bodyVersion + step);
        const nodes = work.frames[frameId]!.layerTree.nodes;
        const heroNode = nodes[hero];
        const card = Object.values(nodes).find(node => node.kind === 'element' && node.attributes['data-name'] === cardName);
        return {
          hidden: heroNode?.kind === 'element' && heroNode.styles.visibility === 'hidden',
          hasCard: card !== undefined,
          blockId: readDesignBlockProvenance(card)?.blockId,
          color: card?.kind === 'element' ? card.styles.color : undefined,
        };
      };

      const initial = await readSaved(0);
      expect(initial).toMatchObject({ hidden: false, hasCard: operation !== 'Insert' });
      const heroRow = host.querySelector('button[aria-label="Actions for Hero"]')!.closest('[role=treeitem]')!;
      await act(async () => heroRow.querySelector<HTMLButtonElement>('button[aria-label="Hide layer"]')!.click());
      const afterHide = await readSaved(1);
      expect(afterHide).toEqual({ ...initial, hidden: true });

      switch (operation) {
        case 'Swap': {
          const swap = host.querySelector<HTMLButtonElement>('button[aria-label="Swap block"]')!;
          await act(async () => swap.click());
          const options = host.querySelectorAll<HTMLButtonElement>('[role=menu][aria-label="Swap block"] [role=menuitem]');
          const alternate = [...options].find(option => option.textContent?.includes('Alternate card'));
          expect(alternate).toBeDefined();
          await act(async () => alternate!.click());
          expect(await readSaved(2)).toMatchObject({ hidden: true, hasCard: true, blockId: 'alt' });
          break;
        }
        case 'Reset':
          expect(initial.color).toBe('red');
          await act(async () => button(host, 'Reset overrides')!.click());
          expect(await readSaved(2)).toMatchObject({ hidden: true, blockId: 'cta', color: 'blue' });
          break;
        case 'Detach':
          await act(async () => button(host, 'Detach')!.click());
          expect(await readSaved(2)).toMatchObject({ hidden: true, hasCard: true, blockId: undefined });
          break;
        case 'Insert': {
          const panel = await openInsertPanel(host, 'components');
          await vi.waitFor(() => expect(insertChoice(panel, cardTitle)).toBeDefined());
          await act(async () => insertChoice(panel, cardTitle).click());
          expect(await readSaved(2)).toMatchObject({ hidden: true, hasCard: true, blockId: 'cta' });
          break;
        }
      }

      const undo = () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
      expect(undo().disabled).toBe(false);
      await act(async () => undo().click());
      expect(await readSaved(3)).toEqual(afterHide);

      expect(undo().disabled, 'the earlier Hide can still be undone').toBe(false);
      await act(async () => undo().click());
      expect(await readSaved(4)).toEqual(initial);
      expect(undo().disabled).toBe(true);
    },
  );

  it('reopens the saved Home design after deleting its last explicit viewport', async () => {
    const work = createPricingWork();
    work.viewports = [{ id: 'extra', name: 'Extra viewport', width: 720, height: 640, frameOnly: true }];
    for (const frame of Object.values(work.frames)) delete frame.viewportId;
    const server = versionedHome(work, {});
    const inherited = { breakpoints: [620], personalBreakpoints: [] };
    const reopen = vi.fn(async () => ({ ...await server.reopen(), breakpointProjection: inherited }));
    const execute = vi.fn(server.execute);
    const onStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const { host } = await mount(work, execute, { reopen, onStatus });
    expect(host.querySelector('[data-dce-placement="pricing-page:extra"]')).not.toBeNull();
    await act(async () => button(host, 'Pricing: rename or link to a Project')!.click());
    await act(async () => button(host, 'Viewports…')!.click());
    const remove = button(host, 'Delete Extra viewport')!;
    expect(remove.disabled).toBe(false);
    reopen.mockRejectedValueOnce(new PluginError({ code: 'network_error', message: 'Design could not be opened.' }));
    await act(async () => remove.click());
    const saved = await server.reopen();
    expect(saved.revision.bodyVersion).toBe(2);
    expect(saved.work.viewports).toEqual([]);
    await vi.waitFor(() => expect(onStatus.mock.lastCall?.[1]?.label).toBe('Retry'));
    await server.execute(DESIGN_ACTION_IDS.edit, {
      ref: home('work'), expectedRevision: saved.revision, mutationId: 'peer-viewport-edit', frameId,
      expectedFrameRevision: saved.work.frames[frameId]!.frameRevision,
      operations: [{ op: 'set_attributes', nodeId: layerIdByName(saved.work, frameId, 'Hero'), attributes: { 'data-name': 'Peer Hero' } }],
    });
    await act(async () => onStatus.mock.lastCall![1]!.run());
    expect(execute.mock.calls.filter(([id]) => id === DESIGN_ACTION_IDS.viewports)).toHaveLength(1);
    expect(reopen).toHaveBeenCalledTimes(2);
    expect(server.head('work').bodyVersion).toBe(3);
    expect(host.querySelector('[data-dce-placement="pricing-page:bp-620"]')).not.toBeNull();
    expect(button(host, 'Actions for Peer Hero')).toBeDefined();
  });

  async function openLibrarySheet(host: HTMLElement) {
    await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Actions for Hero"]')!.click());
    await act(async () => button(host.querySelector('[aria-label="Hero actions"]')!, 'Save to library…')!.click());
    return host.querySelector(librarySheet)!;
  }

  it.each(['has not heard of', 'already shows'] as const)('publishes the layer the sheet was opened on when Studio %s a newer edit by somebody else', async (heard) => {
    const work = createPricingWork();
    const server = versionedHome(work, { acme: [] });
    let announce: ((revision: { headerVersion: number; bodyVersion: number }) => void) | undefined;
    const { host, statuses } = await mount(work, server.execute, {
      reopen: server.reopen,
      watchRevision: async (_id, changed) => { announce = changed; return { dispose() {} }; },
    });
    const sheet = await openLibrarySheet(host);
    server.bodies.get('work')!.push(JSON.stringify(work).replaceAll('Plans that grow with your agents', 'Words nobody here has seen').replaceAll('"Tiers"', '"Their tiers"'));
    if (heard === 'already shows') {
      await act(async () => announce!(server.head('work')));
      await vi.waitFor(() => expect(host.querySelector('button[aria-label="Actions for Their tiers"]')).not.toBeNull());
    }
    await act(async () => button(sheet, 'Save to library')!.click());
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('Saved Hero to acme.'));
    const published = JSON.stringify(server.blocks('acme'));
    expect(published).toContain('Plans that grow with your agents');
    expect(published).not.toContain('Words nobody here has seen');
  });

  it('leaves the library alone when the edit on the opened layer was not saved, and publishes the saved layer on the next press', async () => {
    const work = createPricingWork();
    const server = versionedHome(work, { acme: [] });
    const held = Promise.withResolvers<unknown>();
    const { host, statuses } = await mount(work, async (id, value) => id === DESIGN_ACTION_IDS.edit ? held.promise : server.execute(id, value),
      { reopen: server.reopen });
    const row = host.querySelector('button[aria-label="Actions for Hero"]')!.closest('[role=treeitem]')!;
    await act(async () => row.querySelector<HTMLButtonElement>('button[aria-label="Hide layer"]')!.click());
    const sheet = await openLibrarySheet(host);
    await act(async () => button(sheet, 'Save to library')!.click());
    await act(async () => held.resolve({ kind: 'approval_request_created', artifactId: 'approval', actionId: DESIGN_ACTION_IDS.edit }));
    await vi.waitFor(() => expect(sheet.querySelector('[role=alert]')?.textContent ?? '').toContain('Approve the request'));
    expect(server.blocks('acme')).toEqual([]);
    await act(async () => button(sheet, 'Save to library')!.click());
    await vi.waitFor(() => expect(statuses.at(-1)).toBe('Saved Hero to acme.'));
    expect(server.blocks('acme')).toHaveLength(1);
  });

  it('keeps an update from one library waiting when the copy is published to another with the same component', async () => {
    const source = createPricingWork();
    const work = placed(source, layerIdByName(source, frameId, 'Hero'), 3);
    const server = versionedHome(work, {
      acme: [{ title: 'Hero CTA', html: '<p>Newer in acme</p>', revision: 4 }],
      fork: [{ title: 'Hero CTA', html: '<p>Fork</p>', revision: 3 }],
    });
    const { host, statuses } = await mount(work, server.execute, { reopen: server.reopen });
    const waiting = () => host.querySelector('button[aria-label$="from your libraries"]');
    await vi.waitFor(() => expect(waiting()).not.toBeNull());
    const sheet = await openLibrarySheet(host);
    await act(async () => sheet.querySelector<HTMLButtonElement>('button[aria-label="Save to: acme"]')!.click());
    await act(async () => [...sheet.querySelectorAll<HTMLButtonElement>('[role=radio]')].find(row => row.textContent === 'fork')!.click());
    const component = sheet.querySelector<HTMLSelectElement>('select[aria-label="Component"]')!;
    await act(async () => {
      component.value = 'cta';
      component.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await act(async () => button(sheet, 'Publish update')!.click());
    await vi.waitFor(() => expect(statuses.at(-1)).toContain('Updated Hero CTA in fork.'));
    expect(JSON.stringify(server.blocks('fork'))).toContain('Plans that grow with your agents');
    expect(server.head('acme').bodyVersion).toBe(1);
    expect(server.head('work').bodyVersion).toBe(1);
    expect(waiting()).not.toBeNull();
  });

  it('opens the attached library before paging through other Systems on demand', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const attached = { artifactId: 'acme', header: { title: 'Acme', kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1 } };
    const personal = { artifactId: 'personal', access: 'owner', header: { title: 'Personal library' } };
    const another = { artifactId: 'later', header: { title: 'Another System' } };
    const reads: unknown[] = [];
    let inventoryUnavailable = false;
    const { host } = await mount(createPricingWork(), async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') {
        reads.push(value);
        const request = ArtifactActionInputSchemasV1['artifact.list'].parse(value);
        if ('artifactIds' in request) return { items: [attached], nextCursor: null };
        if (request.cursor) {
          if (inventoryUnavailable) throw new Error('Other libraries could not be listed.');
          return { items: [another], nextCursor: null };
        }
        return { items: [personal, attached], nextCursor: 'another-page' };
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [{ id: 'hero', revision: 1, title: 'Hero card' }] };
      throw new Error(id);
    }, { readProjectLibrary: async () => 'acme' });
    const panel = await openInsertPanel(host, 'components');
    expect(reads).toEqual([{ artifactIds: ['acme'] }]);
    expect(insertChoice(panel, 'Hero card')).toBeDefined();
    await act(async () => button(panel, 'Show more libraries')!.click());
    const names = () => [...panel.querySelectorAll('[aria-label="Library"] [role="radio"]')].map(row => row.textContent);
    expect(names()).toEqual(['Acme', 'Personal library']);
    inventoryUnavailable = true;
    await act(async () => button(panel, 'Show more libraries')!.click());
    expect(insertChoice(panel, 'Hero card')).toBeDefined();
    expect(names()).toEqual(['Acme', 'Personal library']);
    inventoryUnavailable = false;
    await act(async () => button(panel, 'Try again')!.click());
    expect(names()).toEqual(['Acme', 'Personal library', 'Another System']);
    const page = { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, includeFiling: true, limit: ARTIFACT_LIST_PAGE_MAX_ITEMS_V1 };
    expect(reads).toEqual([{ artifactIds: ['acme'] }, page,
      { ...page, cursor: 'another-page' }, { ...page, cursor: 'another-page' }]);
  });

  it('stops inventory reads when the personal library is found and keeps the remaining page available', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const catalogReads: (string | undefined)[] = [];
    const blockReads: unknown[] = [];
    const { host } = await mount(createPricingWork(), async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') {
        const { cursor, limit } = ArtifactActionInputSchemasV1['artifact.list'].parse(value);
        expect(limit).toBe(ARTIFACT_LIST_PAGE_MAX_ITEMS_V1);
        catalogReads.push(cursor);
        if (!cursor) return { items: [{ artifactId: 'other', header: { title: 'Recent System' } }], nextCursor: 'personal-page' };
        if (cursor === 'personal-page') return {
          items: [{ artifactId: 'personal', access: 'owner', filing: {}, header: { title: 'Renamed library', designPersonalLibrary: true } }],
          nextCursor: 'later-page',
        };
        return { items: [{ artifactId: 'later', header: { title: 'Later System' } }], nextCursor: null };
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.list) {
        blockReads.push(value);
        return { revision, blocks: [{ id: 'hero', revision: 1, title: 'Personal component' }] };
      }
      throw new Error(id);
    });
    const panel = await openInsertPanel(host, 'components');
    expect(catalogReads).toEqual([undefined, 'personal-page']);
    expect(blockReads).toEqual([{ ref: home('personal'), includeLayerTrees: false }]);
    expect(insertChoice(panel, 'Personal component')).toBeDefined();
    await act(async () => button(panel, 'Show more libraries')!.click());
    expect(catalogReads).toEqual([undefined, 'personal-page', 'later-page']);
    expect(panel.textContent).toContain('Later System');
    expect(blockReads).toHaveLength(1);
  });

  it('reopens the selected component library when the first read fails', async () => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    let listingUnavailable = true;
    const { host } = await mount(createPricingWork(), async (id) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', header: { title: 'Acme' } }], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) {
        if (listingUnavailable) throw new Error('The library is temporarily unavailable.');
        return { revision, blocks: [{ id: 'hero', revision: 1, title: 'Hero card' }] };
      }
      throw new Error(id);
    });
    const panel = await openInsertPanel(host, 'components');
    expect(panel.textContent).toContain('The library is temporarily unavailable.');
    listingUnavailable = false;
    await act(async () => insertChoice(panel, 'Try again').click());
    expect(insertChoice(panel, 'Hero card')).toBeDefined();
  });

  it('reads each placed library once, then updates a placement behind it as one undoable edit', async () => {
    const base = createPricingWork();
    const nodeId = layerIdByName(base, frameId, 'Start a Team');
    const behind = placed(base, nodeId, 2);
    const updated = placed(base, nodeId, 3, 2);
    const inverse = [{ op: 'set_stylesheet', stylesheet: '' }];
    const calls: Array<readonly [string, unknown]> = [];
    let head = { revision: { headerVersion: 1, bodyVersion: 1 }, work: behind };
    const { host } = await mount(behind, async (id, input) => {
      calls.push([id, input]);
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list)
        return {
          revision: { headerVersion: 1, bodyVersion: 4 },
          blocks: [
            {
              id: 'cta',
              title: 'Call to action',
              revision: 3,
              layerTree: { roots: [], nodes: {} },
            },
          ],
        };
      if (id === DESIGN_BLOCK_ACTION_IDS.refresh) {
        head = {
          revision: { headerVersion: 1, bodyVersion: 2 },
          work: updated,
        };
        return {
          revision: head.revision,
          frames: [{ frameId, frameRevision: 2, inverse }],
          localChangesKept: 1,
        };
      }
      if (id === DESIGN_ACTION_IDS.read)
        return {
          artifactId: 'work',
          revision: head.revision,
          header: { title: 'Pricing' },
          work: head.work,
        };
      if (id === DESIGN_ACTION_IDS.edit)
        return {
          revision: { headerVersion: 1, bodyVersion: 3 },
          frameRevision: 3,
          rebased: true,
          result: { inverse: [] },
        };
      throw new Error(id);
    });
    expect(calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.list)).toEqual(
      [[DESIGN_BLOCK_ACTION_IDS.list, { ref: home('acme'), includeLayerTrees: false }]],
    );
    const pill = host.querySelector<HTMLButtonElement>(
      'button[aria-label="1 update from your libraries"]',
    );
    expect(pill?.textContent).toBe('1 update');
    await act(async () => pill!.click());
    const popover = host.querySelector(
      '[role="dialog"][aria-label="Library updates"]',
    )!;
    expect(popover.textContent).toContain('Call to action');
    expect(popover.textContent).toContain('v2 → v3');
    await act(async () => button(popover, 'Update all')!.click());
    expect(
      calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.refresh),
    ).toEqual([
      [
        DESIGN_BLOCK_ACTION_IDS.refresh,
        {
          ref: home('work'),
          expectedRevision: { headerVersion: 1, bodyVersion: 1 },
          placements: [{ frameId, nodeId, systemRef: home('acme'), systemBodyVersion: 4 }],
        },
      ],
    ]);
    // The reopened Work is current, so the pill leaves; the update is one Undo step.
    expect(
      host.querySelector('button[aria-label$="from your libraries"]'),
    ).toBeNull();
    const undo = host.querySelector<HTMLButtonElement>(
      '.dce-band button[aria-label="Undo"]',
    )!;
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    expect(
      calls.find(([id]) => id === DESIGN_ACTION_IDS.edit)?.[1],
    ).toMatchObject({ frameId, expectedFrameRevision: 2, operations: inverse });
    // Reading the same library again is not needed for an update the Work already shows.
    expect(
      calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.list),
    ).toHaveLength(1);
  });

  it('marks a placed component behind after a teammate publishes while Studio stays open', async () => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    let publish: ((event: 'invalidated' | 'denied' | 'unavailable') => void) | undefined;
    let revision = 2;
    const reads: string[] = [];
    const liveLibrary = {
      async watchLibrary(systemId: string, listener: NonNullable<typeof publish>, options: { signal: AbortSignal }) {
        expect(systemId).toBe('acme');
        publish = listener;
        const dispose = () => { publish = undefined; };
        options.signal.addEventListener('abort', dispose, { once: true });
        return { dispose };
      },
    };
    const { host } = await mount(placed(work, nodeId, revision), async (id, value) => {
      if (id === DESIGN_BLOCK_ACTION_IDS.list) {
        reads.push((value as { ref: { artifactId: string } }).ref.artifactId);
        return { revision: { headerVersion: 1, bodyVersion: revision }, blocks: [{ id: 'cta', title: 'Call to action', revision }] };
      }
      return emptyDiscussions;
    }, { onStatus: () => {}, ...liveLibrary });
    expect(host.querySelector('button[aria-label$="from your libraries"]')).toBeNull();
    expect(reads).toEqual(['acme']);
    expect(publish).toBeDefined();
    revision = 3;
    await act(async () => publish?.('invalidated'));
    const update = host.querySelector<HTMLButtonElement>('button[aria-label="1 update from your libraries"]');
    expect(update).not.toBeNull();
    await act(async () => update!.click());
    expect(host.querySelector('[aria-label="Library updates"]')?.textContent).toContain('v2 → v3');
    expect(reads).toEqual(['acme', 'acme']);
    await act(async () => publish?.('denied'));
    expect(host.querySelector('button[aria-label$="from your libraries"]')).toBeNull();
  });

  it('refreshes a library cached by Insert when its first placement starts the watch', async () => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    let revision = 2;
    const reads: number[] = [];
    const { host } = await mount(work, async (id) => {
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', access: 'owner', header: { title: 'Acme web' } }], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) {
        reads.push(revision);
        return { revision: { headerVersion: 1, bodyVersion: revision }, blocks: [{ id: 'cta', title: 'Call to action', revision }] };
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.insert) return { revision: { headerVersion: 1, bodyVersion: 2 }, frameRevision: 2, inverse: [] };
      if (id === DESIGN_ACTION_IDS.read) return { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, header: { title: 'Pricing' }, work: placed(work, nodeId, 2, 2) };
      throw new Error(id);
    }, { async watchLibrary() { return { dispose() {} }; } });
    const panel = await openInsertPanel(host, 'components');
    expect(reads).toEqual([2]);
    // Another writer publishes before Studio has any placed block to watch.
    revision = 3;
    await act(async () => insertChoice(panel, 'Call to action').click());
    expect(reads).toEqual([2, 3]);
    expect(host.querySelector('button[aria-label="1 update from your libraries"]')).not.toBeNull();
  });

  it('reads no library for a Work without placed blocks', async () => {
    const calls: string[] = [];
    const { host } = await mount(createPricingWork(), async (id) => {
      calls.push(id);
      if (id === 'discussion.list') return emptyDiscussions;
      throw new Error(id);
    });
    // One short list says whether something was built, for the switch in the header.
    expect(calls.sort()).toEqual([DESIGN_ACTION_IDS.builtList, 'discussion.list'].sort());
    expect(
      host.querySelector('button[aria-label$="from your libraries"]'),
    ).toBeNull();
  });

  it('shows a saved layer in the previously opened library, using the Save receipt', async () => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    const calls: Array<readonly [string, unknown]> = [];
    const { host, statuses } = await mount(work, async (id, input) => {
      calls.push([id, input]);
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      if (id === 'artifact.list')
        return {
          items: [{ artifactId: 'acme', access: 'owner', header: { title: 'Acme web' } }],
          nextCursor: null,
        };
      if (id === DESIGN_BLOCK_ACTION_IDS.list)
        return { revision: { headerVersion: 2, bodyVersion: 9 }, blocks: [] };
      if (id === DESIGN_BLOCK_ACTION_IDS.put) {
        const request = input as { blockId: string; title: string; category: string };
        return {
          artifactId: 'acme',
          revision: { headerVersion: 2, bodyVersion: 10 },
          block: { id: request.blockId, title: request.title, category: request.category, revision: 9 },
        };
      }
      throw new Error(id);
    });
    const openLibrary = () => openInsertPanel(host, 'components');
    const before = await openLibrary();
    expect(before.textContent).toContain('No components yet');
    await act(async () => before.querySelector<HTMLButtonElement>('button[aria-label="Close insert"]')!.click());
    const row = [...host.querySelectorAll<HTMLElement>('[role=treeitem]')].find(
      (element) => element.querySelector('.t')?.textContent === 'Hero',
    )!;
    await act(async () =>
      row
        .querySelector<HTMLButtonElement>(
          'button[aria-label="Actions for Hero"]',
        )!
        .click(),
    );
    await act(async () =>
      button(
        host.querySelector('[aria-label="Hero actions"]')!,
        'Save to library…',
      )!.click(),
    );
    const sheet = host.querySelector(
      librarySheet,
    )!;
    expect(
      sheet.querySelector<HTMLButtonElement>(
        'button[aria-label="Save to: Acme web"]',
      ),
    ).not.toBeNull();
    await act(async () => sheet.querySelector<HTMLElement>('[aria-label^="Category:"]')!.click());
    await act(async () => button(sheet, 'New category')!.click());
    const category = sheet.querySelector<HTMLInputElement>('input[aria-label="New category"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(category, 'Buttons');
      category.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => button(sheet, 'Apply')!.click());
    await act(async () => button(sheet, 'Save to library')!.click());
    const put = calls.find(([id]) => id === DESIGN_BLOCK_ACTION_IDS.put)?.[1];
    expect(put).toMatchObject({
      ref: home('acme'),
      expectedRevision: { headerVersion: 2, bodyVersion: 9 },
      title: 'Hero',
      category: 'Buttons',
      fromWork: { ref: home('work'), frameId, nodeId },
    });
    expect(typeof (put as { blockId?: unknown }).blockId).toBe('string');
    expect(host.querySelector(librarySheet)).toBeNull();
    expect(statuses.at(-1)).toBe('Saved Hero to Acme web.');
    const after = await openLibrary();
    expect(button(after.querySelector('[aria-label="Buttons"]') ?? after, 'Hero')).toBeDefined();
    expect(calls.slice(calls.findIndex(([id]) => id === DESIGN_BLOCK_ACTION_IDS.put) + 1)
      .some(([id]) => id === DESIGN_BLOCK_ACTION_IDS.list)).toBe(false);
  });

  it('DESIGN-C6: Update all across two behind placements records one refresh and one Undo edit', async () => {
    const base = createPricingWork();
    const firstNode = layerIdByName(base, frameId, 'Start a Team');
    const secondNode = layerIdByName(base, frameId, 'Hero');
    const behind = placed(placed(base, firstNode, 2), secondNode, 2);
    const updated = placed(placed(base, firstNode, 3, 3), secondNode, 3, 3);
    const inverse1 = [{ op: 'set_stylesheet', stylesheet: '/* inv1 */' }];
    const inverse2 = [{ op: 'set_stylesheet', stylesheet: '/* inv2 */' }];
    const calls: Array<readonly [string, unknown]> = [];
    let bodyVersion = 1;
    let head = { revision: { headerVersion: 1, bodyVersion: 1 }, work: behind };
    const { host } = await mount(behind, async (id, input) => {
      calls.push([id, input]);
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list) {
        return {
          revision: { headerVersion: 1, bodyVersion: 4 },
          blocks: [{ id: 'cta', title: 'Call to action', revision: 3, layerTree: { roots: [], nodes: {} } }],
        };
      }
      if (id === DESIGN_BLOCK_ACTION_IDS.refresh) {
        bodyVersion += 1;
        head = { revision: { headerVersion: 1, bodyVersion }, work: updated };
        return {
          revision: head.revision,
          frames: [{ frameId, frameRevision: 3, inverse: inverse2 }, { frameId, frameRevision: 3, inverse: inverse1 }],
        };
      }
      if (id === DESIGN_ACTION_IDS.read) {
        return { artifactId: 'work', revision: head.revision, header: { title: 'Pricing' }, work: head.work };
      }
      if (id === DESIGN_ACTION_IDS.edit) {
        bodyVersion += 1;
        head = { revision: { headerVersion: 1, bodyVersion }, work: behind };
        return {
          revision: head.revision,
          frames: [{ frameId, frameRevision: behind.frames[frameId]!.frameRevision,
            inverse: [{ op: 'set_stylesheet', stylesheet: '/* redo */' }] }],
        };
      }
      throw new Error(id);
    });
    const pill = host.querySelector<HTMLButtonElement>('button[aria-label="2 updates from your libraries"]');
    expect(pill).not.toBeNull();
    await act(async () => pill!.click());
    const popover = host.querySelector('[role="dialog"][aria-label="Library updates"]')!;
    await act(async () => button(popover, 'Update all')!.click());

    expect(calls.filter(([id]) => id === DESIGN_BLOCK_ACTION_IDS.refresh)).toEqual([[DESIGN_BLOCK_ACTION_IDS.refresh,
      expect.objectContaining({ placements: expect.arrayContaining([
        expect.objectContaining({ frameId, nodeId: firstNode }), expect.objectContaining({ frameId, nodeId: secondNode }),
      ]) })]]);
    const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    const editCalls = calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit).map(([, payload]) => payload);
    expect(editCalls).toHaveLength(1);
    expect(editCalls[0]).toMatchObject({ edits: [
      { frameId, operations: inverse2 }, { frameId, operations: inverse1 },
    ] });
    expect(undo.disabled).toBe(true);
  });

  it.each(['progress', 'offline', 'unreachable', 'detach'] as const)('presents background removal %s inline', async (scenario) => {
    const base = createPricingWork();
    const frame = base.frames[frameId]!;
    const imgId = 'img-hero';
    const workWithImg: DesignWorkV1 = {
      ...base,
      assets: ['asset-1'],
      frames: {
        ...base.frames,
        [frameId]: {
          ...frame,
          layerTree: {
            roots: [imgId, ...frame.layerTree.roots],
            nodes: {
              ...frame.layerTree.nodes,
              [imgId]: { kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: 'Cutout photo' }, styles: {}, assetId: 'asset-1' },
            },
          },
        },
      },
    };
    const original: DesignPackageAssetV1 = { assetId: 'asset-1', mime: 'image/png', bytes: new Uint8Array([1]) };
    const cutout: DesignPackageAssetV1 = { assetId: 'asset-cutout', mime: 'image/png', bytes: new Uint8Array([2]) };
    const cutoutWork = editDesignWorkLayers(
      { ...workWithImg, assets: [original.assetId, cutout.assetId] },
      frameId,
      [{ op: 'set_asset', nodeId: imgId, assetId: cutout.assetId }],
      2,
    ).work;
    const opened = {
      artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 1 }, title: 'Pricing', work: workWithImg,
      media: { snapshot: JSON.stringify(workWithImg), mimeByAssetId: new Map([[original.assetId, original.mime]]),
        assets: new Map([[original.assetId, original]]), fontFaces: [] },
    };
    const reopen = vi.fn(async () => ({
      ...opened, revision: { headerVersion: 1, bodyVersion: 2 }, work: cutoutWork,
      media: { snapshot: JSON.stringify(cutoutWork),
        mimeByAssetId: new Map([[original.assetId, original.mime], [cutout.assetId, cutout.mime]]),
        assets: new Map([[original.assetId, original], [cutout.assetId, cutout]]), fontFaces: [] },
    }));
    let emitProgress: ((progress: DesignOperationProgressV1) => void) | undefined;
    let resolveRemove!: (value: unknown) => void;
    let removeAttempts = 0;
    let observerSignal: AbortSignal | undefined;
    let actionSignal: AbortSignal | undefined;
    const recovering = scenario === 'offline' || scenario === 'unreachable';
    const selectActionInput = vi.fn<NonNullable<NonNullable<Parameters<typeof mountDesignEditor>[0]['hostApi']>['selectActionInput']>>()
      .mockResolvedValueOnce({ kind: 'cancelled' })
      .mockResolvedValueOnce({ kind: 'machineTarget', target: { serverId: 'home', machineId: 'chosen-machine' }, machineDisplayName: 'Chosen Machine' })
      .mockResolvedValue({ kind: 'machineTarget', target: { serverId: 'home', machineId: 'backup-machine' }, machineDisplayName: 'Backup Machine' });
    const refusal = new PluginError({ code: 'machine_offline' });
    const presentFailure = vi.fn(async () => 'Choose an online Machine to remove the background.');
    let editCount = 0;
    const { host, signal, detachEditor } = await mount(
      workWithImg,
      async (id, payload, options) => {
        if (id === DESIGN_ACTION_IDS.edit) {
          const restoring = editCount++ === 0;
          const assetId = restoring ? original.assetId : cutout.assetId;
          expect(payload).toMatchObject({
            frameId, operations: [{ op: 'set_asset', nodeId: imgId, assetId }],
          });
          return { revision: { headerVersion: 1, bodyVersion: 2 + editCount }, frameRevision: 2 + editCount,
            rebased: false, result: { inverse: [{ op: 'set_asset', nodeId: imgId, assetId: restoring ? cutout.assetId : original.assetId }] } };
        }
        if (id === 'discussion.list') return emptyDiscussions;
        if (id === DESIGN_ACTION_IDS.assetsRemoveBackground) {
          if (recovering) {
            if (removeAttempts++ === 0) throw refusal;
            const machineId = removeAttempts === 2 ? 'chosen-machine' : 'backup-machine';
            expect(options).toMatchObject({ externalActionTarget: { kind: 'machine', machineId } });
            if (scenario === 'unreachable' && removeAttempts === 2) throw new PluginError({ code: 'machine_unreachable' });
          }
          actionSignal = options?.signal;
          return await new Promise((resolve) => { resolveRemove = resolve; });
        }
        throw new Error(id);
      },
      {
        opened, reopen, presentFailure,
        hostApi: { openSideChat: async () => {}, publishCurrentUiContext: () => {}, selectActionInput },
        editorOptions: { initialSelection: { frameId, layerId: imgId } },
        watchBackgroundRemoval: async (_requestId, listener, options) => {
          observerSignal = options.signal;
          emitProgress = listener;
          return { dispose: vi.fn() };
        },
      },
    );

    const imageSource = () => [...host.querySelectorAll('[data-dce-placement]')]
      .map(placement => placement.shadowRoot?.querySelector(`img[data-sc-layer="${imgId}"]`)?.getAttribute('src'))
      .find(Boolean);
    expect(imageSource()).toBe('data:image/png;base64,AQ==');
    const removeBtn = button(host, 'Remove background');
    expect(removeBtn).toBeDefined();
    await act(async () => removeBtn!.click());
    if (recovering) {
      expect(presentFailure).toHaveBeenCalledWith(refusal, expect.any(AbortSignal));
      expect(host.textContent).toContain('Choose an online Machine to remove the background.');
      expect(button(host, 'Remove background')?.disabled).toBe(true);
      await act(async () => button(host, 'Choose Machine')!.click());
      expect(button(host, 'Remove background')?.disabled).toBe(true);
      expect(removeAttempts).toBe(1);
      await act(async () => button(host, 'Choose Machine')!.click());
      expect(selectActionInput).toHaveBeenLastCalledWith({ hostAction: {
        action: 'externalActionTarget', projection: 'machineTarget',
      } }, { signal: expect.any(AbortSignal) });
      expect(removeAttempts).toBe(2);
      if (scenario === 'unreachable') {
        expect(button(host, 'Choose Machine')).toBeDefined();
        expect(button(host, 'Remove background')?.disabled).toBe(true);
        await act(async () => button(host, 'Choose Machine')!.click());
        expect(removeAttempts).toBe(3);
      }
    }
    expect(host.textContent).toContain('Removing background');
    if (scenario === 'detach') {
      expect(observerSignal?.aborted).toBe(false);
      await act(async () => detachEditor());
      try {
        expect(signal.aborted).toBe(false);
        expect(observerSignal?.aborted).toBe(true);
        expect(actionSignal?.aborted).toBe(true);
      } finally {
        await act(async () => resolveRemove({ revision: { headerVersion: 1, bodyVersion: 2 } }));
      }
      expect(reopen).not.toHaveBeenCalled();
      return;
    }

    await act(async () => emitProgress?.({ kind: 'phase', phase: 'needs_runtime', label: 'Installing local ML runtime' }));
    expect(host.textContent).toContain('Installing local ML runtime');
    // The operation host's determinate form carries a label and counters, without a phase.
    await act(async () => emitProgress?.({ kind: 'determinate', label: 'Installing local ML runtime', current: 50, total: 100 }));
    expect(host.textContent).toContain('Installing local ML runtime (50%)');
    await act(async () => emitProgress?.({ kind: 'determinate', label: 'Downloading background removal model', current: 75, total: 100 }));
    expect(host.textContent).toContain('Downloading background removal model (75%)');
    const transfer = host.querySelector<HTMLProgressElement>('progress[aria-label="Downloading background removal model"]');
    expect(transfer?.value).toBe(75);
    expect(transfer?.max).toBe(100);
    expect(host.textContent?.replace(/\u00a0/g, ' ')).toContain('75 B of 100 B');

    // Settle the action
    await act(async () => resolveRemove({
      revision: { headerVersion: 1, bodyVersion: 2 },
      frameRevision: 2,
      result: { inverse: [{ op: 'set_asset', nodeId: imgId, assetId: 'asset-1' }] },
    }));
    expect(reopen).toHaveBeenCalledOnce();
    expect(imageSource()).toBe('data:image/png;base64,Ag==');
    expect(host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')?.disabled).toBe(false);
    const restore = button(host, 'Restore background');
    expect(restore).toBeDefined();
    await act(async () => restore!.click());
    expect(imageSource()).toBe('data:image/png;base64,AQ==');
    expect(button(host, 'Restore background')).toBeUndefined();
    await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Redo"]')!.click());
    expect(imageSource()).toBe('data:image/png;base64,Ag==');
    expect(button(host, 'Restore background')).toBeDefined();
    expect(editCount).toBe(2);
  });

  it('Insert places the admitted System artwork even after another writer saves', async () => {
    const visible: (() => void)[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: IntersectionObserverCallback) { visible.push(() => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      observe() {} disconnect() {} unobserve() {}
    });
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const blocks = [{ id: 'one', title: 'One', revision: 1 }, { id: 'two', title: 'Two', revision: 1 }];
    const newerRevision = { ...revision, bodyVersion: 2 };
    let currentRevision = revision;
    const systemReads: unknown[] = [];
    const base = createPricingWork();
    const work = placed(base, layerIdByName(base, frameId, 'Start a Team'), 2);
    let publish!: (event: 'invalidated' | 'denied' | 'unavailable') => void;
    let savedWork: string | undefined;
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' };
    const getArtifact = (value: unknown) => {
        const { artifactId, revision: requested } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
        if (artifactId === 'work') return { artifact: { artifactId, revision: savedWork ? newerRevision : revision, ownerAccountId: 'designer', access: 'owner',
          publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1, header, body: savedWork ?? JSON.stringify(work) } };
        systemReads.push(value);
        const openedRevision = requested?.bodyVersion === revision.bodyVersion ? revision : currentRevision;
        const label = openedRevision === revision ? 'saved artwork' : 'different artwork';
        return { artifact: { artifactId: 'acme', revision: openedRevision, ownerAccountId: 'designer', access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
          header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Artwork' },
          body: JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [],
            blocks: blocks.map(block => ({ ...block, layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text: `${block.title} ${label}` } } } })) }),
        } };
    };
    const context = { signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'designer' },
      services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown) {
        if (id === 'artifact.get') return getArtifact(value);
        const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
        if (id !== 'artifact.update' || !('body' in update) || typeof update.body !== 'string') throw new Error(id);
        expect(update.artifactId).toBe('work');
        savedWork = update.body;
        return { artifactId: 'work', revision: newerRevision };
      } } },
    } as unknown as PluginAccountActionContext;
    const { host } = await mount(work, async (id, value) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', header: { title: 'Acme' } }], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision: currentRevision, blocks };
      if (id === 'artifact.get') return getArtifact(value);
      if (id === DESIGN_ACTION_IDS.read) return designActions[DESIGN_ACTION_IDS.read].run(value as never, context);
      if (id === DESIGN_BLOCK_ACTION_IDS.insert) return designBlockActions[DESIGN_BLOCK_ACTION_IDS.insert].run(value as never, context);
      throw new Error(id);
    }, { async watchLibrary(_id, onEvent) {
      publish = onEvent;
      return { dispose() {} };
    } });
    let panel = await openInsertPanel(host, 'components');
    expect(systemReads).toHaveLength(0);
    currentRevision = newerRevision;
    await act(async () => visible[0]!());
    const artwork = (name: string) => Array.from(insertChoice(panel, name).querySelectorAll('div')).map(node => node.shadowRoot?.textContent ?? '').join('');
    expect(artwork('One')).toContain('One saved artwork');
    expect(artwork('Two')).toBe('');
    await act(async () => visible[1]!());
    expect(artwork('Two')).toContain('Two saved artwork');
    expect(systemReads).toEqual([{ artifactId: 'acme', revision }]);
    await act(async () => insertChoice(panel, 'One').click());
    expect(savedWork).toContain('One saved artwork');
    expect(savedWork).not.toContain('One different artwork');
    await act(async () => panel.querySelector<HTMLButtonElement>('button[aria-label="Close insert"]')!.click());
    await act(async () => publish('invalidated'));
    const nextObserver = visible.length;
    panel = await openInsertPanel(host, 'components');
    await act(async () => visible[nextObserver]!());
    expect(artwork('One')).toContain('One different artwork');
    expect(systemReads).toEqual([{ artifactId: 'acme', revision }, { artifactId: 'acme', revision: { bodyVersion: 1 } }, { artifactId: 'acme', revision: newerRevision }]);
  });

  it('renders saved component artwork when the Swap picker opens', async () => {
    const base = createPricingWork();
    const nodeId = layerIdByName(base, frameId, 'Start a Team');
    const work = placed(base, nodeId, 2);
    const revision = { headerVersion: 1, bodyVersion: 4 };
    const source = { id: 'cta', title: 'Call to action', revision: 2 };
    const target = { id: 'cta-alt', title: 'Secondary CTA', revision: 1, category: 'Buttons' };
    const layerTree = {
      roots: ['label'],
      nodes: { label: { kind: 'text', text: 'Start a free trial' } },
    };
    const visible: (() => void)[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(private callback: IntersectionObserverCallback) { visible.push(() => this.callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver)); }
      observe() {} disconnect() {} unobserve() {}
    });
    let systemReads = 0;
    const { host } = await mount(work, async (id, value) => {
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      if (id === 'artifact.list') return { items: [{ artifactId: 'acme', header: { title: 'Acme' } }], nextCursor: null };
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [source, target] };
      if (id === 'artifact.get') {
        expect(value).toEqual({ artifactId: 'acme', revision });
        systemReads++;
        return { artifact: {
          artifactId: 'acme',
          revision,
          ownerAccountId: 'designer',
          access: 'owner',
          publicAudience: 'none',
          seq: 1,
          createdAt: 1,
          updatedAt: 1,
          header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Buttons' },
          body: JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
            provenance: [], specimens: [], assets: [], blocks: [{ ...source, layerTree }, { ...target, layerTree }] }),
        } };
      }
      throw new Error(id);
    }, { editorOptions: { initialSelection: { frameId, layerId: nodeId } } });

    expect(systemReads).toBe(0);
    const swap = host.querySelector<HTMLButtonElement>('button[aria-label="Swap block"]')!;
    await act(async () => swap.click());
    const options = host.querySelectorAll<HTMLButtonElement>('[role=menu][aria-label="Swap block"] [role=menuitem]');
    const option = [...options].find(row => row.textContent?.includes('Secondary CTA'));
    expect(option).toBeDefined();
    const artwork = (row: ParentNode | undefined) => Array.from(row?.querySelectorAll('div') ?? [])
      .map(node => node.shadowRoot?.textContent ?? '').join('');
    expect(artwork(option)).toContain('Start a free trial');
    await act(async () => swap.click());
    const panel = await openInsertPanel(host, 'components');
    await act(async () => visible.at(-1)!());
    expect(artwork(insertChoice(panel, 'Secondary CTA'))).toContain('Start a free trial');
    expect(systemReads).toBe(1);
  });

  it('keeps new Swap artwork when an earlier revision finishes later', async () => {
    const base = createPricingWork();
    const nodeId = layerIdByName(base, frameId, 'Start a Team');
    const work = placed(base, nodeId, 2);
    const first = { headerVersion: 1, bodyVersion: 4 };
    const second = { headerVersion: 1, bodyVersion: 5 };
    const finishFirst = Promise.withResolvers<void>();
    let revision = first;
    let publish!: (event: 'invalidated' | 'denied' | 'unavailable') => void;
    const source = { id: 'cta', title: 'Call to action', revision: 2 };
    const target = { id: 'cta-alt', title: 'Secondary CTA', revision: 1 };
    const { host } = await mount(work, async (id) => {
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision, blocks: [source, target] };
      if (id === 'artifact.get') {
        const opened = revision;
        if (opened === first) await finishFirst.promise;
        const layerTree = { roots: ['label'], nodes: { label: { kind: 'text', text: opened === first ? 'Earlier artwork' : 'Latest artwork' } } };
        return { artifact: { artifactId: 'acme', revision: opened, ownerAccountId: 'designer', access: 'owner',
          publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: 1,
          header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Buttons' },
          body: JSON.stringify({ v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [],
            provenance: [], specimens: [], assets: [], blocks: [{ ...source, layerTree }, { ...target, layerTree }] }),
        } };
      }
      throw new Error(id);
    }, {
      editorOptions: { initialSelection: { frameId, layerId: nodeId } },
      async watchLibrary(_id, onEvent) {
        publish = onEvent;
        return { dispose() {} };
      },
    });
    const swap = () => host.querySelector<HTMLButtonElement>('button[aria-label="Swap block"]')!;
    const artwork = () => [...host.querySelectorAll('[role=menu][aria-label="Swap block"] div')]
      .map(node => node.shadowRoot?.textContent ?? '').join('');
    await act(async () => swap().click());
    await act(async () => swap().click());
    revision = second;
    await act(async () => publish('invalidated'));
    await act(async () => swap().click());
    expect(artwork()).toContain('Latest artwork');
    await act(async () => finishFirst.resolve());
    expect(artwork()).toContain('Latest artwork');
  });

  it('shows edited placement fields and resets only the chosen field through the Work edit', async () => {
    const source = createPricingWork();
    const frame = source.frames[frameId]!;
    const block = placeDesignBlock({ id: 'cta', title: 'Call to action', revision: 1,
      layerTree: importDesignHtml('<section><h2 data-design-param="headline">Library title</h2><p data-design-param="subtitle">Library subtitle</p></section>'),
      parameters: [{ key: 'headline', kind: 'text', label: 'Headline' }, { key: 'subtitle', kind: 'text', label: 'Subtitle' }],
    }, 'acme', id => `placed-${id}`);
    const rootId = block.layerTree.roots[0]!;
    const section = block.layerTree.nodes[rootId];
    if (section?.kind !== 'element') throw new Error('Expected the placed section');
    const [heading, subheading] = section.children.map(id => block.layerTree.nodes[id]);
    if (heading?.kind !== 'element' || subheading?.kind !== 'element') throw new Error('Expected both placed fields');
    let work: DesignWorkV1 = { ...source, parameters: block.parameters,
      frames: { ...source.frames, [frameId]: { ...frame, layerTree: block.layerTree } } };
    work = editDesignWorkLayers(work, frameId, [
      { op: 'set_text', nodeId: heading.children[0]!, text: 'My title' },
      { op: 'set_text', nodeId: subheading.children[0]!, text: 'My subtitle' },
      { op: 'set_styles', nodeId: rootId, styles: { padding: '20px' } },
    ], 2).work;
    let bodyVersion = 2;
    const { host } = await mount(work, async (id, input) => {
      if (id === 'discussion.list') return emptyDiscussions;
      if (id === DESIGN_BLOCK_ACTION_IDS.list) return { revision: { headerVersion: 1, bodyVersion: 1 }, blocks: [{ id: 'cta', title: 'Call to action', revision: 1 }] };
      if (id === DESIGN_ACTION_IDS.read) return { work, header: { title: 'Pricing' }, revision: { headerVersion: 1, bodyVersion } };
      if (id === DESIGN_ACTION_IDS.edit) {
        const operations = DesignLayerEditBatchV1Schema.parse((input as { operations: unknown }).operations);
        bodyVersion++;
        const result = editDesignWorkLayers(work, frameId, operations, bodyVersion);
        work = result.work;
        return { result, revision: { headerVersion: 1, bodyVersion }, frameRevision: bodyVersion };
      }
      throw new Error(id);
    }, { opened: { artifactId: 'work', revision: { headerVersion: 1, bodyVersion: 2 }, title: 'Pricing', work },
      editorOptions: { initialSelection: { frameId, layerId: rootId } } });
    const fieldReset = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="Reset ${label}"]`);
    expect(host.querySelector('[aria-label="Parameters"]')?.textContent).toContain('2 edited');
    expect(fieldReset('Headline')).toBeTruthy();
    expect(fieldReset('Subtitle')).toBeTruthy();
    await act(async () => fieldReset('Headline')!.click());
    const saved = work.frames[frameId]!.layerTree.nodes;
    expect(saved[heading.children[0]!]).toMatchObject({ kind: 'text', text: 'Library title' });
    expect(saved[subheading.children[0]!]).toMatchObject({ kind: 'text', text: 'My subtitle' });
    expect(saved[rootId]).toMatchObject({ styles: { padding: '20px' } });
    expect([...host.querySelectorAll<HTMLInputElement>('[aria-label="Parameters"] input')].map(field => field.value))
      .toEqual(['Library title', 'My subtitle']);
    expect(fieldReset('Headline')).toBeNull();
    expect(fieldReset('Subtitle')).toBeTruthy();
    expect(host.querySelector('[aria-label="Parameters"]')?.textContent).toContain('1 edited');
  });

  it('DESIGN-C7: exposes Reset overrides, Detach, and Swap block controls for a selected placed block with Undo support', async () => {
    const base = createPricingWork();
    const nodeId = layerIdByName(base, frameId, 'Start a Team');
    const work = placed(base, nodeId, 2);
    const calls: Array<readonly [string, unknown]> = [];
    let bodyVersion = 1;
    const showStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
    const { host } = await mount(
      work,
      async (id, input) => {
        calls.push([id, input]);
        if (id === 'discussion.list') return emptyDiscussions;
        if (id === DESIGN_BLOCK_ACTION_IDS.list) {
          return {
            revision: { headerVersion: 1, bodyVersion: 4 },
            blocks: [
              { id: 'cta', title: 'Call to action', revision: 2 },
              { id: 'cta-alt', title: 'Secondary CTA', revision: 1, category: 'Buttons' },
            ],
          };
        }
        if (id === DESIGN_BLOCK_ACTION_IDS.refresh) {
          bodyVersion += 1;
          return {
            revision: { headerVersion: 1, bodyVersion },
            frameRevision: bodyVersion,
            localChangesKept: (input as { mode?: string }).mode === 'swap' ? 1 : 0,
            droppedSlots: (input as { mode?: string }).mode === 'swap' ? ['Button image'] : [],
            inverse: [{ op: 'set_stylesheet', stylesheet: `/* undo-${(input as { mode?: string }).mode} */` }],
          };
        }
        if (id === DESIGN_ACTION_IDS.read) {
          return {
            artifactId: 'work',
            revision: { headerVersion: 1, bodyVersion },
            header: { title: 'Pricing' },
            work: {
              ...work,
              frames: {
                ...work.frames,
                [frameId]: { ...work.frames[frameId]!, frameRevision: bodyVersion },
              },
            },
          };
        }
        if (id === DESIGN_ACTION_IDS.edit) {
          bodyVersion += 1;
          return {
            revision: { headerVersion: 1, bodyVersion },
            frameRevision: bodyVersion,
            rebased: true,
            result: { inverse: [] },
          };
        }
        throw new Error(id);
      },
      { onStatus: showStatus, editorOptions: { initialSelection: { frameId, layerId: nodeId } } },
    );

    const resetBtn = button(host, 'Reset overrides');
    expect(resetBtn).toBeDefined();
    await act(async () => resetBtn!.click());
    expect(calls.find(([id, payload]) => id === DESIGN_BLOCK_ACTION_IDS.refresh && (payload as { mode?: string }).mode === 'reset')).toBeDefined();

    const swapTrigger = host.querySelector<HTMLButtonElement>('button[aria-label="Swap block"]');
    expect(swapTrigger).not.toBeNull();
    await act(async () => swapTrigger!.click());
    const swapOption = [...host.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')].find(
      (element) => element.textContent?.includes('Secondary CTA'),
    );
    expect(swapOption).toBeDefined();
    await act(async () => swapOption!.click());
    expect(calls.find(([id, payload]) =>
      id === DESIGN_BLOCK_ACTION_IDS.refresh
      && (payload as { mode?: string; blockId?: string }).mode === 'swap'
      && (payload as { blockId?: string }).blockId === 'cta-alt',
    )).toBeDefined();
    const receipt = showStatus.mock.lastCall;
    expect(receipt?.[0]).toContain('1 local change kept');
    expect(receipt?.[0]).toContain('Button image');
    expect(receipt?.[1]?.label).toBe('Undo');
    await act(async () => receipt?.[1]?.run());
    expect(calls.filter(([id]) => id === DESIGN_ACTION_IDS.edit)).toEqual([[DESIGN_ACTION_IDS.edit,
      expect.objectContaining({ frameId, operations: [
        { op: 'set_stylesheet', stylesheet: '/* undo-swap */' },
      ] })]]);

    const detachBtn = button(host, 'Detach');
    expect(detachBtn).toBeDefined();
    await act(async () => detachBtn!.click());
    expect(calls.find(([id, payload]) => id === DESIGN_BLOCK_ACTION_IDS.refresh && (payload as { mode?: string }).mode === 'detach')).toBeDefined();

    const undo = host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!;
    expect(undo.disabled).toBe(false);
    await act(async () => undo.click());
    expect(calls.some(([id]) => id === DESIGN_ACTION_IDS.edit)).toBe(true);
  });
});


// Artifact transport is the boundary. All library/Work reads, writes, refreshes and inverses below are produced by Actions.
it.each([{ copied: false, failedWatch: false }, { copied: true, failedWatch: false }, { copied: false, failedWatch: true }, { copied: false, failedWatch: false, failedSiblings: true }])('carries real library revisions (%j) into Layers and matching tiles, focuses child fields, and reopens image placement/refresh/reset/Undo', async ({ copied, failedWatch, failedSiblings }) => {
  const initial = createPricingWork();
  type Row = { header: { kind: string; title: string }; revision: { headerVersion: number; bodyVersion: number }; body: string | { mime: string; blobId: string; sha256: string; sizeBytes: number }; bytes?: Uint8Array };
  const rows = new Map<string, Row>();
  let refuseWorkSave = false;
  let failListAfterPublish = false;
  let refuseFirstWatch = failedWatch;
  let refuseSystemRead = false;
  let refuseWorkReopen = false;
  const showStatus = vi.fn<Parameters<typeof mountDesignEditor>[0]['onStatus']>();
  const listeners = new Map<string, (event: 'invalidated') => void>();
  const refusedReads = new Set<string>();
  const image = FILL_TEMPLATE_HERO;
  const system = { v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: '', tokenModes: [], provenance: [], specimens: [], assets: [image.assetId], assetRoles: { [image.assetId]: { role: 'background', label: 'Sand texture' } }, blocks: [] };
  const packageBytes = encodeDesignPackageV1({ snapshot: JSON.stringify(system), assets: [image] });
  const binaryBody = (bytes: Uint8Array) => ({ mime: DESIGN_PACKAGE_MIME_V1, blobId: '4bf041e4-0b2f-4c8f-a821-869172e606fd', sha256: computeSha256HexDigest(bytes), sizeBytes: bytes.length });
  rows.set('acme', { header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Acme' }, revision: { headerVersion: 1, bodyVersion: 1 }, body: binaryBody(packageBytes), bytes: packageBytes });
  rows.set('work', { header: { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Pricing' }, revision: { headerVersion: 1, bodyVersion: 1 }, body: JSON.stringify(initial) });
  const context = { signal: new AbortController().signal, accountScope: { serverId: 'home', accountId: 'designer' },
    services: { storage: { account: { kv: { async get() { return null; } } } }, actions: { async execute(id: string, value: unknown, options?: {
      artifactBinaryTransfer?: NonNullable<import('@happier-dev/plugin-sdk/actions').ActionExecutionOptions['artifactBinaryTransfer']>;
    }) {
      if (id === 'artifact.get') {
        const { artifactId } = ArtifactActionInputSchemasV1['artifact.get'].parse(value);
        if (refusedReads.delete(artifactId)) throw new PluginError({ code: 'network_error' });
        if (artifactId === 'acme' && refuseSystemRead) {
          refuseSystemRead = false;
          throw new PluginError({ code: 'network_error' });
        }
        const row = rows.get(artifactId);
        if (row?.bytes) options?.artifactBinaryTransfer?.opened?.(artifactId, row.bytes);
        return { artifact: row ? { artifactId, ownerAccountId: 'designer', access: 'owner', publicAudience: 'none', seq: 1, createdAt: 1, updatedAt: row.revision.bodyVersion, header: row.header, body: row.body, revision: row.revision } : null };
      }
      if (id === 'artifact.create') {
        const created = ArtifactActionInputSchemasV1['artifact.create'].parse(value);
        if (!('uploadHandle' in created)) throw new Error('Expected the copied System package');
        const bytes = options?.artifactBinaryTransfer?.consume?.(created)?.bytes;
        if (!bytes) throw new Error('Expected the copied System bytes');
        const revision = { headerVersion: 1, bodyVersion: 1 };
        rows.set('acme', { body: binaryBody(bytes), bytes, header: {
          kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Acme',
        }, revision });
        return { artifactId: 'acme', revision };
      }
      if (id !== 'artifact.update') throw new Error(id);
      const update = ArtifactActionInputSchemasV1['artifact.update'].parse(value);
      const row = rows.get(update.artifactId)!;
      expect(update.expectedRevision).toEqual(row.revision);
      if (update.artifactId === 'work' && refuseWorkSave) {
        refuseWorkSave = false;
        throw new PluginError({ code: 'version_mismatch' });
      }
      if ('uploadHandle' in update) {
        row.bytes = options?.artifactBinaryTransfer?.consume?.(update)?.bytes;
        if (!row.bytes) throw new Error('Artifact update lost its bytes');
        row.body = binaryBody(row.bytes);
      } else {
        if (!('body' in update)) throw new Error('Expected inline body');
        row.body = update.body;
        delete row.bytes;
      }
      row.revision = { ...row.revision, bodyVersion: row.revision.bodyVersion + 1 };
      if (update.artifactId === 'acme') {
        refuseSystemRead = failListAfterPublish;
        failListAfterPublish = false;
      }
      if (!failedSiblings) listeners.get(update.artifactId)?.('invalidated');
      return { artifactId: update.artifactId, revision: row.revision };
    } } },
  } as unknown as PluginAccountActionContext;
  const studioSystemReads: unknown[] = [];
  const run = async (id: string, value: unknown) => {
    if (id === 'discussion.list') return emptyDiscussions;
    if (id === 'artifact.get') {
      if (ArtifactActionInputSchemasV1['artifact.get'].parse(value).artifactId === 'acme') studioSystemReads.push(value);
      return context.services.actions.execute(id, value as never);
    }
    if (id === 'artifact.list') return { items: [{ artifactId: 'acme', header: rows.get('acme')!.header }], nextCursor: null };
    const action = { ...designActions, ...designBlockActions }[id as keyof typeof designActions | keyof typeof designBlockActions];
    if (!action) throw new Error(id);
    // The host transport dispatches a typed public Action; its own schema parses the payload.
    return action.run(value as never, context);
  };
  const publish = async (title: string, systemId = 'acme') => run(DESIGN_BLOCK_ACTION_IDS.put, {
    ref: home(systemId), expectedRevision: rows.get(systemId)!.revision, blockId: 'cta', title: 'Call to action',
    layerTree: importDesignHtml(`<section data-name="Library card"><h2 data-name="Library headline" data-design-param="headline">${title}</h2><p data-name="Library subtitle" data-design-param="subtitle">Subtitle ${title}</p></section>`),
    parameters: [{ key: 'headline', kind: 'text', label: 'Headline' }, { key: 'subtitle', kind: 'text', label: 'Subtitle' }],
  });
  const publishOther = () => run(DESIGN_BLOCK_ACTION_IDS.put, {
    ref: home('acme'), expectedRevision: rows.get('acme')!.revision, blockId: 'other', title: 'Unrelated component',
    layerTree: importDesignHtml('<aside data-name="Other card">Another block</aside>'),
  });
  await publish('Library one');
  if (copied) {
    await publish('Library one');
    await publish('Library one');
    rows.set('publisher', rows.get('acme')!);
    await run(DESIGN_ACTION_IDS.duplicate, { ref: home('publisher'), title: 'Acme', destination: 'personal' });
  } else await publishOther();
  await run(DESIGN_BLOCK_ACTION_IDS.insert, { ref: home('work'), expectedRevision: rows.get('work')!.revision, frameId, systemRef: home('acme'), blockId: 'cta' });
  if (failedSiblings) {
    rows.set('second-system', { ...rows.get('acme')!, header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title: 'Second System' } });
    await publish('Other one', 'second-system');
    await run(DESIGN_BLOCK_ACTION_IDS.insert, { ref: home('work'), expectedRevision: rows.get('work')!.revision,
      frameId, systemRef: home('second-system'), blockId: 'cta' });
  }
  const read = async () => {
    const result = await run(DESIGN_ACTION_IDS.read, { ref: home('work'), includeAssets: 'scene' });
    const opened = result as unknown as { work: DesignWorkV1; revision: { headerVersion: number; bodyVersion: number } };
    const bytes = rows.get('work')!.bytes;
    return { ...opened, ...(bytes ? { media: decodeDesignPackageV1(bytes) } : {}) };
  };
  const text = (work: DesignWorkV1) => Object.values(work.frames[frameId]!.layerTree.nodes).filter(node => node.kind === 'text').map(node => node.text).join(' ');
  const opened = await read();
  const rootId = Object.entries(opened.work.frames[frameId]!.layerTree.nodes).find(([, node]) => node.kind === 'element' && node.attributes['data-name'] === 'Library card')![0];
  const root = opened.work.frames[frameId]!.layerTree.nodes[rootId]!;
  if (root.kind !== 'element') throw new Error('Expected placed card');
  const childId = root.children[0]!;
  const { host } = await mount(opened.work, run, {
    opened: { artifactId: 'work', revision: opened.revision, title: 'Pricing', work: opened.work },
    binary: { async read({ artifactId }) { return rows.get(artifactId)!.bytes!; }, async releaseRead() {},
      async withStagedUpload() { throw new Error('All library package writes go through the Action binary-transfer boundary'); } },
    reopen: async () => {
      if (refuseWorkReopen) {
        refuseWorkReopen = false;
        throw new PluginError({ code: 'network_error' });
      }
      return { artifactId: 'work', title: 'Pricing', ...await read() };
    },
    onStatus: showStatus,
    editorOptions: { initialSelection: { frameId, layerId: childId } },
    async watchLibrary(systemId, changed, options) {
      expect(['acme', ...(failedSiblings ? ['second-system'] : [])]).toContain(systemId);
      if (refuseFirstWatch) {
        refuseFirstWatch = false;
        throw new PluginError({ code: 'network_error' });
      }
      listeners.set(systemId, changed);
      const dispose = () => { if (listeners.get(systemId) === changed) listeners.delete(systemId); };
      options.signal.addEventListener('abort', dispose, { once: true });
      return { dispose };
    },
  });
  await vi.waitFor(() => expect(host.querySelector<HTMLInputElement>('.dce-libparams input[aria-label="Headline"]')).not.toBeNull());
  if (failedSiblings) {
    await act(async () => {
      await publish('Library two');
      await publish('Other two', 'second-system');
      for (const id of listeners.keys()) refusedReads.add(id);
      for (const invalidate of listeners.values()) invalidate('invalidated');
    });
    const retry = showStatus.mock.lastCall?.[1];
    expect(retry?.label).toBe('Retry');
    await act(async () => retry!.run());
    const updates = button(host, '2 updates from your libraries');
    expect(updates).toBeDefined();
    await act(async () => updates!.click());
    const popover = host.querySelector('[role="dialog"][aria-label="Library updates"]')!;
    await act(async () => button(popover, 'Update all')!.click());
    const saved = text((await read()).work);
    expect(saved).toContain('Library two');
    expect(saved).toContain('Other two');
    expect(button(host, '2 updates from your libraries')).toBeUndefined();
    return;
  }
  if (failedWatch) {
    expect(listeners.size).toBe(0);
    const retryObservation = showStatus.mock.lastCall?.[1];
    expect(retryObservation?.label).toBe('Retry');
    await act(async () => retryObservation!.run());
  }
  // Opening on a sub-element shows its placement's Parameters without taking focus from the canvas.
  expect(document.activeElement).not.toBe(host.querySelector('.dce-libparams input[aria-label="Headline"]'));
  const cardRow = (name = 'Library card') => [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(row => row.querySelector('.t')?.textContent === name)!;
  await act(async () => { if (cardRow().getAttribute('aria-expanded') !== 'true') cardRow().querySelector<HTMLElement>('.car')!.click(); });
  const selectChild = async (label: string) => act(async () => {
    [...host.querySelectorAll<HTMLElement>('[role="treeitem"]')].find(row => row.querySelector('.t')?.textContent === label)!.click();
  });
  await selectChild('Library subtitle');
  expect(document.activeElement).toBe(host.querySelector('.dce-libparams input[aria-label="Subtitle"]'));
  await selectChild('Library headline');
  expect(document.activeElement).toBe(host.querySelector('.dce-libparams input[aria-label="Headline"]'));
  const field = host.querySelector<HTMLInputElement>('.dce-libparams input[aria-label="Headline"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'My local headline');
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
  });
  await vi.waitFor(async () => expect(text((await read()).work)).toContain('My local headline'));
  await act(async () => {
    if (copied) {
      await run(DESIGN_BLOCK_ACTION_IDS.delete, { ref: home('acme'), expectedRevision: rows.get('acme')!.revision, blockId: 'cta' });
      await publishOther();
    }
    failListAfterPublish = !copied;
    await publish('Library two');
  });
  if (!copied) {
    const retryRead = showStatus.mock.lastCall?.[1];
    expect(retryRead?.label).toBe('Retry');
    await act(async () => retryRead!.run());
  }
  await vi.waitFor(() => expect(host.querySelector('[aria-label="Library update available"]')).not.toBeNull());
  const panel = await openInsertPanel(host, 'components');
  await vi.waitFor(() => expect(insertChoice(panel, 'Call to action')).toBeDefined());
  expect(insertChoice(panel, 'Call to action').textContent).toContain('Update available');
  expect(insertChoice(panel, 'Unrelated component').textContent).not.toContain('Update available');
  const refuseThenRetry = async (press: () => void) => {
    const before = await read();
    showStatus.mockClear();
    refuseWorkSave = true;
    await act(async () => press());
    expect(await read()).toEqual(before);
    const inspector = host.querySelector('[role="region"][aria-label="Library block"]');
    expect(inspector).not.toBeNull();
    expect.soft(inspector?.querySelector('[role="status"]')).toBeNull();
    expect(showStatus.mock.calls.filter(([, action]) => action?.label === 'Undo')).toHaveLength(0);
    const retry = showStatus.mock.lastCall?.[1];
    expect(retry?.label).toBe('Retry');
    await act(async () => retry!.run());
    expect((await read()).revision.bodyVersion).toBe(before.revision.bodyVersion + 1);
    expect.soft(showStatus.mock.lastCall?.[1]?.label).toBe('Undo');
  };
  await refuseThenRetry(() => button(host, 'Update')!.click());
  await vi.waitFor(async () => expect(text((await read()).work)).toContain('Subtitle Library two'));
  const afterUpdate = await read();
  expect(text(afterUpdate.work)).toContain('Subtitle Library two');
  expect(text(afterUpdate.work)).toContain('My local headline');
  expect(text(afterUpdate.work)).not.toContain('Library one');
  expect(host.querySelector('[aria-label="Library update available"]')).toBeNull();
  await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.click());
  await vi.waitFor(async () => expect(text((await read()).work)).toContain('Subtitle Library one'));
  // The docked Insert panel covers Layers; close it and press the placement again (Undo rebuilt its subtree).
  await act(async () => panel.querySelector<HTMLButtonElement>('button[aria-label="Close insert"]')!.click());
  await act(async () => {
    // With nothing selected the frame row is folded; open it to reach the placement.
    if (!cardRow()) [...host.querySelectorAll<HTMLElement>('[role="treeitem"][aria-expanded="false"]')][0]?.querySelector<HTMLElement>('.car')?.click();
  });
  await act(async () => cardRow().click());
  await refuseThenRetry(() => button(host, 'Reset overrides')!.click());
  await vi.waitFor(async () => expect(text((await read()).work)).toContain('Library two'));
  expect(text((await read()).work)).not.toContain('My local headline');
  await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.click());
  await vi.waitFor(async () => expect(text((await read()).work)).toContain('My local headline'));
  const images = await openInsertPanel(host, 'components');
  await act(async () => button(images, 'Images')!.click());
  // The chosen segment reads as chosen: its selected style follows the radio's checked state.
  const libraryContent = images.querySelector('[role="radiogroup"][aria-label="Library content"]')!;
  expect([...libraryContent.querySelectorAll('[role="radio"]')].map(radio => [radio.textContent, radio.getAttribute('aria-checked'), radio.classList.contains('on')]))
    .toEqual([['Components', 'false', false], ['Images', 'true', true]]);
  await vi.waitFor(() => expect(insertChoice(images, 'Sand texture')).toBeDefined());
  expect(studioSystemReads.at(-1)).toEqual({ artifactId: 'acme', revision: rows.get('acme')!.revision });
  const beforeImage = (await read()).revision.bodyVersion;
  refuseWorkReopen = true;
  await act(async () => insertChoice(images, 'Sand texture').click());
  expect((await read()).revision.bodyVersion).toBe(beforeImage + 1);
  const retryImage = showStatus.mock.lastCall?.[1];
  expect(retryImage?.label).toBe('Retry');
  await act(async () => retryImage!.run());
  const imageWork = await read();
  expect.soft(imageWork.revision.bodyVersion).toBe(beforeImage + 1);
  expect(Object.values(imageWork.work.frames[frameId]!.layerTree.nodes).some(node => node.kind === 'element' && node.tag === 'img' && node.assetId === image.assetId)).toBe(true);
  expect(rows.get('work')!.bytes && decodeDesignPackageV1(rows.get('work')!.bytes!).assets.get(image.assetId)?.bytes).toEqual(image.bytes);
  await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.click());
  await vi.waitFor(async () => expect(Object.values((await read()).work.frames[frameId]!.layerTree.nodes).some(node => node.kind === 'element' && node.assetId === image.assetId)).toBe(false));
  await act(async () => images.querySelector<HTMLButtonElement>('button[aria-label="Close insert"]')!.click());
  await act(async () => {
    if (!cardRow()) [...host.querySelectorAll<HTMLElement>('[role="treeitem"][aria-expanded="false"]')][0]?.querySelector<HTMLElement>('.car')?.click();
  });
  await act(async () => cardRow().click());
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Swap block"]')!.click());
  await refuseThenRetry(() => button(host, 'Unrelated component')!.click());
  const placements = async () => Object.values((await read()).work.frames[frameId]!.layerTree.nodes)
    .flatMap(node => readDesignBlockProvenance(node) ?? []);
  expect(await placements()).toMatchObject([{ blockId: 'other' }]);
  if (!button(host, 'Detach')) await act(async () => cardRow('Other card').click());
  await refuseThenRetry(() => button(host, 'Detach')!.click());
  expect(await placements()).toHaveLength(0);
  expect(text((await read()).work)).toContain('Another block');

  await run(DESIGN_BLOCK_ACTION_IDS.put, {
    ref: home('acme'), expectedRevision: rows.get('acme')!.revision, blockId: 'locked', title: 'Locked badge',
    layerTree: importDesignHtml('<aside data-design-lock="full">Locked badge</aside>'),
  });
  const lockedPanel = await openInsertPanel(host, 'components');
  await vi.waitFor(() => expect(insertChoice(lockedPanel, 'Locked badge')).toBeDefined());
  const beforeLocked = await read();
  await act(async () => insertChoice(lockedPanel, 'Locked badge').click());
  const afterLocked = await read();
  expect(text(afterLocked.work)).toContain('Locked badge');
  await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Undo"]')!.click());
  expect(text((await read()).work)).toBe(text(beforeLocked.work));
  await act(async () => host.querySelector<HTMLButtonElement>('.dce-band button[aria-label="Redo"]')!.click());
  expect((await read()).work.frames[frameId]!.layerTree).toEqual(afterLocked.work.frames[frameId]!.layerTree);
});
