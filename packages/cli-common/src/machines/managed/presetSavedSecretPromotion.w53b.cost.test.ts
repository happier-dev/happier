import { describe, expect, it } from 'vitest';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedMachinePresetContentV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedOpaquePresetReadV1Schema } from '@happier-dev/protocol/machines/managed/actionsV1';
import {
  captureManagedMachinePresetSavedSecretReferencesV1,
  prepareManagedMachinePresetSavedSecretPromotionRewritesV1,
} from './presetSavedSecretPromotion.js';

function makePreset(index: number, ref: string) {
  return ManagedMachinePresetV1Schema.parse({
    id: `preset-${index}`,
    homeId: 'home',
    revision: index + 1,
    owner: { kind: 'account', accountId: 'owner' },
    contentEncryptionMode: 'plain',
    content: {
      t: 'plain',
      v: ManagedMachinePresetContentV1Schema.parse({
        v: 1,
        name: `Preset ${index}`,
        setup: { secretRefs: { v: 1, bindings: { TOKEN: { ref, ...(ref.startsWith('happier:shared-secret:') ? { revision: 1 } : {}) } } } },
      }),
    },
    recipients: [],
  });
}

function makeSnapshot(index: number, ref: string) {
  const content = ManagedMachinePresetContentV1Schema.parse({
    v: 1,
    name: `Snap ${index}`,
    setup: { secretRefs: { v: 1, bindings: { TOKEN: { ref, ...(ref.startsWith('happier:shared-secret:') ? { revision: 1 } : {}) } } } },
  });
  return ManagedOpaquePresetReadV1Schema.parse({
    machine: {
      id: `managed-${index}`,
      homeId: 'home',
      custodianAccountId: 'owner',
      preset: { id: `preset-${index}`, revision: 1, contentEncryptionMode: 'plain' },
      allocation: 'unsubmitted',
      creationState: 'active',
      desired: 'start',
      desiredWhen: 'now',
      intentRevision: 0,
      retention: { kind: 'until-delete' },
      wakeOnAcceptedMessage: false,
    },
    presetContent: { content: { t: 'plain', v: content }, recipientEnvelope: null },
  });
}

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe('presetSavedSecretPromotion W53-B bounded-concurrency cost contract', () => {
  it('opens presets and snapshots concurrently in captureManagedMachinePresetSavedSecretReferencesV1 while preserving exact order', async () => {
    const count = 24;
    const secretRef = 'happier:shared-secret:v1:target';
    const presets = Array.from({ length: count }, (_, i) => makePreset(i, i % 2 === 0 ? secretRef : 'other'));
    const snapshots = Array.from({ length: count }, (_, i) => makeSnapshot(i, i % 3 === 0 ? secretRef : 'other'));

    let inFlightOpens = 0;
    let peakOpenConcurrency = 0;

    const result = await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId: 'home',
      resourceRef: secretRef,
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets }),
        listManaged: async archived => archived ? [] : snapshots,
        open: async ({ projection }) => {
          inFlightOpens += 1;
          peakOpenConcurrency = Math.max(peakOpenConcurrency, inFlightOpens);
          await delay(8);
          inFlightOpens -= 1;
          return projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null;
        },
      },
    });

    expect(peakOpenConcurrency).toBeGreaterThanOrEqual(6);
    expect(peakOpenConcurrency).toBeLessThanOrEqual(8);
    expect(result).toEqual({
      kind: 'ready',
      opaquePresetReferences: {
        presets: presets.filter((_, i) => i % 2 === 0).map(p => ({ presetId: p.id })),
        snapshots: snapshots.filter((_, i) => i % 3 === 0).map(s => ({ managedId: s.machine.id, presetId: s.machine.preset.id })),
      },
      presetUses: presets.filter((_, i) => i % 2 === 0).map(p => ({ presetId: p.id, name: expect.any(String), cloudRuns: false, setup: true })),
    });
  });

  it('opens presets/snapshots and reads recipient censuses concurrently in prepareManagedMachinePresetSavedSecretPromotionRewritesV1 while preserving order and fail-closed semantics', async () => {
    const count = 24;
    const presets = Array.from({ length: count }, (_, i) => makePreset(i, 'personal-token'));
    const snapshots = Array.from({ length: count }, (_, i) => makeSnapshot(i, 'personal-token'));

    let inFlightOpens = 0;
    let peakOpenConcurrency = 0;
    let inFlightCensus = 0;
    let peakCensusConcurrency = 0;

    const result = await prepareManagedMachinePresetSavedSecretPromotionRewritesV1({
      homeId: 'home',
      rewrites: [{ personalSecretId: 'personal-token', resourceId: 'shared-token', resourceRevision: 1 }],
      randomBytes: length => new Uint8Array(length).fill(5),
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets }),
        listManaged: async archived => archived ? [] : snapshots,
        open: async ({ projection }) => {
          inFlightOpens += 1;
          peakOpenConcurrency = Math.max(peakOpenConcurrency, inFlightOpens);
          await delay(8);
          inFlightOpens -= 1;
          return projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null;
        },
        readRecipientCensus: async () => {
          inFlightCensus += 1;
          peakCensusConcurrency = Math.max(peakCensusConcurrency, inFlightCensus);
          await delay(8);
          inFlightCensus -= 1;
          return { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] };
        },
        withE2eeAccountKey: () => null,
      },
    });

    expect(peakOpenConcurrency).toBeGreaterThanOrEqual(6);
    expect(peakOpenConcurrency).toBeLessThanOrEqual(8);
    expect(peakCensusConcurrency).toBeGreaterThanOrEqual(6);
    expect(peakCensusConcurrency).toBeLessThanOrEqual(8);
    expect(result.kind).toBe('ready');
    if (result.kind === 'ready') {
      expect(result.rewrites.presets.map(r => r.presetId)).toEqual(presets.map(p => p.id));
      expect(result.rewrites.snapshots.map(r => r.managedId)).toEqual(snapshots.map(s => s.machine.id));
    }

    // Fail-closed parity: a single unreadable item returns unavailable.
    const failed = await prepareManagedMachinePresetSavedSecretPromotionRewritesV1({
      homeId: 'home',
      rewrites: [{ personalSecretId: 'personal-token', resourceId: 'shared-token', resourceRevision: 1 }],
      randomBytes: length => new Uint8Array(length).fill(5),
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets }),
        listManaged: async () => [],
        open: async ({ presetId, projection }) => {
          await delay(2);
          if (presetId === 'preset-11') return null;
          return projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null;
        },
        readRecipientCensus: async () => ({ kind: 'ready', contentEncryptionMode: 'plain', recipients: [] }),
        withE2eeAccountKey: () => null,
      },
    });
    expect(failed).toEqual({ kind: 'unavailable' });
  });
});
