import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useRouter } from 'expo-router';
import { DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { SharePrincipalVisual } from '@happier-dev/plugin-ui/components';
import type { ArtifactAccessGrantRowV1, ArtifactAccessLevelV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readCompletedDeploymentDataMoveTargetV1, type StatefulDeploymentMoveWorkflowInputV1 } from '@happier-dev/protocol/workflows/builtins/deploymentMoveV1';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { createArtifactActionsClient, type ArtifactActionFailure } from '@/components/artifacts/artifactActionsClient';
import { documentShareAccessLabel } from '@/components/sharing/documents/documentShareAdapter';
import { presentDocumentShareFailure } from '@/components/sharing/documents/useDocumentShareController';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { sync } from '@/sync/sync';
import { t } from '@/text';

import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';

/** A Guest the Owner ticked, re-shared at the role they hold on the source Link: the same role is no widening. */
export type DeploymentMoveGuestChoice = Readonly<{ principal: SharePrincipalPresentation; accessLevel: ArtifactAccessLevelV1 }>;

/** The Move drops `dropped` (the source Link's own Guests); `present` already reads the destination. */
export type DeploymentMoveGuestRoster =
    | Readonly<{ kind: 'ready'; dropped: readonly ArtifactAccessGrantRowV1[]; present: readonly ArtifactAccessGrantRowV1[] }>
    | Readonly<{ kind: 'failed'; failure: ArtifactActionFailure }>;

type Links = Readonly<{ sourceArtifactId: string; destinationArtifactId: string }>;
export type DeploymentMoveGuestOutcome =
    | Readonly<{ kind: 'shared' }>
    | Readonly<{ kind: 'refused'; failure: ArtifactActionFailure }>
    | Readonly<{ kind: 'approval'; approvalId: string }>
    | Readonly<{ kind: 'unfinished' }>
    | Readonly<{ kind: 'waiting' }>;
export type DeploymentMoveGuestResultRow = Readonly<{ choice: DeploymentMoveGuestChoice; outcome: DeploymentMoveGuestOutcome }>;

/** Read in the Move's prepare step, so the review opens with the section present or absent. */
export async function readDeploymentMoveGuests(lifetime: ServerAccountScopeLifetime, links: Links): Promise<DeploymentMoveGuestRoster> {
    const client = createArtifactActionsClient(lifetime.scope);
    const [source, destination] = await Promise.all([
        client.listAccessGrants(links.sourceArtifactId), client.listAccessGrants(links.destinationArtifactId)]);
    if (!source.ok) return { kind: 'failed', failure: source.failure };
    if (!destination.ok) return { kind: 'failed', failure: destination.failure };
    const present = destination.value.grants;
    const presentKeys = new Set(present.map(grant => sharePrincipalKey(grant.principal)));
    return { kind: 'ready', present, dropped: source.value.grants.filter(grant => grant.principal.kind !== 'team'
        && !grant.requiredByTeamPolicy && !presentKeys.has(sharePrincipalKey(grant.principal))) };
}

function linkAccessLabel(artifactId: string, level: ArtifactAccessLevelV1): string {
    return documentShareAccessLabel(artifactId, DEPLOYMENT_TARGET_LINK_ARTIFACT_KIND_V1, level);
}

export function DeploymentMoveGuestChoices(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    links: Links;
    initial: DeploymentMoveGuestRoster;
    destination: string;
    chosen: readonly DeploymentMoveGuestChoice[];
    toggle(choice: DeploymentMoveGuestChoice): void;
    disabled: boolean;
}>) {
    const { lifetime, links } = props;
    const [roster, setRoster] = React.useState<DeploymentMoveGuestRoster | null>(props.initial);
    const grants = React.useMemo(() => roster?.kind === 'ready' ? [...roster.dropped, ...roster.present] : [], [roster]);
    const groupNames = useResourceGrantGroupDisplayNames({ scope: lifetime.scope, grants });
    // Only a failed read speaks, in the section's place; Move stays available and Retry reads again.
    if (roster === null || roster.kind === 'failed') {
        const issue = roster && presentDocumentShareFailure(roster.failure.code, roster.failure);
        const retry = () => {
            setRoster(null);
            void readDeploymentMoveGuests(lifetime, links).then(next => { if (lifetime.isCurrent()) setRoster(next); });
        };
        return <SurfaceStateCard size="line" kind={issue ? 'error' : 'loading'} testID="project-deployments.move.guests.readFailed"
            title={t('projects.deployments.databaseMoveGuestAccess')} reason={issue ? issue.message : undefined}
            diagnosticCode={issue ? issue.code : undefined}
            action={issue ? { label: t('common.retry'), onPress: retry } : undefined} />;
    }
    if (roster.dropped.length === 0) return null;
    const present = (grant: ArtifactAccessGrantRowV1) => presentSharePrincipal({ ref: grant.principal, username: grant.display.username,
        name: grant.principal.kind === 'group' ? groupNames.get(grant.principal.groupId) ?? grant.display.name : grant.display.name,
        viewerAccountId: lifetime.scope.accountId });
    return <>
        <ItemGroup testID="project-deployments.move.guests" title={t('projects.deployments.databaseMoveGuestAccess')}
            description={t('projects.deployments.databaseMoveGuestAccessLead', { destination: props.destination })}>
            {roster.dropped.map(grant => {
                const principal = present(grant);
                const checked = props.chosen.some(row => row.principal.key === principal.key);
                return <Item key={principal.key} testID={`project-deployments.move.guest.${principal.key}`}
                    accessibilityRole="checkbox" accessibilityChecked={checked} disabled={props.disabled} showChevron={false}
                    leftElement={<View style={styles.choiceMark}>
                        <SelectionCheckGlyph state={checked ? 'checked' : 'unchecked'} />
                        <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={principal} testID={`project-deployments.move.guest.${principal.key}.visual`} />
                    </View>}
                    title={principal.displayName} subtitle={principal.secondaryLabel}
                    detail={linkAccessLabel(links.sourceArtifactId, grant.accessLevel)}
                    onPress={() => props.toggle({ principal, accessLevel: grant.accessLevel })} />;
            })}
        </ItemGroup>
        {roster.present.length > 0 ? <ItemGroup testID="project-deployments.move.guests.present"
            title={t('projects.deployments.databaseMoveGuestsPresent')}>
            {roster.present.map(grant => {
                const principal = present(grant);
                return <Item key={principal.key} testID={`project-deployments.move.guests.present.${principal.key}`} mode="info"
                    leftElement={<SharePrincipalVisual host={SHARE_SHEET_HOST} principal={principal} testID={`project-deployments.move.guests.present.${principal.key}.visual`} />}
                    title={principal.displayName} subtitle={principal.secondaryLabel}
                    detail={linkAccessLabel(links.destinationArtifactId, grant.accessLevel)} />;
            })}
        </ItemGroup> : null}
    </>;
}

