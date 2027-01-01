import type { AccountDisplayProfileV1 } from '@happier-dev/protocol/account/accountDisplayProfileV1';
import {
    HomeAuthenticationPolicyV1Schema,
    isHomeBillingAuditEventV1,
    type HomeBillingHistoryEntryV1,
    TeamCreationPolicyV1Schema,
    type HomeAdministrationEventV1,
    type HomeAuthenticationPolicyV1,
    type HomeGovernancePolicyFieldV1,
} from '@happier-dev/protocol/home/governance';
import { SERVER_CONFIG } from '@happier-dev/protocol/serverConfig/registry';

import type { HomePlans } from '@/sync/api/home/apiHomePlans';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { resolveHomeAccountStatusPresentation } from '@/sync/domains/home/governance/homeAccountAdministration';
import type { IconName } from '@/components/ui/icons/Icon';
import { t } from '@/text';
import { formatMinorAmount } from '@/components/plans/planSurfaceCopy';

import { HOME_EMAIL_SETTING_KEYS, homeEmailFieldForKey, type HomeEmailField } from './homeEmailSettingsForm';
import {
    homeAccountModeLabel,
    homeAccountStatusLabel,
    homeAdmissionModeLabel,
    homeGovernancePolicyFieldLabel,
    homeRoleLabel,
    homeStoragePolicyLabel,
    teamCreationPolicyLabel,
} from './homeGovernanceLabels';
import { homeServerSettingTitle } from './homeServerSettingLabels';
import {
    formatHomeBillingDay,
    homeBillingPlanName,
} from '../billing/homeBillingPresentation';
import {
    formatHomeBillingCreditChange,
    formatHomeBillingResetAmount,
    homeBillingMeterLabel,
    isPrepaidCreditMeter,
} from './billing/homeBillingPresentation';

/** The part of Happier a Home worker used a saved secret for; a purpose this App doesn't know yet names none. */
function hostedSecretArea(purpose: string): string {
    if (purpose.startsWith('growth_')) return t('homeGovernance.economics.costGrowth');
    switch (purpose) {
        case 'voice_mint': return t('homeFeatures.voice.title');
        case 'webhook_ingress': return t('homeFeatures.plugins.webhooks.title');
        case 'channel_status_notice': return t('homeFeatures.bots.title');
        case 'telegram_automation_result': return t('homeFeatures.workflows.title');
        case 'cloud_machine_wake': return t('homeFeatures.machines.title');
        case 'cloud_session': return t('homeFeatures.sessions.title');
        case 'api_deploy': return t('homeFeatures.deployments.title');
        case 'hosted_home_provision': return t('settings.servers');
        default: return '';
    }
}

/**
 * How one administration event reads on the Activity page (lab `hcActivity-A`): "**Actor** did
 * what", the area it touched, and the strict `{field, from, to}` lines its summary carries. A secret
 * reads only `not set → set`; the summary never holds its value, so this never could show one.
 *
 * Each fact is said once: a sentence that already names the area carries no area line, and a change
 * line whose setting the sentence names carries no label.
 */
export type HomeAuditChangeLine = Readonly<{ label: string | null; from: string; to: string }>;

export type HomeAuditEventPresentation = Readonly<{
    actor: string;
    /** The Account behind the actor, for its avatar; `null` for a deployment actor. */
    actorAccount: Readonly<{ id: string; avatarUrl: string | null }> | null;
    verb: string;
    area: string | null;
    subject?: string;
    changes: readonly HomeAuditChangeLine[];
}>;

const EMAIL_KEY_PREFIX = 'HAPPIER_AUTH_EMAIL_';

function genericValue(value: unknown): string {
    if (value === null || value === undefined || value === '') return t('homeGovernance.activity.valueEmpty');
    if (typeof value === 'boolean') return value ? t('homeGovernance.activity.valueOn') : t('homeGovernance.activity.valueOff');
    if (typeof value === 'string' || typeof value === 'number') return String(value);
    return t('homeGovernance.activity.valueChanged');
}

