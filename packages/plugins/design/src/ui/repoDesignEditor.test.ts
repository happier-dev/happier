import { isRecord } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import {
  DESIGN_REPO_DIRECTORY,
  type DesignRepoRef,
} from '../actions/designRepoContracts.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import type { DesignEditorMountInput } from './mountDesignEditor.js';
import { mergeCheckoutDraft, readRepoDesignEditor } from './repoDesignEditor.js';

const ref: DesignRepoRef = {
  kind: 'repo',
  workspaceId: 'workspace',
  machineId: 'machine',
  path: `${DESIGN_REPO_DIRECTORY}/pricing/work.json`,
};

describe('mergeCheckoutDraft', () => {
  it('keeps a one-sided parameter edit and refuses when both copies edited the parameter list', () => {
    const work = createPricingWork();
    const parameters = [
      { kind: 'text' as const, key: 'headline', label: 'Headline' },
      { kind: 'text' as const, key: 'subtitle', label: 'Subtitle' },
    ];
    const previous = { ...work, parameters };
    const draft = { ...work, parameters: [{ ...parameters[0]!, label: 'Draft headline' }, parameters[1]!] };
    const refreshed = { ...work, parameters: [parameters[0]!, { ...parameters[1]!, label: 'Checkout subtitle' }] };
    expect(mergeCheckoutDraft(previous, draft, previous).parameters).toEqual(draft.parameters);
    expect(mergeCheckoutDraft(previous, previous, refreshed).parameters).toEqual(refreshed.parameters);
    expect(() => mergeCheckoutDraft(previous, draft, refreshed)).toThrow(expect.objectContaining({ code: 'design_invalid_edit' }));
  });

  it('refuses to delete a group whose text a colleague changed, and keeps their change beside it', () => {
    const work = createPricingWork();
    const [frameId, frame] = Object.entries(work.frames)[0]!;
    const text = (words: string) => ({ kind: 'text' as const, text: words });
    const element = (children: string[]) => ({ kind: 'element' as const, namespace: 'html' as const, tag: 'div', attributes: {}, styles: {}, children });
    const withTree = (roots: string[], nodes: Record<string, ReturnType<typeof text> | ReturnType<typeof element>>) => ({
      ...work, frames: { ...work.frames, [frameId]: { ...frame, layerTree: { roots, nodes } } },
    }) as typeof work;
    const beside = { beside: element(['beside-text']), 'beside-text': text('Beside') };
    const group = { group: element(['inside']), inside: text('Inside') };
    const previous = withTree(['group', 'beside'], { ...group, ...beside });
    const draft = withTree(['beside'], beside);

    const inside = withTree(['group', 'beside'], { ...group, inside: text('Written by a colleague'), ...beside });
    expect(() => mergeCheckoutDraft(previous, draft, inside)).toThrow(expect.objectContaining({ code: 'design_invalid_edit' }));

    const outside = withTree(['group', 'beside'], { ...group, ...beside, 'beside-text': text('Written by a colleague') });
    const merged = mergeCheckoutDraft(previous, draft, outside).frames[frameId]!.layerTree;
    expect(merged.roots).toEqual(['beside']);
    expect(merged.nodes['beside-text']).toEqual(text('Written by a colleague'));
  });
});

describe('readRepoDesignEditor', () => {
  it('still closes the media transfer after the read is aborted mid-transfer', async () => {
    const work = createPricingWork();
    const controller = new AbortController();
    const closes: AbortSignal[] = [];
    // The host Action transport is the UI's system boundary: each call settles or rejects on its own signal.
    const executeAction: DesignEditorMountInput['executeAction'] = async (
      id,
      input,
      options,
    ) => {
      if (isRecord(input) && 'assetTransferClose' in input) {
        closes.push(options.signal);
        return {};
      }
      if (isRecord(input) && 'assetChunk' in input) {
        controller.abort();
        throw options.signal.reason;
      }
      expect(id).toBe(DESIGN_ACTION_IDS.read);
      return {
        ref,
        title: 'Pricing',
        work,
        diagnostics: [],
        repoSaveBasis: { manifestHash: 'a'.repeat(64), files: {} },
        header: { title: 'Pricing', kind: work.kind },
        breakpoints: [],
        media: {
          assets: [
            {
              assetId: 'hero',
              mime: 'image/png',
              transfer: {
                kind: 'repo_asset_chunks',
                sizeBytes: 4,
                sha256: 'b'.repeat(64),
                chunkBytes: 4,
              },
            },
          ],
          transfer: { id: 'transfer-1', paths: { hero: 'assets/hero.png' } },
        },
      };
    };

    await expect(
      readRepoDesignEditor(executeAction, ref, controller.signal),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(closes).toHaveLength(1);
    expect(closes[0]?.aborted).toBe(false);
  });
});
