// @vitest-environment jsdom
import { act } from 'react';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  DESIGN_ACTION_IDS,
  DESIGN_BLOCK_ACTION_IDS,
} from '../actions/designActionIds.js';
import { stampDesignBlockProvenance } from '../artifacts/designBlocks.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { createPricingWork, layerIdByName } from '../testkit/pricingWork.js';
import { mountDesignEditor } from './mountDesignEditor.js';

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
  executeAction: (id: string, input: unknown) => Promise<unknown>,
) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.createElement('div');
  document.body.append(host);
  const lifetime = new AbortController();
  const statuses: string[] = [];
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
      executeAction: vi.fn(executeAction) as never,
      signal: lifetime.signal,
      serverId: 'home',
      chrome: 'studio',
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
    });
  });
  return { host, statuses };
}

const button = (root: ParentNode, text: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('button')].find(
    (element) => element.textContent?.trim() === text,
  );

describe('Studio component library', () => {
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
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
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
          frameRevision: 2,
          localChangesKept: 1,
          inverse,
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
          frameId,
          nodeId,
          systemRef: home('acme'),
          mode: 'update',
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

  it('reads no library for a Work without placed blocks', async () => {
    const calls: string[] = [];
    const { host } = await mount(createPricingWork(), async (id) => {
      calls.push(id);
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      throw new Error(id);
    });
    expect(calls).toEqual([DESIGN_ACTION_IDS.commentsList]);
    expect(
      host.querySelector('button[aria-label$="from your libraries"]'),
    ).toBeNull();
  });

  it('saves a layer to a chosen Design system from its row menu', async () => {
    const work = createPricingWork();
    const nodeId = layerIdByName(work, frameId, 'Hero');
    const calls: Array<readonly [string, unknown]> = [];
    const { host, statuses } = await mount(work, async (id, input) => {
      calls.push([id, input]);
      if (id === DESIGN_ACTION_IDS.commentsList) return emptyDiscussions;
      if (id === 'artifact.list')
        return {
          items: [{ artifactId: 'acme', header: { title: 'Acme web' } }],
          nextCursor: null,
        };
      if (id === DESIGN_BLOCK_ACTION_IDS.list)
        return { revision: { headerVersion: 2, bodyVersion: 9 }, blocks: [] };
      if (id === DESIGN_BLOCK_ACTION_IDS.put)
        return {
          revision: { headerVersion: 2, bodyVersion: 10 },
          block: { id: 'saved' },
        };
      throw new Error(id);
    });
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
      '[role="dialog"][aria-label="Save to library"]',
    )!;
    expect(
      sheet.querySelector<HTMLButtonElement>(
        'button[aria-label="Save to: Acme web"]',
      ),
    ).not.toBeNull();
    const category = [...sheet.querySelectorAll<HTMLInputElement>('input')][1]!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )!.set!.call(category, 'Buttons');
      category.dispatchEvent(new Event('input', { bubbles: true }));
    });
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
    expect(host.querySelector('[aria-label="Save to library"]')).toBeNull();
    expect(statuses.at(-1)).toBe('Saved Hero to Acme web.');
  });
});