const EMAIL_FIELD_LABEL: Readonly<Record<HomeEmailField, () => string>> = {
    host: () => t('homeGovernance.email.server'),
    port: () => t('homeGovernance.email.port'),
    secure: () => t('homeGovernance.email.security'),
    username: () => t('homeGovernance.email.username'),
    password: () => t('homeGovernance.email.password'),
    fromAddress: () => t('homeGovernance.email.fromAddress'),
    fromName: () => t('homeGovernance.email.fromName'),
};

/** The Home's compute settings, by their names on the Cloud computers page. */
const COMPUTE_SETTING_LABEL: Readonly<Record<string, () => string>> = {
    [SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDERS.key]: () => t('homeGovernance.compute.providers'),
    [SERVER_CONFIG.HAPPIER_COMPUTE_PROVIDER_KEYS.key]: () => t('homeGovernance.compute.key'),
    [SERVER_CONFIG.HAPPIER_COMPUTE_ACCESS.key]: () => t('homeGovernance.compute.access'),
    [SERVER_CONFIG.HAPPIER_COMPUTE_DAILY_SPEND_USD.key]: () => t('homeGovernance.compute.dailySpendLimit'),
    [SERVER_CONFIG.HAPPIER_COMPUTE_MONTHLY_SPEND_USD.key]: () => t('homeGovernance.compute.monthlySpendLimit'),
};

function settingLabel(key: string): string {
    const compute = COMPUTE_SETTING_LABEL[key];
    if (compute) return compute();

    const field = homeEmailFieldForKey(key);
    return field ? EMAIL_FIELD_LABEL[field]() : homeServerSettingTitle(key);
}

function settingValue(key: string, value: unknown): string {
    if (key === HOME_EMAIL_SETTING_KEYS.secure && typeof value === 'boolean') {
        return value ? t('homeGovernance.email.tls') : t('homeGovernance.email.starttls');
    }
    return genericValue(value);
}

function policyValue(field: HomeGovernancePolicyFieldV1, value: unknown): string {
    const teamCreation = field === 'teamCreationPolicy' ? TeamCreationPolicyV1Schema.safeParse(value) : null;
    if (teamCreation?.success) return teamCreationPolicyLabel(teamCreation.data);
    return genericValue(value);
}

/**
 * The stored sign-in document as the audit row carries it: `null` leaves every field to the
 * deployment; `undefined` means the row holds something this client cannot read.
 */
function readAuthenticationDocument(value: unknown): HomeAuthenticationPolicyV1 | null | undefined {
    if (value === null || value === undefined) return null;
    const parsed = HomeAuthenticationPolicyV1Schema.safeParse(value);
    return parsed.success ? parsed.data : undefined;
}

/**
 * A sign-in document change as the fields it changed (plan §3.4 "every save audited"), each read
 * the way the Policies page names it. A field the document leaves to the deployment reads
 * "Server default", the page's own word for it.
 */
function authenticationPolicyLines(
    fromValue: unknown,
    toValue: unknown,
    methodName: (id: string) => string,
): HomeAuditChangeLine[] {
    const before = readAuthenticationDocument(fromValue);
    const after = readAuthenticationDocument(toValue);
    if (before === undefined || after === undefined) {
        return [{ label: t('homeGovernance.signInTitle'), from: genericValue(fromValue), to: genericValue(toValue) }];
    }
    const inherited = t('homeGovernance.signInPolicy.recommendedInherited');
    const read = <V>(value: V | undefined, words: (value: V) => string) => (value === undefined ? inherited : words(value));
    const list = <V>(values: readonly V[], words: (value: V) => string) => values.map(words).join(', ');
    const onOff = (on: boolean) => (on ? t('homeGovernance.activity.valueOn') : t('homeGovernance.activity.valueOff'));
    const fields: ReadonlyArray<readonly [label: string, from: string, to: string]> = [
        [t('homeGovernance.signInMethods'),
            read(before?.enabledMethodIds, (ids) => list(ids, methodName)),
            read(after?.enabledMethodIds, (ids) => list(ids, methodName))],
        [t('homeGovernance.signInPolicy.newAccounts'),
            read(before?.admission, homeAdmissionModeLabel),
            read(after?.admission, homeAdmissionModeLabel)],
        [t('homeGovernance.signInPolicy.anonymousSignup'), read(before?.anonymousSignup, onOff), read(after?.anonymousSignup, onOff)],
        [t('homeGovernance.signInPolicy.storagePolicy'),
            read(before?.storagePolicy, homeStoragePolicyLabel),
            read(after?.storagePolicy, homeStoragePolicyLabel)],
        [t('homeGovernance.accountModes'),
            read(before?.permittedAccountModes, (modes) => list(modes, homeAccountModeLabel)),
            read(after?.permittedAccountModes, (modes) => list(modes, homeAccountModeLabel))],
        [t('homeGovernance.recommendedMode'),
            read(before?.recommendedProvisioningMode, homeAccountModeLabel),
            read(after?.recommendedProvisioningMode, homeAccountModeLabel)],
        [t('homeGovernance.signInPolicy.signInService'),
            onOff(before?.signInService?.mode !== 'disabled'),
            onOff(after?.signInService?.mode !== 'disabled')],
    ];
    return fields.filter(([, from, to]) => from !== to).map(([label, from, to]) => ({ label, from, to }));
}

