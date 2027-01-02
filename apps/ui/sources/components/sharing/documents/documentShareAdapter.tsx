import { useShareGrantRowPresentation } from '@/components/sharing/sharePresentationHost';
import type { ArtifactAccessGrantRowV1, ArtifactAccessLevelV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { WIDGET_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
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
import type { ChartShareOffer } from './useChartShareParts';
import type { DocumentShareIssue } from './useDocumentShareController';
import { documentLevel, documentShareOffersOnlyView } from './documentShareLevels';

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

/** The chart's own rows: what its people still need with the one button that gives it, and what stays shared without the chart. */
function chartShareOptions(offer: ChartShareOffer, idPrefix: string): readonly SelectionListOption[] {
    const { line, retryCheck } = offer;
    const id = `${idPrefix}document-share-chart-parts`;
    const action = (label: string, testID: string, onPress: () => void, disabled = false) => ({ rightAccessoryOutsidePressable: true,
        rightAccessory: () => <ShareRowAction useHost={useShareGrantRowPresentation} label={label} testID={testID} endsRow
            disabled={disabled} onPress={onPress} /> });
    const detailed = line?.issues.filter(issue => issue.actionFailure) ?? [];
    const subtitle = line ? [...line.issues.map(issue => issue.message), ...line.details].join('\n') : '';
    return [
        ...(line ? [{
            id: 'chart-parts', testID: id, label: line.label, labelLines: 0,
            ...(subtitle ? { subtitle, subtitleLines: 0 } : {}),
            ...(detailed.length ? { expandedContent: <>{detailed.map(issue => <React.Fragment key={issue.message}>
                {renderDocumentShareFailureDetails(issue, `${id}-failure-details`)}</React.Fragment>)}</>,
                expandedContentVisibility: 'always' as const, expandedContentInset: 'text' as const } : {}),
            ...(line.action?.sharing ? { loading: true } : {}),
            ...(line.action ? action(line.action.label, `${id}-share`, line.action.run, line.action.sharing) : {}),
        }] : []),
        ...offer.stays.map(part => ({ id: `chart-stays-${part.part}`, testID: `${id}-stays:${part.part}`, label: part.label, labelLines: 0,
            ...action(part.openLabel, `${id}-open:${part.part}`, part.open) })),
        ...(retryCheck ? [{ id: 'chart-parts-failed', testID: `${id}-failed`, label: t('shareSheet.documents.chartParts.checkFailed'), labelLines: 0,
            ...action(t('common.retry'), `${id}-retry`, retryCheck) }] : []),
    ];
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
    /** What the people who see a database chart still need to open it, and what stays with those who lost it. */
    chartParts?: ChartShareOffer;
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
            const chartOptions = input.chartParts ? chartShareOptions(input.chartParts, context.idPrefix) : [];
            const chartSection = chartOptions.length ? [{ kind: 'static' as const, id: 'chart-parts', options: chartOptions }] : [];
            const choices = input.privateChoices ?? [];
            const leading = [...linkedSection, ...chartSection, ...(choices.length ? [{ kind: 'static' as const, id: 'private-choices',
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