async function shareMoveGuest(lifetime: ServerAccountScopeLifetime, artifactId: string, choice: DeploymentMoveGuestChoice): Promise<DeploymentMoveGuestOutcome> {
    if (!lifetime.isCurrent()) return { kind: 'refused', failure: { code: 'action_account_scope_changed' } };
    const grant = await createArtifactActionsClient(lifetime.scope).setAccessGrant({
        artifactId, principal: choice.principal.ref, accessLevel: choice.accessLevel,
    });
    if ('approvalId' in grant) return { kind: 'approval', approvalId: grant.approvalId };
    if (!grant.ok) return { kind: 'refused', failure: grant.failure };
    if (grant.value.access === null) return { kind: 'refused', failure: { code: 'artifact_access_revoked' } };
    return { kind: 'shared' };
}

export type DeploymentMoveGuestResultInput = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    artifactId: string;
    results: readonly DeploymentMoveGuestResultRow[];
    /** Set when the Run's wait failed: the Move is unaffected and waiting again resumes the shares. */
    waitFailure?: Readonly<{ problem: string; waitAgain(): void }>;
}>;

/** One row per chosen Guest, its outcome in words; only a row that needs the Owner carries an action. */
export function DeploymentMoveGuestResult(props: DeploymentMoveGuestResultInput & CustomModalInjectedProps) {
    const router = useRouter();
    const { lifetime, onClose } = props;
    React.useEffect(() => lifetime.onRetire(onClose).dispose, [lifetime, onClose]);
    const [results, setResults] = React.useState(props.results);
    const [retrying, setRetrying] = React.useState<string | null>(null);
    const share = async (choice: DeploymentMoveGuestChoice) => {
        setRetrying(choice.principal.key);
        try {
            const outcome = await shareMoveGuest(props.lifetime, props.artifactId, choice);
            if (outcome.kind === 'shared') await sync.deliverArtifactKeysAfterShare(props.lifetime.scope);
            setResults(rows => rows.map(row => row.choice.principal.key === choice.principal.key ? { choice, outcome } : row));
        } finally {
            setRetrying(null);
        }
    };
    const waitFailure = props.waitFailure;
    return <ListPresentationProvider value="page" pageInsets="contained">
        <View style={deploymentSheetStyles.body}>
            <ItemGroup testID="project-deployments.move.guests.result"
                description={waitFailure ? `${t('projects.deployments.databaseMoveGuestWaitFailed')} ${waitFailure.problem}` : undefined}
                action={waitFailure ? <RoundButton testID="project-deployments.move.guests.result.waitAgain" size="small" display="secondary"
                    title={t('common.retry')} onPress={() => { onClose(); waitFailure.waitAgain(); }} /> : undefined}>
                {results.map(({ choice, outcome }) => {
                    const { principal } = choice;
                    const testID = `project-deployments.move.guest.result.${principal.key}`;
                    const issue = outcome.kind === 'refused' ? presentDocumentShareFailure(outcome.failure.code, outcome.failure) : null;
                    const words = outcome.kind === 'shared' ? { detail: t('projects.deployments.databaseMoveGuestShared') }
                        : outcome.kind === 'approval' ? { detail: t('projects.deployments.databaseMoveGuestApproval') }
                        : outcome.kind === 'refused' ? { detail: t('projects.deployments.databaseMoveGuestNotShared'), subtitle: issue?.message }
                        : outcome.kind === 'unfinished' ? { subtitle: t('projects.deployments.databaseMoveGuestMoveUnfinished') }
                        : {};
                    const action = outcome.kind === 'approval' ? <RoundButton testID={`${testID}.review`} size="small" display="secondary"
                        title={t('approvals.review')} onPress={() => {
                            onClose();
                            router.push(buildApprovalHref(outcome.approvalId, props.lifetime.scope.serverId) as never);
                        }} />
                        : (outcome.kind === 'refused' && issue?.retryable) || outcome.kind === 'unfinished'
                            ? <RoundButton testID={`${testID}.retry`} size="small" display="secondary"
                                title={outcome.kind === 'unfinished' ? t('projects.deployments.databaseMoveGuestShareAgain') : t('common.retry')}
                                disabled={retrying !== null} loading={retrying === principal.key} onPress={() => { void share(choice); }} />
                            : undefined;
                    return <Item key={principal.key} testID={testID} mode={action ? undefined : 'info'} showChevron={false}
                        leftElement={<SharePrincipalVisual host={SHARE_SHEET_HOST} principal={principal} testID={`${testID}.visual`} />}
                        title={principal.displayName} subtitle={words.subtitle ?? undefined} subtitleLines={2}
                        {...(words.detail ? { detail: words.detail } : {})} {...(action ? { rightElement: action } : {})} />;
                })}
            </ItemGroup>
        </View>
    </ListPresentationProvider>;
}

