import * as React from 'react';
import { View } from 'react-native';
import type { ArtifactAccessGrantRowV1, ArtifactAccessLevelV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';

import {
    DeploymentMoveGuestChoices, DeploymentMoveGuestResult, type DeploymentMoveGuestChoice, type DeploymentMoveGuestResultRow,
} from '@/components/projects/deployments/DeploymentDatabaseMoveGuestAccess';
import { deploymentSheetStyles, showDeploymentSheet } from '@/components/projects/deployments/deploymentSheet';
import { presentSharePrincipal } from '@/components/sharing/sharePrincipalPresentation';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

/**
 * Dev-only: the Move review's Guest section and the re-share outcome sheet, drawn by their real owners over fixture
 * rosters. `?variant=review` (default: three dropped Guests, one an editor and one a Group, plus two who already read
 * the destination), `review-failed` (the roster read failed), `result` (shared, approval and a refused share),
 * `unfinished` (the Move did not finish) or `wait` (the Run's wait failed). The loaded review is judged on a real Move.
 */
const NOOP = Object.freeze({ dispose: () => {} });
const LIFETIME: ServerAccountScopeLifetime = Object.freeze({
    scope: { serverId: 'specimen', accountId: 'account-owner' }, isCurrent: () => true, onRetire: () => NOOP,
});
const LINKS = Object.freeze({ sourceArtifactId: 'link-source', destinationArtifactId: 'link-destination' });
const DESTINATION = 'Orders database';

function grant(accountId: string, name: string, accessLevel: ArtifactAccessLevelV1): ArtifactAccessGrantRowV1 {
    return { principal: { kind: 'account', accountId }, display: { name, username: name.split(' ')[0]!.toLowerCase() },
        accessLevel, createdByAccountId: 'account-owner', createdAt: 1 };
}
const GROUP: ArtifactAccessGrantRowV1 = { principal: { kind: 'group', teamId: 'team-acme', groupId: 'group-support' },
    display: { name: 'Support on-call' }, accessLevel: 'view', createdByAccountId: 'account-owner', createdAt: 1 };
const DROPPED = Object.freeze([grant('account-maya', 'Maya Okafor', 'view'), grant('account-jonas', 'Jonas Lindqvist', 'edit'), GROUP]);
const PRESENT = Object.freeze([grant('account-priya', 'Priya Raman', 'view'), grant('account-tomas', 'Tomás Ferreira-Albuquerque', 'edit')]);

function choice(row: ArtifactAccessGrantRowV1): DeploymentMoveGuestChoice {
    return { principal: presentSharePrincipal({ ref: row.principal, name: row.display.name, username: row.display.username }), accessLevel: row.accessLevel };
}

function GuestReview(props: Readonly<{ failed: boolean }> & CustomModalInjectedProps) {
    const [chosen, setChosen] = React.useState<readonly DeploymentMoveGuestChoice[]>([]);
    return <ListPresentationProvider value="page" pageInsets="contained">
        <View style={deploymentSheetStyles.body}>
            <ItemGroup title={t('projects.deployments.databaseMoveDestination')}>
                <Item title={DESTINATION} mode="info" />
            </ItemGroup>
            <DeploymentMoveGuestChoices lifetime={LIFETIME} links={LINKS} destination={DESTINATION} chosen={chosen} disabled={false}
                initial={props.failed ? { kind: 'failed', failure: { code: 'artifact_service_unavailable' } }
                    : { kind: 'ready', dropped: DROPPED, present: PRESENT }}
                toggle={next => setChosen(current => current.some(row => row.principal.key === next.principal.key)
                    ? current.filter(row => row.principal.key !== next.principal.key) : [...current, next])} />
        </View>
    </ListPresentationProvider>;
}

function resultRows(variant: string): readonly DeploymentMoveGuestResultRow[] {
    const [maya, jonas, group] = DROPPED.map(choice);
    if (variant === 'unfinished') return [maya!, jonas!].map(row => ({ choice: row, outcome: { kind: 'unfinished' } }));
    if (variant === 'wait') return [maya!, jonas!].map(row => ({ choice: row, outcome: { kind: 'waiting' } }));
    return [{ choice: maya!, outcome: { kind: 'shared' } }, { choice: jonas!, outcome: { kind: 'approval', approvalId: 'approval-specimen' } },
        { choice: group!, outcome: { kind: 'refused', failure: { code: 'service_unavailable' } } }];
}

export function DatabaseMoveGuestsSpecimen(props: Readonly<{ variant: string }>) {
    const { variant } = props;
    React.useEffect(() => {
        if (variant === 'review' || variant === 'review-failed') {
            showDeploymentSheet({ component: GuestReview, props: { failed: variant === 'review-failed' },
                title: t('projects.deployments.databaseMoveReview'), testID: 'dev.database-move-guests.review' });
            return;
        }
        showDeploymentSheet({ component: DeploymentMoveGuestResult, props: { lifetime: LIFETIME, artifactId: LINKS.destinationArtifactId,
            results: resultRows(variant), ...(variant === 'wait' ? { waitFailure: { problem: '', waitAgain: () => {} } } : {}) },
        title: t('projects.deployments.databaseMoveGuestResult', { destination: DESTINATION }), testID: 'dev.database-move-guests.result' });
    }, [variant]);
    return null;
}
