import { PluginError, type JsonValue } from '@happier-dev/plugin-sdk';
import { describe, expect, it } from 'vitest';

import type { DesignDraftDevice } from './designMarkupDrafts.js';
import { createDesignWaitingEdits, type DesignWaitingEdit } from './designWaitingEdits.js';

describe('waiting Design edits', () => {
  it('keeps restored edits after a layer lock sent before the device read completed is saved', async () => {
    const frameId = 'frame';
    const a = { id: 'a', frameId, frameRevision: 1, inverse: [], operations: [{ op: 'set_text', nodeId: 'text', text: 'A' }] } satisfies DesignWaitingEdit;
    const b = { id: 'b', frameId, frameRevision: 2, inverse: [], operations: [{ op: 'set_text', nodeId: 'text', text: 'B' }] } satisfies DesignWaitingEdit;
    const initialRead = Promise.withResolvers<void>();
    let stored: Record<string, unknown> = { a, b };
    const request: DesignDraftDevice['request'] = async input => {
      if (input.operation === 'read') {
        await initialRead.promise;
        return { status: 'ready', value: structuredClone(stored) as JsonValue };
      }
      if (input.operation === 'update') {
        stored = { ...stored, ...input.set };
        for (const id of input.unset ?? []) delete stored[id];
      }
      return { status: 'ready', value: null };
    };
    const device = { request, key: 'design' };
    const current = createDesignWaitingEdits(device);
    const restoring = current.restore();
    const lock = current.keep({ frameId, frameRevision: 3, inverse: [],
      operations: [{ op: 'set_attributes', nodeId: 'other-layer', attributes: { 'data-design-lock': 'full' } }] });
    initialRead.resolve();
    expect(await restoring).toEqual([a, b]);
    await lock!.send(async () => {}, () => false);
    await expect(current.keep(a, a.id)!.send(async () => { throw new PluginError({ code: 'network_error' }); }, () => false))
      .rejects.toMatchObject({ code: 'network_error' });
    expect(await current.restore()).toEqual([]);
    expect(await createDesignWaitingEdits(device).restore()).toEqual([a, b]);
  });

  it('keeps what a second editor added while the first one gets its answer', async () => {
    let stored: Record<string, unknown> = {};
    const reading = Promise.withResolvers<void>();
    const held = Promise.withResolvers<void>();
    let hold = true;
    const device: DesignDraftDevice = { key: 'design', request: async input => {
      if (input.operation === 'read') {
        const value = structuredClone(stored) as JsonValue;
        reading.resolve();
        if (hold) await held.promise;
        return { status: 'ready', value };
      }
      if (input.operation === 'write') stored = structuredClone(input.value) as typeof stored;
      if (input.operation === 'update') {
        stored = { ...input.initial, ...stored, ...input.set };
        if (input.append) stored[input.append.field] = [...stored[input.append.field] as JsonValue[], ...input.append.items];
        for (const id of input.unset ?? []) delete stored[id];
      }
      return { status: 'ready', value: null };
    } };
    const [first, second] = [createDesignWaitingEdits(device), createDesignWaitingEdits(device)];
    await first.keep({ title: 'A' })!.send(async () => {}, () => false);
    const restoring = first.restore();
    await reading.promise;
    await expect(second.keep({ title: 'B' })!.send(async () => { throw new PluginError({ code: 'network_error' }); }, () => false)).rejects.toThrow();
    hold = false;
    held.resolve();
    await restoring;
    await first.restore();
    expect(await createDesignWaitingEdits(device).restore()).toMatchObject([{ title: 'B' }]);
  });
});