function showGuestResult(input: DeploymentMoveGuestResultInput & Readonly<{ destination: string }>): void {
    const { destination, ...props } = input;
    showDeploymentSheet({ component: DeploymentMoveGuestResult, props,
        title: t('projects.deployments.databaseMoveGuestResult', { destination }), testID: 'project-deployments.move.guests.result.modal' });
}

/**
 * The reviewed command can finish while the owner is in the Run view approving Move steps. The choice lives in this
 * client: a reload before the Run ends shares nobody (fail closed), and the Owner shares from Permissions.
 */
export async function finishDeploymentMoveGuestSharing(input: Readonly<{
    runId: string;
    move: Pick<StatefulDeploymentMoveWorkflowInputV1, 'health' | 'appHealth' | 'teardown'>;
    lifetime: ServerAccountScopeLifetime;
    artifactId: string;
    destination: string;
    guests: readonly DeploymentMoveGuestChoice[];
}>): Promise<void> {
    const { lifetime, runId, artifactId, guests, destination } = input;
    if (guests.length === 0 || !lifetime.isCurrent()) return;
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    const settled = await callWorkflowAction({
        actionId: 'workflow.run.wait',
        input: { runId, conditions: ['terminal'] },
        parseResult: raw => WorkflowRunWaitResultV1Schema.parse(raw),
        accountLifetime: lifetime,
        signal: controller.signal,
    }).catch((error: unknown) => ({ failed: error })).finally(() => retirement.dispose());
    if (!lifetime.isCurrent()) return;
    const rows = (outcome: DeploymentMoveGuestOutcome) => guests.map(choice => ({ choice, outcome }));
    if ('failed' in settled || settled.observation !== 'terminal') {
        const problem = 'failed' in settled ? formatWorkflowProblemMessage(settled.failed) : '';
        showGuestResult({ lifetime, artifactId, destination, results: rows({ kind: 'waiting' }),
            waitFailure: { problem, waitAgain: () => { void finishDeploymentMoveGuestSharing(input); } } });
        return;
    }
    if (settled.run.state !== 'succeeded'
        || readCompletedDeploymentDataMoveTargetV1(settled.result, input.move) !== input.move.health.targetLinkId) {
        showGuestResult({ lifetime, artifactId, destination, results: rows({ kind: 'unfinished' }) });
        return;
    }
    const results: DeploymentMoveGuestResultRow[] = [];
    for (const choice of guests) results.push({ choice, outcome: await shareMoveGuest(lifetime, artifactId, choice) });
    // The new target's receipts follow its share: one pass for everybody shared above.
    if (results.some(row => row.outcome.kind === 'shared')) await sync.deliverArtifactKeysAfterShare(lifetime.scope);
    if (!lifetime.isCurrent()) return;
    if (results.every(row => row.outcome.kind === 'shared')) {
        announceAccessibilityMessage(t('projects.deployments.databaseMoveGuestAllShared', { destination }));
        return;
    }
    showGuestResult({ lifetime, artifactId, destination, results });
}

const styles = StyleSheet.create(theme => ({
    /** The choice's check and the person's identity mark share the row's leading column. */
    choiceMark: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
}));
