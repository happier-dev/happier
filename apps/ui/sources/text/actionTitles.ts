import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readDeploymentDomainAddReviewV1 } from '@happier-dev/protocol/deployments/deploymentDomainAddReviewV1';
import { PluginUninstallActionInputSchema } from '@happier-dev/protocol/actions/specs/pluginDevelopment';
import { getPreferredLanguage, getTranslationValue, t, type TranslationKeyNoParams } from '@/text';
import { fillApprovalPhrase, type ApprovalPhraseValues } from '@happier-dev/protocol/actions/specs/approvalPhrase';
import { resolveActionTitleKey } from './translations/actionTitleKeys';
import type { ApprovalSummaryTranslation } from './translations/actionPresentationTranslations';

const ACTION_SUMMARY_KEYS = {
    'session.access.context.set': 'session.access.contextChangeSummary',
    'workflow.trigger.remove': 'workflows.page.deleteBody',
    'workflow.definition.delete': 'workflows.page.deleteBody',
    'prompts.invocation.delete': 'promptLibrary.deleteTemplateConfirm',
    'workspace.sync.relationship.terminate': 'workspaceSync.terminate.body',
    'ui.pet.choose': 'commandPalette.pets.chooseSubtitle',
    'account.public_profile.unpublish': 'publicIdentity.profile.unpublishConfirm',
    'account.public_profile.resume': 'publicIdentity.profile.resumeConfirm',
    'projects.deploymentDefaults.set': 'approvals.deploymentDefaults.summary',
} as const satisfies Partial<Record<ActionId, TranslationKeyNoParams>>;

/** Reuse consequence copy only while it still matches the canonical English summary. */
export function resolveActionSummary(actionId: string, source: string, actionArgs?: unknown): string {
    if (actionId === 'plugins.uninstall') {
        const uninstall = PluginUninstallActionInputSchema.safeParse(actionArgs).data;
        if (!uninstall) return source;
        return t(uninstall.deleteData ? 'approvals.uninstallsPluginAndData' : 'approvals.uninstallsPlugin', { plugin: uninstall.pluginId });
    }
    if (actionId === 'deployments.domains.add') return describeAddressRequest(actionArgs);
    if (Object.hasOwn(ACTION_SUMMARY_KEYS, actionId)) {
        const mayStillStart = 'workflows.triggers.custody.turnOffPending.deleteBody';
        const key = (actionId === 'workflow.trigger.remove' || actionId === 'workflow.definition.delete') && source === getTranslationValue(mayStillStart, 'en') ? mayStillStart
            : ACTION_SUMMARY_KEYS[actionId as keyof typeof ACTION_SUMMARY_KEYS];
        if (source === getTranslationValue(key, 'en')) return t(key);
    }
    const translated = readApprovalSummaryTranslation(source);
    return typeof translated === 'string' ? translated : source;
}

function readApprovalSummaryTranslation(source: string): ApprovalSummaryTranslation | undefined {
    const summaries = getTranslationValue('actionPresentation.approvalSummaries') as Readonly<Record<string, ApprovalSummaryTranslation>>;
    return Object.hasOwn(summaries, source) ? summaries[source] : undefined;
}

export function resolveApprovalPhrase(source: string, values: ApprovalPhraseValues): string {
    if (source === 'Empty file') return t('files.emptyFile');
    if (source === 'Any site') return t('sessionBoard.item.network.open');
    const translated = readApprovalSummaryTranslation(source);
    if (typeof translated === 'string') return fillApprovalPhrase(translated, values);
    if (translated && typeof values.count === 'number') {
        const language = getPreferredLanguage();
        const form = language === 'pl' || language === 'ru'
            ? new Intl.PluralRules(language).select(values.count)
            : values.count === 1 ? 'one' : 'other';
        return fillApprovalPhrase(translated[form] ?? translated.other ?? source, values);
    }
    return fillApprovalPhrase(source, values);
}

/** Which address a request opens and who can reach it; the Action's own English sentence says the same. */
function describeAddressRequest(actionArgs: unknown): string {
    const review = readDeploymentDomainAddReviewV1(actionArgs);
    if (!review) return t('approvals.addressRequest.stored');
    if (review.reach === 'redirect') return t('approvals.addressRequest.redirect', { address: review.address, to: review.to });
    if (review.reach === 'tailnet' || review.reach === 'temporary') return t(`approvals.addressRequest.${review.reach}`, { service: review.service });
    const description = t(`approvals.addressRequest.${review.reach}`, { address: review.address, service: review.service ?? t('approvals.addressRequest.app') });
    return review.viaNamedTunnel ? `${description} · Cloudflare Tunnel` : description;
}

/** Lines the Workflow step catalog already names. */
const ACTION_DESCRIPTION_KEYS = {
    wait: 'workflows.actionTitles.waitForWorkDescription',
    'webhooks.call': 'workflows.actionTitles.callWebhookDescription',
    'machines.command.run': 'workflows.actionTitles.runCommandDescription',
} as const satisfies Partial<Record<ActionId, TranslationKeyNoParams>>;

/** The line a person reads under an Action's title. Null when none is written: the spec's text is for agents. */
export function resolveActionDescription(spec: Pick<ActionSpec, 'id'>): string | null {
    const key = Object.hasOwn(ACTION_DESCRIPTION_KEYS, spec.id) ? ACTION_DESCRIPTION_KEYS[spec.id as keyof typeof ACTION_DESCRIPTION_KEYS]
        : `actionPresentation.descriptions.${spec.id.replaceAll('.', '_')}`;
    const line = getTranslationValue(key);
    return typeof line === 'string' ? line : null;
}

/** Uses the existing host translation tree for a declared key, retaining authored literal copy. */
export function resolveActionConfirmVerb(value: ActionSpec['confirmVerb']): string {
    if (value === undefined) return t('approvals.approve');
    if (typeof value === 'string') return value;
    const translated = getTranslationValue(value.key);
    return typeof translated === 'string' ? translated : value.fallback;
}

/** Shared by the picker, block headings and reference labels. Plugin titles are already localized. */
/**
 * A New Session draft Action's title when its draft is a Bot draft ("Delete bot draft"). The draft's identity
 * (`getNewSessionDraftIdentity`) decides the kind; this only names it, so every draft Action follows one owner.
 */
const BOT_DRAFT_ACTION_TITLE_KEYS = {
    'session.draft.open': 'sessionDrafts.botActionTitles.open',
    'session.draft.delete': 'sessionDrafts.botActionTitles.delete',
    'session.draft.directory.set': 'sessionDrafts.botActionTitles.directorySet',
    'session.draft.model.set': 'sessionDrafts.botActionTitles.modelSet',
} as const satisfies Partial<Record<ActionId, TranslationKeyNoParams>>;

export function resolveBotDraftActionTitle(actionId: string): string | null {
    return Object.hasOwn(BOT_DRAFT_ACTION_TITLE_KEYS, actionId)
        ? t(BOT_DRAFT_ACTION_TITLE_KEYS[actionId as keyof typeof BOT_DRAFT_ACTION_TITLE_KEYS]) : null;
}

export function resolveActionTitle(actionId: string, spec: Pick<ActionSpec, 'title'> | null): string {
    const key = resolveActionTitleKey(actionId);
    if (key) return t(key);
    const title = spec?.title.trim();
    return title && title !== actionId && title !== actionId.split('.').join(' ')
        ? title
        : t('workflows.page.blocks.menuAction');
}
