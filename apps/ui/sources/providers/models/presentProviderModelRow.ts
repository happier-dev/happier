import type { ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import type {
    DaemonProviderModelProjectionGroupV1,
    DaemonProviderModelProjectionRowV1,
} from '@happier-dev/protocol/rpc';

import { t, type TranslationKeyNoParams } from '@/text';
import { presentProviderCompatibilityReasons } from '@/providers/connection/compatibilityReasonPresentation';
import { presentProviderError } from '@/providers/connection/errorPresentation';
import { endpointProtocolLabel } from '@/providers/connection/endpointProtocolLabel';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

export type ProviderModelRowPrimaryStatusKind =
    | 'authorization'
    | 'compatibility'
    | 'endpoint'
    | 'catalog'
    | 'load'
    | 'visibility';

export type ProviderModelRowVisibilityPresentation = DaemonProviderModelProjectionRowV1['visibility'];
export type ProviderModelSelectionPurpose = 'preference' | 'execution';

type ProviderModelProjectionAuthorization = DaemonProviderModelProjectionGroupV1['authorization'];
type ProviderModelProjectionCompatibility = DaemonProviderModelProjectionRowV1['compatibility'];
type ProviderModelProjectionEndpointHealth = DaemonProviderModelProjectionRowV1['endpointHealth'];
type ProviderModelProjectionConfidence = DaemonProviderModelProjectionRowV1['confidence'];
type ProviderModelProjectionLoadState = DaemonProviderModelProjectionRowV1['loadState'];

export type ProviderModelRowPresentation = Readonly<{
    label: string;
    description: string | undefined;
    primaryStatus: Readonly<{
        kind: ProviderModelRowPrimaryStatusKind;
        label: string;
        error: ProviderErrorV1 | null;
    }> | null;
    selectionDisabled: boolean;
    compatibilityDetail?: string;
}>;

function endpointStatusLabel(status: ProviderModelProjectionEndpointHealth | undefined): string | null {
    switch (status) {
        case undefined:
        case 'available':
            return null;
        case 'not_checked':
            return t('settingsProviders.status.notChecked');
        case 'unreachable':
            return t('settingsProviders.status.unreachable');
        case 'temporarily_unavailable':
        case 'rate_limited':
        case 'unauthorized':
        case 'invalid_response':
            return t('settingsProviders.status.needsAttention');
    }
}

function visibilityStatusLabel(
    visibility: ProviderModelRowVisibilityPresentation | undefined,
): string | null {
    switch (visibility) {
        case undefined:
        case 'visible':
            return null;
        case 'hidden_all_agents':
            return t('settingsProviders.models.hiddenForAllAgents');
        case 'hidden_agent':
        case 'hidden_current_selection':
            return t('settingsProviders.models.hidden');
    }
}

/**
 * Presents already-resolved Provider row facts. This is deliberately a view
 * decision only: authorization, compatibility, health, catalog, load, and
 * visibility remain owned by their daemon/protocol domains.
 */
export function presentProviderModelRow(input: Readonly<{
    /** Saving a preference does not authorize execution; omitted means execution. */
    purpose?: ProviderModelSelectionPurpose;
    modelId: string;
    name?: string;
    description?: string;
    /** The reasoning-effort tiers the model declares, already named ("Low, High"). */
    reasoningEffortLevels?: string;
    reportedMessagesUpdates?: NonNullable<DaemonProviderModelProjectionRowV1['descriptor']['apiCapabilities']>['anthropic'];
    reportedRequestProtocols?: DaemonProviderModelProjectionRowV1['descriptor']['requestProtocols'];
    reportedOutputTokens?: number;
    contextLabel?: string;
    authorization?: ProviderModelProjectionAuthorization;
    modelLoadAction?: DaemonProviderModelProjectionGroupV1['modelLoadAction'];
    compatibility?: ProviderModelProjectionCompatibility;
    endpointHealth?: ProviderModelProjectionEndpointHealth;
    stale?: boolean;
    loadState?: ProviderModelProjectionLoadState;
    modelLoadPreflightPolicy?: DaemonProviderModelProjectionGroupV1['modelLoadPreflightPolicy'];
    visibility?: ProviderModelRowVisibilityPresentation;
    confidence?: ProviderModelProjectionConfidence;
    /**
     * A one-line row: the description keeps only facts that need the user (authorization,
     * compatibility, health, staleness, load state). The id, catalog description and source
     * context are not repeated under a name the row already shows.
     */
    statusOnly?: boolean;
    /** Compact picker cards already index the exact id and show one status. */
    compactPicker?: boolean;
}>): ProviderModelRowPresentation {
    const label = input.name || input.modelId;
    const authorizationError = input.authorization?.authorized === false
        ? input.authorization.error
        : null;
    const needsComputer = isAccountOnlySource(input);
    // An Account view has no computer to confirm against, so its "experimental" and
    // "not checked" are facts about the whole source (see presentProviderSourceStatus), not each row.
    const accountView = needsComputer || input.confidence === 'account_unverified';
    const compatibility = accountView
        && input.compatibility?.result.status === 'experimental'
        ? undefined
        : input.compatibility;
    const compatibilityStatus = compatibility?.result.status;
    const compatibilityBlocksSelection = compatibilityStatus === 'incompatible';
    const endpointLabel = accountView && input.endpointHealth === 'not_checked'
        ? null
        : endpointStatusLabel(input.endpointHealth);
    const visibilityLabel = visibilityStatusLabel(input.visibility);

    // A preference needs no computer, so a source nobody asked yet has nothing to say in its rows.
    const primaryStatus: ProviderModelRowPresentation['primaryStatus'] = authorizationError && !(needsComputer && input.purpose === 'preference')
        ? {
            kind: 'authorization',
            label: needsComputer ? t('settingsAgents.detailPage.modelsNeedsComputer')
                : t(presentProviderError(authorizationError).titleKey),
            error: authorizationError,
        }
        : compatibilityBlocksSelection
            ? {
                kind: 'compatibility',
                label: t('settingsProviders.compatibility.incompatible'),
                error: null,
            }
            : endpointLabel
                ? { kind: 'endpoint', label: endpointLabel, error: null }
                : input.stale
                    ? { kind: 'catalog', label: t('settingsProviders.models.stale'), error: null }
                    : input.loadState === 'unloaded'
                        ? { kind: 'load', label: t('settingsProviders.models.notLoaded'), error: null }
                        : visibilityLabel
                            ? { kind: 'visibility', label: visibilityLabel, error: null }
                            : null;

    const details: string[] = [];
    const pushDetail = (value: string | null | undefined) => {
        const normalized = value?.trim();
        if (normalized && normalized !== label && !details.includes(normalized)) details.push(normalized);
    };
    if (input.statusOnly !== true) {
        pushDetail(input.contextLabel);
        if (!input.compactPicker && label !== input.modelId) pushDetail(input.modelId);
        pushDetail(input.description);
        if (input.reportedRequestProtocols?.length) {
            pushDetail(t('settingsProviders.models.reportedRequestFormats', {
                formats: input.reportedRequestProtocols.map(endpointProtocolLabel).join(', '),
            }));
        }
        if (input.reportedOutputTokens !== undefined) {
            pushDetail(t('settingsProviders.models.outputAllowanceReported', {
                tokens: formatWithCachedNumberFormatter(input.reportedOutputTokens),
            }));
        }
        if (input.reportedMessagesUpdates && 'systemPromptUpdate' in input.reportedMessagesUpdates) {
            pushDetail(t('settingsProviders.models.reportedMessagesUpdates', {
                protocol: endpointProtocolLabel('anthropic'),
                systemInHistory: input.reportedMessagesUpdates.systemPromptUpdate === 'in-history',
                toolAddition: input.reportedMessagesUpdates.toolUpdate === 'addition-only',
            }));
        }
        if (input.reasoningEffortLevels) {
            pushDetail(t('settingsProviders.models.reasoningEffortSummary', { levels: input.reasoningEffortLevels }));
        }
    }
    pushDetail(primaryStatus?.label);
    if (compatibilityStatus === 'experimental' && (!input.compactPicker || !primaryStatus)) {
        pushDetail(t('settingsProviders.models.experimental'));
    }
    // "May be unavailable" only repeats an endpoint status that already says the source cannot be reached.
    if (!input.compactPicker && input.stale && primaryStatus?.kind !== 'endpoint') pushDetail(t('settingsProviders.models.stale'));
    if (!input.compactPicker && input.loadState === 'unloaded') pushDetail(t('settingsProviders.models.notLoaded'));

    return {
        label,
        description: details.length > 0 ? details.join(' · ') : undefined,
        primaryStatus,
        ...(primaryStatus?.kind === 'compatibility' && compatibility?.result.status === 'incompatible'
            ? { compatibilityDetail: presentProviderCompatibilityReasons(compatibility.result.reasons)
                .map(({ descriptionKey }) => t(descriptionKey)).join(' · ') }
            : {}),
        selectionDisabled: (input.purpose !== 'preference' && (authorizationError !== null
            || (input.modelLoadPreflightPolicy === 'required' && input.loadState === 'unloaded')))
            || compatibilityBlocksSelection
            || input.visibility === 'hidden_current_selection',
    };
}

export type ProviderSourceStatusPresentation = Readonly<{
    /** Some model of the source is experimental for this Agent: said once, as a quiet pill. */
    experimental: boolean;
    /** The Account view cannot confirm this source: it needs a computer, stated once in the header. */
    needsComputer: boolean;
    /** A source that cannot be used says why, once in its header. */
    errorTitleKey: TranslationKeyNoParams | null;
}>;

/**
 * The Account's own view of a source: no computer was asked, so its "unavailable" says nothing about one.
 */
function isAccountOnlySource(group: Readonly<{
    authorization?: DaemonProviderModelProjectionGroupV1['authorization'];
    modelLoadAction?: DaemonProviderModelProjectionGroupV1['modelLoadAction'];
}>): boolean {
    return group.authorization?.authorized === false && group.authorization.error.code === 'provider_machine_unavailable'
        && group.modelLoadAction === 'machine_required';
}

/**
 * Presents the facts that hold for a whole source rather than one of its rows. An Account
 * projection marks every source unavailable and every row unconfirmed because it has no
 * computer to ask; that is "needs a computer", not a broken machine.
 */
export function presentProviderSourceStatus(group: Readonly<{
    authorization?: DaemonProviderModelProjectionGroupV1['authorization'];
    modelLoadAction: DaemonProviderModelProjectionGroupV1['modelLoadAction'];
    rows: readonly Readonly<{ compatibility?: ProviderModelProjectionCompatibility }>[];
}>): ProviderSourceStatusPresentation {
    const error = group.authorization?.authorized === false ? group.authorization.error : null;
    const needsComputer = isAccountOnlySource(group);
    return {
        experimental: group.rows.some(row => row.compatibility?.result.status === 'experimental'),
        needsComputer,
        errorTitleKey: error && !needsComputer ? presentProviderError(error).titleKey : null,
    };
}
