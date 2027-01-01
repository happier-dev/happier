
import type { AccountEncryptionCurrentnessResponse } from '@happier-dev/protocol/account/encryptionMode';
import { parseActionExecuteFailure, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { BrokerJobV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import {
    DeploymentNativePreviewBrokerInputV1Schema,
    type DeploymentNativePreviewLinkCompletedV1,
    type DeploymentNativePreviewLinkResultV1,
    type DeploymentNativePreviewLookupInputV1,
} from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectNativeJsonValueForTransport, sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { normalizeScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity, type ScmHostingRepositoryIdentityV1 } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';

import { projectAccountEncryptionIdentity } from '@happier-dev/sync-client';

import { prepareInstalledBrokerPressForVerifiedEntries, type SelectedBrokerEntry } from '@/sync/ops/actions/actionAccountAutomationArming';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { openOwnedDeploymentSavedSecretBrokerEntry, type SavedSecretBroker } from '@/sync/ops/settings/deploymentSavedSecretBroker';

const unavailable: ActionExecuteFailure = { ok: false, errorCode: 'broker_operation_unavailable', error: 'broker_operation_unavailable' };
const cannotSign: ActionExecuteFailure = { ok: false, errorCode: 'broker_signer_unavailable', error: 'broker_signer_unavailable' };

function linkKey(row: { environmentId: string; targetLinkId: string }) {
    return JSON.stringify([row.environmentId, row.targetLinkId]);
}

export async function resolveDeploymentBrokerPreviewRows(input: Readonly<{
    account: LazyActionAccountContext;
    broker: Pick<SavedSecretBroker, 'pin'> | null;
    accountCurrentness?: AccountEncryptionCurrentnessResponse;
    selection: { serverId: string; previewRepository?: ScmHostingRepositoryIdentityV1; findPreview?: DeploymentNativePreviewLookupInputV1 };
    rows: DeploymentNativePreviewLinkResultV1[];
    signal?: AbortSignal;
    submit(job: BrokerJobV1): Promise<DeploymentNativePreviewLinkResultV1[] | ActionExecuteFailure>;
}>): Promise<DeploymentNativePreviewLinkCompletedV1[]> {
    const { account, broker, accountCurrentness, rows, selection, signal } = input;
    const pending = rows.filter(row => 'candidate' in row);
    const settled = new Map<string, DeploymentNativePreviewLinkCompletedV1>();
    const failedRow = ({ environmentId, targetLinkId }: (typeof pending)[number],
        { automationNotices, ...failure }: ActionExecuteFailure,
    ): DeploymentNativePreviewLinkCompletedV1 => ({
        environmentId, targetLinkId,
        failure: { ...failure, ...(automationNotices === undefined ? {} : { automationNotices: [...automationNotices] }) },
    });
    const failRow = (row: (typeof pending)[number], failure: ActionExecuteFailure) =>
        settled.set(linkKey(row), failedRow(row, failure));
    const complete = (failure: ActionExecuteFailure) => rows.map(row => {
        if (!('candidate' in row)) return row;
        return settled.get(linkKey(row)) ?? failedRow(row, failure);
    });
    if (!broker || readInstalledBrokerClient() === null || account.credentialAuthorityKind !== 'account') return complete(cannotSign);
    const repository = selection.previewRepository && normalizeScmHostingRepositoryIdentity(selection.previewRepository);
    const selector = selection.findPreview;
    if (!repository || !selector || !accountCurrentness) return complete(unavailable);
    const readFailure = (error: unknown) => {
        signal?.throwIfAborted();
        account.assertCurrent();
        return parseActionExecuteFailure(error) ?? cannotSign;
    };
    let admittedEncryption: Awaited<ReturnType<LazyActionAccountContext['resolveAccountEncryption']>> | undefined;
    if (accountCurrentness.mode === 'e2ee') {
        try {
            admittedEncryption = await account.resolveAccountEncryption(signal, projectAccountEncryptionIdentity(accountCurrentness));
        } catch (error) {
            return complete(readFailure(error));
        }
    }

    const openedRows = new Map<(typeof pending)[number], SelectedBrokerEntry>();
    const pins = new Map<string, SelectedBrokerEntry | ActionExecuteFailure>();
    for (const row of pending) {
        const { entryDigest, operands } = row.candidate;
        const principal = operands.credentialPrincipal;
        if (operands.serverId !== selection.serverId || operands.environmentId !== row.environmentId || operands.targetLinkId !== row.targetLinkId
            || (selector.environmentId && selector.environmentId !== row.environmentId)
            || !sameScmHostingRepositoryIdentity(row.repository, repository) || !sameStrictJsonValue(row.selector, selector)
            || (operands.repositoryAccess && !sameScmHostingRepositoryIdentity(operands.repositoryAccess.repository, repository))
            || principal?.kind !== 'account' || principal.accountId !== account.accountId || principal.target.kind !== 'hosted'
            || !('encryptionMode' in row.entryMaterial) || row.entryMaterial.encryptionMode !== accountCurrentness.mode) {
            failRow(row, unavailable);
            continue;
        }
        const pin = principal.target.hostedCredential;
        const key = JSON.stringify([pin.resourceId, pin.resourceRevision, entryDigest]);
        let entry = pins.get(key);
        if (!entry) {
            entry = await openOwnedDeploymentSavedSecretBrokerEntry(account, pin, row.entryMaterial, signal, admittedEncryption)
                .then(opened => opened?.entryDigest === entryDigest ? opened : cannotSign, readFailure);
            pins.set(key, entry);
        }
        if ('ok' in entry) failRow(row, entry);
        else openedRows.set(row, entry);
    }
    if (openedRows.size === 0) return complete(cannotSign);
    // The Broker refuses a whole press for one entry that did not move to this device's key. Each former key gets its own.
    const rowsByKey = new Map<string, [(typeof pending)[number], SelectedBrokerEntry][]>();
    for (const [row, entry] of openedRows) {
        const signedBy = entry.signedEntry.entry.ownerSigningPublicKey;
        rowsByKey.set(signedBy, [...rowsByKey.get(signedBy) ?? [], [row, entry]]);
    }
    for (const keyRows of rowsByKey.values()) {
        const job = await prepareInstalledBrokerPressForVerifiedEntries({
            homeId: account.serverIdentityId, accountId: account.accountId, credentials: account.credentials,
            encryptionMode: accountCurrentness.mode, isCurrent: account.accountLifetime.isCurrent, signal,
        }, {
            ...broker.pin, actionId: DEPLOYMENT_ENVIRONMENT_LIST_ACTION_ID_V1, entries: [...new Set(keyRows.map(([, entry]) => entry))],
        }, verified => {
            const candidates = [];
            for (const [row, entry] of keyRows) {
                if (verified.has(entry)) candidates.push(row.candidate);
                else failRow(row, cannotSign);
            }
            if (candidates.length === 0) return undefined;
            return projectNativeJsonValueForTransport(DeploymentNativePreviewBrokerInputV1Schema.parse({
                kind: 'findPreview', repository, selector, candidates,
            }));
        });
        account.assertCurrent();
        const reply = job ? await input.submit(job) : cannotSign;
        if (Array.isArray(reply)) {
            for (const row of reply) {
                const key = linkKey(row);
                if (!('candidate' in row) && !settled.has(key)) settled.set(key, row);
            }
        } else {
            for (const [row] of keyRows) if (!settled.has(linkKey(row))) failRow(row, reply);
        }
    }
    return complete(unavailable);
}
