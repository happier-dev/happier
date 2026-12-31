import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import type { ArtifactAccessGrantRowV1, ArtifactAccessLevelV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { APPROVAL_PROFILE_ARTIFACT_KIND_V1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { artifactKindIsTextDocumentV1, artifactKindRequiresTextBodyV1, getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/reviews/reviewArtifactV1';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WIDGET_SURFACE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetSurfaceArtifactV1';
import { classifyArtifactBrowserKind } from '@/components/artifacts/artifactBrowserModel';
import { Text } from '@/components/ui/text/Text';
import { TechnicalDetailsDisclosure } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import type { SelectionListOption } from '@/components/ui/selectionList';
import { t } from '@/text';
import type { ShareGrantRowModel, ShareLevelPresentation, ShareSheetAdapter, ShareUiError, ShareUiReason } from '../shareSheetTypes';
import { ShareRowAction } from '@happier-dev/plugin-ui/components';
import { sharePrincipalKey } from '../sharePrincipalPresentation';
import { shareRecipientReadinessLabels } from '../shareRecipientReadinessLabels';
import type { LinkedDocumentOffer } from './useLinkedDocumentShareOffer';
import type { DocumentShareIssue } from './useDocumentShareController';

const styles = StyleSheet.create((theme) => ({
    versionReports: { color: theme.colors.text.secondary },
}));

/**
 * The header kind of the ordinary Account Artifact being shared (`null` for an untyped document).
 * Every ordinary kind shares through this one adapter; the Artifacts browser model names the kind.
 */
export type DocumentShareKind = string | null;

/** Sanitized review text and repairs admitted by the existing widget input owner. */
export type DocumentPrivateChoice = Readonly<{
    id: string;
    widget: string;
    service?: string;
    removeChoice?: () => void;
    letViewersPick?: () => void;
    loading?: boolean;
    issue?: ShareUiError;
}>;

/** Kinds whose reader has no true sentence yet, while Edit and Admin write and share through the ordinary Artifact owner. */
const EDIT_AND_ADMIN_HELP_ONLY_KINDS: ReadonlySet<string> = new Set([
    WIDGET_SURFACE_ARTIFACT_KIND_V1,
    APPROVAL_PROFILE_ARTIFACT_KIND_V1,
    DESIGN_SYSTEM_ARTIFACT_KIND_V1,
]);

function documentUseHelp(artifactId: string, kind: DocumentShareKind, readersComment?: boolean): string | undefined {
    switch (kind) {
        case REVIEW_ARTIFACT_KIND_V1: return t('shareSheet.documents.help.reviewView');
        case DESIGN_WORK_ARTIFACT_KIND_V1: return t('shareSheet.documents.help.viewAndComment');
        case 'workflow-definition.v1': return t('shareSheet.documents.help.workflowUse');
        case 'role.v1': return t('shareSheet.documents.help.roleUse');
        case 'launch-profile.v1': return t('shareSheet.documents.help.profileUse');
        case 'bot_template.v1': return t('shareSheet.documents.help.documentUse');
    }
    switch (classifyArtifactBrowserKind({ id: artifactId, header: kind === null ? null : { title: null, kind } })) {
        case 'prompt': return t('shareSheet.documents.help.promptUse');
        case 'board': return t('shareSheet.documents.help.boardUse');
        case 'memory': return t('shareSheet.documents.help.documentUse');
    }
    // Only an ordinary document reads as one: a kind with its own owner never borrows the document's sentence.
    return artifactKindIsTextDocumentV1(kind) && !artifactKindRequiresTextBodyV1(kind)
        ? t(readersComment ? 'shareSheet.documents.help.viewAndComment' : 'shareSheet.documents.help.documentUse') : undefined;
}

/** What a level allows on this kind, or nothing where the kind has no sentence of its own. */
function documentLevelHelp(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1, readersComment?: boolean): string | undefined {
    const use = documentUseHelp(artifactId, kind, readersComment);
    if (access === 'view') return use;
    // What each role allows on a Review (FINALISE B9): Edit decides findings, Admin manages sharing.
    if (kind === REVIEW_ARTIFACT_KIND_V1) return access === 'edit' ? t('shareSheet.documents.help.reviewEdit') : t('shareSheet.documents.help.reviewAdmin');
    // Only its owner drafts and releases a Bot template, so Edit and Admin add nothing there.
    if (kind === 'bot_template.v1' || (use === undefined && !(kind !== null && EDIT_AND_ADMIN_HELP_ONLY_KINDS.has(kind)))) return undefined;
    return access === 'edit' ? t('shareSheet.documents.help.editForEveryone') : t('shareSheet.documents.help.adminOwnerShares');
}

/** One level's name and, where it has one, its meaning. */
function documentLevel(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1, readersComment?: boolean): ShareLevelPresentation {
    const help = documentLevelHelp(artifactId, kind, access, readersComment);
    return { label: documentShareAccessLabel(artifactId, kind, access), ...(help ? { help } : {}) };
}

/** Document and saved widget definition grants give read access. */
function documentViewLabel(artifactId: string, kind: DocumentShareKind): string {
    if (kind === 'bot_template.v1') return t('botTemplates.canCopy');
    if (kind === 'widget-area-layout.v1' || kind === WIDGET_DEFINITION_ARTIFACT_KIND_V1) return t('shareSheet.levels.canView');
    // A Review's View role reads it and joins its conversation (FINALISE B9).
    if (kind === REVIEW_ARTIFACT_KIND_V1) return t('shareSheet.documents.levels.canComment');
    const browserKind = classifyArtifactBrowserKind({ id: artifactId, header: kind === null ? null : { title: null, kind } });
    return browserKind === 'document' || browserKind === 'memory' || browserKind === 'board'
        ? t('shareSheet.levels.canView')
        : t('shareSheet.documents.levels.canUse');
}

/** Deployment Link guests can only read; the Environment owner decides writes. Kinds never shared by name have no level to change. */
export function documentShareOffersOnlyView(kind: DocumentShareKind | undefined): boolean {
    return kind === DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 || !getArtifactKindPolicyV1(kind).peopleSharingAllowed;
}

/** One recipient-level vocabulary for the sheet and compact document summaries. */
export function documentShareAccessLabel(artifactId: string, kind: DocumentShareKind, access: ArtifactAccessLevelV1): string {
    return access === 'view' || documentShareOffersOnlyView(kind) ? documentViewLabel(artifactId, kind)
        : access === 'edit' ? t('shareSheet.documents.levels.canEdit') : t('shareSheet.documents.levels.admin');
}

/**
 * The kind's sharing rules. A workflow shared with a Team shows that Team every run; anyone else's
 * runs and triggers stay their own. A profile never carries a secret value.
 */
function documentShareNotes(kind: DocumentShareKind, grants: readonly ArtifactAccessGrantRowV1[]): readonly string[] {
    switch (kind) {
        case 'widget-area-layout.v1': return [t('shareSheet.documents.notes.dashboardAccess')];
        case WIDGET_DEFINITION_ARTIFACT_KIND_V1: return [t('projects.widgets.definitionOwnerOnly')];
        case 'workflow-definition.v1': {
            const team = grants.some((row) => row.principal.kind === 'team');
            const personal = grants.length === 0 || grants.some((row) => row.principal.kind !== 'team');
            return [
                ...(personal ? [t('shareSheet.documents.notes.personalRuns')] : []),
                ...(team ? [t('shareSheet.documents.notes.teamRuns')] : []),
            ];
        }
        case 'role.v1': return [t('shareSheet.documents.notes.roleLive')];
        case 'launch-profile.v1': return [t('shareSheet.documents.notes.profileSecrets')];
        default: return [];
    }
}

function renderDocumentShareFailureDetails(issue: DocumentShareIssue, testID: string) {
    return issue.actionFailure ? <TechnicalDetailsDisclosure testID={testID}
        title={t('approvals.technicalDetails')}
        lines={presentActionExecutionFailure(issue.actionFailure, undefined, { detailsAudience: 'recipient' }).technicalDetails} /> : null;
}

/**
 * The documents meaning of the one share sheet, over the Artifact grants of every ordinary kind:
 * "Can view" (documents, boards) or "Can use" (everything that runs) / "Can edit" / "Admin", the
 * kind's own help and rules, Copy link and Send a copy instead when the host supplies them.
 */
export function createDocumentShareAdapter(input: Readonly<{
    artifactId: string;
    kind: DocumentShareKind;
    readersComment?: boolean;
    /** A set of photos: whoever views it ticks and answers, so its row says so. */
    photoSet?: boolean;
    description?: string;
    grants: readonly ArtifactAccessGrantRowV1[];
    grantRows?: readonly ShareGrantRowModel[];
    privateChoices?: readonly DocumentPrivateChoice[];
    /** What belongs with the shared document, offered to its newly added recipients. */
    linkedDocuments?: LinkedDocumentOffer;
    linkPath?: string;
    sendCopy?: () => void;
    loading: boolean;
    issue?: DocumentShareIssue;
    notice?: ShareUiReason;
    readOnly: boolean;
    retryContent(): void;
}>): Omit<ShareSheetAdapter, 'levels'> & Readonly<{ levels: Readonly<Record<ArtifactAccessLevelV1, ShareLevelPresentation>> }> {
    const versionReports = input.kind === 'bot_template.v1'
        ? new Map(input.grants.map(grant => [sharePrincipalKey(grant.principal), grant.acceptedVersions === undefined
            ? [t('botTemplates.versionReportsUnavailable')]
            : grant.acceptedVersions.length === 0 ? [t('botTemplates.noVersionReported')]
                : grant.acceptedVersions.map(report => t('botTemplates.acceptedVersionReport', report))]))
        : null;
    const readiness = new Map(input.grants.map(grant => [sharePrincipalKey(grant.principal), grant.readiness]));
    const viewLevel = documentLevel(input.artifactId, input.kind, 'view', input.readersComment);
    const view = input.photoSet ? { ...viewLevel, label: t('shareSheet.documents.levels.canComment') } : viewLevel;
    const viewOnly = documentShareOffersOnlyView(input.kind);
    const hasGrantDetails = versionReports !== null || input.grantRows?.some(row =>
        row.operation.kind === 'error' && 'actionFailure' in row.operation.error && row.operation.error.actionFailure !== undefined);
    return {
        namespace: 'document-share',
        title: t('shareSheet.documents.title'),
        description: input.description,
        levels: viewOnly ? { view, edit: { label: view.label }, admin: { label: view.label } } : {
            view,
            edit: documentLevel(input.artifactId, input.kind, 'edit'),
            admin: documentLevel(input.artifactId, input.kind, 'admin'),
        },
        notes: documentShareNotes(input.kind, input.grants),
        ...(viewOnly ? { showsLevelLock: () => true } : {}),
        principalTags: (principal, row) => row ? [
            ...(versionReports?.get(principal.key) ?? []),
            ...shareRecipientReadinessLabels(readiness.get(principal.key), principal.ref.kind !== 'account'),
        ] : [],
        ...(hasGrantDetails ? {
            renderGrantDetails: (row, context) => {
                const details = row.operation.kind === 'error' ? renderDocumentShareFailureDetails(row.operation.error,
                    context.idPrefix + 'document-share-grant-failure-details:' + row.principal.key) : null;
                if (!versionReports) return details;
                return <>
                    <Text variant="meta" style={styles.versionReports}
                        testID={context.idPrefix + 'document-share-version-reports:' + row.principal.key}>
                        {versionReports.get(row.principal.key)?.join('\n')}
                    </Text>
                    {details}
                </>;
            },
        } satisfies Partial<ShareSheetAdapter> : {}),
        renderCandidateDetails: (row, context) => row.operation.kind === 'error'
            ? renderDocumentShareFailureDetails(row.operation.error, context.idPrefix + 'document-share-candidate-failure-details:' + row.principal.key)
            : null,
        ...(input.linkPath && input.kind !== 'widget-area-layout.v1' ? { linkPath: input.linkPath } : {}),
        ...(input.sendCopy ? { sendCopy: input.sendCopy } : {}),
        sections: (context) => {
            const linked = input.linkedDocuments;
            const linkedID = `${context.idPrefix}document-share-${linked?.testID}`;
            const linkedSection = linked ? [{ kind: 'static' as const, id: 'linked-documents', title: linked.title,
                ...(linked.description ? { description: linked.description } : {}),
                rightAccessory: <ShareRowAction useHost={useShareGrantRowPresentation} label={t('shareSheet.documents.linkedWorkflows.notNow')}
                    testID={`${linkedID}s-dismiss`} endsRow onPress={linked.dismiss} />,
                options: [
                    ...(linked.shareAll ? [{ id: 'linked-documents-all', testID: `${linkedID}s-all`,
                        label: t('shareSheet.documents.usedByCrew.shareAll'), onSelect: linked.shareAll }] : []),
                    ...linked.choices.map((choice): SelectionListOption => {
                        const details = choice.issue && renderDocumentShareFailureDetails(choice.issue,
                            `${linkedID}-failure-details:${choice.ref}`);
                        const subtitle = choice.issue?.message ?? choice.kindLabel;
                        return { id: `${linked.testID}:${choice.ref}`,
                            testID: `${linkedID}:${choice.ref}`, label: choice.title,
                            ...(subtitle ? { subtitle } : {}),
                            ...(details ? { expandedContent: details, expandedContentVisibility: 'always', expandedContentInset: 'text' } : {}),
                            ...(choice.sharing ? { loading: true } : {}),
                            ...(choice.share ? { onSelect: choice.share } : {}),
                            rightAccessoryOutsidePressable: true,
                            rightAccessory: () => choice.shared
                                ? <Text variant="meta" style={styles.versionReports}>{t('shareSheet.documents.linkedWorkflows.shared')}</Text>
                                : <ShareRowAction useHost={useShareGrantRowPresentation} label={t(choice.issue ? 'common.retry' : 'common.share')}
                                    testID={`${linkedID}-share:${choice.ref}`} endsRow
                                    disabled={!choice.share} onPress={() => choice.share?.()} /> };
                    }),
                    ...(linked.failure ? [{ id: 'linked-documents-failed', label: linked.failure,
                        rightAccessoryOutsidePressable: true, rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation}
                            label={t('common.retry')} testID={`${linkedID}s-retry`} endsRow
                            onPress={linked.retry} /> }] : []),
                    ...(linked.loadMore ? [{ id: 'linked-documents-more', testID: `${linkedID}s-more`,
                        label: t('common.more'), onSelect: linked.loadMore }] : []),
                ] }] : [];
            const choices = input.privateChoices ?? [];
            const leading = [...linkedSection, ...(choices.length ? [{ kind: 'static' as const, id: 'private-choices',
                title: t('shareSheet.documents.privateChoices.title'), options: choices.map((choice): SelectionListOption => {
                    const label = choice.service
                        ? t('shareSheet.documents.privateChoices.account', { widget: choice.widget, service: choice.service })
                        : t('shareSheet.documents.privateChoices.authoredInput', { widget: choice.widget });
                    const hasRepairs = choice.letViewersPick !== undefined || choice.removeChoice !== undefined;
                    return { id: choice.id, testID: `${context.idPrefix}document-share-private-choice-${choice.id}`, label,
                        disabled: !context.editable || input.readOnly || choice.loading || !hasRepairs,
                        ...(choice.loading ? { loading: true } : {}),
                        ...(choice.issue ? { subtitle: choice.issue.message }
                            : choice.service && !hasRepairs ? { subtitle: t('shareSheet.documents.privateChoices.authoredInput', { widget: choice.widget }) } : {}),
                        ...(hasRepairs ? { onSelect: () => context.onExpand(choice.id), expandedContentInset: 'text' as const, expandedContent: () => <View>
                            {choice.letViewersPick ? <ShareRowAction useHost={useShareGrantRowPresentation} label={t('shareSheet.documents.privateChoices.letViewersPick')}
                                testID={`${context.idPrefix}document-share-private-viewer:${choice.id}`}
                                onPress={choice.letViewersPick} disabled={!context.editable || input.readOnly || choice.loading} /> : null}
                            {choice.removeChoice ? <ShareRowAction useHost={useShareGrantRowPresentation} label={t('shareSheet.documents.privateChoices.removeChoice')}
                                testID={`${context.idPrefix}document-share-private-remove:${choice.id}`}
                                onPress={choice.removeChoice} disabled={!context.editable || input.readOnly || choice.loading} /> : null}
                        </View> } : {}) };
                }) }] : [])];
            const notices: SelectionListOption[] = [];
            if (input.loading) notices.push({ id: 'loading', label: t('common.loading'), loading: true, disabled: true });
            const issue = input.issue;
            if (issue) notices.push({ id: 'issue', label: issue.message, onSelect: issue.retryable ? input.retryContent : undefined,
                ...(issue.retryable ? { subtitle: t('common.retry') } : {}),
                ...(issue.actionFailure ? { expandedContent: () => renderDocumentShareFailureDetails(issue,
                    context.idPrefix + 'document-share-roster-failure-details'), expandedContentVisibility: 'always', expandedContentInset: 'text' } : {}) });
            if (input.notice) notices.push({ id: 'notice', label: input.notice.message, disabled: true });
            if (input.readOnly) notices.push({ id: 'read-only', label: t('shareSheet.documents.errors.ownerOnly'), disabled: true });
            return { ...(leading.length ? { leading } : {}),
                ...(notices.length ? { trailing: [{ kind: 'static' as const, id: 'status', options: notices }] } : {}) };
        },
    };
}
