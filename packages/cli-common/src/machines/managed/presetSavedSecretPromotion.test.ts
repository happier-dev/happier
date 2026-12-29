import { describe, expect, it } from 'vitest';
import {
  ManagedMachinePresetV1Schema,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import {
  ManagedMachinePresetContentV1Schema,
  openManagedMachinePresetRecipientProjectionV1,
  openManagedMachinePresetRecipientProjectionWithDataKeyV1,
  projectManagedMachinePresetForRecipientV1,
  replaceManagedMachinePresetPreparationV1,
  sealManagedMachinePresetContentV1,
} from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import {
  ManagedOpaquePresetReadV1Schema,
} from '@happier-dev/protocol/machines/managed/actionsV1';

import { enrollRecipient } from './presetRecipient.testkit.js';
import {
  captureManagedMachinePresetSavedSecretReferencesV1,
  prepareManagedMachinePresetSavedSecretPromotionRewritesV1,
} from './presetSavedSecretPromotion.js';

const rewrites = [{ personalSecretId: 'personal-token', resourceId: 'shared-token', resourceRevision: 1 }] as const;

function presetContent(name: string, ref = 'personal-token') {
  return ManagedMachinePresetContentV1Schema.parse({
    v: 1,
    name,
    setup: { secretRefs: { v: 1, bindings: { TOKEN: { ref, ...(ref.startsWith('happier:shared-secret:') ? { revision: 1 } : {}) } } } },
  });
}

function sourcePreset() {
  return ManagedMachinePresetV1Schema.parse({
    id: 'preset-source',
    homeId: 'home',
    revision: 4,
    owner: { kind: 'account', accountId: 'owner' },
    contentEncryptionMode: 'plain',
    content: { t: 'plain', v: presetContent('Saved source') },
    recipients: [],
  });
}

function snapshot(managedId: string, presetId: string, content = presetContent('Retained snapshot')) {
  return ManagedOpaquePresetReadV1Schema.parse({
    machine: {
      id: managedId,
      homeId: 'home',
      custodianAccountId: 'owner',
      preset: { id: presetId, revision: 4, contentEncryptionMode: 'plain' },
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

describe('managed preset Saved Secret promotion capture', () => {
  it.each(['none', 'source', 'snapshot'] as const)('captures only presets that reference the deleted secret: %s', async target => {
    const source = sourcePreset();
    const secretRef = 'happier:shared-secret:v1:deleted-secret';
    if (target === 'source') source.content = { t: 'plain', v: presetContent('Saved source', secretRef) };
    const retained = snapshot('managed-retained', source.id,
      presetContent('Retained snapshot', target === 'snapshot' ? secretRef : 'another-secret'));

    const result = await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId: 'home',
      resourceRef: secretRef,
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets: [source] }),
        listManaged: async archived => archived ? [] : [retained],
        open: ({ projection }) => projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null,
      },
    });

    expect(result).toEqual({
      kind: 'ready',
      opaquePresetReferences: {
        presets: target === 'source' ? [{ presetId: source.id }] : [],
        snapshots: target === 'snapshot' ? [{ managedId: retained.machine.id, presetId: source.id }] : [],
      },
      presetUses: target === 'source' ? [{ presetId: source.id, name: 'Saved source', cloudRuns: false, setup: true }] : [],
    });
  });

  it.each(['account', 'team'] as const)('checks retained delete references by source preset owner: %s', async kind => {
    const homeId = 'srv_12345678901234567890123456789012';
    const owner = await enrollRecipient(homeId, 'owner', 31);
    const teamId = kind === 'team' ? 'team-1' : undefined;
    const secretRef = 'happier:shared-secret:v1:deleted-secret';
    const presetId = 'preset-source';
    const seal = (content: ReturnType<typeof presetContent>) => sealManagedMachinePresetContentV1({
      presetId, homeId, mode: 'e2ee', content, actor: owner, teamId, recipientCensus: [owner.census],
      randomBytes: length => new Uint8Array(length).fill(41),
    });
    const [sourceContent, snapshotContent] = await Promise.all([
      seal({ ...presetContent('Saved source', secretRef),
        hostedProviderSecretRef: { resourceId: 'deleted-secret', resourceRevision: 1 } }),
      seal(presetContent('Retained snapshot', secretRef)),
    ]);
    const source = ManagedMachinePresetV1Schema.parse({
      ...sourcePreset(), homeId, owner: teamId ? { kind: 'team', teamId } : { kind: 'account', accountId: owner.accountId },
      contentEncryptionMode: 'e2ee', ...sourceContent,
    });
    const sample = snapshot('managed-retained', presetId);
    const retained = ManagedOpaquePresetReadV1Schema.parse({
      machine: { ...sample.machine, homeId, preset: { ...sample.machine.preset, contentEncryptionMode: 'e2ee' } },
      presetContent: projectManagedMachinePresetForRecipientV1({ ...snapshotContent, recipientAccountId: owner.accountId }),
    });
    const result = await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId, resourceRef: secretRef,
      reader: {
        accountId: owner.accountId,
        listPresets: async () => ({ presets: [source] }),
        listManaged: async archived => archived ? [retained] : [],
        open: input => openManagedMachinePresetRecipientProjectionWithDataKeyV1({ ...input, openDataKey: owner.openDataKey }),
      },
    });

    expect(result).toEqual({
      kind: 'ready',
      presetUses: [{ presetId, name: 'Saved source', cloudRuns: true, setup: true }],
      opaquePresetReferences: {
        presets: kind === 'team' ? [{ presetId }] : [],
        snapshots: kind === 'team' ? [{ managedId: retained.machine.id, presetId }] : [],
      },
    });
  });

  it('names the presets whose cloud runs use the deleted secret without counting them as records that block it', async () => {
    const secretRef = 'happier:shared-secret:v1:deleted-secret';
    const allowed = { ...presetContent('Nightly box', 'another-secret'),
      hostedProviderSecretRef: { resourceId: 'deleted-secret', resourceRevision: 1 } };
    const preset = { ...sourcePreset(), id: 'nightly', content: { t: 'plain' as const, v: allowed } };
    // An archived preset makes no computers, so nothing of it stops.
    const archived = { ...preset, id: 'archived', archivedAt: 5 };

    const result = await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId: 'home',
      resourceRef: secretRef,
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets: [preset, archived] }),
        listManaged: async isArchived => isArchived ? [] : [snapshot('managed-retained', preset.id, allowed)],
        open: ({ projection }) => projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null,
      },
    });

    expect(result).toEqual({
      kind: 'ready',
      opaquePresetReferences: { presets: [], snapshots: [] },
      presetUses: [{ presetId: 'nightly', name: 'Nightly box', cloudRuns: true, setup: false }],
    });
  });

  it.each(['source', 'snapshot'] as const)('warns about unreadable delete references without blocking the census: %s', async target => {
    const source = ManagedMachinePresetV1Schema.parse({ ...sourcePreset(),
      contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(64).toString('base64') }, recipients: [] });
    const retained = snapshot('managed-retained', source.id);
    retained.machine.preset.contentEncryptionMode = 'e2ee';
    retained.presetContent = { content: source.content, recipientEnvelope: null };
    expect(await captureManagedMachinePresetSavedSecretReferencesV1({
      homeId: 'home', resourceRef: 'happier:shared-secret:v1:deleted-secret',
      reader: { accountId: 'owner', listPresets: async () => ({ presets: target === 'source' ? [source] : [] }),
        listManaged: async archived => target === 'snapshot' && !archived ? [retained] : [],
        open: input => openManagedMachinePresetRecipientProjectionV1({ ...input, mode: 'e2ee',
          accountId: 'owner', accountKey: new Uint8Array(32) }) },
    })).toEqual({ kind: 'ready', opaquePresetReferences: { presets: [], snapshots: [] }, presetUses: [],
      warning: { code: 'unreadable_references', count: 1, consequence: 'secret_unavailable' } });
  });

  it('counts every unreadable record and retains known references after them', async () => {
    const secretRef = 'happier:shared-secret:v1:deleted-secret';
    const unreadable = ManagedMachinePresetV1Schema.parse({ ...sourcePreset(),
      contentEncryptionMode: 'e2ee', content: { t: 'encrypted', c: Buffer.alloc(64).toString('base64') }, recipients: [] });
    const readable = { ...sourcePreset(), id: 'readable', content: { t: 'plain' as const, v: presetContent('Known use', secretRef) } };
    const retained = snapshot('unreadable-snapshot', unreadable.id);
    retained.machine.preset.contentEncryptionMode = 'e2ee';
    retained.presetContent = { content: unreadable.content, recipientEnvelope: null };
    expect(await captureManagedMachinePresetSavedSecretReferencesV1({ homeId: 'home', resourceRef: secretRef,
      reader: { accountId: 'owner', listPresets: async () => ({ presets: [unreadable, readable] }),
        listManaged: async archived => archived ? [retained] : [],
        open: ({ projection }) => projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null },
    })).toEqual({ kind: 'ready', opaquePresetReferences: { presets: [{ presetId: readable.id }], snapshots: [] },
      presetUses: [{ presetId: readable.id, name: 'Known use', cloudRuns: false, setup: true }],
      warning: { code: 'unreadable_references', count: 2, consequence: 'secret_unavailable' } });
  });

  it('fresh-seals changed source presets, same-DEK rewrites retained snapshots, and reads one current-Home inventory', async () => {
    const source = sourcePreset();
    const retained = snapshot('managed-retained', source.id);
    const cursors: Array<string | undefined> = [];
    const archivedReads: boolean[] = [];
    const censusIds: string[] = [];
    const opened: string[] = [];

    const result = await prepareManagedMachinePresetSavedSecretPromotionRewritesV1({
      homeId: 'home',
      rewrites,
      randomBytes: length => new Uint8Array(length).fill(7),
      reader: {
        accountId: 'owner',
        listPresets: async cursor => {
          cursors.push(cursor);
          return cursor === undefined ? { presets: [source], cursor: 'page-2' } : { presets: [] };
        },
        listManaged: async archived => {
          archivedReads.push(archived);
          return archived ? [] : [retained];
        },
        readRecipientCensus: async input => {
          if (!('presetId' in input)) throw new Error('Expected source preset recipient census');
          censusIds.push(input.presetId ?? '');
          return { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] };
        },
        open: ({ presetId, projection }) => {
          opened.push(presetId);
          return projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null;
        },
        withE2eeAccountKey: () => null,
      },
    });

    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') return;
    expect(cursors).toEqual([undefined, 'page-2']);
    expect(archivedReads).toEqual([false, true]);
    expect(censusIds).toEqual([source.id]);
    expect(opened).toEqual([source.id, source.id]);
    expect(result.opaquePresetReferences).toEqual({
      presets: [{ presetId: source.id }],
      snapshots: [{ managedId: retained.machine.id, presetId: source.id }],
    });
    expect(result.rewrites.presets).toEqual([expect.objectContaining({
      presetId: source.id,
      expectedRevision: source.revision,
      replacement: expect.objectContaining({
        content: expect.objectContaining({ t: 'plain', v: expect.objectContaining({ setup: expect.objectContaining({
          secretRefs: expect.objectContaining({ bindings: expect.objectContaining({
            TOKEN: { ref: 'happier:shared-secret:v1:shared-token', revision: 1 },
          }) }),
        }) }) }),
        recipients: [],
      }),
    })]);
    expect(result.rewrites.snapshots).toEqual([expect.objectContaining({
      managedId: retained.machine.id,
      presetId: source.id,
      expectedContentEncryptionMode: 'plain',
      expectedContent: retained.presetContent.content,
      expectedRecipientEnvelope: null,
      replacementContent: expect.objectContaining({ t: 'plain', v: expect.objectContaining({ setup: expect.objectContaining({
        secretRefs: expect.objectContaining({ bindings: expect.objectContaining({
          TOKEN: { ref: 'happier:shared-secret:v1:shared-token', revision: 1 },
        }) }),
      }) }) }),
    })]);
  });

  it('fresh-seals a prepared E2EE source for the current census without exposing the old DEK', async () => {
    const homeId = 'srv_12345678901234567890123456789012';
    const [owner, former, joined] = await Promise.all([
      enrollRecipient(homeId, 'owner', 31), enrollRecipient(homeId, 'former', 32), enrollRecipient(homeId, 'new', 33),
    ]);
    const launch = { provider: { pluginId: 'test.compute', localId: 'guest' }, schemaVersion: 1,
      name: 'Guest', choices: { image: 'ubuntu' } } as const;
    const preparation = { enabled: true as const };
    const authored = { ...presetContent('Prepared source'), launch, preparation };
    let nonce = 40;
    const randomBytes = (length: number) => new Uint8Array(length).fill(nonce++);
    const sealed = await sealManagedMachinePresetContentV1({
      presetId: 'preset-source', mode: 'e2ee', content: authored, randomBytes,
      homeId, actor: owner, teamId: 'team-1', recipientCensus: [owner.census, former.census],
    });
    const prepared = {
      operationId: 'prepare-promotion',
      binding: { configuration: { launch: { provider: launch.provider,
        schemaVersion: launch.schemaVersion, choices: launch.choices }, setup: authored.setup },
        machineId: 'prepare-host', cliIdentity: 'home-payload:0.3:promotion', credentialConfigurations: [] },
      status: 'building' as const,
    };
    const oldOwner = sealed.recipients.find(recipient => recipient.accountId === owner.accountId);
    if (!oldOwner) throw new Error('Expected original owner envelope');
    const oldKey = await owner.openDataKey(oldOwner.envelope.encryptedDataKey);
    if (!oldKey) throw new Error('Expected readable original owner envelope');
    const preparedWrite = replaceManagedMachinePresetPreparationV1({
      presetId: 'preset-source', mode: 'e2ee', content: sealed.content, dataKey: oldKey, randomBytes, expectedOperationId: null, prepared,
    });
    if (!preparedWrite) throw new Error('Expected prepared source fixture');
    const source = ManagedMachinePresetV1Schema.parse({
      ...sourcePreset(), homeId, contentEncryptionMode: 'e2ee', content: preparedWrite.content, recipients: sealed.recipients,
    });

    const open = (reader: typeof owner, content: typeof source.content, recipients: typeof source.recipients) =>
      openManagedMachinePresetRecipientProjectionWithDataKeyV1({
        presetId: source.id, openDataKey: reader.openDataKey,
        projection: projectManagedMachinePresetForRecipientV1({ content, recipients, recipientAccountId: reader.accountId }),
      });
    await expect(open(former, source.content, source.recipients)).resolves.toEqual({ ...authored, prepared });
    const result = await prepareManagedMachinePresetSavedSecretPromotionRewritesV1({
      homeId, rewrites, randomBytes,
      reader: {
        accountId: owner.accountId,
        listPresets: async () => ({ presets: [source] }),
        listManaged: async () => [],
        readRecipientCensus: async () => ({ kind: 'ready', contentEncryptionMode: 'e2ee',
          recipients: [{ ...owner.census, envelopeStatus: 'prepared' }, joined.census] }),
        open: input => openManagedMachinePresetRecipientProjectionWithDataKeyV1({ ...input, openDataKey: owner.openDataKey }),
        readXWingPublicKey: owner.readXWingPublicKey,
        openE2eeDataKey: owner.openDataKey,
        withE2eeAccountKey: () => null,
      },
    });

    expect(result.kind).toBe('ready');
    if (result.kind !== 'ready') return;
    const replacement = result.rewrites.presets[0]?.replacement;
    if (!replacement) throw new Error('Expected source replacement');
    const expected = { ...authored, setup: { secretRefs: { v: 1 as const,
      bindings: { TOKEN: { ref: 'happier:shared-secret:v1:shared-token', revision: 1 } } } }, prepared };
    await expect(open(owner, replacement.content, replacement.recipients)).resolves.toEqual(expected);
    await expect(open(joined, replacement.content, replacement.recipients)).resolves.toEqual(expected);
    expect(replacement.recipients.map(recipient => recipient.accountId)).not.toContain(former.accountId);
    await expect(open(former, replacement.content, source.recipients)).resolves.toBeNull();
    const newOwner = replacement.recipients.find(recipient => recipient.accountId === owner.accountId);
    if (!newOwner) throw new Error('Expected replacement owner envelope');
    const newKey = await owner.openDataKey(newOwner.envelope.encryptedDataKey);
    if (!newKey) throw new Error('Expected readable replacement owner envelope');
    expect(newKey).not.toEqual(oldKey);
  });

  it('returns unavailable rather than dispatching a partial directive when any visible opaque snapshot cannot open', async () => {
    const source = sourcePreset();
    const readable = snapshot('managed-readable', source.id);
    const unavailable = snapshot('managed-unavailable', 'preset-unavailable', presetContent('Unavailable', 'personal-unmapped'));
    const censusIds: string[] = [];

    const result = await prepareManagedMachinePresetSavedSecretPromotionRewritesV1({
      homeId: 'home',
      rewrites,
      randomBytes: length => new Uint8Array(length).fill(8),
      reader: {
        accountId: 'owner',
        listPresets: async () => ({ presets: [source] }),
        listManaged: async archived => archived ? [unavailable] : [readable],
        readRecipientCensus: async input => {
          if (!('presetId' in input)) throw new Error('Expected source preset recipient census');
          censusIds.push(input.presetId ?? '');
          return { kind: 'ready', contentEncryptionMode: 'plain', recipients: [] };
        },
        open: ({ presetId, projection }) => presetId === unavailable.machine.preset.id
          ? null
          : projection.content.t === 'plain' ? ManagedMachinePresetContentV1Schema.parse(projection.content.v) : null,
        withE2eeAccountKey: () => null,
      },
    });

    expect(result).toEqual({ kind: 'unavailable' });
    expect(censusIds).toEqual([source.id]);
  });
});
