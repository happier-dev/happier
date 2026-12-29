import * as React from 'react';

import { DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema, DaemonLocalServicePublicPreviewCreateResponseV1Schema, DaemonLocalServicePublicPreviewRevokeResponseV1Schema, type DaemonLocalServicePublicPreviewCopyUrlRequestV1, type DaemonLocalServicePublicPreviewCreateRequestV1, type DaemonLocalServicePublicPreviewRevokeRequestV1, type LocalServicePublicExposureV1 } from '@happier-dev/protocol/local/services/public/v1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { LocalServiceLaunchTargetV1 } from '@happier-dev/protocol/local/services/launcher/v1';
import type { FrontDoorRuntimeActionExecute as RuntimeActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { LocalServicePreviewServiceTargetV1Schema } from '@happier-dev/protocol/local/services/preview/v1';

import {
    isPublicPreviewCopyUrlResponseForRequest,
    isPublicPreviewCreateResponseForRequest,
    isPublicPreviewRevokeResponseForRequest,
} from '@/sync/domains/local/services/publicPreview/api';
import { useClipboardWriteResult } from '@/hooks/ui/useClipboardWrite';
import { isClipboardWriteCopied, writeResolvedClipboardTextFromUi } from '@/utils/ui/clipboard';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createServerAccountScope, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveLocalServiceBrowserTarget, type LocalServiceBrowserTargetResult } from '@/sync/domains/local/services/preview/resolveLaunchTarget';
import { executeLocalServiceActionWithAdmission, type LocalServiceActionAdmission } from './localServiceActionAdmission';

type CopyToClipboard = (value: string) => Promise<ActionExecuteResult>;
export type LocalServicePublicPreviewActionTarget = LocalServiceLaunchTargetV1 | Extract<BrowserViewTargetV1, { kind: 'localServicePreview' }>;

/**
 * The share the person decided on: who may open it and for how long. There is no default, because the request
 * says the person confirmed exactly this.
 */
export type LocalServicePublicPreviewCreateOptions = Readonly<Pick<DaemonLocalServicePublicPreviewCreateRequestV1,
    'mode' | 'ttlMs' | 'audience' | 'temporaryProvider'>>;

export type LocalServicePublicPreviewActions = Readonly<{
    /** Same Home used by the Action executor, including background-Home controls. */
    serverId?: string;
    accountScope?: ServerAccountScope;
    /** Resolve the private preview through the same admitted registration used by Open. */
    preparePreview?: (target: LocalServiceLaunchTargetV1) => Promise<LocalServiceBrowserTargetResult>;
    create: (
        target: LocalServicePublicPreviewActionTarget,
        options: LocalServicePublicPreviewCreateOptions,
    ) => Promise<unknown>;
    copyUrl: (exposure: LocalServicePublicExposureV1) => Promise<unknown>;
    revoke: (exposure: LocalServicePublicExposureV1) => Promise<unknown>;
}>;

type CreateLocalServicePublicPreviewActionsInput = Readonly<{
    runtimeActionExecute?: RuntimeActionExecute | null;
    machineId?: string | null;
    sessionId?: string | null;
    serverId?: string | null;
    copyToClipboard?: CopyToClipboard;
}> & LocalServiceActionAdmission;

