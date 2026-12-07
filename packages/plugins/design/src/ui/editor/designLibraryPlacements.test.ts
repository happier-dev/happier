import { describe, expect, it } from 'vitest';

import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { stampDesignBlockProvenance } from '../../artifacts/designBlocks.js';
import {
  designLibrarySystemIds,
  projectDesignLibraryPlacements,
} from './designLibraryPlacements.js';

function element(id: string, children: string[] = []) {
  return {
    kind: 'element' as const,
    namespace: 'html' as const,
    tag: 'div',
    attributes: {},
    styles: {},
    children,
  };
}

function frameWith(
  roots: Readonly<
    Record<
      string,
      Readonly<{ systemId: string; blockId: string; revision: number } | null>
    >
  >,
) {
  let tree = {
    roots: Object.keys(roots),
    nodes: Object.fromEntries(
      Object.keys(roots).map((id) => [id, element(id)]),
    ),
  };
  for (const [id, provenance] of Object.entries(roots)) {
    if (!provenance) continue;
    const stamped = stampDesignBlockProvenance(
      { roots: [id], nodes: { [id]: tree.nodes[id]! } },
      provenance,
    );
    tree = { ...tree, nodes: { ...tree.nodes, [id]: stamped.nodes[id]! } };
  }
  return { layerTree: tree, stylesheet: '', styles: {}, frameRevision: 1 };
}

const work = {
  frames: {
    slide1: frameWith({
      heroStat: { systemId: 'acme', blockId: 'hero', revision: 2 },
    }),
    slide2: frameWith({
      card: { systemId: 'acme', blockId: 'card', revision: 1 },
      logo: null,
    }),
    slide3: frameWith({
      card3: { systemId: 'acme', blockId: 'card', revision: 2 },
      quote: { systemId: 'personal', blockId: 'quote', revision: 4 },
    }),
  },
} as unknown as DesignWorkV1;

describe('Design library placements', () => {
  it('names each System a Work places blocks from once, so opening reads each library once', () => {
    expect(designLibrarySystemIds(work)).toEqual(['acme', 'personal']);
  });

  it('projects each placed block against its library and counts only placements that are behind', () => {
    const libraries = new Map([
      [
        'acme',
        {
          blocks: [
            { id: 'hero', title: 'Hero Stat', revision: 3 },
            { id: 'card', title: 'Feature Card', revision: 2 },
          ],
        },
      ],
      [
        'personal',
        {
          blocks: [{ id: 'quote', title: 'Quote Slide', revision: 4 }],
        },
      ],
    ]);
    const projection = projectDesignLibraryPlacements(work, libraries);
    expect(
      projection.behind.map((placement) => [
        placement.frameId,
        placement.nodeId,
        placement.revision,
        placement.latest,
      ]),
    ).toEqual([
      ['slide1', 'heroStat', 2, 3],
      ['slide2', 'card', 1, 2],
    ]);
    expect(projection.behind[0]).toMatchObject({
      title: 'Hero Stat',
      systemId: 'acme',
      blockId: 'hero',
    });
    // The up-to-date copy of the same block is a placement too, just not behind.
    expect(
      projection.placements.find((placement) => placement.nodeId === 'card3'),
    ).toMatchObject({ latest: 2, behind: false });
  });

  it('never calls a placement behind when its library or block cannot be read', () => {
    const projection = projectDesignLibraryPlacements(
      work,
      new Map([['acme', { blocks: [] }]]),
    );
    expect(projection.behind).toEqual([]);
    expect(
      projection.placements.find((placement) => placement.nodeId === 'quote'),
    ).toMatchObject({ latest: undefined, behind: false });
  });
});
