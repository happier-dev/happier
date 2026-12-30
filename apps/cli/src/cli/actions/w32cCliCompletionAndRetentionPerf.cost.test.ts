import { describe, expect, it } from 'vitest';
import {
  type AccountEncryptionCurrentnessResponse,
  createPlainSessionOwnerMetadataEnvelopeV1,
  SessionOwnerMetadataV1Schema,
} from '@happier-dev/protocol';

import type { StoredCredentials } from '@/persistence';
import type { ActionCliField } from './compiledCommands';
import type { ActionCliParseTarget } from './parseCommandInput';
import { resolveActionCliInputCompletionCandidates } from './commandCompletion';
import { readRetainedConnectedServiceMaterializationKeys } from '@/daemon/connectedServices/materialize/cleanup/readRetainedConnectedServiceMaterializationKeys';

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makePlainSessionRow(id: string, retentionId: string) {
  const ownerMetadata = SessionOwnerMetadataV1Schema.parse({
    v: 1,
    connectedServices: {
      connectedServiceMaterializationIdentityV1: {
        v: 1,
        id: retentionId,
        createdAt: 1_000,
      },
    },
  });
  return {
    id,
    active: true,
    archivedAt: null,
    encryptionMode: 'plain',
    metadataLayoutVersion: 1,
    metadata: JSON.stringify({ v: 1 }),
    ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(ownerMetadata),
  };
}

describe('W32-C CLI Command Completion & Materialization Retention Cost Contracts', () => {
  it('completes wide action schemas in O(T + F) without O(T x F) field scans or 3x field-state evaluations', () => {
    const FIELD_COUNT = 40;
    const COMMITTED_COUNT = 20;

    let flagPropertyReads = 0;
    let draftInputPropertyReads = 0;

    const fields: ActionCliField[] = Array.from({ length: FIELD_COUNT }, (_, i) => {
      const flagValue = `--field-${i}`;
      const aliasValue = `--f-${i}`;
      const base: ActionCliField = {
        path: `field${i}`,
        flag: flagValue,
        aliases: [aliasValue],
        kind: i % 5 === 0 ? 'string_list' : i % 3 === 0 ? 'boolean' : 'string',
        required: false,
        positional: false,
        description: `Field ${i}`,
        listSeparator: null,
        maxSelections: i % 5 === 0 ? 3 : null,
        choices: null,
        optionsSourceId: null,
        visibleWhen: null,
        requiredWhen: null,
        disabledWhen: null,
        minimum: null,
        maximum: null,
        exclusiveMinimum: null,
        exclusiveMaximum: null,
      } as unknown as ActionCliField;

      return new Proxy(base, {
        get(target, prop, receiver) {
          if (prop === 'flag') flagPropertyReads += 1;
          if (prop === 'visibleWhen' || prop === 'disabledWhen') draftInputPropertyReads += 1;
          return Reflect.get(target, prop, receiver);
        },
      });
    });

    const target: ActionCliParseTarget = {
      fields,
      positionals: [],
      variadicPositional: null,
    } as unknown as ActionCliParseTarget;

    const committed: string[] = [];
    for (let i = 0; i < COMMITTED_COUNT; i += 1) {
      if (fields[i]!.kind === 'boolean') {
        committed.push(`--field-${i}`);
      } else {
        committed.push(`--field-${i}`, `val-${i}`);
      }
    }

    const candidates = resolveActionCliInputCompletionCandidates({
      target,
      committed,
      prefix: '--',
    });

    // Correctness check: uncommitted fields remain offered, committed non-list fields are omitted,
    // and repeatable string_list fields below maxSelections remain offered.
    expect(candidates).toContain('--field-39');
    expect(candidates).toContain('--field-0'); // string_list, 1 < maxSelections(3)
    expect(candidates).not.toContain('--field-1'); // committed string
    expect(candidates).not.toContain('--field-3'); // committed boolean

    // Cost contract:
    // Old O(T x F) `command.fields.find(c => acceptedSpellings(c).includes(name))` + 3x `resolveActionCliFieldState`
    // triggers ~1,500+ `.flag` reads and ~240+ `visibleWhen/disabledWhen` reads.
    // Indexed O(T + F) + single-pass field-state resolution stays strictly bounded.
    expect(flagPropertyReads).toBeLessThanOrEqual(FIELD_COUNT * 7);
    expect(draftInputPropertyReads).toBeLessThanOrEqual(FIELD_COUNT * 2);
  });

  it('fetches active and archived session pages concurrently while preserving deterministic key order and dedup', async () => {
    const credentials: StoredCredentials = {
      token: 'token',
      encryption: { type: 'legacy', secret: new Uint8Array(32).fill(1) },
    };
    const currentness: AccountEncryptionCurrentnessResponse = {
      mode: 'plain',
      version: 1,
      signingKeyFingerprint: null,
      contentKeyFingerprint: null,
      updatedAt: 1,
      recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
    };

    const activeGate = createDeferred<{
      sessions: ReturnType<typeof makePlainSessionRow>[];
      nextCursor: string | null;
      hasNext: boolean;
    }>();
    const archivedGate = createDeferred<{
      sessions: ReturnType<typeof makePlainSessionRow>[];
      nextCursor: string | null;
      hasNext: boolean;
    }>();

    let inFlight = 0;
    let maxConcurrent = 0;
    const requestedArchivedFlags: boolean[] = [];

    const runPromise = readRetainedConnectedServiceMaterializationKeys({
      credentials,
      getAccountEncryptionCurrentness: async () => currentness,
      fetchSessionsPage: async (params) => {
        const isArchived = params.archivedOnly === true;
        requestedArchivedFlags.push(isArchived);
        inFlight += 1;
        maxConcurrent = Math.max(maxConcurrent, inFlight);
        try {
          return isArchived ? await archivedGate.promise : await activeGate.promise;
        } finally {
          inFlight -= 1;
        }
      },
    });

    // Wait a tick for concurrent page requests to start.
    await new Promise((resolve) => setTimeout(resolve, 10));

    // Cost contract: both active (archivedOnly=false) and archived (archivedOnly=true) streams
    // must be in flight concurrently (maxConcurrent === 2), cutting 2x sequential RTT wait.
    expect(maxConcurrent).toBe(2);
    expect(requestedArchivedFlags).toEqual([false, true]);

    // Resolve archived BEFORE active to prove deterministic active-first ordering & deduplication.
    archivedGate.resolve({
      sessions: [
        makePlainSessionRow('s-arch-1', 'shared-key'),
        makePlainSessionRow('s-arch-2', 'archived-only-key'),
      ],
      nextCursor: null,
      hasNext: false,
    });
    activeGate.resolve({
      sessions: [
        makePlainSessionRow('s-act-1', 'active-key'),
        makePlainSessionRow('s-act-2', 'shared-key'),
      ],
      nextCursor: null,
      hasNext: false,
    });

    const keys = await runPromise;
    expect(keys).toEqual(['active-key', 'shared-key', 'archived-only-key']);
  });
});