function normalizeNonEmptyString(value: unknown): string | undefined {
    if (typeof value !== 'string') return undefined;
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function isTargetInHome(target: LocalServicePublicPreviewActionTarget, input: CreateLocalServicePublicPreviewActionsInput): boolean {
    if ('id' in target && target.workspace && input.serverId)
        return areServerProfileIdentifiersEquivalent(target.workspace.serverId, input.serverId);
    return true;
}

/**
 * The registered preview a share binds to: its id plus its Session or exact occurrence.
 * A stable browser locator (a declared service's Open identity) binds nothing.
 */
export function readLocalServicePublicPreviewBinding(target: LocalServicePublicPreviewActionTarget): Pick<DaemonLocalServicePublicPreviewCreateRequestV1, 'machineId' | 'sessionId' | 'serviceTarget' | 'previewId'> | null {
    const browserTarget = 'id' in target ? target.browserTarget : target;
    if (browserTarget?.kind !== 'localServicePreview') {
        return null;
    }
    const machineId = normalizeNonEmptyString(browserTarget.machineId)
        ?? normalizeNonEmptyString(target.machineId);
    const sessionId = normalizeNonEmptyString(browserTarget.sessionId)
        ?? normalizeNonEmptyString(target.sessionId);
    const previewId = normalizeNonEmptyString(browserTarget.targetId);
    if (browserTarget.serviceTarget !== undefined) {
        const service = LocalServicePreviewServiceTargetV1Schema.safeParse(browserTarget.serviceTarget);
        return service.success && machineId === service.data.machineId && previewId && browserTarget.sessionId === undefined
            ? { machineId, previewId, serviceTarget: service.data }
            : null;
    }
    return machineId && sessionId && previewId
        ? { machineId, sessionId, previewId }
        : null;
}

function context(input: CreateLocalServicePublicPreviewActionsInput) {
    const sessionId = normalizeNonEmptyString(input.sessionId);
    const serverId = normalizeNonEmptyString(input.serverId);
    return {
        ...(sessionId ? { defaultSessionId: sessionId } : {}),
        ...(serverId ? { serverId } : {}),
        surface: 'ui' as const,
    };
}

function createRequest(
    target: LocalServicePublicPreviewActionTarget,
    input: CreateLocalServicePublicPreviewActionsInput,
    options: LocalServicePublicPreviewCreateOptions,
): DaemonLocalServicePublicPreviewCreateRequestV1 | null {
    const preview = readLocalServicePublicPreviewBinding(target);
    const exposure = {
        mode: options.mode,
        ...(options.mode === 'people' && options.audience ? { audience: options.audience } : {}),
        ...(options.temporaryProvider ? { temporaryProvider: options.temporaryProvider } : {}),
        ttlMs: options.ttlMs,
        // The reviewed chooser supplies explicit acknowledgement.
        confirmation: { acknowledged: true },
    } satisfies LocalServicePublicPreviewCreateOptions & Pick<DaemonLocalServicePublicPreviewCreateRequestV1, 'confirmation'>;
    if (preview?.serviceTarget) return { ...preview, ...exposure };
    const machineId = preview?.machineId ?? normalizeNonEmptyString(input.machineId);
    const sessionId = preview?.sessionId ?? normalizeNonEmptyString(input.sessionId);
    const previewId = preview?.previewId;
    return machineId && sessionId && previewId
        ? { machineId, sessionId, previewId, ...exposure }
        : null;
}

function exposureRequest(
    exposure: LocalServicePublicExposureV1,
): DaemonLocalServicePublicPreviewRevokeRequestV1 {
    return {
        machineId: exposure.machineId,
        ...(exposure.serviceTarget ? { serviceTarget: exposure.serviceTarget } : { sessionId: exposure.sessionId }),
        previewId: exposure.previewId,
        exposureId: exposure.exposureId,
    };
}

export function createLocalServicePublicPreviewActions(
    input: CreateLocalServicePublicPreviewActionsInput & Readonly<{ copyToClipboard: CopyToClipboard }>,
): LocalServicePublicPreviewActions {
    const runtimeActionExecute = input.runtimeActionExecute
        ? (request: Parameters<RuntimeActionExecute>[0]) =>
            executeLocalServiceActionWithAdmission({ execute: input.runtimeActionExecute!, request, admission: input })
        : undefined;
    const copyToClipboard = input.copyToClipboard;

    return {
        serverId: normalizeNonEmptyString(input.serverId),
        accountScope: createServerAccountScope(input.serverId, input.expectedAccountId) ?? undefined,
        async preparePreview(target) {
            if (!runtimeActionExecute || !isTargetInHome(target, input))
                return { status: 'denied', reasonCode: 'browser_target_unavailable' };
            const result = await resolveLocalServiceBrowserTarget(target, {
                serverId: input.serverId, sessionId: input.sessionId,
                execute: (request, registrationContext) => runtimeActionExecute({
                    actionId: 'localServices.preview.openOrCreate', input: request,
                    context: { ...context(input), ...registrationContext },
                }),
            });
            if (!('status' in result) || result.status !== 'succeeded') return result;
            const registeredTarget = result.registeredTarget ?? result.target;
            // A private registration can exist without a Session or service occurrence.
            return registeredTarget.kind === 'localServicePreview' && readLocalServicePublicPreviewBinding(registeredTarget)
                ? { status: 'succeeded', target: registeredTarget }
                : { status: 'denied', reasonCode: 'preview_not_eligible' };
        },
        async create(target, options) {
            if (!isTargetInHome(target, input)) return undefined;
            const request = createRequest(target, input, options);
            if (!runtimeActionExecute || !request) {
                return undefined;
            }
            const result = await runtimeActionExecute({
                actionId: 'localServices.publicPreview.create',
                input: request,
                context: context(input),
            });
            const parsed = DaemonLocalServicePublicPreviewCreateResponseV1Schema.safeParse(result);
            if (!parsed.success || !isPublicPreviewCreateResponseForRequest(parsed.data, request)) {
                return result;
            }
            return parsed.data;
        },
        async copyUrl(exposure) {
            if (!runtimeActionExecute) {
                return false;
            }
            const request: DaemonLocalServicePublicPreviewCopyUrlRequestV1 = exposureRequest(exposure);
            let refusal: unknown;
            const clipboard = await writeResolvedClipboardTextFromUi(async () => {
                const result = await runtimeActionExecute({
                    actionId: 'localServices.publicPreview.copyUrl',
                    input: request,
                    context: context(input),
                });
                const parsed = DaemonLocalServicePublicPreviewCopyUrlResponseV1Schema.safeParse(result);
                if (!parsed.success) refusal = result ?? false;
                else if (isPublicPreviewCopyUrlResponseForRequest(parsed.data, request)) return parsed.data.publicUrl;
                else refusal = false;
                return undefined;
            }, copyToClipboard);
            return refusal ?? (isClipboardWriteCopied(clipboard) || clipboard);
        },
        async revoke(exposure) {
            if (!runtimeActionExecute) {
                return undefined;
            }
            const request = exposureRequest(exposure);
            const invocation = {
                actionId: 'localServices.publicPreview.revoke',
                input: request,
                context: context(input),
            } as const;
            const result = await runtimeActionExecute(invocation);
            const parsed = DaemonLocalServicePublicPreviewRevokeResponseV1Schema.safeParse(result);
            if (!parsed.success || !isPublicPreviewRevokeResponseForRequest(parsed.data, request)) {
                return result;
            }
            return parsed.data;
        },
    };
}

export function useLocalServicePublicPreviewActions(
    input: CreateLocalServicePublicPreviewActionsInput,
): LocalServicePublicPreviewActions | undefined {
    const runtimeActionExecute = input.runtimeActionExecute ?? undefined;
    const machineId = normalizeNonEmptyString(input.machineId);
    const sessionId = normalizeNonEmptyString(input.sessionId);
    const serverId = normalizeNonEmptyString(input.serverId);
    const writeClipboard = useClipboardWriteResult(input.serverId ?? undefined);
    const copyToClipboard = input.copyToClipboard ?? writeClipboard;

    return React.useMemo(() => {
        if (!runtimeActionExecute) {
            return undefined;
        }
        return createLocalServicePublicPreviewActions({
            ...input,
            runtimeActionExecute,
            machineId,
            sessionId,
            serverId,
            copyToClipboard,
        });
    }, [copyToClipboard, machineId, runtimeActionExecute, serverId, sessionId,
        input.expectedAccountId, input.signal, input.isCurrent, input.onApprovalPending]);
}
