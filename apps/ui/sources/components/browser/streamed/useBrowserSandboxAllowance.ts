import * as React from 'react';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';

import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';

import { readBrowserSandboxInstallOutcome, type BrowserSandboxInstallOutcome } from '@/sync/domains/browser/firstUse/browserFirstUse';
import { t } from '@/text';
import { alertActionExecutionFailure } from '@/sync/ops/actions/alertActionExecutionFailure';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';

export type BrowserSandboxAllowance =
    | Readonly<{ kind: 'idle' }>
    | Readonly<{ kind: 'working' }>
    | Readonly<{ kind: 'settled'; outcome: BrowserSandboxInstallOutcome }>;

export async function resolveBrowserSandboxAllowance(
    onAllow: () => Promise<BrowserSandboxInstallOutcome | null>,
): Promise<BrowserSandboxInstallOutcome | null> {
    try {
        return await onAllow();
    } catch (error) {
        const failure = readActionFailureEnvelope(error);
        return failure ? readBrowserSandboxInstallOutcome(failure) : { status: 'failed', code: 'request_failed' };
    }
}

/** Recover an open that the Machine refused until its browser sandbox is allowed. */
export async function recoverBrowserSandbox(
    onAllow: () => Promise<BrowserSandboxInstallOutcome | null>,
    isCurrent: () => boolean,
): Promise<boolean> {
    if (!isCurrent()) return false;
    const outcome = await resolveBrowserSandboxAllowance(onAllow);
    if (!outcome || !isCurrent()) return false;
    if (outcome.status === 'installed') return true;
    const presentation = describeBrowserSandboxAllowance(outcome);
    if (outcome.actionFailure) {
        alertActionExecutionFailure(outcome.actionFailure, { fallbackMessage: presentation.reason, closedCodesOnly: true });
    } else {
        alertActionFailure({ title: presentation.title, reason: presentation.reason, code: presentation.code });
    }
    return false;
}

/**
 * Pressing "Allow the browser sandbox": idle, then working, then settled with the typed outcome.
 * A declined approval leaves the control as it was. The Session Browser's prerequisite card and an
 * approval's sandbox row both use it, so one press means one thing wherever it is offered.
 */
export function useBrowserSandboxAllowance(
    onAllow: (() => Promise<BrowserSandboxInstallOutcome | null>) | undefined,
): Readonly<{ allowance: BrowserSandboxAllowance; allow: (() => Promise<void>) | undefined }> {
    const [allowance, setAllowance] = React.useState<BrowserSandboxAllowance>({ kind: 'idle' });
    const mountedRef = React.useRef(true);
    React.useEffect(() => {
        mountedRef.current = true;
        return () => { mountedRef.current = false; };
    }, []);
    const allow = React.useCallback(async () => {
        if (!onAllow) return;
        setAllowance({ kind: 'working' });
        const outcome = await resolveBrowserSandboxAllowance(onAllow);
        if (mountedRef.current) setAllowance(outcome ? { kind: 'settled', outcome } : { kind: 'idle' });
    }, [onAllow]);
    return { allowance, allow: onAllow ? allow : undefined };
}

/** What a settled allowance says, in the words both surfaces share. `agentName` adds who the browser is for. */
export function describeBrowserSandboxAllowance(
    outcome: BrowserSandboxInstallOutcome,
    agentName?: string,
): Readonly<{ kind: 'success' | 'warning' | 'error'; title: string; reason: string; code: string; technicalDetails?: readonly TechnicalDetailsLine[] }> {
    if (outcome.status === 'installed') {
        return { kind: 'success', title: t('browserPresence.stream.sandboxAllowedTitle'),
            reason: agentName ? t('browserPresence.stream.sandboxAllowedBody', { agent: agentName }) : '', code: '' };
    }
    const needsPermission = outcome.code === 'os_authorization_required';
    const copy = needsPermission
        ? { kind: 'warning' as const, title: t('browserPresence.stream.sandboxPermissionTitle'),
            reason: t('browserPresence.stream.sandboxPermissionBody'), code: outcome.code }
        : { kind: 'error' as const, title: t('browserPresence.stream.installFailedTitle'),
            reason: t('browserPresence.stream.sandboxFailedBody'), code: outcome.code };
    if (!outcome.actionFailure) return copy;
    const presentation = presentActionExecutionFailure(outcome.actionFailure, copy.reason, { closedCodesOnly: true });
    return { ...copy, reason: presentation.reason, technicalDetails: presentation.technicalDetails };
}
