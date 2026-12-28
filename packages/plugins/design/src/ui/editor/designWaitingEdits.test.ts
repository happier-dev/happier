import { PluginError } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import type { DesignDraftDevice } from './designMarkupDrafts.js';
import { createDesignWaitingEdits, type DesignWaitingEdit } from './designWaitingEdits.js';

describe('waiting Design edits', () => {
  it('keeps restored edits after a layer lock sent before the device read completed is saved', async () => {
    const frameId = 'frame';
    const a = { id: 'a', frameId, frameRevision: 1, inverse: [], operations: [{ op: 'set_text', nodeId: 'text', text: 'A' }] } satisfies DesignWaitingEdit;
    const b = { id: 'b', frameId, frameRevision: 2, inverse: [], operations: [{ op: 'set_text', nodeId: 'text', text: 'B' }] } satisfies DesignWaitingEdit;
    const initialRead = Promise.withResolvers<void>();
    let edits = [a, b];
    const request: DesignDraftDevice['request'] = async input => {
      if (input.operation === 'read') {
        await initialRead.promise;
        return { status: 'ready', value: { edits } };
      }
      if (input.operation === 'update') edits = [...edits, ...input.append!.items as typeof edits];
      if (input.operation === 'write') edits = (input.value as { edits: typeof edits }).edits;
      return { status: 'ready', value: null };
    };
    const device = { request, key: 'design' };
    const current = createDesignWaitingEdits(device);
    const restoring = current.restore();
    const lock = current.keep({ frameId, frameRevision: 3, inverse: [],
      operations: [{ op: 'set_attributes', nodeId: 'other-layer', attributes: { 'data-design-lock': 'full' } }] });
    initialRead.resolve();
    expect(await restoring).toEqual([a, b]);
    await lock(async () => {}, () => false);
    await expect(current.keep(a, a.id)(async () => { throw new PluginError({ code: 'network_error' }); }, () => false))
      .rejects.toMatchObject({ code: 'network_error' });
    expect(await current.restore()).toEqual([]);
    expect(await createDesignWaitingEdits(device).restore()).toEqual([a, b]);
  });
});
