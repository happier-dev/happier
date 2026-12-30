import { HomeClientCertificateChangeOutputSchema } from '@happier-dev/protocol/actions';

import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { UiHomeCertificateDelivery } from '@/sync/ops/actions/machineConnectionActionDeps';
import { readHomeCertificateChangeFailure, readHomeClientCertificateFailureCode, type HomeCertificateChangeFailure, type HomeClientCertificateFailure } from '@/sync/runtime/homeClientCertificates/types';
import { throwIfAborted } from '@/utils/runtime/abortSignals';

import { confirmRemoveSavedHomeCertificate } from './confirmRemoveSavedHomeCertificate';
import { removeSavedHomeCertificate, replaceSavedHomeCertificate } from './replaceSavedHomeCertificate';

const unavailable: HomeClientCertificateFailure = { code: 'client_certificate_unavailable' };

export function executeSavedHomeCertificateChange(
    change: Extract<UiHomeCertificateDelivery, { operation: 'remove' }>,
    signal?: AbortSignal,
): Promise<HomeClientCertificateFailure | null>;
export function executeSavedHomeCertificateChange(
    change: Extract<UiHomeCertificateDelivery, { operation: 'replace' }>,
    signal?: AbortSignal,
): Promise<HomeCertificateChangeFailure | null>;
export async function executeSavedHomeCertificateChange(
    change: UiHomeCertificateDelivery,
    signal?: AbortSignal,
): Promise<HomeCertificateChangeFailure | null> {
    const active = getActiveServerSnapshot();
    const account = await resolveServerCredentialAccountScope(active.serverId);
    throwIfAborted(signal);
    const isCurrent = () => {
        const current = getActiveServerSnapshot();
        return active.serverId === current.serverId && active.serverUrl === current.serverUrl && active.generation === current.generation;
    };
    if (!isCurrent()) return unavailable;
    if (account.kind === 'signed_out') {
        if (change.operation === 'replace') return replaceSavedHomeCertificate(change.address, change.attempt, signal, change.targetProfileId);
        if (!(await confirmRemoveSavedHomeCertificate(change.address, signal))) return null;
        throwIfAborted(signal);
        const currentAccount = await resolveServerCredentialAccountScope(active.serverId);
        throwIfAborted(signal);
        return isCurrent() && currentAccount.kind === 'signed_out' ? removeSavedHomeCertificate(change.address, change.targetProfileId) : unavailable;
    }
    if (account.kind !== 'bound') return unavailable;

    const actionId = change.operation === 'replace' ? 'homes.clientCertificate.replace' : 'homes.clientCertificate.remove';
    const actionSignal = signal ?? new AbortController().signal;
    const execute = createFrontDoorActionExecute(undefined, {
        homeCertificateDelivery: change,
        hostActionApprovalLifetime: { actionId, signal: actionSignal, surface: 'ui' },
    });
    const receipt = await execute(actionId, { address: change.address }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: account.scope.serverId, expectedAccountId: account.scope.accountId, signal: actionSignal,
    });
    if (!receipt.ok) {
        if (change.operation === 'remove' && (receipt.errorCode === 'approval_canceled' || receipt.errorCode === 'cancelled')) return null;
        return (change.operation === 'replace' ? readHomeCertificateChangeFailure(receipt.errorCode)
            : readHomeClientCertificateFailureCode(receipt.errorCode)) ?? unavailable;
    }
    return HomeClientCertificateChangeOutputSchema.safeParse(receipt.result).success ? null : unavailable;
}
