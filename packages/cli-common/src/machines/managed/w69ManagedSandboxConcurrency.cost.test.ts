import { describe, expect, it } from 'vitest';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { ManagedMachinePresetContentV1Schema, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedOpaquePresetReadV1Schema, type MachineSetupSourceApplyV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { hydrateManagedOpaqueSetupSourcesV1 } from './setupSources.js';
import { captureManagedMachinePresetSavedSecretReferencesV1 } from './presetSavedSecretPromotion.js';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

describe('W69 managed sandbox setupSources & presetSavedSecretPromotion concurrency cost contract', () => {
  it('opens base preset and override concurrently and fails fast on invalid override without calling open', async () => {
    const baseCipher = Buffer.alloc(40, 1).toString('base64');
    const overrideCipher = Buffer.alloc(40, 2).toString('base64');
    const override = { content: { t: 'encrypted' as const, c: overrideCipher } };
    const wire = [{
      kind: 'accountPresetOpaque' as const,
      presetId: 'preset',
      presetRevision: 4,
      contentEncryptionMode: 'e2ee' as const,
      presetContentOverride: override,
    }, { kind: 'direct' as const, setup: {} }] satisfies [MachineSetupSourceApplyV1[number], MachineSetupSourceApplyV1[number]];
    const base: ManagedMachinePresetContentV1 = {
      v: 1,
      name: 'Private',
      launch: { provider: { pluginId: 'fixture.compute', localId: 'vm' }, schemaVersion: 1, name: 'Machine', choices: {} },
      setup: { scripts: [{ body: 'base', affects: 'none' }] },
    };

    let active = 0;
    let peak = 0;
    const opened = await hydrateManagedOpaqueSetupSourcesV1({
      sources: wire,
      resolvedSources: [{
        ...wire[0],
        presetContent: {
          content: { t: 'encrypted', c: baseCipher },
          recipientEnvelope: { encryptedDataKey: 'key', recipientContentPublicKeyFingerprint: 'fingerprint' },
        },
      }, wire[1]],
      open: async ({ projection }) => {
        active += 1;
        peak = Math.max(peak, active);
        await delay(20);
        active -= 1;
        return projection.content.t === 'encrypted' && projection.content.c === overrideCipher
          ? { ...base, setup: { scripts: [{ body: 'override', affects: 'none' }] } }
          : base;
      },
    });

    expect(opened?.[0]).toMatchObject({ kind: 'accountPreset', setup: { scripts: [{ body: 'override' }] } });
    // Before fix: base open then override open awaited serially (peak === 1).
    // After fix: both opens run concurrently (peak === 2).
    expect(peak).toBe(2);

    // Invalid override mode mismatch must fail fast BEFORE calling open().
    let openCallsOnInvalid = 0;
    const invalidOverride = { content: { t: 'plain' as const, v: base } };
    const badWire = [{
      kind: 'accountPresetOpaque' as const,
      presetId: 'preset',
      presetRevision: 4,
      contentEncryptionMode: 'e2ee' as const,
      presetContentOverride: invalidOverride,
    }, { kind: 'direct' as const, setup: {} }] satisfies [MachineSetupSourceApplyV1[number], MachineSetupSourceApplyV1[number]];
    const refused = await hydrateManagedOpaqueSetupSourcesV1({
      sources: badWire,
      resolvedSources: [{
        ...badWire[0],
        presetContent: {
          content: { t: 'encrypted', c: baseCipher },
          recipientEnvelope: { encryptedDataKey: 'key', recipientContentPublicKeyFingerprint: 'fingerprint' },
        },
      }, badWire[1]],
      open: async () => {
        openCallsOnInvalid += 1;
        return base;
      },
    });
    expect(refused).toBeNull();
    // Before fix: opened base preset before rejecting invalid override (openCallsOnInvalid === 1).
    // After fix: fails fast with 0 open calls.
    expect(openCallsOnInvalid).toBe(0);
  });

  it('overlaps listPresets with listManaged and runs preset+snapshot opens in one bounded pool', async () => {
    const secretRef = 'happier:shared-secret:v1:target';
    const makePreset = (i: number) => ManagedMachinePresetV1Schema.parse({
      id: `preset-${i}`,
      homeId: 'home',
      revision: 1,
      owner: { kind: 'account', accountId: 'owner' },
      contentEncryptionMode: 'plain',
      content: {
        t: 'plain',
        v: ManagedMachinePresetContentV1Schema.parse({
          v: 1,
          name: `P${i}`,
          setup: { secretRefs: { v: 1, bindings: { T: { ref: secretRef, revision: 1 } } } },
        }),
      },
      recipients: [],
    });
    const makeSnapshot = (i: number) => ManagedOpaquePresetReadV1Schema.parse({
      machine: {
        id: `managed-${i}`,
        homeId: 'home',
        custodianAccountId: 'owner',
        preset: { id: `preset-${i}`, revision: 1, contentEncryptionMode: 'plain' },
        allocation: 'unsubmitted',
        creationState: 'active',
        desired: 'start',
        desiredWhen: 'now',
        intentRevision: 0,
        retention: { kind: 'until-delete' },
        wakeOnAcceptedMessage: false,
      },
      presetContent: {
        content: {
          t: 'plain',
          v: ManagedMachinePresetContentV1Schema.parse({
            v: 1,
            name: `S${i}`,
            setup: { secretRefs: { v: 1, bindings: { T: { ref: secretRef, revision: 1 } } } },
          }),
        },
        recipientEnvelope: null,
      },
    });

    const presets = [makePreset(0), makePreset(1)];
    const snapshots = [makeSnapshot(0), makeSnapshot(1)];

    let listActive = 0;
    let listPeak = 0;
    let presetsOpenDone = 0;
    let snapshotStartedBeforeAllPresetsDone = false;

    const result = await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId: 'home',
      resourceRef: secretRef,
      reader: {
        accountId: 'owner',
        listPresets: async () => {
          listActive += 1;
          listPeak = Math.max(listPeak, listActive);
          await delay(25);
          listActive -= 1;
          return { presets };
        },
        listManaged: async (archived) => {
          listActive += 1;
          listPeak = Math.max(listPeak, listActive);
          await delay(25);
          listActive -= 1;
          return archived ? [] : snapshots;
        },
        open: async ({ projection }) => {
          const v = projection.content.t === 'plain' ? (projection.content.v as { name: string }) : null;
          if (v?.name.startsWith('S') && presetsOpenDone < presets.length) {
            snapshotStartedBeforeAllPresetsDone = true;
          }
          await delay(v?.name.startsWith('P') ? 25 : 5);
          if (v?.name.startsWith('P')) presetsOpenDone += 1;
          return projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null;
        },
      },
    });

    expect(result.kind).toBe('ready');
    // Before fix: listPresets finishes before listManaged(false)/listManaged(true) start (listPeak === 2 only during listManaged;
    // with 1 preset page + 2 listManaged calls, overlapping yields listPeak === 3!).
    expect(listPeak).toBe(3);
    // Before fix: snapshot opens waited until ALL preset opens finished.
    // After fix: shared bounded pool starts snapshots concurrently with presets.
    expect(snapshotStartedBeforeAllPresetsDone).toBe(true);
  });
});
