import * as React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import type { ArtifactAccessGrantRowV1, ArtifactAccessGrantsListResponseV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { WorkflowRunWaitResultV1Schema } from '@happier-dev/protocol/workflows/actionsV1';
import { readCompletedDeploymentDataMoveTargetV1, type StatefulDeploymentMoveWorkflowInputV1 } from '@happier-dev/protocol/workflows/builtins/deploymentMoveV1';

import { buildApprovalHref } from '@/components/approvals/approvalNavigation';
import { createArtifactActionsClient, type ArtifactActionFailure, type ArtifactActionOutcome } from '@/components/artifacts/artifactActionsClient';
import { presentDocumentShareFailure } from '@/components/sharing/documents/useDocumentShareController';
import type { SharePrincipalPresentation } from '@/components/sharing/shareSheetTypes';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useResourceGrantGroupDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { t } from '@/text';

import { deploymentSheetStyles, showDeploymentSheet } from './deploymentSheet';

type Guest = SharePrincipalPresentation;
type GuestResult = Readonly<{ guest: Guest } & (
    { kind: 'shared' } | { kind: 'refused'; failure: ArtifactActionFailure } | { kind: 'approval'; approvalId: string }
)>;
const NO_GRANTS: readonly ArtifactAccessGrantRowV1[] = [];

export function DeploymentMoveGuestChoices(props: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    sourceArtifactId: string;
    destination: string;
    chosen: readonly Guest[];
    toggle(guest: Guest): void;
    disabled: boolean;
}>) {
    const { lifetime, sourceArtifactId } = props;
    const [attempt, setAttempt] = React.useState(0);
    const [roster, setRoster] = React.useState<ArtifactActionOutcome<ArtifactAccessGrantsListResponseV1> | null>(null);
    React.useEffect(() => {
        let active = true;
        if (lifetime.isCurrent()) {
            void createArtifactActionsClient(lifetime.scope).listAccessGrants(sourceArtifactId).then(result => {
                if (active && lifetime.isCurrent()) setRoster(result);
            });
        }
        return () => { active = false; };
    }, [lifetime, sourceArtifactId, attempt]);
    const grants = roster?.ok ? roster.value.grants : NO_GRANTS;
    const groupNames = useResourceGrantGroupDisplayNames({ scope: lifetime.scope, grants });
    const retry = () => { setRoster(null); setAttempt(value => value + 1); };
    if (!roster || !roster.ok) {
        const issue = roster && presentDocumentShareFailure(roster.failure.code, roster.failure);
        return <SurfaceStateCard size="line" kind={issue ? 'error' : 'loading'}
            title={t('projects.deployments.databaseMoveGuestAccess')}
            reason={issue ? issue.message : undefined}
            diagnosticCode={issue ? issue.code : undefined}
            action={issue ? { label: t('common.retry'), onPress: retry } : undefined} />;
    }
    const guests = grants.filter(grant => grant.accessLevel === 'view' && grant.principal.kind !== 'team' && !grant.requiredByTeamPolicy);
    if (guests.length === 0) return null;
    return <ItemGroup title={t('projects.deployments.databaseMoveGuestAccess')}
        description={t('projects.deployments.databaseMoveGuestAccessLead', { destination: props.destination })}>
        {guests.map(grant => {
            const guest = presentSharePrincipal({ ref: grant.principal, username: grant.display.username,
                name: grant.principal.kind === 'group' ? groupNames.get(grant.principal.groupId) ?? grant.display.name : grant.display.name,
                viewerAccountId: lifetime.scope.accountId });
            const checked = props.chosen.some(row => row.key === guest.key);
            return <Item key={guest.key} testID={`project-deployments.move.guest.${guest.key}`} title={guest.displayName}
                subtitle={guest.secondaryLabel} accessibilityRole="checkbox" accessibilityChecked={checked}
                selected={checked} selectedFill={false} showChevron={false} disabled={props.disabled}
                onPress={() => props.toggle(guest)} />;
        })}
    </ItemGroup>;
}

async function shareMoveGuest(lifetime: ServerAccountScopeLifetime, artifactId: string, guest: Guest): Promise<GuestResult> {
    if (!lifetime.isCurrent()) return { kind: 'refused', guest, failure: { code: 'action_account_scope_changed' } };
    const grant = await createArtifactActionsClient(lifetime.scope).setAccessGrant({
        artifactId, principal: guest.ref, accessLevel: 'view',
    });
    if ('approvalId' in grant) return { kind: 'approval', guest, approvalId: grant.approvalId };
    if (!grant.ok) return { kind: 'refused', guest, failure: grant.failure };
    if (grant.value.access === null) return { kind: 'refused', guest, failure: { code: 'artifact_access_revoked' } };
    return { kind: 'shared', guest };
}