/** An existing Account named in a sentence; an unnamed one carries its hint so two stay distinct. */
function accountInSentence(profile: AccountDisplayProfileV1, accountId: string, viewerAccountId: string | null): string {
    const person = resolveAccountDisplayName({ profile, accountId, viewerAccountId });
    return person.hint ? `${person.name} (${person.hint})` : person.name;
}

function targetName(event: HomeAdministrationEventV1, viewer: string | null): string {
    const target = event.target;
    return target?.profile ? accountInSentence(target.profile, target.id, viewer) : t('homeGovernance.activity.removedAccount');
}

function actorName(event: HomeAdministrationEventV1, viewer: string | null): string {
    switch (event.actor.kind) {
        case 'deployment_command':
            return t('homeGovernance.activity.deploymentCommand');
        case 'personal_home_bootstrap':
            return t('homeGovernance.activity.personalHomeSetup');
        case 'managed_controller':
            return t('homeGovernance.activity.machineController');
        case 'account':
            return event.actor.profile && event.actor.accountId
                ? accountInSentence(event.actor.profile, event.actor.accountId, viewer)
                : t('homeGovernance.activity.someone');
    }
}

type Described = Omit<HomeAuditEventPresentation, 'actor' | 'actorAccount'>;

/** Names available from the viewer's existing projections. */
export type HomeAuditNames = Readonly<{
    methodName: (id: string) => string;
    machineName?: (id: string) => string | undefined;
    secretName?: (id: string) => string | undefined;
}>;

const ID_NAMES: HomeAuditNames = { methodName: (id) => id };

function auditSubject(id: string, name: string | undefined): string {
    return name && name !== id ? `${name} (${id})` : id;
}

