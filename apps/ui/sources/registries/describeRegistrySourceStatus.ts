import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { RegistrySourceStatusV1Schema, type RegistrySourceStatusV1 } from '@happier-dev/protocol/registries';
import { t } from '@/text';
import { describeRequesterAccountMaterialUnavailable } from '@/sync/ops/actions/describeRequesterAccountMaterialUnavailable';

/** URL refusals and detected source failures retain the Action owner's typed reason. */
export function describeRegistrySourceInputFailure(error: unknown): string {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    switch (code) {
        case 'registry_url_web_required': return t('capabilities.registries.add.webLinkRequired');
        case 'registry_url_credentials_forbidden': return t('capabilities.registries.add.credentialsInLink');
    }
    const { status } = readRegistrySourceActionFailure(error);
    return status ? describeRegistrySourceStatus(status) : t('capabilities.registries.add.unreachable');
}

export async function describeRegistrySourceSubmitFailure(error: unknown): Promise<string> {
    const { result, status } = readRegistrySourceActionFailure(error);
    if (status?.state === 'auth_failed') return t('capabilities.registries.add.tokenRejected');
    if (status) return describeRegistrySourceStatus(status);
    const { resolveActionExecutionErrorMessage } = await import('@/sync/ops/actions/resolveActionExecutionFailureMessage');
    return resolveActionExecutionErrorMessage(result ?? error, t('capabilities.registries.add.failed'), { closedCodesOnly: true });
}

function readRegistrySourceActionFailure(error: unknown) {
    const result = error && typeof error === 'object' && 'result' in error ? error.result : null;
    if (!result || typeof result !== 'object') return { result: null, status: null };
    const status = readRegistryFailureStatus('details' in result ? result.details : null,
        'errorCode' in result && typeof result.errorCode === 'string' ? result.errorCode : undefined);
    return { result, status };
}

/** One status line shared by registry consumers and the Add-modal source failures. */
export function describeRegistrySourceStatus(status: RegistrySourceStatusV1): string {
    switch (status.state) {
        case 'ok': return '';
        case 'rate_limited': return t('promptLibrary.registriesStatus.limited', {
            time: status.retryAt === undefined ? undefined
                : formatWithCachedDateTimeFormatter(status.retryAt, undefined, { hour: 'numeric', minute: '2-digit' }),
        });
        case 'unreachable': return t('promptLibrary.registriesStatus.unreachable');
        case 'github_account_required': return t('settings.connectGithubAccount');
        case 'auth_failed': return t('promptLibrary.registriesStatus.authFailed');
        case 'restricted': return status.reason;
        case 'needs_machine': return t('promptLibrary.registriesStatus.needsMachine');
        case 'machine_update_required': return t('session.staleRunner.banner.updateDaemonBody');
        case 'newer_format': return t('promptLibrary.registriesStatus.newerFormat');
        // Nothing answers as a registry at this address.
        case 'not_found':
        case 'invalid_source': return t('promptLibrary.registriesStatus.invalidSource');
    }
}

export type RegistryFailureStatus = Exclude<RegistrySourceStatusV1, { state: 'ok' }>;

/**
 * Who clears a source failure, for every Add-by-link input: the person's address (`field`), time or a Machine
 * (`waits`, so trying the same input again can succeed), or nothing this input can change (`failed`).
 * `null` when the code is not a registry source state.
 */
export function registrySourceFailureRecovery(state: string): 'field' | 'waits' | 'failed' | null {
    switch (state) {
        case 'invalid_source': return 'field';
        case 'rate_limited':
        case 'needs_machine': return 'waits';
        case 'not_found':
        case 'unreachable':
        case 'auth_failed':
        case 'github_account_required':
        case 'restricted':
        case 'machine_update_required':
        case 'newer_format': return 'failed';
        default: return null;
    }
}

/** Human-facing source identity and typed reason; transport exception text is never presentation input. */
export function describeRegistrySourceFailure(status: RegistryFailureStatus | null, sourceTitle?: string | null): string {
    // A read that failed without a typed status still says what happened, never a bare "Unavailable".
    // A known catalog whose answer can't be read is out of reach too; the typed code stays behind Details.
    if (sourceTitle && (!status || status.state === 'unreachable' || status.state === 'invalid_source' || status.state === 'not_found')) return t('promptLibrary.registriesStatus.unreachableSource', { source: sourceTitle });
    const reason = status ? describeRegistrySourceStatus(status) : t('promptLibrary.registriesStatus.unreachable');
    return sourceTitle ? `${sourceTitle} · ${reason}` : reason;
}

/**
 * One outage line's words for every Store and Plugins surface: "Couldn't reach {source}" (or the catalogs, when no
 * one source is known) as the line, and what the producer said plus the typed code behind Details.
 */
export function registrySourceFailureLine(
    failure: Readonly<{ status?: RegistryFailureStatus | null; message?: string }>,
    sourceTitle: string | null,
): Readonly<{ message: string; details: readonly string[] }> {
    const status = failure.status ?? null;
    const message = sourceTitle ? describeRegistrySourceFailure(status, sourceTitle)
        : status && status.state !== 'unreachable' ? describeRegistrySourceStatus(status)
            : t('promptLibrary.registriesStatus.unreachableAll');
    // The producer's sentence only when it adds something ("Updated earlier · …"), never the bare status again.
    const said = failure.message && failure.message !== message
        && failure.message !== (status ? describeRegistrySourceStatus(status) : t('promptLibrary.registriesStatus.unreachable')) ? [failure.message] : [];
    return { message, details: [...said, t('settingsPlugins.diagnosticsTechnicalCode', { code: status?.state === 'machine_update_required' ? status.rpcCode : status?.state ?? 'unreachable' })] };
}
/** The registry owner's typed failure (rate limited, token rejected, …) as it crosses an Action failure's details. */
export function readRegistryFailureStatus(details: unknown, errorCode?: string): RegistryFailureStatus | null {
    const status = details && typeof details === 'object'
        ? RegistrySourceStatusV1Schema.safeParse((details as { registryStatus?: unknown }).registryStatus) : null;
    if (status?.success && status.data.state !== 'ok') return status.data;
    if (errorCode === 'github_account_required') return { state: errorCode };
    // Another person's computer doesn't get an encrypted Account's settings, so it can't open a source that needs its token.
    if (errorCode === 'requester_account_material_unavailable') return { state: 'restricted', reason: describeRequesterAccountMaterialUnavailable() };
    return null;
}
