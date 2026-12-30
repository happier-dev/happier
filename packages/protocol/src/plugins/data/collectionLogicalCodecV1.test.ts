import { describe, expect, it, vi } from 'vitest';

import {
  decodePluginCollectionLogicalRowV1,
  encodePluginCollectionLogicalValueV1,
  preparePluginCollectionLogicalMutationRequestV1,
  type PluginCollectionLogicalValueV1,
} from './collectionLogicalCodecV1.js';
import {
  measurePluginCollectionMutationRequestDecompositionV1,
  measurePluginCollectionMutationRequestEncodedBytesV1,
  normalizePluginAccountCollectionContractV1,
  PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
  openPluginCollectionPrivatePayloadV1,
  sealPluginCollectionPrivatePayloadV1,
} from './collectionsV1.js';
import {
  compilePluginJsonSchema,
  createPluginJsonSchemaZodValueAdapter,
  isValidPluginJsonSchemaValue,
} from '../actions/jsonSchemaValidation.js';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealCollectionResourceKeyCiphertext } from '../../crypto/accountScopedCipher.js';
import { createStoredReadSchema } from '../../json/storedReadSchema.js';
import { PLUGIN_COLLECTION_LIMITS_V1 } from './collectionLimitsV1.js';
import * as collectionRow from './collectionRowV1.js';

/**
 * `bindingId` is deliberately server-readable and NOT required: it is the exact
 * shape the shipped channels collections use for an optional projected field.
 */
const contract = normalizePluginAccountCollectionContractV1({
  pluginId: 'example.channels',
  contribution: {
    id: 'channel-deliveries',
    schemaVersion: 1,
    rowIdField: 'id',
    identityFields: [],
    schema: {
      type: 'object',
      properties: {
        id: { type: 'string', maxLength: 256 },
        connectionId: { type: 'string', maxLength: 256 },
        bindingId: { type: 'string', maxLength: 256 },
        attention: { type: 'boolean' },
        privateNote: { type: 'string', maxLength: 256 },
      },
      required: ['id', 'connectionId', 'attention'],
      additionalProperties: false,
    },
    serverReadable: ['connectionId', 'bindingId', 'attention'],
    indexes: [{
      id: 'by-connection',
      fields: [
        { field: 'connectionId', direction: 'asc' },
        { field: 'id', direction: 'asc' },
      ],
    }],
    uiQueries: [],
    relations: [],
    migrations: [],
  },
});

const validate = compilePluginJsonSchema(contract.schema);
const isValidLogicalValue = (
  value: PluginCollectionLogicalValueV1,
): value is PluginCollectionLogicalValueV1 => isValidPluginJsonSchemaValue(validate, value);
const storedLogicalSchema = createStoredReadSchema(createPluginJsonSchemaZodValueAdapter(contract.schema));
const parseStoredLogicalValue = (value: PluginCollectionLogicalValueV1): PluginCollectionLogicalValueV1 | null => {
  const parsed = storedLogicalSchema.safeParse(value);
  return parsed.success && parsed.data !== null && typeof parsed.data === 'object' && !Array.isArray(parsed.data)
    && isValidLogicalValue(parsed.data) ? parsed.data : null;
};

const material = { type: 'legacy' as const, secret: new Uint8Array(32).fill(5) };
const historicalWritePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
const randomBytes = (length: number): Uint8Array => new Uint8Array(length).fill(3);

