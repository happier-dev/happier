import { isPluginError, type JsonValue } from '@happier-dev/plugin-sdk';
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

const EMPTY = { edits: [] };
/**
 * The Home read the change and said no; keeping it would only repeat the same refusal. One that met somebody else's
 * version stays: the next visit asks again, and the changes made after it wait for the same answer.
 */
const REFUSED = new Set(['design_invalid_edit', 'access_denied', 'forbidden']);

/** Changes this device sent, kept until the Home answers, so closing the page can't lose them. */
export function createDesignWaitingEdits(device: DesignDraftDevice | undefined) {
  /** Edits already taken up by this visit. The device keeps their insertion order. */
  const own = new Set<string>();
  let turn: Promise<unknown> = Promise.resolve();
  const next = <T>(run: (at: DesignDraftDevice) => Promise<T>): Promise<T | undefined> => {
    const result = turn.then(() => device && run(device)).catch(() => undefined);
    turn = result;
    return result;
  };
  async function read(at: DesignDraftDevice): Promise<DesignWaitingEdit[]> {
    const result = await at.request({ operation: 'read', scope: 'plugin', key: at.key });
    const edits = result.status === 'ready' && typeof result.value === 'object' && result.value !== null && 'edits' in result.value
      ? result.value.edits : [];
    return Array.isArray(edits) ? edits.flatMap(edit => WaitingEditSchema.safeParse(edit).data ?? []) : [];
  }
  function forget(id: string) {
    void next(async at => {
      const kept = (await read(at)).filter(edit => edit.id !== id);
      await at.request({ operation: 'write', scope: 'plugin', key: at.key, value: projectNativeJsonValueForTransport({ edits: kept }) });
    });
  }
  /** A receipt settles only its own edit. */
  const answered = (id: string) => {
    if (own.delete(id)) forget(id);
  };
  return {
    /** What an earlier visit left behind; this page waits for these from now on. */
    restore: () => next(async at => {
      return (await read(at)).filter(edit => {
        if (own.has(edit.id)) return false;
        own.add(edit.id);
        return true;
      });
    }),
    /** Keep one change while `send` is out. A restored one passes its `id` and is already kept. */
    keep(edit: NewWaitingEdit, id?: string) {
      const kept = id ?? globalThis.crypto.randomUUID();
      if (id === undefined) {
        own.add(kept);
        void next(at => at.request({ operation: 'update', scope: 'plugin', key: at.key, initial: EMPTY,
          append: { field: 'edits', items: [projectNativeJsonValueForTransport({ id: kept, ...edit }) as JsonValue] } }));
      }
      return async (send: () => Promise<void>, stopped: () => boolean) => {
        try {
          await send();
        } catch (error) {
          if (!stopped() && (isPluginError(error) ? REFUSED.has(error.code) : !isDesignNetworkFailure(error))) answered(kept);
          throw error;
        }
        if (!stopped()) answered(kept);
      };
    },
    /** A restored change whose effect is already saved. */
    drop: answered,
  };
}