function describe(event: HomeAdministrationEventV1, viewer: string | null, names: HomeAuditNames): Described {
    switch (event.action) {
        case 'home.owner.claim': {
            const area = t('homeGovernance.activity.areaOwnership');
            const selfClaim = event.actor.kind === 'account'
                && (event.target === null || event.target.id === event.actor.accountId);
            if (selfClaim) return { verb: t('homeGovernance.activity.claimed'), area, changes: [] };
            return event.target
                ? { verb: t('homeGovernance.activity.madeOwner', { target: targetName(event, viewer) }), area, changes: [] }
                : { verb: t('homeGovernance.activity.assignedOwner'), area, changes: [] };
        }
        case 'home.policy.set':
            return {
                // "changed policies" names the area; the lines name each field.
                verb: t('homeGovernance.activity.changedPolicies'),
                area: null,
                changes: event.summary.changes.flatMap((change) => (change.field === 'authenticationPolicy'
                    ? authenticationPolicyLines(change.from, change.to, names.methodName)
                    : [{
                        label: homeGovernancePolicyFieldLabel(change.field),
                        from: policyValue(change.field, change.from),
                        to: policyValue(change.field, change.to),
                    }])),
            };
        case 'home.settings.set':
        case 'home.settings.discard': {
            // One setting per event: the sentence names it, the line under it says where it lives.
            const summary = event.summary;
            const email = summary.key.startsWith(EMAIL_KEY_PREFIX);
            const compute = Object.hasOwn(COMPUTE_SETTING_LABEL, summary.key);
            const setting = settingLabel(summary.key);
            const change: HomeAuditChangeLine = summary.secret
                ? {
                    label: null,
                    from: summary.from === 'set' ? t('homeGovernance.activity.secretSet') : t('homeGovernance.activity.secretUnset'),
                    to: summary.to === 'set' ? t('homeGovernance.activity.secretSet') : t('homeGovernance.activity.secretUnset'),
                }
                : {
                    label: null,
                    from: settingValue(summary.key, summary.from),
                    to: settingValue(summary.key, summary.to),
                };
            return {
                verb: event.action === 'home.settings.discard'
                    ? t('homeGovernance.activity.discardedSetting', { setting })
                    : t('homeGovernance.activity.changedSetting', { setting }),
                area: email
                    ? t('homeGovernance.activity.areaEmail')
                    : compute ? t('homeGovernance.compute.title')
                    // The Home's name is edited on Overview; every other setting lives on Server settings.
                    : summary.key === SERVER_CONFIG.HAPPIER_HOME_DISPLAY_NAME.key
                        ? t('homeGovernance.overview')
                        : t('homeGovernance.activity.areaServerSettings'),
                // A list of providers has no one-line reading; the page it names shows it.
                changes: compute && !summary.secret ? [] : [change],
            };
        }
        case 'hosted_worker.secret_used':
            return {
                verb: t('homeGovernance.activity.hostedSecretUsed', { area: hostedSecretArea(event.summary.purpose) }),
                area: t('homeGovernance.activity.areaSecrets'),
                subject: auditSubject(event.summary.resourceId, names.secretName?.(event.summary.resourceId)),
                changes: [],
            };
        case 'machine.infrastructure_action': {
            const id = event.target?.kind === 'machine' ? event.target.id : undefined;
            return {
                verb: t('homeGovernance.activity.infrastructureAction', { operation: event.summary.operation }),
                area: t('homeGovernance.person.machines'),
                ...(id ? { subject: auditSubject(id, names.machineName?.(id)) } : {}),
                changes: [],
            };
        }
        case 'account.role.set':
            return {
                verb: t('homeGovernance.activity.changedRole', { target: targetName(event, viewer) }),
                area: t('homeGovernance.activity.areaPeople'),
                changes: [{
                    label: t('homeGovernance.activity.fieldRole'),
                    from: homeRoleLabel(event.summary.from),
                    to: homeRoleLabel(event.summary.to),
                }],
            };
        case 'account.status.set': {
            const target = targetName(event, viewer);
            const from = resolveHomeAccountStatusPresentation(event.summary.from).label;
            const to = resolveHomeAccountStatusPresentation(event.summary.to).label;
            const area = t('homeGovernance.activity.areaPeople');
            if (from === 'active' && to === 'disabled') {
                return { verb: t('homeGovernance.activity.disabled', { target }), area, changes: [] };
            }
            if (from === 'disabled' && to === 'active') {
                return { verb: t('homeGovernance.activity.reenabled', { target }), area, changes: [] };
            }
            return {
                verb: t('homeGovernance.activity.changedStatus', { target }),
                area,
                changes: [{
                    label: t('homeGovernance.activity.fieldStatus'),
                    from: homeAccountStatusLabel(event.summary.from),
                    to: homeAccountStatusLabel(event.summary.to),
                }],
            };
        }
        case 'public_profile.restricted':
        case 'public_profile.restored':
            return {
                verb: event.action === 'public_profile.restricted'
                    ? t('homeGovernance.activity.profileRestricted', { target: targetName(event, viewer) })
                    : t('homeGovernance.activity.profileRestored', { target: targetName(event, viewer) }),
                area: t('homeGovernance.activity.areaPublicProfiles'),
                changes: [{ label: t('homeGovernance.activity.fieldReason'),
                    from: genericValue(null), to: event.summary.reason }],
            };
        case 'public_profile.handle_reclaimed':
            return {
                verb: t('homeGovernance.activity.handleReclaimed', { target: targetName(event, viewer) }),
                area: t('homeGovernance.activity.areaPublicProfiles'),
                changes: [
                    { label: t('homeGovernance.activity.fieldUsername'), from: event.summary.username, to: genericValue(null) },
                    { label: t('homeGovernance.activity.fieldReason'), from: genericValue(null), to: event.summary.reason },
                    { label: t('homeGovernance.activity.fieldNotice'), from: genericValue(null), to: event.summary.notice },
                ],
            };
        case 'community_index.listing.purged':
            return {
                verb: t('homeGovernance.activity.communityListingPurged', { slug: event.summary.slug }),
                area: t('homeGovernance.activity.areaCommunityIndex'),
                changes: [{ label: t('homeGovernance.activity.fieldReason'), from: genericValue(null),
                    to: `${event.summary.reason}${event.summary.version ? ` (${event.summary.version})` : ''}` }],
            };
        case 'community_index.listing.restricted':
        case 'community_index.listing.restored':
        case 'community_index.listing.verification.granted':
        case 'community_index.listing.verification.revoked':
        case 'community_index.report.dismissed':
            return {
                verb: event.action === 'community_index.listing.restricted'
                    ? t('homeGovernance.activity.communityListingRestricted', { slug: event.summary.slug })
                    : event.action === 'community_index.listing.restored'
                        ? t('homeGovernance.activity.communityListingRestored', { slug: event.summary.slug })
                        : event.action === 'community_index.listing.verification.granted'
                        ? t('homeGovernance.activity.communityListingVerified', { slug: event.summary.slug })
                        : event.action === 'community_index.listing.verification.revoked'
                        ? t('homeGovernance.activity.communityListingVerificationRevoked', { slug: event.summary.slug })
                        : t('homeGovernance.activity.communityReportDismissed', { slug: event.summary.slug }),
                area: t('homeGovernance.activity.areaCommunityIndex'),
                changes: [{ label: t('homeGovernance.activity.fieldReason'),
                    from: genericValue(null), to: event.summary.reason }],
            };
        case 'account.sign_out_everywhere':
            return {
                verb: t('homeGovernance.activity.signedOutEverywhere', { target: targetName(event, viewer) }),
                area: t('homeGovernance.activity.areaPeople'),
                changes: [],
            };
        case 'account.delete':
            return {
                verb: event.summary.outcome === 'deleted'
                    ? t('homeGovernance.activity.deleted', { target: targetName(event, viewer) })
                    : t('homeGovernance.activity.deletionStarted', { target: targetName(event, viewer) }),
                area: t('homeGovernance.activity.areaPeople'),
                changes: [],
            };
        case 'economics.rates.apply':
            return {
                verb: t('homeGovernance.economics.costRatesChanged', { version: event.summary.version }),
                area: t('homeGovernance.economics.title'),
                changes: [],
            };
        case 'economics.fixedCosts.apply':
            return {
                verb: event.summary.operation === 'remove'
                    ? t('homeGovernance.economics.fixedCostRemoved')
                    : t('homeGovernance.economics.fixedCostSaved'),
                area: t('homeGovernance.economics.title'),
                changes: [],
            };
        case 'billing.plan.set':
        case 'billing.plan.cancel':
        case 'billing.credits.adjust':
        case 'billing.resync':
        case 'billing.reset.grant':
        case 'billing.reset.token.issue':
        case 'billing.bulk.apply':
            return describeBilling(event, targetName(event, viewer));
        case 'teams.members.remove':
            return {
                verb: event.actor.kind === 'account' && event.actor.accountId === event.target?.id
                    ? t('teams.leave.auditLeft', { team: event.summary.teamName })
                    : t('teams.leave.auditRemoved', { team: event.summary.teamName, target: targetName(event, viewer) }),
                area: t('teams.title'),
                changes: [],
            };
        case 'identity_provider.create':
        case 'identity_provider.update':
        case 'identity_provider.secret.replace':
        case 'identity_provider.enable':
        case 'identity_provider.disable':
        case 'identity_provider.remove':
            return {
                verb: identityProviderVerb(event.action, event.summary.displayName),
                area: t('homeGovernance.signInProviders.title'),
                changes: [],
            };
        case 'github_app.create':
            return { verb: t('homeGovernance.signInProviders.activity.addedGitHubApp', { name: event.summary.name }), area: t('homeGovernance.signInProviders.title'), changes: [] };
        case 'github_app.update':
            return {
                verb: event.summary.secretsReplaced
                    ? t('homeGovernance.signInProviders.activity.replacedGitHubAppSecrets', { name: event.summary.name })
                    : t('homeGovernance.signInProviders.activity.changedGitHubApp', { name: event.summary.name }),
                area: t('homeGovernance.signInProviders.title'),
                changes: [],
            };
        case 'github_app.installation.verify':
            return {
                verb: t('homeGovernance.signInProviders.activity.verifiedGitHubApp', { name: event.summary.name, organization: event.summary.organization }),
                area: t('homeGovernance.signInProviders.title'),
                changes: [],
            };
        case 'github_app.installation.remove':
            return {
                verb: t('homeGovernance.signInProviders.activity.removedGitHubAppInstallation', { name: event.summary.name, organization: event.summary.organization }),
                area: t('homeGovernance.signInProviders.title'),
                changes: [],
            };
        case 'github_app.installation.token_issue':
            return {
                verb: t('homeGovernance.signInProviders.activity.issuedGitHubAppToken', { name: event.summary.name, repositoryId: event.summary.repositoryId }),
                area: t('homeGovernance.signInProviders.title'),
                changes: [],
            };
    }
}