describe('plugin Collection logical row codec', () => {
  it('writes and reopens private Collection rows with the current Account content root', () => {
    const value = { id: 'current', connectionId: 'connection-1', attention: true, privateNote: 'current secret' };
    const rotatedMaterial = { type: 'contentRoot' as const, contentRoot: new Uint8Array(32).fill(19) };
    const input = {
      contract, isValidLogicalValue, value, encryptionMode: 'e2ee' as const, material: rotatedMaterial, randomBytes,
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
    };
    const result = encodePluginCollectionLogicalValueV1(input);
    expect(result.status).toBe('encoded');
    if (result.status !== 'encoded' || result.content.t !== 'encrypted') throw new Error('Expected encrypted Collection row');
    expect(openAccountScopedBlobCiphertext({
      kind: PLUGIN_COLLECTION_PRIVATE_PAYLOAD_ACCOUNT_SCOPED_BLOB_KIND_V1,
      material: { type: 'contentRoot', contentRoot: rotatedMaterial.contentRoot },
      ciphertext: result.content.c,
    })).toMatchObject({ format: 'account_scoped_v2', value: { privateNote: 'current secret' } });
    expect(decodePluginCollectionLogicalRowV1({
      contract, parseStoredLogicalValue, encryptionMode: 'e2ee', material: rotatedMaterial,
      row: { rowId: result.rowId, content: result.content, projection: result.projection, revision: 1 },
    })).toMatchObject({ status: 'decoded', value });
    expect(preparePluginCollectionLogicalMutationRequestV1({
      ...input, operations: [{ kind: 'put', value, expectedRevision: 1 }],
    })).toMatchObject({ status: 'prepared', request: { operations: [{ content: result.content }] } });
    expect(encodePluginCollectionLogicalValueV1({ ...input, material, writePolicy: null }))
      .toEqual({ status: 'failed', reason: 'encryption-material-unavailable' });
  });

  it('opens a shared row only with its resource key, as the row it was sealed for, and preserves its projection', () => {
    const value = { id: 'shared', connectionId: 'connection-1', attention: true, privateNote: 'shared secret' };
    const resourceDataKey = new Uint8Array(32).fill(17);
    const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue, value,
      encryptionMode: 'e2ee', material: null, resourceDataKey, ownerAccountId: 'ada',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }), randomBytes });
    expect(encoded.status).toBe('encoded');
    if (encoded.status !== 'encoded') return;
    expect(encoded.content).toMatchObject({ t: 'encrypted', k: 'collection' });
    const sealedFor = { ownerAccountId: 'ada', pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: 'shared' };
    expect(encoded.content).toEqual({ t: 'encrypted', k: 'collection', c: sealPluginCollectionPrivatePayloadV1({
      resourceDataKey, sealedFor, payload: { privateNote: 'shared secret' }, randomBytes,
    }) });
    const row = { rowId: encoded.rowId, revision: 2, content: encoded.content, projection: encoded.projection };
    const input = { contract, parseStoredLogicalValue, row, encryptionMode: 'e2ee' as const, material };
    expect(decodePluginCollectionLogicalRowV1(input)).toEqual({ status: 'failed', reason: 'content-mode-mismatch' });
    const rowKey = { resourceDataKey, ownerAccountId: 'ada' };
    expect(decodePluginCollectionLogicalRowV1({ ...input, ...rowKey, resourceDataKey: new Uint8Array(32).fill(18) }))
      .toEqual({ status: 'failed', reason: 'content-mode-mismatch' });
    expect(decodePluginCollectionLogicalRowV1({ ...input, material: null, ...rowKey }))
      .toEqual({ status: 'decoded', rowId: 'shared', revision: 2, value, namesRow: true });
    expect(decodePluginCollectionLogicalRowV1({ ...input, encryptionMode: 'plain', ...rowKey }))
      .toEqual({ status: 'failed', reason: 'content-mode-mismatch' });
    const refused = { status: 'failed', reason: 'content-identity-mismatch' };
    expect(decodePluginCollectionLogicalRowV1({ ...input, ...rowKey, row: { ...row, rowId: 'private' } })).toEqual(refused);
    expect(decodePluginCollectionLogicalRowV1({ ...input, ...rowKey, ownerAccountId: 'bob' })).toEqual(refused);
    expect(decodePluginCollectionLogicalRowV1({ ...input, ...rowKey, contract: { ...contract, collectionId: 'other' } })).toEqual(refused);
  });

  it('opens a row whose content names no row, without saying that its key belongs to it', () => {
    const resourceDataKey = new Uint8Array(32).fill(17);
    const content = { t: 'encrypted' as const, k: 'collection' as const, c: sealCollectionResourceKeyCiphertext({
      dataKey: resourceDataKey, payload: { privateNote: 'earlier' }, randomBytes }) };
    expect(decodePluginCollectionLogicalRowV1({ contract, parseStoredLogicalValue, encryptionMode: 'e2ee', material: null,
      resourceDataKey, ownerAccountId: 'ada',
      row: { rowId: 'shared', revision: 1, content, projection: { connectionId: 'connection-1', bindingId: null, attention: true } } }))
      .toEqual({ status: 'decoded', rowId: 'shared', revision: 1,
        value: { id: 'shared', connectionId: 'connection-1', attention: true, privateNote: 'earlier' } });
  });

  it.each(['plain', 'e2ee'] as const)('distinguishes the exact private envelope bound in %s mode', (encryptionMode) => {
    const maximum = PLUGIN_COLLECTION_LIMITS_V1.maximumPrivateEnvelopeEncodedBytes;
    const largeContract = { ...contract, schema: {
      ...contract.schema,
      properties: { ...contract.schema.properties, privateNote: { type: 'string' as const } },
    } };
    const largeValidate = compilePluginJsonSchema(largeContract.schema);
    const accepts = (value: PluginCollectionLogicalValueV1): value is PluginCollectionLogicalValueV1 =>
      isValidPluginJsonSchemaValue(largeValidate, value);
    const value = { id: 'large', connectionId: 'connection-1', attention: true,
      privateNote: 'é'.repeat(maximum / 2) };
    const envelope = encryptionMode === 'plain'
      ? { t: 'plain', v: { privateNote: value.privateNote } }
      : { t: 'encrypted', c: sealPluginCollectionPrivatePayloadV1({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
        material, payload: { privateNote: value.privateNote }, randomBytes,
      }) };
    const outcome = encodePluginCollectionLogicalValueV1({ contract: largeContract,
      isValidLogicalValue: accepts, value, encryptionMode,
      material: encryptionMode === 'e2ee' ? material : null, writePolicy: historicalWritePolicy, randomBytes });
    expect(outcome).toEqual({ status: 'failed', reason: 'private-payload-too-large',
      dimension: 'maxRowEncodedBytes', effectiveMaximum: maximum,
      encodedBytes: new TextEncoder().encode(JSON.stringify(envelope)).byteLength });
    expect(preparePluginCollectionLogicalMutationRequestV1({ contract: largeContract,
      isValidLogicalValue: accepts, operations: [{ kind: 'put', value, expectedRevision: 1 }],
      encryptionMode, material: encryptionMode === 'e2ee' ? material : null, writePolicy: historicalWritePolicy, randomBytes,
    })).toEqual(outcome);
  });

  it('keeps malformed private JSON and crypto failures distinct from size refusals', () => {
    const input = { contract, isValidLogicalValue: () => true,
      value: { id: 'invalid', connectionId: 'connection-1', attention: true, privateNote: Number.NaN },
      encryptionMode: 'plain' as const, material: null, writePolicy: null, randomBytes };
    expect(encodePluginCollectionLogicalValueV1(input)).toEqual({
      status: 'failed', reason: 'private-payload-invalid',
    });
    expect(encodePluginCollectionLogicalValueV1({ ...input,
      value: { ...input.value, privateNote: 'valid' }, encryptionMode: 'e2ee', material, writePolicy: historicalWritePolicy,
      randomBytes: () => { throw new Error('too large'); },
    })).toEqual({ status: 'failed', reason: 'private-payload-invalid' });
    expect(encodePluginCollectionLogicalValueV1({ ...input, encryptionMode: 'e2ee' })).toEqual({
      status: 'failed', reason: 'encryption-material-unavailable',
    });
  });

  it('accepts the exact existing envelope ceiling and refuses the next byte', () => {
    const maximum = PLUGIN_COLLECTION_LIMITS_V1.maximumPrivateEnvelopeEncodedBytes;
    const largeContract = { ...contract, schema: {
      ...contract.schema,
      properties: { ...contract.schema.properties, privateNote: { type: 'string' as const } },
    } };
    const largeValidate = compilePluginJsonSchema(largeContract.schema);
    const envelopeOverhead = new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { privateNote: '' } })).byteLength;
    const input = { contract: largeContract,
      isValidLogicalValue: (value: PluginCollectionLogicalValueV1) => isValidPluginJsonSchemaValue(largeValidate, value),
      value: { id: 'boundary', connectionId: 'connection-1', attention: true,
        privateNote: 'a'.repeat(maximum - envelopeOverhead) },
      encryptionMode: 'plain' as const, material: null, writePolicy: null, randomBytes };
    expect(encodePluginCollectionLogicalValueV1(input).status).toBe('encoded');
    expect(encodePluginCollectionLogicalValueV1({ ...input,
      value: { ...input.value, privateNote: `${input.value.privateNote}a` },
    })).toEqual({ status: 'failed', reason: 'private-payload-too-large',
      dimension: 'maxRowEncodedBytes', effectiveMaximum: maximum, encodedBytes: maximum + 1 });
  });
  it('projects retired stored fields at both transport halves while refusing malformed known values', () => {
    const row = { rowId: 'delivery-1', revision: 3,
      projection: { connectionId: 'connection-1', attention: true, bindingId: null, retired: true },
      content: { t: 'plain' as const, v: { privateNote: 'kept', retired: true } } };
    expect(decodePluginCollectionLogicalRowV1({ contract, parseStoredLogicalValue, row,
      encryptionMode: 'plain', material: null })).toEqual({ status: 'decoded', rowId: 'delivery-1', revision: 3,
      value: { id: 'delivery-1', connectionId: 'connection-1', attention: true, privateNote: 'kept' } });
    expect(decodePluginCollectionLogicalRowV1({ contract, parseStoredLogicalValue,
      row: { ...row, content: { t: 'plain', v: { privateNote: 7, retired: true } } },
      encryptionMode: 'plain', material: null })).toMatchObject({ status: 'failed', reason: 'row-schema-invalid' });
  });
  it('constructs and measures the exact closed mutation request from logical operations', () => {
    const prepared = preparePluginCollectionLogicalMutationRequestV1({
      contract,
      isValidLogicalValue,
      operations: [
        {
          kind: 'put',
          expectedRevision: 'absent',
          value: {
            id: 'delivery-batch-1',
            connectionId: 'connection-1',
            attention: true,
          },
        },
        {
          kind: 'put',
          expectedRevision: 7,
          value: {
            id: 'delivery-batch-current',
            connectionId: 'connection-1',
            attention: false,
          },
        },
        { kind: 'assert', rowId: 'delivery-batch-2', expectedRevision: 4 },
      ],
      encryptionMode: 'plain',
      material: null,
      writePolicy: null,
      randomBytes,
      absenceEpoch: 0,
    });

    expect(prepared).toMatchObject({
      status: 'prepared',
      request: {
        pluginId: 'example.channels',
        collectionId: 'channel-deliveries',
        writerContext: {
          schemaVersion: 1,
          contractDigest: contract.contractDigest,
        },
        operations: [
          {
            kind: 'put',
            rowId: 'delivery-batch-1',
            expectedRevision: 'absent',
            expectedAbsenceEpoch: 0,
            projection: {
              connectionId: 'connection-1',
              bindingId: null,
              attention: true,
            },
          },
          {
            kind: 'put',
            rowId: 'delivery-batch-current',
            expectedRevision: 7,
            projection: {
              connectionId: 'connection-1',
              bindingId: null,
              attention: false,
            },
          },
          { kind: 'assert', rowId: 'delivery-batch-2', expectedRevision: 4 },
        ],
      },
    });
    if (prepared.status !== 'prepared') return;
    expect(prepared.request.operations[0]).toHaveProperty('expectedAbsenceEpoch', 0);
    expect(prepared.request.operations[1]).not.toHaveProperty('expectedAbsenceEpoch');
    expect(prepared.encodedBytes).toBe(
      measurePluginCollectionMutationRequestEncodedBytesV1(prepared.request),
    );
    expect(prepared.measurement).toEqual(
      measurePluginCollectionMutationRequestDecompositionV1(prepared.request),
    );
  });

  it.each([1, 3])('measures %i escaped multibyte operations with one full request measurement', count => {
    const measure = vi.spyOn(collectionRow, 'measurePluginCollectionValueEncodedBytesV1');
    try {
      const prepared = preparePluginCollectionLogicalMutationRequestV1({
        contract,
        isValidLogicalValue,
        operations: Array.from({ length: count }, (_, index) => ({
          kind: 'put' as const,
          expectedRevision: 'absent' as const,
          value: { id: `delivery-${index}`, connectionId: '東京 "🧪"\n\\', attention: true },
        })),
        encryptionMode: 'plain',
        material: null,
        writePolicy: null,
        randomBytes,
        absenceEpoch: 0,
      });
      if (prepared.status !== 'prepared') throw new Error(prepared.reason);
      expect(prepared.encodedBytes).toBe(Buffer.byteLength(JSON.stringify(prepared.request), 'utf8'));
      const fullMeasurements = measure.mock.calls.filter(([value]) =>
        value !== null && typeof value === 'object' && 'operations' in value
        && Array.isArray(value.operations) && value.operations.length === count);
      expect(fullMeasurements).toHaveLength(1);
    } finally { measure.mockRestore(); }
  });

  it('projects an absent optional server-readable field as null and restores it as absent', () => {
    const encoded = encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue,
      value: {
        id: 'delivery-1',
        connectionId: 'connection-1',
        attention: true,
        privateNote: 'private',
      },
      encryptionMode: 'plain',
      material: null,
      writePolicy: null,
      randomBytes,
    });
    expect(encoded).toMatchObject({
      status: 'encoded',
      rowId: 'delivery-1',
      projection: { connectionId: 'connection-1', bindingId: null, attention: true },
    });
    if (encoded.status !== 'encoded') return;

    const decoded = decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: encoded.rowId,
        revision: 4,
        content: encoded.content,
        projection: encoded.projection,
      },
      encryptionMode: 'plain',
      material: null,
    });
    expect(decoded).toEqual({
      status: 'decoded',
      rowId: 'delivery-1',
      revision: 4,
      value: {
        id: 'delivery-1',
        connectionId: 'connection-1',
        attention: true,
        privateNote: 'private',
      },
    });
    if (decoded.status !== 'decoded') return;
    expect(Object.hasOwn(decoded.value, 'bindingId')).toBe(false);
  });

  it('round-trips a present optional server-readable field through the projection', () => {
    const value = {
      id: 'delivery-2',
      connectionId: 'connection-1',
      bindingId: 'binding-9',
      attention: false,
    };
    const encoded = encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue,
      value,
      encryptionMode: 'plain',
      material: null,
      writePolicy: null,
      randomBytes,
    });
    expect(encoded).toMatchObject({
      status: 'encoded',
      projection: { connectionId: 'connection-1', bindingId: 'binding-9', attention: false },
    });
    if (encoded.status !== 'encoded') return;
    expect(encoded.content).toEqual({ t: 'plain', v: {} });

    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: encoded.rowId,
        revision: 1,
        content: encoded.content,
        projection: encoded.projection,
      },
      encryptionMode: 'plain',
      material: null,
    })).toEqual({ status: 'decoded', rowId: 'delivery-2', revision: 1, value });
  });

  it('rejects a row whose projection omits a required server-readable field', () => {
    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: 'delivery-3',
        revision: 1,
        content: { t: 'plain', v: {} },
        projection: { connectionId: null, bindingId: null, attention: true },
      },
      encryptionMode: 'plain',
      material: null,
    })).toEqual({ status: 'failed', reason: 'row-schema-invalid' });
  });

  it('rejects a projection that is not the contract\'s exact server-readable set', () => {
    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: 'delivery-4',
        revision: 1,
        content: { t: 'plain', v: {} },
        projection: { connectionId: 'connection-1', attention: true },
      },
      encryptionMode: 'plain',
      material: null,
    })).toEqual({ status: 'failed', reason: 'projection-mismatch' });
  });

  it('rejects a private payload that shadows an admitted projection field', () => {
    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: 'delivery-5',
        revision: 1,
        content: { t: 'plain', v: { connectionId: 'other-connection' } },
        projection: { connectionId: 'connection-1', bindingId: null, attention: true },
      },
      encryptionMode: 'plain',
      material: null,
    })).toEqual({ status: 'failed', reason: 'private-payload-overlaps-projection' });
  });

  it('seals and opens the private payload for an E2EE Account and refuses a plain envelope', () => {
    const encoded = encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue,
      value: {
        id: 'delivery-6',
        connectionId: 'connection-1',
        attention: true,
        privateNote: 'sealed',
      },
      encryptionMode: 'e2ee',
      material,
      writePolicy: historicalWritePolicy,
      randomBytes,
    });
    expect(encoded).toMatchObject({ status: 'encoded' });
    if (encoded.status !== 'encoded') return;
    expect(encoded.content.t).toBe('encrypted');
    expect(encoded.content.t === 'encrypted' && openPluginCollectionPrivatePayloadV1({
      material,
      ciphertext: encoded.content.c,
    })).toEqual({ privateNote: 'sealed' });

    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: encoded.rowId,
        revision: 2,
        content: encoded.content,
        projection: encoded.projection,
      },
      encryptionMode: 'e2ee',
      material,
    })).toMatchObject({ status: 'decoded' });

    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: encoded.rowId,
        revision: 2,
        content: encoded.content,
        projection: encoded.projection,
      },
      encryptionMode: 'plain',
      material: null,
    })).toEqual({ status: 'failed', reason: 'content-mode-mismatch' });

    expect(decodePluginCollectionLogicalRowV1({
      contract,
      parseStoredLogicalValue,
      row: {
        rowId: encoded.rowId,
        revision: 2,
        content: {
          t: 'encrypted',
          c: sealPluginCollectionPrivatePayloadV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'legacy', secret: new Uint8Array(32).fill(9) },
            payload: { privateNote: 'other account' },
            randomBytes,
          }),
        },
        projection: encoded.projection,
      },
      encryptionMode: 'e2ee',
      material,
    })).toEqual({ status: 'failed', reason: 'content-mode-mismatch' });
  });

  it('refuses to encode for an E2EE Account without Account-scoped material', () => {
    expect(encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue,
      value: { id: 'delivery-7', connectionId: 'connection-1', attention: true },
      encryptionMode: 'e2ee',
      material: null,
      writePolicy: null,
      randomBytes,
    })).toEqual({ status: 'failed', reason: 'encryption-material-unavailable' });
  });

  it('refuses to encode a value that does not satisfy the admitted schema', () => {
    expect(encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue,
      value: { id: 'delivery-8', connectionId: 'connection-1' },
      encryptionMode: 'plain',
      material: null,
      writePolicy: null,
      randomBytes,
    })).toEqual({ status: 'failed', reason: 'value-schema-invalid' });
  });

  it('refuses to encode a value whose row-identity field is not a valid row id', () => {
    expect(encodePluginCollectionLogicalValueV1({
      contract,
      isValidLogicalValue: () => true,
      value: { id: '', connectionId: 'connection-1', attention: true },
      encryptionMode: 'plain',
      material: null,
      writePolicy: null,
      randomBytes,
    })).toEqual({ status: 'failed', reason: 'row-identity-invalid' });
  });
});
