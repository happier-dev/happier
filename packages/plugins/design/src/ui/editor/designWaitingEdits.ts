import { isPluginError, isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { z } from 'zod/v4';

import { DesignLayerEditV1Schema, type DesignLayerEditV1 } from '../../artifacts/designWorkV1.js';
import { isDesignNetworkFailure } from '../designMessages.js';
import type { DesignDraftDevice } from './designMarkupDrafts.js';

const WaitingEditSchema = z.union([
  z.object({ id: z.string(), frameId: z.string(), frameRevision: z.number(), operations: DesignLayerEditV1Schema.array(),
    /** What the change replaced when it was made; only compared. */
    inverse: z.unknown() }),
  z.object({ id: z.string(), title: z.string(), basis: z.object({ title: z.string(), headerVersion: z.number() }).optional() }),
]);
export type DesignWaitingEdit = z.infer<typeof WaitingEditSchema>;
type NewWaitingEdit = Readonly<{ frameId: string; frameRevision: number; operations: readonly DesignLayerEditV1[]; inverse: readonly DesignLayerEditV1[] } | Omit<Extract<DesignWaitingEdit, { title: string }>, 'id'>>;

/** Refused changes with no text to recover can be removed from the device. */
export function designWaitingText(operations: readonly DesignLayerEditV1[]) {
  return operations.flatMap(operation => operation.op === 'set_text' && operation.text.trim() ? [operation] : []);
}

const REFUSED = new Set(['design_invalid_edit', 'access_denied', 'forbidden']);

/** Changes this device sent, kept until the Home answers, so closing the page can't lose them. */
export function createDesignWaitingEdits(device: DesignDraftDevice | undefined) {
  /** Edits already taken up by this visit. The device keeps their insertion order. */
  const own = new Map<string, DesignWaitingEdit | NewWaitingEdit>();
  let turn: Promise<unknown> = Promise.resolve();
  const next = <T>(run: (at: DesignDraftDevice) => Promise<T>): Promise<T | undefined> => {
    const result = turn.then(() => device && run(device)).catch(() => undefined);
    turn = result;
    return result;
  };
  /** Change only the records this visit settled, so another editor's additions remain intact. */
  function forget(ids: string[]) {
    for (const id of ids) own.delete(id);
    void next(at => at.request({ operation: 'update', scope: 'plugin', key: at.key, initial: {}, unset: ids }));
  }
  const answered = (id: string) => {
    if (own.has(id)) forget([id]);
  };
  return {
    /** What an earlier visit left behind; this page waits for these from now on. */
    async restore(): Promise<DesignWaitingEdit[] | null | undefined> {
      if (!device) return undefined;
      // A refused or failed read leaves the stored edits in place for a later visit.
      return (await next(async at => {
        const result = await at.request({ operation: 'read', scope: 'plugin', key: at.key });
        if (result.status !== 'ready') return null;
        if (!isRecord(result.value)) return [];
        return Object.values(result.value).flatMap(value => {
          const edit = WaitingEditSchema.safeParse(value).data;
          if (!edit || own.has(edit.id)) return [];
          own.set(edit.id, edit);
          return [edit];
        });
      })) ?? null;
    },
    /** Keep one change while `send` is out. A restored one passes its `id` and is already kept. */
    keep(edit: NewWaitingEdit, id?: string) {
      const kept = id ?? globalThis.crypto.randomUUID();
      if (!device) return;
      if (id === undefined) own.set(kept, edit);
      const deviceSaved = id !== undefined ? Promise.resolve(true) : next(at => at.request({
        operation: 'update', scope: 'plugin', key: at.key, initial: {},
        set: { [kept]: projectNativeJsonValueForTransport({ id: kept, ...edit }) as JsonValue },
      })).then(result => result?.status === 'ready');
      const keepsText = 'operations' in edit && designWaitingText(edit.operations).length > 0;
      const sendKept = async (send: () => Promise<void>, stopped: () => boolean) => {
        try {
          await send();
        } catch (error) {
          if (!keepsText && !stopped() && (isPluginError(error) ? REFUSED.has(error.code) : !isDesignNetworkFailure(error))) answered(kept);
          throw error;
        }
        if (!stopped()) answered(kept);
      };
      function saved() {
        if (!own.has(kept) || !('operations' in edit)) return;
        const textNodes = new Set(edit.operations.flatMap(operation => operation.op === 'set_text' ? [operation.nodeId] : []));
        if (!textNodes.size) return answered(kept);
        const settled = [kept];
        for (const [earlierId, earlier] of own) {
          if (earlierId === kept) break;
          if ('operations' in earlier && earlier.frameId === edit.frameId && earlier.operations.length
            && earlier.operations.every(operation => operation.op === 'set_text' && textNodes.has(operation.nodeId))) {
            settled.push(earlierId);
          }
        }
        forget(settled);
      }
      return { id: kept, send: sendKept, deviceSaved, saved };
    },
    /** A restored change whose effect is already saved. */
    drop: answered,
  };
}
