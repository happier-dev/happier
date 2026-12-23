import { PluginError } from '@happier-dev/plugin-sdk';
import { resolveSessionSpawnCreationIdentity, type ActionExecutorContext } from '@happier-dev/protocol/actions';
import {
    admitSessionSpawnNewActionInputV2,
    type SessionSpawnNewHomeActionInputV2,
} from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { buildSessionSpawnInitialInputLocalIdV1 } from '@happier-dev/protocol/sessions/messages/spawnedFirstTurn';
import type { SessionSpawnNewHomeActionSuccessV1 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewResultV1';

import { projectPendingInputAdmissionResult } from '@/app/session/pending/pendingMessageService';

import { createHomeCloudSessionBirth } from './createHomeCloudSessionBirth';
import { enqueueAdmittedHomeCloudInput } from './enqueueAdmittedHomeCloudInput';
import { projectHomeCloudActionContext, type HomeCloudRequester } from './homeCloudRequester';
import { prepareAdmittedHomeCloudRuntime, readHomeCloudStartSelection } from './prepareAdmittedHomeCloudRuntime';
import type { OpenHomeCloudPublisher } from './registerAdmittedHomeCloudPublisher';

/** Resolve the first prompt and retain the new Session at Home before opening its publisher. */
export async function commitAdmittedHomeCloudStart(params: Readonly<{
    homeId: string;
    requester: HomeCloudRequester;
    context: ActionExecutorContext;
    input: SessionSpawnNewHomeActionInputV2;
    encryptionPolicy: Pick<Parameters<typeof createHomeCloudSessionBirth>[0]['birth'], 'storagePolicy' | 'defaultAccountMode'>;
    accountEncryptionMode: Parameters<typeof createHomeCloudSessionBirth>[0]['birth']['accountEncryptionMode'];
    signal: AbortSignal;
    reportCleanupFailure(error: unknown): void;
}>) {
    const { homeId, requester, context, encryptionPolicy, signal, reportCleanupFailure } = params;
    const input = admitSessionSpawnNewActionInputV2(params.input);
    const identity = resolveSessionSpawnCreationIdentity(input, projectHomeCloudActionContext(requester, context));
    const firstInput = input.initialInput;
    if (!identity || !firstInput?.text) throw new PluginError({ code: 'invalid_parameters', effectAttempted: false });
    const origin = requester.sessionActionOrigin;
    if (origin && !origin.agentStartAdmission) {
        throw new PluginError({ code: 'session-origin-forbidden', effectAttempted: false });
    }
    const selection = readHomeCloudStartSelection(input);
    if (!selection) throw new PluginError({ code: 'invalid_parameters', effectAttempted: false });
    const prepared = await prepareAdmittedHomeCloudRuntime({
        ...selection, ownerAccountId: requester.accountId, accountEncryptionMode: params.accountEncryptionMode,
        signal, reportCleanupFailure,
    });
    let retainPrepared = false;
    try {
        signal.throwIfAborted();
        const birth = await createHomeCloudSessionBirth({
            homeId, input, authentication: requester.authentication,
            descriptor: prepared.descriptor, providerSessionId: prepared.providerSessionId,
            birth: {
                ...encryptionPolicy,
                accountId: requester.accountId, tag: identity.sessionCreationTag, accountEncryptionMode: params.accountEncryptionMode,
                ...(origin?.agentStartAdmission ? {
                    originKind: 'session', originSessionId: origin.caller.sessionId, workDepth: origin.agentStartAdmission.workDepth,
                } : {}),
            },
        });
        if (birth.kind === 'rejected') return birth;
        const initialInput = { text: firstInput.text, localId: buildSessionSpawnInitialInputLocalIdV1(identity) };
        if (birth.kind === 'rejoined') {
            // A rejoin continues from the committed Session's selection. This invocation's
            // incoming environment and credential selection belong to a fresh birth only.
            return { kind: 'rejoined', birth, initialInput } as const;
        }
        retainPrepared = true;
        return { kind: 'created', birth, initialInput, prepared } as const;
    } finally {
        if (!retainPrepared) await prepared.agent.dispose().catch(reportCleanupFailure);
    }
}

type AdmittedStart = Parameters<typeof commitAdmittedHomeCloudStart>[0];

/** Complete ordinary birth and first input before delivering the Session to its publisher. */
export async function startAdmittedHomeCloudSession(params: AdmittedStart & Readonly<{
    openPublisher: OpenHomeCloudPublisher;
}>) {
    const committed = await commitAdmittedHomeCloudStart(params);
    if (committed.kind === 'rejected') return committed;
    const { birth, initialInput } = committed;
    const { session, organizationPlacement } = birth;
    const placement = { kind: 'home', homeId: params.homeId, accountId: session.accountId, sessionId: session.id } as const;
    let cleanupPrepared = committed.kind === 'created';
    try {
        const pending = await enqueueAdmittedHomeCloudInput({
            requester: params.requester,
            placement,
            localId: initialInput.localId,
            surface: params.requester.sessionActionOrigin ? 'agent' : 'api',
            text: initialInput.text,
            reportPublicationFailure: params.reportCleanupFailure,
        });
        const admission = projectPendingInputAdmissionResult(initialInput.localId, pending);
        if (committed.kind === 'created' && (admission.status === 'accepted' || admission.status === 'alreadyAccepted')) {
            // The publisher owns this prepared Agent when Open begins, including on failure.
            cleanupPrepared = false;
            await params.openPublisher({
                placement,
                expectedPublisherGeneration: session.publisherGeneration,
                prepared: committed.prepared,
                requester: params.requester,
                openSignal: params.signal,
            });
        }
        // Retry uses the committed Pending identity. It never replaces an existing
        // publisher or treats a retried Start as an admitted Open after Stop.
        const result: SessionSpawnNewHomeActionSuccessV1 = {
            type: 'success',
            disposition: birth.kind,
            sessionId: session.id,
            executionTarget: { kind: 'home', homeId: placement.homeId },
            organizationPlacement: { sectionId: organizationPlacement.folderId, tagIds: organizationPlacement.tagIds },
            initialInput: admission.status === 'rejected' ? { status: admission.status, code: admission.code } : admission,
        };
        return { kind: 'committed', result } as const;
    } finally {
        if (cleanupPrepared && committed.kind === 'created') {
            await committed.prepared.agent.dispose().catch(params.reportCleanupFailure);
        }
    }
}