type BillingEvent = Extract<HomeAdministrationEventV1, { action: `billing.${string}` }>;

/** A billing event's figure, as the Activity line and the ledger both show it. */
function billingFigure(event: BillingEvent): string | null {
    switch (event.action) {
        case 'billing.credits.adjust':
            return isPrepaidCreditMeter(event.summary.meter)
                ? formatHomeBillingCreditChange(event.summary.meter, event.summary.amount)
                : null;
        case 'billing.reset.grant':
        case 'billing.reset.token.issue':
        case 'billing.bulk.apply':
            return formatHomeBillingResetAmount(event.summary.meter, event.summary.amount);
        default:
            return null;
    }
}

function billingNote(event: BillingEvent): string | undefined {
    return 'reason' in event.summary ? event.summary.reason
        : 'note' in event.summary ? event.summary.note : undefined;
}

function unconfirmedCancellationLabel(summary: Extract<BillingEvent, { action: 'billing.plan.cancel' }>['summary']) {
    // The audit record can also mean the cancellation succeeded and the refund provider was unavailable.
    if (summary.subscriptionId && summary.timing === 'now'
        && summary.refundStatus === 'refused' && summary.refundReason === 'provider_unavailable') {
        return t('homeGovernance.errorOutcomeUnknownTitle');
    }
}