type ResultInput = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    artifactId: string;
    results: readonly GuestResult[];
}>;

function DeploymentMoveGuestResult(props: ResultInput & CustomModalInjectedProps) {
    const router = useRouter();
    const { lifetime, onClose } = props;
    React.useEffect(() => lifetime.onRetire(onClose).dispose, [lifetime, onClose]);
    const [results, setResults] = React.useState(props.results);
    const [retrying, setRetrying] = React.useState<string | null>(null);
    const retry = async (guest: Guest) => {
        setRetrying(guest.key);
        try {
            const result = await shareMoveGuest(props.lifetime, props.artifactId, guest);
            setResults(rows => rows.map(row => row.guest.key === guest.key ? result : row));
        } finally {
            setRetrying(null);
        }
    };
    return <ListPresentationProvider value="page" pageInsets="contained">
        <View style={deploymentSheetStyles.body}>
            {results.map(result => {
                const { guest } = result;
                const issue = result.kind === 'refused' ? presentDocumentShareFailure(result.failure.code, result.failure) : null;
                const action = result.kind === 'approval' ? {
                    label: t('approvals.review'),
                    onPress: () => {
                        props.onClose();
                        router.push(buildApprovalHref(result.approvalId, props.lifetime.scope.serverId) as never);
                    },
                } : issue?.retryable ? {
                    label: t('common.retry'), onPress: () => retry(guest), disabled: retrying !== null, busy: retrying === guest.key,
                } : undefined;
                return <SurfaceStateCard key={guest.key} size="line"
                    kind={result.kind === 'approval' ? 'warning' : result.kind === 'refused' ? 'error' : 'success'}
                    testID={`project-deployments.move.guest.result.${guest.key}`}
                    title={guest.displayName} reason={issue?.message} diagnosticCode={issue?.code} action={action} />;
            })}
        </View>
    </ListPresentationProvider>;
}

/** The reviewed command can finish while the owner is in the Run view approving Move steps. */
export async function finishDeploymentMoveGuestSharing(input: Readonly<{
    runId: string;
    move: Pick<StatefulDeploymentMoveWorkflowInputV1, 'health' | 'appHealth' | 'teardown'>;
    lifetime: ServerAccountScopeLifetime;
    artifactId: string;
    destination: string;
    guests: readonly Guest[];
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
    }).catch(error => {
        if (lifetime.isCurrent()) showDeploymentSheet({
            component: DeploymentMoveGuestWaitFailure,
            props: { message: formatWorkflowProblemMessage(error), code: error instanceof WorkflowActionError ? error.code ?? undefined : undefined,
                retry: () => { void finishDeploymentMoveGuestSharing(input); } },
            title: t('projects.deployments.databaseMoveGuestResult', { destination }), testID: 'project-deployments.move.guests.waitFailed.modal',
        });
        return undefined;
    }).finally(() => retirement.dispose());
    if (settled?.observation !== 'terminal' || settled.run.state !== 'succeeded' || !lifetime.isCurrent()
        || readCompletedDeploymentDataMoveTargetV1(settled.result, input.move) !== input.move.health.targetLinkId) return;
    const results: GuestResult[] = [];
    for (const guest of guests) results.push(await shareMoveGuest(lifetime, artifactId, guest));
    if (lifetime.isCurrent()) showDeploymentSheet({
        component: DeploymentMoveGuestResult, props: { lifetime, artifactId, results },
        title: t('projects.deployments.databaseMoveGuestResult', { destination }), testID: 'project-deployments.move.guests.result.modal',
    });
}

function DeploymentMoveGuestWaitFailure({ message, code, retry, onClose }: Readonly<{
    message: string; code?: string; retry(): void;
}> & CustomModalInjectedProps) {
    return <View style={deploymentSheetStyles.body}>
        <SurfaceStateCard size="line" kind="error" title={t('projects.deployments.databaseMoveGuestAccess')}
            reason={message} diagnosticCode={code} action={{ label: t('common.retry'), onPress: () => { onClose(); retry(); } }} />
    </View>;
}
