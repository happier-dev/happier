import { isRecord } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import {
  DESIGN_REPO_DIRECTORY,
  type DesignRepoRef,
} from '../actions/designRepoContracts.js';
import { createPricingWork } from '../testkit/pricingWork.js';
import type { DesignEditorMountInput } from './mountDesignEditor.js';
import { readRepoDesignEditor } from './repoDesignEditor.js';

const ref: DesignRepoRef = {
  kind: 'repo',
  workspaceId: 'workspace',
  machineId: 'machine',
  path: `${DESIGN_REPO_DIRECTORY}/pricing/work.json`,
};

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
