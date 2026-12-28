import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { PERSONAL_HOME_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/machineConnectionActionIdsV1';
import { PersonalHomeCreateOutputSchema } from '@happier-dev/protocol/actions/specs/machineConnection';
import { useLocalRuntimeActionExecution } from '@/components/approvals/useLocalRuntimeActionExecution';

import { OrganizationPolicyFieldNotice } from '@/components/organizationPolicy/OrganizationPolicyFieldNotice';
import { useRequestPersonalHomeBootstrap } from '@/components/personalHome/bootstrap/personalHomeBootstrapRequest';
import { RelayHostLocalChecklistStep } from '@/components/onboarding/checklists/relayHostLocal/RelayHostLocalChecklistStep';
import { RemoteSshChecklistStep, type RemoteSshCompletion } from '@/components/onboarding/checklists/remoteSsh/RemoteSshChecklistStep';
import { HOMES_ADD_SETTINGS } from '@/components/settings/server/serverSettings';
import { SettingAnchor } from '@/components/settings/shell/SettingRow';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';
import type { ServerProfile } from '@/sync/domains/server/serverProfiles';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { canSetUpPersonalHomeOverSsh } from '@/sync/domains/server/setup/setupSurfacePolicy';
import { t } from '@/text';

import { StepFieldHelp } from '@/components/onboarding/unauthShell/StepFormParts';

import type { JourneyPanePrimary } from '../journeys/alreadyUse/journeyPaneKit';
import type { ServerHomePlace } from './addHomeFlowModel';

type Where = ServerHomePlace;
const BOTH_PLACES: readonly ServerHomePlace[] = Object.freeze(['thisComputer', 'ssh']);
const THIS_COMPUTER: readonly ServerHomePlace[] = Object.freeze(['thisComputer']);
const SSH_ONLY: readonly ServerHomePlace[] = Object.freeze(['ssh']);
const NO_PLACE: readonly ServerHomePlace[] = Object.freeze([]);

/**
 * Where this computer may set a Home up. Admission owns whether it can host one here (the Personal Home bootstrap);
 * when it can't, SSH is the only place left, so the choice between two places goes away rather than leading to a
 * dead button.
 */
export function useServerHomePlaces(): readonly ServerHomePlace[] {
    const here = useRequestPersonalHomeBootstrap() != null;
    const overSsh = canSetUpPersonalHomeOverSsh();
    return here && overSsh ? BOTH_PLACES : here ? THIS_COMPUTER : overSsh ? SSH_ONLY : NO_PLACE;
}

/**
 * "Set up a Home on a server" (desktop app): run a Home on this computer or on a server over SSH, with
 * the Personal Home bootstrap or the SSH host runner. Local setup opens the full bootstrap on Home;
 * SSH setup hands on the Home it made, saved on this device, to be signed in to.
 */
export function ServerHomePane(props: Readonly<{
    testID: string;
    /** The Home made over SSH, and what its own set-up can still do on that machine (phone reach). */
    onHomeReady: (home: ServerProfile, completion: RemoteSshCompletion) => void;
    /** First start: a Home made here returns to the wizard, which asks next how a phone should reach it. */
    firstRun?: boolean;
    /** A host that moves on by its own primary once an SSH set-up is done. */
    onSetupAdvance?: () => void;
    /** The place, chosen by the host (the Add a Home sheet's row); absent, the pane offers both places it admits. */
    where?: ServerHomePlace;
    /** A host with its own footer draws the step's primary there; the pane then draws none. */
    onPrimaryChange?: (primary: JourneyPanePrimary | null) => void;
    /** A host that draws the head takes an SSH set-up's step heading here, once it leaves its first form. */
    onSetupHeadingChange?: (heading: Readonly<{ title: string; subtitle: string }> | null) => void;
    /** A host's Back for an SSH set-up's later forms (its checks step back to the connection form). */
    onSetupBackChange?: (back: Readonly<{ hidden?: boolean; onPress?: () => void }> | null) => void;
    onSetupSkipChange?: React.ComponentProps<typeof RemoteSshChecklistStep>['onWizardSkipChange'];
}>) {
    const bootstrap = useRequestPersonalHomeBootstrap();
    const places = useServerHomePlaces();
    const canCreateHere = places.includes('thisComputer');
    const { executeValue, ready, requiresAction, runSignedOutDraft } = useLocalRuntimeActionExecution();
    const { firstRun } = props;
    const startLocal = React.useCallback(async () => {
        if (!requiresAction && bootstrap) {
            await runSignedOutDraft(async () => bootstrap(firstRun ? 'first-run' : undefined));
            return;
        }
        await executeValue(PERSONAL_HOME_CREATE_ACTION_ID_V1, { method: 'this_computer' }, { confirmed: true });
    }, [bootstrap, executeValue, firstRun, requiresAction, runSignedOutDraft]);
    const startSsh = React.useCallback<NonNullable<React.ComponentProps<typeof RemoteSshChecklistStep>['startPersonalHome']>>(async (
        input, personalHomeSshDraftSecrets,
    ) => {
        const outcome = PersonalHomeCreateOutputSchema.parse(await executeValue(PERSONAL_HOME_CREATE_ACTION_ID_V1, input, {
            confirmed: true, executorOptions: { personalHomeSshDraftSecrets },
        }));
        if (outcome.status !== 'task_started') throw new Error('personal_home_setup_unavailable');
        return outcome.taskId;
    }, [executeValue]);
    const canCreateOverSsh = places.includes('ssh');
    const [chosen, setWhere] = React.useState<Where>('thisComputer');
    const placed = props.where !== undefined;
    const where: Where = props.where ?? (canCreateHere && canCreateOverSsh ? chosen : canCreateHere ? 'thisComputer' : 'ssh');
    const [ownPrimary, setOwnPrimary] = React.useState<JourneyPanePrimary | null>(null);
    const { onPrimaryChange } = props;
    // The checklists publish their primary; the host's footer takes it when there is one, else the pane draws it.
    const setPrimary = onPrimaryChange ?? setOwnPrimary;
    const primary = onPrimaryChange ? null : ownPrimary;
    const tabs = React.useMemo((): ReadonlyArray<SegmentedTab<Where>> => [
        { id: 'thisComputer', label: t('addFlows.pathThisComputerTitle') },
        { id: 'ssh', label: t('addFlows.pathSshTitle') },
    ], []);
    const { onHomeReady } = props;
    const styles = stylesheet;

    return (
        <SettingAnchor setting={HOMES_ADD_SETTINGS.settings.createPersonalHome}>
            <View testID={props.testID} style={styles.pane}>
                {/* The chosen path card already names this pane; the pane opens on where it runs. */}
                {placed ? null : canCreateHere && canCreateOverSsh ? (
                    <SegmentedTabBar
                        tabs={tabs}
                        activeTabId={where}
                        onSelectTab={(next) => { setPrimary(null); setWhere(next); }}
                        testIDPrefix={`${props.testID}.where`}
                        segmentSizing="content"
                        role="radiogroup"
                    />
                ) : !canCreateHere ? <OrganizationPolicyFieldNotice field="personalHome" /> : null}
                {/* A placed pane's row already says what the place means. */}
                {placed ? null : <StepFieldHelp>
                    {where === 'thisComputer' ? t('setupOnboarding.personalHomeOfferSubtitle') : t('homesJourneys.addServerHomeSubtitle')}
                </StepFieldHelp>}
                {where === 'thisComputer' ? (
                    <RelayHostLocalChecklistStep
                        testID={`${props.testID}.thisComputer`}
                        onStart={ready ? startLocal : null}
                        onWizardPrimaryChange={setPrimary}
                    />
                ) : placed || canCreateOverSsh ? (
                    <RemoteSshChecklistStep
                        testID={`${props.testID}.ssh`}
                        mode="remoteRelayHost"
                        relayUrl={getActiveServerSnapshot().serverUrl ?? ''}
                        initialInstallRelayRuntime
                        startPersonalHome={requiresAction && !firstRun ? startSsh : undefined}
                        onWizardPrimaryChange={setPrimary}
                        onHeadingChange={props.onSetupHeadingChange}
                        onWizardBackChange={props.onSetupBackChange}
                        onWizardSkipChange={props.onSetupSkipChange}
                        onRequestAdvance={props.onSetupAdvance}
                        onCompleted={(payload) => {
                            if (payload.home) onHomeReady(payload.home, payload);
                        }}
                    />
                ) : null}
                {primary ? (
                    <View style={styles.actions}>
                        <RoundButton
                            testID={`${props.testID}.primary`}
                            size="small"
                            title={primary.label}
                            disabled={primary.disabled}
                            action={async () => { await primary.onPress(); }}
                        />
                    </View>
                ) : null}
            </View>
        </SettingAnchor>
    );
}

const stylesheet = StyleSheet.create((theme) => ({
    pane: {
        gap: theme.space.s16,
        minWidth: 0,
    },
    actions: {
        flexDirection: 'row',
        justifyContent: 'flex-start',
    },
}));