function normalEndRefundLabel(summary: Extract<BillingEvent, { action: 'billing.plan.cancel' }>['summary']) {
    if (summary.refundStatus === 'refused' && summary.refundReason === 'ended_normally') {
        return t('homeGovernance.billing.sheets.refundRefused', {
            reason: t('homeGovernance.billing.sheets.refundReasonEndedNormally'),
        });
    }
}

/** Billing on the Activity page: "Ada set Tom's plan to Plus", area Billing, the note as its one line. */
function describeBilling(event: BillingEvent, target: string): Described {
    const note = billingNote(event);
    const changes: HomeAuditChangeLine[] = note
        ? [{ label: t('homeGovernance.billing.timeline.fieldNote'), from: genericValue(null), to: note }]
        : [];
    const area = t('homeGovernance.billing.timeline.area');
    const limit = 'meter' in event.summary ? homeBillingMeterLabel(event.summary.meter) : '';
    switch (event.action) {
        case 'billing.plan.set':
            // Activity is not a billing surface and reads no plans of the Home: the plan keeps its catalog name.
            return { verb: t('homeGovernance.billing.timeline.planSetActivity', { target, plan: homeBillingPlanName(event.summary.planId, null) }), area, changes };
        case 'billing.plan.cancel': {
            const normalEndRefund = normalEndRefundLabel(event.summary);
            if (normalEndRefund) {
                return {
                    verb: `· ${normalEndRefund}`, area, changes,
                    subject: `${t('homeGovernance.billing.sheets.refund')} · ${target}`,
                };
            }
            const unconfirmed = unconfirmedCancellationLabel(event.summary);
            if (unconfirmed) {
                return {
                    verb: `· ${unconfirmed}`, area, changes,
                    subject: `${t('homeGovernance.billing.sheets.cancelTitle')} · ${target}`,
                };
            }
            return {
                verb: event.summary.subscriptionId
                    ? t('homeGovernance.billing.timeline.planCancelledActivity', { target })
                    : t('homeGovernance.billing.timeline.grantEndedActivity', { target }),
                area,
                changes,
            };
        }
        case 'billing.credits.adjust':
            return { verb: t('homeGovernance.billing.timeline.creditsActivity', { target, change: billingFigure(event) ?? String(event.summary.amount) }), area, changes };
        case 'billing.resync':
            return { verb: t('homeGovernance.billing.timeline.resyncedActivity', { target }), area, changes };
        case 'billing.reset.grant':
            return { verb: t('homeGovernance.billing.timeline.resetGrantedActivity', { target, limit }), area, changes };
        case 'billing.reset.token.issue':
            return { verb: t('homeGovernance.billing.timeline.tokenGivenActivity', { target, limit }), area, changes };
        case 'billing.bulk.apply':
            return { verb: t('homeGovernance.billing.timeline.bulkAppliedActivity', { count: event.summary.affectedCount, limit }), area, changes };
    }
}

