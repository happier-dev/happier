import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { admitAccountWritePolicy, derivePluginCollectionIdentityTagV1, type AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { openPluginCollectionPrivatePayloadV1, preparePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createInMemoryAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { TriageEntryRefV1Schema } from '@happier-dev/triage-protocol/v1';

import { TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1 } from '../../../../../../packages/plugins/telemetry/src/exceptions/issueRecord.js';
import { exceptionLocalRefV1, getTelemetryException, TELEMETRY_EXCEPTION_SOURCE_V1 } from '../../../../../../packages/plugins/telemetry/src/exceptions/source.js';
import { PLUGIN_MANIFEST } from '../../../../../../packages/plugins/telemetry/src/manifest.js';
import { context, instance, record } from '../../../../../../packages/plugins/telemetry/src/testing/exceptionSourceFixture.js';
import { CORPUS_USER_MARKS_COLLECTION } from '../../../../../../packages/plugins/triage/src/corpus/collections/definitions.js';
import { setPinned } from '../../../../../../packages/plugins/triage/src/corpus/marks/setPinned.js';
import { PLUGIN_MANIFEST as TRIAGE_MANIFEST } from '../../../../../../packages/plugins/triage/src/manifest.js';
import { buildAccountEncryptionPluginDataDirectives } from './buildAccountEncryptionPluginDataDirectives';

describe('Telemetry exception pins and Account encryption', () => {
  it.each(['plain', 'e2ee', 'replaced-key'] as const)('reopens a pinned Telemetry exception after an Account switch (%s)', async to => {
    const plain = { mode: 'plain', material: null,
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 }) } as const;
    const material = { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) } as const;
    const encrypted = { mode: 'e2ee', material,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) } as const;
    const [source, target] = to === 'e2ee' ? [plain, encrypted] : [encrypted, plain];
    const currentSource = to === 'replaced-key' ? {
      ...encrypted,
      material: { type: 'contentRoot', contentRoot: randomBytes(32) } satisfies AccountScopedContentCryptoMaterial,
      readPredecessorHistory: async () => ({
        legacyContentKey: material.machineKey.slice(), predecessorContentRoots: [material.contentRoot.slice()],
      }),
    } : source;
    const { normalized: issuesContract } = preparePluginAccountCollectionContractV1({
      pluginId: PLUGIN_MANIFEST.id,
      contribution: PLUGIN_MANIFEST.contributes.accountCollections?.find(value => value.id === TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.id),
    });
    const { normalized: marksContract } = preparePluginAccountCollectionContractV1({
      pluginId: TRIAGE_MANIFEST.id,
      contribution: TRIAGE_MANIFEST.contributes.accountCollections?.find(value => value.id === CORPUS_USER_MARKS_COLLECTION.id),
    });
    const issues = createInMemoryAccountCollection({ definition: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1, pluginId: PLUGIN_MANIFEST.id });
    const markStore = (mode: typeof source) => createInMemoryAccountCollection({
      definition: CORPUS_USER_MARKS_COLLECTION, pluginId: marksContract.pluginId,
      identityTag: async ({ field, components }) => derivePluginCollectionIdentityTagV1({
        ...marksContract, field, components, accountEncryptionMode: mode.mode, material: mode.material,
      }),
    });
    const marks = markStore(source);
    const invocation = { ...context(), services: { storage: { account: { collection: () => issues.collection } } } } as unknown as PluginInvocationContext;
    const issueId = derivePluginCollectionIdentityTagV1({
      ...issuesContract, field: 'id', components: ['production', 'checkout-exception'], accountEncryptionMode: source.mode, material: source.material,
    });
    const issue = record(issueId, 'open', 44);
    const issueRow = await issues.collection.put(issue, { expectedRevision: 'absent' });
    const pin = await setPinned({
      collections: { userMarks: marks.collection }, pinned: true, nowMs: 45, displayAtMark: { title: issue.title, scopeLabel: 'production' },
      entryRef: { source: TELEMETRY_EXCEPTION_SOURCE_V1, ...exceptionLocalRefV1(issueId) },
    });
    const mark = await marks.collection.get(pin.markTag);
    if (!mark) throw new Error('Triage did not save the pin');
    const before = TriageEntryRefV1Schema.parse(mark.value.entryRef);
    await expect(getTelemetryException({ v: 1, instance, localRef: before }, invocation))
      .resolves.toMatchObject({ kind: 'present' });
    const inventoryItem = (contract: typeof issuesContract, value: Parameters<typeof encodePluginCollectionLogicalValueV1>[0]['value'], revision: number) => {
      const encoded = encodePluginCollectionLogicalValueV1({
        contract, value, encryptionMode: source.mode, material: source.material,
        writePolicy: source.writePolicy, randomBytes, isValidLogicalValue: () => true,
      });
      if (encoded.status !== 'encoded') throw new Error('Unable to encode migrated fixture');
      return { pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: encoded.rowId,
        revision, schemaVersion: contract.schemaVersion,
        contractDigest: contract.contractDigest,
        sourceEnvelope: encoded.content, projection: encoded.projection };
    };
    const issueInventory = inventoryItem(issuesContract, issue, issueRow.revision);
    const { collections: [movedIssue, movedMark] } = await buildAccountEncryptionPluginDataDirectives({
      accountId: 'owner', source: currentSource, target, randomBytes, assertCurrent: () => {},
      pluginRecords: { settings: [], storage: [] },
      collections: [issueInventory, inventoryItem(marksContract, mark.value, mark.revision)],
    });
    if (!movedIssue?.targetEnvelope || !movedMark?.targetEnvelope) {
      throw new Error('The switch omitted plugin rows');
    }
    const decoded = decodePluginCollectionLogicalRowV1({
      contract: issuesContract, encryptionMode: target.mode, material: target.material,
      row: { rowId: movedIssue.targetRowId ?? movedIssue.rowId, content: movedIssue.targetEnvelope,
        projection: movedIssue.targetProjection ?? issueInventory.projection, revision: issueRow.revision + 1 },
      parseStoredLogicalValue: candidate => {
        const parsed = TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.schema.safeParse(candidate);
        return parsed.success ? parsed.data : null;
      },
    });
    if (decoded.status !== 'decoded') throw new Error('The migrated issue did not decode');
    await issues.collection.delete(issueId, { expectedRevision: issueRow.revision });
    await issues.collection.put(decoded.value, { expectedRevision: 'absent' });
    await expect(getTelemetryException({ v: 1, instance, localRef: exceptionLocalRefV1(decoded.value.id) }, invocation))
      .resolves.toMatchObject({ kind: 'present' });
    const movedPin = movedMark.targetEnvelope.t === 'plain' ? movedMark.targetEnvelope.v :
      openPluginCollectionPrivatePayloadV1({ material, ciphertext: movedMark.targetEnvelope.c });
    const after = TriageEntryRefV1Schema.parse(movedPin?.entryRef);
    await expect(getTelemetryException({ v: 1, instance, localRef: after }, invocation))
      .resolves.toMatchObject({ kind: 'present' });
    const newMarks = markStore(target);
    const newMarkId = movedMark.targetRowId ?? movedMark.rowId;
    await newMarks.collection.put({ ...movedPin, markTag: newMarkId }, { expectedRevision: 'absent' });
    await setPinned({
      collections: { userMarks: newMarks.collection }, pinned: false, nowMs: 46,
      displayAtMark: { title: issue.title, scopeLabel: 'production' }, entryRef: after,
    });
    await expect(newMarks.collection.get(newMarkId)).resolves.toBeNull();
  });

  it.each(['plain', 'e2ee'] as const)('keeps a pin to an inbound Telemetry grant when only the recipient switches to %s', async to => {
    const ownerAccountId = 'unchanged-owner';
    const recipientAccountId = 'switching-recipient';
    const plain = { mode: 'plain', material: null,
      writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: 1 }) } as const;
    const material = { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) } as const;
    const encrypted = { mode: 'e2ee', material,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }) } as const;
    const [source, target] = to === 'e2ee' ? [plain, encrypted] : [encrypted, plain];
    const { normalized: contract } = preparePluginAccountCollectionContractV1({
      pluginId: TRIAGE_MANIFEST.id,
      contribution: TRIAGE_MANIFEST.contributes.accountCollections?.find(value => value.id === CORPUS_USER_MARKS_COLLECTION.id),
    });
    const issueId = derivePluginCollectionIdentityTagV1({
      pluginId: PLUGIN_MANIFEST.id, collectionId: TELEMETRY_EXCEPTION_ISSUES_COLLECTION_V1.id, field: 'id',
      components: ['production', 'shared-issue'], accountEncryptionMode: source.mode,
      material: source.mode === 'plain' ? null : { type: 'dataKey', machineKey: randomBytes(32), contentRoot: randomBytes(32) },
    });
    const { environmentId: _environment, ...issue } = record(issueId, 'open', 44);
    // The persistent sharing boundary exposes a grant from a different Account, which never switches.
    const invocation = context({
      async get(address: { ownerAccountId: string; rowId: string }) {
        if (address.ownerAccountId !== ownerAccountId || address.rowId !== issueId) {
          throw new PluginError({ code: 'collection_subject_not_found' });
        }
        return { rowId: issueId, revision: 1, value: issue, ownerAccountId, access: 'view' };
      },
    });
    const observed = await getTelemetryException({ v: 1, instance, localRef: exceptionLocalRefV1(issueId, ownerAccountId) }, invocation);
    if (observed.kind !== 'present') throw new Error('The inbound grant did not open');
    const marks = createInMemoryAccountCollection({
      definition: CORPUS_USER_MARKS_COLLECTION, pluginId: contract.pluginId,
      identityTag: async ({ field, components }) => derivePluginCollectionIdentityTagV1({
        ...contract, field, components, accountEncryptionMode: source.mode, material: source.material,
      }),
    });
    const pin = await setPinned({
      collections: { userMarks: marks.collection }, pinned: true, nowMs: 45,
      displayAtMark: { title: issue.title, scopeLabel: 'production' },
      entryRef: { source: TELEMETRY_EXCEPTION_SOURCE_V1, ...observed.localRef },
    });
    const before = await marks.collection.get(pin.markTag);
    if (!before) throw new Error('Triage did not save the pin');
    const encoded = encodePluginCollectionLogicalValueV1({
      contract, value: before.value, encryptionMode: source.mode, material: source.material,
      writePolicy: source.writePolicy, randomBytes, isValidLogicalValue: () => true,
    });
    if (encoded.status !== 'encoded') throw new Error('Unable to encode pin');
    const { collections: [moved] } = await buildAccountEncryptionPluginDataDirectives({
      accountId: recipientAccountId, source, target, randomBytes, assertCurrent: () => {},
      pluginRecords: { settings: [], storage: [] }, collections: [{
        pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: encoded.rowId,
        revision: before.revision, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest,
        sourceEnvelope: encoded.content, projection: encoded.projection,
      }],
    });
    if (!moved?.targetEnvelope) throw new Error('The switch omitted the pin');
    expect(moved.targetEnvelope.t).toBe(target.mode === 'e2ee' ? 'encrypted' : 'plain');
    const payload = moved.targetEnvelope.t === 'plain' ? moved.targetEnvelope.v :
      openPluginCollectionPrivatePayloadV1({ material, ciphertext: moved.targetEnvelope.c });
    const savedRef = TriageEntryRefV1Schema.parse(payload?.entryRef);
    await expect(getTelemetryException({ v: 1, instance, localRef: observed.localRef }, invocation))
      .resolves.toMatchObject({ kind: 'present' });
    await expect(getTelemetryException({ v: 1, instance, localRef: savedRef }, invocation))
      .resolves.toMatchObject({ kind: 'present' });
  });
});
