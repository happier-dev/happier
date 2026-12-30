import { describe, expect, it, vi } from 'vitest';

const keygenSpy = vi.hoisted(() => vi.fn());
vi.mock('../../crypto/xWingDraft11.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../crypto/xWingDraft11.js')>();
  return {
    ...actual,
    loadXWingDraft11: async () => {
      const kem = await actual.loadXWingDraft11();
      return { ...kem, keygen: (seed?: Uint8Array) => {
        keygenSpy();
        return kem.keygen(seed);
      } };
    },
  };
});

import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '../../account/encryptionKeyFingerprintV1.js';
import type { AvailableAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { encodeBase64 } from '../../crypto/base64.js';
import { deriveAccountXWingDraft11PublicKey } from '../../crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../../machines/identity/contentPublicKeyFingerprint.js';
import { materializeWorkflowAcceptedSnapshotV1 } from '../../workflows/materializeWorkflowAcceptedSnapshotV1.js';
import { WorkflowRunSummaryV1Schema } from '../../workflows/workflowProgressV1.js';
import { prepareWorkflowRunDataKeyV1 } from '../../workflows/workflowRunDataKeyV1.js';
import { WorkflowRunRecipientCensusResponseV1Schema } from '../../workflows/workflowRunKeyV1.js';
import {
  projectWorkflowRunDisplaySummaryV1,
  sealWorkflowRunDisplaySummaryStoredEnvelopeV1,
  serializeWorkflowStoredContentEnvelopeV1,
} from '../../workflows/workflowStoredContentV1.js';
import { validateWorkflowDefinition } from '../../workflows/workflowValidationV1.js';
import { createWorkflowAccountRunActionOwner } from './workflowRunActions.js';

function deterministicRandomBytes(length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i += 1) out[i] = (i * 31 + 7) & 0xff;
  return out;
}