/** One billing event in a person's Billing timeline (`TwoLineTimelineRow`): what happened, its facts, its figure. */
export type HomeBillingLedgerEntry = Readonly<{
    id: string;
    date: string;
    glyph: IconName;
    title: string;
    detail: string;
    amount: string | null;
}>;

export { isHomeBillingAuditEventV1 as isHomeBillingEvent };

/**
 * A billing event as a ledger row: line one says what happened, line two how and by whom with the note, and the
 * figure sits at the end. The same summaries as the Activity sentence, read by this one owner.
 */
export function presentHomeBillingLedgerEvent(
    event: BillingEvent,
    viewerAccountId: string | null = null,
    /** The plans this Home sells, for a plan's name as the Home gives it; the catalog's name without them. */
    plans: HomePlans | null = null,
): HomeBillingLedgerEntry {
    const note = billingNote(event);
    const tail = [
        t('homeGovernance.billing.timeline.by', { name: actorName(event, viewerAccountId) }),
        ...(note ? [t('homeGovernance.billing.timeline.quoted', { note })] : []),
    ];
    const base = { id: event.id, date: formatHomeBillingDay(event.at), amount: billingFigure(event) };
    switch (event.action) {
        case 'billing.plan.set': {
            const how = event.summary.grantId ? t('homeGovernance.billing.timeline.granted')
                : event.summary.effectiveAt === 'renewal' ? t('homeGovernance.billing.timeline.polarAtRenewal') : t('homeGovernance.billing.timeline.polarNow');
            return { ...base, glyph: 'arrows-down-up', title: t('homeGovernance.billing.timeline.planSet', { plan: homeBillingPlanName(event.summary.planId, plans) }), detail: [how, ...tail].join(' · ') };
        }
        case 'billing.plan.cancel': {
            const normalEndRefund = normalEndRefundLabel(event.summary);
            if (normalEndRefund) {
                return {
                    ...base,
                    glyph: 'x-circle',
                    title: t('homeGovernance.billing.sheets.refund'),
                    detail: [normalEndRefund, ...tail].join(' · '),
                };
            }
            const unconfirmed = unconfirmedCancellationLabel(event.summary);
            // A refund waits for the confirmed end, so nobody has refused one yet.
            const refund = unconfirmed ? null : event.summary.refundStatus === 'submitted' ? t('homeGovernance.billing.timeline.refundSubmitted')
                : event.summary.refundStatus === 'refused' ? t('homeGovernance.billing.timeline.refundRefused')
                    : event.summary.refundStatus === 'outcome_unknown' ? t('homeGovernance.billing.timeline.refundUnknown') : null;
            const when = event.summary.timing === 'period_end' ? t('homeGovernance.billing.timeline.atPeriodEnd') : t('homeGovernance.billing.timeline.now');
            return {
                ...base,
                glyph: 'x-circle',
                title: unconfirmed ?? (event.summary.subscriptionId
                    ? t('homeGovernance.billing.timeline.planCancelled') : t('homeGovernance.billing.timeline.grantEnded')),
                detail: [unconfirmed ? t('homeGovernance.billing.sheets.cancelTitle') : when, ...(refund ? [refund] : []), ...tail].join(' · '),
            };
        }
        case 'billing.credits.adjust':
            return {
                ...base,
                glyph: 'plus-circle',
                title: event.summary.amount < 0 ? t('homeGovernance.billing.timeline.creditsRemoved') : t('homeGovernance.billing.timeline.creditsAdded'),
                detail: [event.summary.meter === 'voice_seconds'
                    ? t('homeGovernance.billing.sheets.voiceMinutes')
                    : t('cloudComputers.addedHours'), ...tail].join(' · '),
            };
        case 'billing.resync':
            return {
                ...base,
                glyph: 'arrows-clockwise',
                title: t('homeGovernance.billing.timeline.resynced'),
                detail: [event.summary.changed ? t('homeGovernance.billing.timeline.changed') : t('homeGovernance.billing.timeline.unchanged'), ...tail].join(' · '),
            };
        case 'billing.reset.grant':
            return { ...base, glyph: 'arrow-counter-clockwise', title: t('homeGovernance.billing.timeline.resetGranted'), detail: [homeBillingMeterLabel(event.summary.meter), ...tail].join(' · ') };
        case 'billing.reset.token.issue':
            return { ...base, glyph: 'tag', title: t('homeGovernance.billing.timeline.tokenGiven'), detail: [homeBillingMeterLabel(event.summary.meter), ...tail].join(' · ') };
        case 'billing.bulk.apply':
            return { ...base, glyph: 'users', title: t('homeGovernance.billing.timeline.bulkApplied', { count: event.summary.affectedCount }), detail: [homeBillingMeterLabel(event.summary.meter), ...tail].join(' · ') };
    }
}

