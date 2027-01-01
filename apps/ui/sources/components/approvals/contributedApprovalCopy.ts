import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ActionInvokeInputSchema } from '@happier-dev/protocol/actions/actionInvokeInput';
import { readContributedActionReviewV1 } from '@happier-dev/protocol/actions/contributedActionReviewV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { resolvePluginLocalizedStringV2Text, type PluginLocalizedStringV2 } from '@happier-dev/protocol/plugins/contributions/public-types';

import { readCurrentAppShellPluginUiProjection, readCurrentAppShellPluginUiTranslationRuntime } from '@/components/appShell/plugins/committedPluginUiProjection';
import { createPluginLocalizedTextResolver } from '@/sync/domains/plugins/ui/i18n';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

type ApprovalCopySource = Readonly<{
    actionId?: string | null;
    actionArgs?: unknown;
    preview?: unknown;
    serverId?: string | null;
    executionOriginV1?: Readonly<{ serverId?: string | null }>;
}>;

const APPROVAL_TEXT_PLACEHOLDER = /\{([^{}]+)\}/gu;

function readApprovalTextPlaceholderNames(text: string): Set<string> {
    return new Set(Array.from(text.matchAll(APPROVAL_TEXT_PLACEHOLDER), match => match[1]!));
}

/** Approval questions must use the author's placeholders so a stored number cannot change the question. */
export function resolveApprovalLocalizedText(
    value: PluginLocalizedStringV2,
    translate?: (value: PluginLocalizedStringV2) => string,
): string {
    if (typeof value === 'string') return value;
    const fallback = resolvePluginLocalizedStringV2Text(value);
    if (!translate || typeof value.fallback !== 'string') return fallback;
    const translated = translate({ ...value, params: undefined });
    const authored = readApprovalTextPlaceholderNames(value.fallback);
    const localized = readApprovalTextPlaceholderNames(translated);
    if (authored.size !== localized.size || [...authored].some(name => !localized.has(name))) return fallback;
    return resolvePluginLocalizedStringV2Text(value, translated);
}

export function readContributedApprovalReview(request: ApprovalCopySource) {
    return request.actionId === ACTION_INVOKE_ACTION_ID_V1 ? readContributedActionReviewV1(request.preview) : null;
}

/** The display copy used by all readers of an Action invocation. Keep the saved preview for the decision itself. */
export function localizeContributedApproval<T extends ApprovalCopySource>(request: T, scope?: ServerAccountScope): T {
    const review = readContributedApprovalReview(request);
    if (!review) return request;
    const { localizedTitle, localizedDescription, confirmation, confirmVerb, localizedConfirmVerb, fields } = review;
    if (!localizedTitle && !localizedDescription && !confirmation?.localizedTitle && !confirmation?.localizedBody
        && !localizedConfirmVerb && !fields.some(field => field.localizedTitle || field.localizedValueLabels)) return request;
    const pluginId = ActionInvokeInputSchema.safeParse(request.actionArgs).data?.action.pluginId;
    const serverId = request.serverId ?? request.executionOriginV1?.serverId;
    const currentScope = scope ?? (serverId ? readCurrentServerCredentialAccountScopeLifetime(serverId)?.scope : undefined);
    const binding = currentScope ? { scope: currentScope, declarationsOnly: true as const } : undefined;
    const projection = binding || !serverId ? readCurrentAppShellPluginUiProjection(binding) : null;
    const localize = createPluginLocalizedTextResolver({ projection, runtime: readCurrentAppShellPluginUiTranslationRuntime(projection, binding) });
    const text = (value: PluginLocalizedStringV2 | undefined, plain?: string) => {
        if (value === undefined) return plain;
        const fallback = resolvePluginLocalizedStringV2Text(value);
        const translated = pluginId ? resolveApprovalLocalizedText(value, candidate => localize(pluginId, candidate)) : fallback;
        return translated && translated !== fallback ? translated : plain ?? fallback;
    };
    return {
        ...request,
        preview: { ...readRecord(request.preview), contributedAction: {
            title: text(localizedTitle, review.title),
            description: text(localizedDescription, review.description),
            confirmVerb: text(localizedConfirmVerb, text(confirmVerb)),
            destructive: review.destructive,
            confirmation: confirmation && {
                title: text(confirmation.localizedTitle, confirmation.title),
                body: text(confirmation.localizedBody, confirmation.body),
            },
            fields: fields.map(field => ({
                path: field.path,
                title: text(field.localizedTitle, field.title),
                ...(field.valueLabels ? { valueLabels: Object.fromEntries(Object.entries(field.valueLabels)
                    .map(([value, label]) => [value, text(field.localizedValueLabels?.[value], resolvePluginLocalizedStringV2Text(label))])) } : {}),
            })),
        } },
    };
}