describe('W20-F2 workflow.run.list page-scoped X-Wing opener', () => {
  it('derives the rotated Account X-Wing recipient once per page instead of once per run (N=1 vs N=6)', async () => {
    const ownerAccountId = 'acct-owner-w20';
    const contentRoot = new Uint8Array(32).fill(9);
    const ownerPublicKey = await deriveAccountXWingDraft11PublicKey(contentRoot);
    const bindingFingerprint = computeContentPublicKeyFingerprint(ownerPublicKey);
    const material = createAccountScopedCryptoMaterialSnapshotV1({
      accountEncryptionMode: 'e2ee',
      material: { type: 'legacy', secret: deterministicRandomBytes(32), contentRoot },
    });
    const encryption: AvailableAutomationAccountEncryptionV1 = {
      kind: 'available',
      witness: {
        mode: 'e2ee',
        version: 1,
        contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint),
      },
      material,
    };

    const definition = validateWorkflowDefinition({
      version: 1,
      defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
      blocks: ['work'],
    }).normalizedDefinition!;
    const acceptedSnapshotResult = await materializeWorkflowAcceptedSnapshotV1({
      definition,
      context: {
        source: { kind: 'saved', definitionId: 'def-w20', revision: { headerVersion: 1, bodyVersion: 1 }, savedBy: null },
        inputs: {},
        machineId: 'machine-a',
        executionTarget: { kind: 'session' },
        workspaceTarget: { project: { machineId: 'machine-a', directory: '/repo', checkoutRootPath: '/repo' } },
        origin: { kind: 'direct', originSessionId: 'origin-1' },
        authorization: { principal: { kind: 'host' } },
      },
      admission: { kind: 'user' },
      effects: { resolveTargetAvailability: async () => true },
    });
    if (!acceptedSnapshotResult.ok) throw new Error(`snapshot_fixture_failed: ${acceptedSnapshotResult.error.code}`);
    const displaySummary = projectWorkflowRunDisplaySummaryV1(acceptedSnapshotResult.snapshot);

    const buildPage = async (count: number) => {
      const runs = [];
      const keyCensusByRunId: Record<string, unknown> = {};
      const displayEnvelopesByRunId: Record<string, string> = {};
      for (let i = 0; i < count; i += 1) {
        const runId = `00000000-0000-4000-8000-0000000000${String(count * 10 + i).padStart(2, '0')}`;
        const baseCensus = WorkflowRunRecipientCensusResponseV1Schema.parse({
          runId,
          ownerAccountId,
          visibleTeamId: null,
          encryptionMode: 'e2ee',
          access: 'owner',
          ownerAccountCurrentness: encryption.witness,
          dataEncryptionKey: null,
          callerDataEncryptionKey: null,
          ownerWriteRecipient: {
            kind: 'other',
            publicKey: encodeBase64(ownerPublicKey),
            bindingFingerprint,
          },
          recipients: [],
        });
        const prepared = await prepareWorkflowRunDataKeyV1({
          accountId: ownerAccountId,
          // Sealed to the public key only, as Home seals a Run it settles itself: the envelope that needs the keypair.
          targetAccountRecipient: { recipientAccountId: ownerAccountId, publicKey: ownerPublicKey, bindingFingerprint },
          census: baseCensus,
          randomBytes: deterministicRandomBytes,
        });
        const ownerEnvelope = prepared.recipientKeyEnvelopes[0]!.encryptedDataKey;
        const displayEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowRunDisplaySummaryStoredEnvelopeV1({
          mode: 'e2ee',
          runDataKey: prepared.runCrypto.mode === 'e2ee' ? prepared.runCrypto.runDataKey : new Uint8Array(32),
          randomBytes: deterministicRandomBytes,
          binding: { v: 1, purpose: 'display_summary', accountId: ownerAccountId, runId },
          displaySummary,
        }));
        runs.push(WorkflowRunSummaryV1Schema.parse({
          sourceArtifactId: null,
          ownerAccountId,
          visibleTeamId: null,
          id: runId,
          origin: { kind: 'direct' },
          state: 'queued',
          revision: 1,
          machineId: 'machine-a',
          workflowCustodyState: 'settled',
          originDeliveryAckRevision: null,
          finishedAt: null,
          attentionSeenFailureAt: null,
          failureUnseen: false,
          invocationAttentionRequired: false,
          attentionRequired: false,
          availability: {
            pause: false,
            resumeBoundary: false,
            restoreWorkspace: false,
            cancel: false,
            inspectExecution: true,
            disabledReasons: [],
          },
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:05:00.000Z',
        }));
        keyCensusByRunId[runId] = WorkflowRunRecipientCensusResponseV1Schema.parse({
          ...baseCensus,
          dataEncryptionKey: ownerEnvelope,
          callerDataEncryptionKey: ownerEnvelope,
        });
        displayEnvelopesByRunId[runId] = displayEnvelope;
      }
      return { runs, acceptedEnvelopesByRunId: {}, displayEnvelopesByRunId, keyCensusByRunId };
    };

    const pageSmall = await buildPage(1);
    const pageLarge = await buildPage(6);

    const runListFor = async (page: Awaited<ReturnType<typeof buildPage>>) => {
      keygenSpy.mockClear();
      const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => ownerAccountId,
        storage: {
          execute: vi.fn(async (operation: { operation: string }) => {
            if (operation.operation === 'list') return page;
            throw new Error(`unexpected_storage_operation: ${operation.operation}`);
          }),
        } as never,
        definitions: {
          get: async () => { throw new Error('unexpected_definition_read'); },
        },
        resolveEncryption: async () => encryption,
        resolveRunReportPolicy: async () => ({ preset: 'important' }),
        normalizeAbsolutePath: (directory) => directory.startsWith('/') ? directory : null,
        randomBytes: deterministicRandomBytes,
      });
      const result = await owner.execute({ actionId: 'workflow.run.list', input: {}, context: {} });
      return { result, keygenCalls: keygenSpy.mock.calls.length };
    };

    const small = await runListFor(pageSmall);
    const large = await runListFor(pageLarge);

    expect(small.result.runs.map(run => run.id)).toEqual(pageSmall.runs.map(run => run.id));
    expect(large.result.runs.map(run => run.id)).toEqual(pageLarge.runs.map(run => run.id));
    for (const run of large.result.runs) {
      expect(large.result.metadataByRunId[run.id]).toEqual({ kind: 'available', value: { title: 'work' } });
    }
    // RED derives the X-Wing keypair once per run (1 -> 6); GREEN derives it once per page (1 -> 1).
    expect(small.keygenCalls).toBe(1);
    expect(large.keygenCalls).toBe(1);
  });
});
