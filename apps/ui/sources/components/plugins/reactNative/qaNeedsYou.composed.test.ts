import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { x25519 } from '@noble/curves/ed25519';

import { createWorkflowAccountRunActionOwner } from '@happier-dev/protocol/actions/executor/workflowRunActions';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1, resolveAccountContentSecretKey } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { deriveAccountContentRootV2, deriveRepositoryWorkflowLookupKeyV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { materializeWorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/materializeWorkflowAcceptedSnapshotV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { WorkflowProgressEnvelopeV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { createWorkflowDefinitionFixture, createWorkflowInvocationIndexFixture, createWorkflowRunSummaryFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { readQaOverview, type QaHostApi, type QaOverview } from '../../../../../../packages/plugins/qa/src/overview';
import { listQaNeedsYou } from '../../../../../../packages/plugins/qa/src/qaTests';
import { answerQaRead, fileRow, projectRow, run as listedRun } from '../../../../../../packages/plugins/qa/src/qaFixtures.testSupport';

const [homeId, accountId, projectKey, branch] = ['srv_qa-needs-you', 'alice', 'acme/shop', 'fix-coupon'];
const missing = { testId: 'checkout-button' };
const files = ['cart', 'coupon', 'guest', 'refund', 'search', 'invoice'] as const;
type File = (typeof files)[number];

/** Only the Home's answers are supplied, sealed as an encrypted Account's Runs are. The page's reader and the owner of the summaries are the real ones. */
it('joins five tests that miss one control on an encrypted Account, and drops the one that passed since', async () => {
    const secret = randomBytes(32);
    const contentRoot = deriveAccountContentRootV2(secret);
    const material = createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee', material: { type: 'legacy', secret, contentRoot } });
    const witness = { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(material.contentPublicKeyFingerprint) };
    const runs = new Map<string, Awaited<ReturnType<typeof sealedRun>>>();
    const history: Record<string, ReturnType<typeof listedRun>[]> = {};
    const newest = new Map<string, Readonly<{ runId: string; state: string; errorCode: string | null }>>();

    async function sealedRun(file: File, id: string, reason?: string) {
        const run = createWorkflowRunSummaryFixture({ id, ownerAccountId: accountId, machineId: 'machine', state: reason ? 'failed' : 'succeeded', finishedAt: '2026-12-29T10:00:00.000Z',
            origin: file === 'invoice' ? { kind: 'automation', automationId: 'every-night' } : { kind: 'direct' } });
        const literal = (value: unknown) => ({ kind: 'literal', value });
        const accepted = await materializeWorkflowAcceptedSnapshotV1({
            definition: { ...createWorkflowDefinitionFixture(), purpose: 'test', blocks: [{ kind: 'action', id: 'press', ...(file === 'search' ? {} : { name: `Press checkout in ${file}` }), actionId: 'browser.automation.click', input: {
                v: literal(1), automationRequestId: literal('click'), browserSessionId: literal('shop'), viewId: literal('shop'), navigationGeneration: literal(0),
                requestedBy: literal('user'), requesterRef: literal({ kind: 'user', id: accountId }), actionKind: literal('click'), payload: literal({ locator: missing, button: 'left' }) } }] },
            admission: { kind: 'user' }, effects: { resolveTargetAvailability: async () => true,
                readActionContract: async actionId => freezeWorkflowActionContractV1(actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId)))) },
            context: { source: { kind: 'inline' }, inputs: {}, machineId: 'machine', executionTarget: { kind: 'session' },
                workspaceTarget: { project: { machineId: 'machine', directory: '/work/shop', checkoutRootPath: '/work/shop' } },
                origin: { kind: 'direct' }, authorization: { principal: { kind: 'host' } } },
        });
        if (!accepted.ok) throw new Error(JSON.stringify(accepted.error));
        const crypto = { mode: 'e2ee' as const, runDataKey: randomBytes(32), randomBytes };
        const wrapped = encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'workflow-run', suite: 'legacy', dataKey: crypto.runDataKey, randomBytes,
            recipientPublicKey: x25519.getPublicKey(resolveAccountContentSecretKey(material.material)) }));
        const row = (rowId: string, parentRecordId: string | null, sequence: string, progress: object) => ({
            index: createWorkflowInvocationIndexFixture({ id: rowId, runId: id, parentRecordId, sequence, lifecycle: reason ? 'failed' : 'completed' }),
            contentEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({ ...crypto,
                binding: { v: 1, purpose: 'invocation_progress', accountId, runId: id, recordId: rowId, sequence, parentRecordId, memberOrdinal: '0', attempt: '0' },
                progress: WorkflowProgressEnvelopeV1Schema.parse({ kind: 'happier.workflow-progress.v1', attempt: '0', logicalInvocationRecordId: rowId, ...progress }) })),
        });
        const root = row(`${id}-root`, null, '0', { blockKind: 'root', invocationPath: { blockId: '$root', scope: [] }, ...(reason ? { reason: { code: 'workflow_tests_failed' } } : {}) });
        return { run, root, rows: [root, row(`${id}-press`, root.index.id, '1', { blockKind: 'action', invocationPath: { blockId: 'press', scope: [] }, ...(reason ? { reason: { code: reason } } : {}) })],
            acceptedEnvelope: serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({ ...crypto,
                binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId: id }, acceptedSnapshot: accepted.snapshot })),
            keyCensus: { runId: id, ownerAccountId: accountId, visibleTeamId: null, encryptionMode: 'e2ee', access: 'owner', ownerAccountCurrentness: witness,
                dataEncryptionKey: wrapped, callerDataEncryptionKey: wrapped, recipients: [] } };
    }
    const record = async (file: File, id: string, reason?: string) => {
        runs.set(id, await sealedRun(file, id, reason));
        // Newest first, as the Home lists a file's Runs.
        (history[`repo:.happier/workflows/${file}.yaml`] ??= []).unshift(listedRun(id, reason ? 'failed' : 'succeeded', reason ? 60 : 1));
        const key = deriveRepositoryWorkflowLookupKeyV1({ homeId, accountId, projectIdentity: projectKey, branch, normalizedRef: `repo:.happier/workflows/${file}.yaml` }, { mode: 'e2ee', contentRoot });
        newest.set(key!, { runId: id, state: reason ? 'failed' : 'succeeded', errorCode: reason ? 'workflow_tests_failed' : null });
    };
    for (const file of files) await record(file, `run-${file}`, file === 'invoice' ? 'navigation_failed' : 'selector_not_found');

    const asked: string[] = [];
    const answered: string[] = [];
    const owner = createWorkflowAccountRunActionOwner({
        resolveAccountId: async () => accountId, definitions: { get: async () => { throw new Error('not_read'); } },
        resolveEncryption: async () => ({ kind: 'available', material, witness }),
        randomBytes, normalizeAbsolutePath: directory => directory, resolveRunReportPolicy: async () => ({ preset: 'important' }),
        storage: { execute: async operation => {
            if (operation.operation !== 'summaries') throw new Error(operation.operation);
            asked.push(JSON.stringify(operation));
            const { request } = operation;
            const page = 'repositoryWorkflowLookupKeys' in request
                ? { repositorySummaries: request.repositoryWorkflowLookupKeys.map(repositoryWorkflowLookupKey => ({ repositoryWorkflowLookupKey, lastRun: newest.get(repositoryWorkflowLookupKey) ?? null })),
                    remainingRepositoryWorkflowLookupKeys: [] }
                : (() => {
                    const found = 'runIds' in request ? request.runIds.map(id => runs.get(id)!) : [];
                    const byRun = <T>(pick: (entry: (typeof found)[number]) => T) => Object.fromEntries(found.map(entry => [entry.run.id, pick(entry)]));
                    return { runs: found.map(({ run }) => run), acceptedEnvelopesByRunId: byRun(entry => entry.acceptedEnvelope), keyCensusByRunId: byRun(entry => entry.keyCensus),
                        rootProgressByRunId: byRun(entry => entry.root), invocationProgressByRunId: byRun(entry => entry.rows) };
                })();
            answered.push(JSON.stringify(page));
            return page;
        } },
    });
    const host = { projects: [projectRow('shop', '/work/shop')], files: { '/work/shop': files.map(name => fileRow(name, 'test')) }, branches: { '/work/shop': branch }, projectKeys: { '/work/shop': projectKey }, fileRuns: { [projectKey]: history } };
    const hostApi = { executeAction: async (action: string, input: object, options?: { externalActionTarget?: { project?: { directory?: string } } }) =>
        action === 'workflow.run.summaries' ? await owner.execute({ actionId: action, input: input as never, context: { serverIdentityId: homeId } })
            : answerQaRead(host, action, input, options?.externalActionTarget?.project?.directory) } as unknown as QaHostApi;
    const needsYou = async () => {
        let overview: QaOverview | undefined;
        await readQaOverview({ hostApi, serverId: 'home', active: true, signal: new AbortController().signal, onChange: next => { overview = next; } });
        return listQaNeedsYou(overview!);
    };

    const missed = { outcome: 'failed', errorCode: 'workflow_tests_failed', missingControl: { locator: missing, ambiguous: false } };
    const before = await needsYou();
    expect(before.complete).toBe(true);
    expect(before.rows.map(({ tests, runs: opened }) => [tests.map(({ title }) => title), opened]).sort((left, right) => right[0]!.length - left[0]!.length)).toEqual([
        [['cart', 'coupon', 'guest', 'refund', 'search'], ['cart', 'coupon', 'guest', 'refund', 'search'].map(file => ({ runId: `run-${file}`, failedStepInvocationId: `run-${file}-press` }))],
        [['invoice'], [{ runId: 'run-invoice', failedStepInvocationId: 'run-invoice-press', origin: { kind: 'automation', automationId: 'every-night' }, ownerAccountId: accountId }]],
    ]);
    expect(before.rows.find(({ tests }) => tests.length === 5)).toMatchObject(missed);
    expect(before.rows.find(({ tests }) => tests.length === 1)).toMatchObject({ failedStepTitle: 'Press checkout in invoice', missingControl: undefined });
    // One question for the newest Runs of all files, one for what they say.
    expect(asked).toHaveLength(2);
    for (const text of [...asked, ...answered]) expect(text).not.toMatch(/checkout-button|Press checkout|workflows\/|fix-coupon|acme/);

    await record('coupon', 'run-coupon-again');
    const after = await needsYou();
    expect(after.rows.find(({ tests }) => tests.length === 4)).toMatchObject({ ...missed, runs: ['cart', 'guest', 'refund', 'search'].map(file => ({ runId: `run-${file}` })) });
    expect(after.rows).toHaveLength(2);
});