export function presentHomeBillingMovement(
    entry: Extract<HomeBillingHistoryEntryV1, { kind: 'movement' }>,
    locale: string,
): HomeBillingLedgerEntry {
    const labels = {
        charge: { glyph: 'plus-circle', title: 'homeGovernance.billing.timeline.chargeRecorded' },
        refund: { glyph: 'arrow-counter-clockwise', title: 'homeGovernance.billing.timeline.refundRecorded' },
        reversal: { glyph: 'arrows-down-up', title: 'homeGovernance.billing.timeline.refundReversed' },
        dispute: { glyph: 'arrows-down-up', title: 'homeGovernance.billing.timeline.disputeRecorded' },
    } as const;
    const label = labels[entry.movement];
    return {
        id: `movement:${entry.id}`,
        date: formatHomeBillingDay(entry.at),
        glyph: label.glyph,
        title: t(label.title),
        detail: entry.currency.toUpperCase(),
        amount: formatMinorAmount(entry.grossCents, entry.currency, locale, { exact: true }),
    };
}

function identityProviderVerb(action: Extract<HomeAdministrationEventV1['action'], `identity_provider.${string}`>, name: string): string {
    switch (action) {
        case 'identity_provider.create': return t('homeGovernance.signInProviders.activity.addedProvider', { name });
        case 'identity_provider.update': return t('homeGovernance.signInProviders.activity.changedProvider', { name });
        case 'identity_provider.secret.replace': return t('homeGovernance.signInProviders.activity.replacedProviderSecret', { name });
        case 'identity_provider.enable': return t('homeGovernance.signInProviders.activity.enabledProvider', { name });
        case 'identity_provider.disable': return t('homeGovernance.signInProviders.activity.disabledProvider', { name });
        case 'identity_provider.remove': return t('homeGovernance.signInProviders.activity.removedProvider', { name });
    }
}

export function presentHomeAuditEvent(
    event: HomeAdministrationEventV1,
    /** The Account reading the list: named by the one viewer rule ("Your account" when unnamed). */
    viewerAccountId: string | null = null,
    /** Use the subject's identifier when its display name is unavailable. */
    names: HomeAuditNames = ID_NAMES,
): HomeAuditEventPresentation {
    return {
        actor: actorName(event, viewerAccountId),
        actorAccount: event.actor.kind === 'account' && event.actor.accountId
            ? { id: event.actor.accountId, avatarUrl: event.actor.profile?.avatarUrl ?? null }
            : null,
        ...describe(event, viewerAccountId, names),
    };
}
