import * as React from 'react';
import { ScrollView, View } from 'react-native';
import type { SessionDirectoryIntentV1 } from '@happier-dev/protocol/sessions/creation/sessionDirectoryIntentV1';
import { StyleSheet } from 'react-native-unistyles';
import { SessionAuthoringControls } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';
import { AgentInputSelectionListPopover } from '@/components/sessions/agentInput/components/AgentInputSelectionListPopover';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemLoadStateRows } from '@/components/ui/lists/ItemLoadStateRows';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { SidePaneInspectorSections } from '@/components/ui/lists/SidePaneInspectorSections';
import { FieldCardRowsContext } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { t } from '@/text';
import { resolveMachineAvailabilityReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';
import { Typography } from '@/constants/Typography';
import { SESSION_FOLDER_SELECTION_ROOT_ID, buildSessionFolderSelectionSections, resolveSessionFolderSelectionLabel } from '@/components/sessions/organization/sessionFolderSelectionOptions';
import type { SessionServerStartDraftSeed } from './serverStartDraftComposer';
import type { SessionServerStartDraftRecipe } from './useSessionServerStartDraftRecipe';
import { SessionPlacementChips } from './placement/SessionPlacementChips';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { SESSION_COMPOSER_CHIP_FIELDS } from './sessionComposerChipFields';

export { SESSION_COMPOSER_CHIP_FIELDS } from './sessionComposerChipFields';

/** The recipe fields this composer edits through the Session-owned authoring controls, in reading order. */
const AGENT_FIELDS: readonly SessionAuthoringFieldId[] = [
    'agentTarget', 'modelSelection', 'acpSessionModeId', 'sessionConfigOptionOverrides', 'permissionMode', 'profileId', 'approvalProfileId',
];
const TOOL_FIELDS: readonly SessionAuthoringFieldId[] = [
    'capabilitySelection', 'connectedServices', 'unlistedTools', 'allowedTools',
];

const CHIP_FIELDS = SESSION_COMPOSER_CHIP_FIELDS;
/** The Custom agent editor also sets the agent's tools, as a Crew row's does. */
const CUSTOM_AGENT_CHIP_FIELDS: readonly SessionAuthoringFieldId[] = [...CHIP_FIELDS, 'capabilitySelection'];

/**
 * The same Session-owned fields inside an inline editor or its returning sheet. `chips` shows them as
 * a new Session's composer does: the shared authoring chips, then New Session's Machine and folder chips;
 * choosing another Machine there hands the move to `onMoveMachine`, since the recipe belongs to a Machine.
 * `fields` keeps the same Machine and folder chips above its rows.
 */
export function SessionServerStartDraftComposerBody(props: Readonly<{
    seed: SessionServerStartDraftSeed;
    model: SessionServerStartDraftRecipe;
    presentation?: 'fields' | 'chips';
    showPlacement?: boolean;
    /** The chips stand in the Custom agent editor's frame: its inset is theirs, and they set the agent's tools too. */
    customAgent?: boolean;
    onMoveMachine?: (machineId: string, directoryIntent: SessionDirectoryIntentV1 | undefined) => void;
}>) {
    const machineCatalogReason = resolveRecipeCatalogMachineReason(props.model.facts.agentCatalog.failureReason);
    const showPlacementWarning = !props.model.machineReady && !machineCatalogReason;
    if (props.presentation === 'chips') return <ComposerChips model={props.model} onMoveMachine={props.onMoveMachine} customAgent={props.customAgent}
        showPlacement={props.showPlacement !== false} machineCatalogReason={machineCatalogReason} showPlacementWarning={showPlacementWarning} />;
    return <ComposerFields seed={props.seed} model={props.model}
        machineCatalogReason={machineCatalogReason} showPlacementWarning={showPlacementWarning} />;
}

/** The recipe's folder through the shared folder chip: a typed or picked path, no folder, or a saved project. */
function useRecipeFolderChoice(model: SessionServerStartDraftRecipe) {
    const { changeDirectoryIntent, setSelectedCandidateIndex, placementRows } = model;
    const changeDirectory = React.useCallback((path: string) => {
        changeDirectoryIntent({ kind: 'path', path: path.trim() });
    }, [changeDirectoryIntent]);
    const clearDirectory = React.useCallback(() => changeDirectoryIntent({ kind: 'managed' }), [changeDirectoryIntent]);
    const placementCandidates = React.useMemo(() => placementRows.length === 0 ? undefined : {
        rows: placementRows,
        onSelect: (candidate: (typeof placementRows)[number]['candidate']) => {
            const row = placementRows.find((entry) => entry.candidate === candidate);
            if (row) setSelectedCandidateIndex(row.index);
            changeDirectory(candidate.rootPath);
        },
    }, [changeDirectory, placementRows, setSelectedCandidateIndex]);
    return { changeDirectory, clearDirectory, placementCandidates };
}

function RecipeAgentChoiceState({ model, loadingRows, machineCatalogReason }: Readonly<{
    model: SessionServerStartDraftRecipe;
    loadingRows: 1 | 2;
    machineCatalogReason: string | null;
}>) {
    const { phase, failureReason } = model.facts.agentCatalog;
    const testID = 'server-start-draft-agents-status';

    if (phase === 'idle' || phase === 'loading') {
        return <ItemLoadStateRows state={{ kind: 'loading' }} rows={loadingRows} lines={1} accessibilityLabel={t('common.loading')} />;
    }
    if (phase === 'ready') {
        return <SurfaceStateCard kind="empty" size="line" testID={testID} title={t('newSession.recipeComposerNoEligibleAgents')} />;
    }
    if (phase === 'unsupported') {
        return <SurfaceStateCard kind="unavailable" size="line" testID={testID}
            title={t('newSession.actionMethodUnavailable')} diagnosticCode="unsupported" />;
    }

    const retry = model.facts.retryAgentCatalog;
    return <SurfaceStateCard kind="error" size="line" testID={testID}
        title={machineCatalogReason ?? resolveRecipeProjectionFailureTitle(failureReason)} diagnosticCode={failureReason}
        action={retry ? { label: t('common.retry'), testID: 'server-start-draft-agents-retry', onPress: retry } : undefined} />;
}

type RecipeCatalogFailure = SessionServerStartDraftRecipe['facts']['agentCatalog']['failureReason'];

function resolveRecipeCatalogMachineReason(reason: RecipeCatalogFailure): string | null {
    if (reason === 'transport-unavailable' || reason === 'timeout') return t('newSession.daemonRpcUnavailableBody');
    return resolveMachineAvailabilityReasonCopy(reason);
}

function resolveRecipeProjectionFailureTitle(reason: RecipeCatalogFailure): string {
    switch (reason) {
        case 'access-denied':
            return t('errors.permissionDenied');
        case 'authentication-required':
        case 'authentication-unavailable':
            return t('errors.authenticationFailed');
        case 'update-required':
        case 'not-supported':
            return t('newSession.actionMethodUnavailable');
        case 'encryption-unavailable':
        case 'invalid-response':
            return t('errors.unreadableReply');
        default:
            return t('settings.acpCatalogUnavailable');
    }
}

function ComposerChips(props: Readonly<{
    model: SessionServerStartDraftRecipe;
    showPlacement: boolean;
    customAgent?: boolean;
    machineCatalogReason: string | null;
    showPlacementWarning: boolean;
    onMoveMachine?: (machineId: string, directoryIntent: SessionDirectoryIntentV1 | undefined) => void;
}>) {
    const { selectedTarget, machine, directory, directoryIntent, error, facts,
        agentTargets, selection, changeFields, changeField } = props.model;
    const agentsReady = facts.agentCatalog.phase === 'ready' && agentTargets.length > 0;
    const { showPlacementWarning } = props;
    const { onMoveMachine } = props;
    // Another Machine restarts the recipe there (it belongs to a Machine), keeping its folder.
    const moveMachine = React.useCallback((next: Machine) => {
        if (next.id !== selectedTarget.machineId) onMoveMachine?.(next.id, directoryIntent);
    }, [directoryIntent, onMoveMachine, selectedTarget.machineId]);
    const { changeDirectory, clearDirectory, placementCandidates } = useRecipeFolderChoice(props.model);
    return (
        <View testID="server-start-draft-chips" style={[styles.chips, props.customAgent ? styles.chipsFlush : null]}>
            {agentsReady ? (
                // The authoring chips wrap inside this row's width instead of running past its edge (dpRev at 390).
                <View style={styles.authoringChips}>
                    <SessionAuthoringControls
                        presentation="chips"
                        fields={props.customAgent ? CUSTOM_AGENT_CHIP_FIELDS : CHIP_FIELDS}
                        approvalProfileMode="draft"
                        values={selection}
                        facts={facts}
                        onChangeFields={changeFields}
                        onChangeField={changeField}
                        testIDPrefix="server-start-draft-control"
                    />
                </View>
            ) : (
                // Its reason wraps inside the row too, instead of running past the sheet's edge.
                <View style={styles.agentState}>
                    <RecipeAgentChoiceState model={props.model} machineCatalogReason={props.machineCatalogReason} loadingRows={1} />
                </View>
            )}
            {/* Machine and folder are New Session's two chips and pickers (owner 2026-11-12). */}
            {props.showPlacement ? <SessionPlacementChips
                serverId={selectedTarget.serverId}
                machine={machine}
                path={directory}
                {...(onMoveMachine ? { onSelectMachine: moveMachine } : {})}
                onSelectPath={changeDirectory}
                onSelectNoFolder={clearDirectory}
                {...(placementCandidates ? { placementCandidates } : {})}
            /> : null}
            {showPlacementWarning ? (
                <Text testID="server-start-draft-machine-not-ready" style={styles.note}>{t('newSession.recipeComposerMachineNotReady')}</Text>
            ) : null}
            {error ? (
                <Text accessibilityLiveRegion="polite" style={styles.chipError}>
                    {t('newSession.failedToStart')}
                </Text>
            ) : null}
        </View>
    );
}

function ComposerFields(props: Readonly<{
    seed: SessionServerStartDraftSeed;
    model: SessionServerStartDraftRecipe;
    machineCatalogReason: string | null;
    showPlacementWarning: boolean;
}>) {
    const folderAnchorRef = React.useRef<View>(null);
    const { selectedTarget, machine, directory, facts, agentTargets, error,
        selection, changeFields, changeField, organization, folderMenuOpen, setFolderMenuOpen, folderOptions,
        retainedFolderId, folderResolved, folderChoosable, showFolder } = props.model;
    const agentsReady = facts.agentCatalog.phase === 'ready' && agentTargets.length > 0;
    const { showPlacementWarning } = props;
    const [toolsOpen, setToolsOpen] = React.useState(false);
    const { changeDirectory, clearDirectory, placementCandidates } = useRecipeFolderChoice(props.model);
    return (
        // A form wherever it is hosted (a sheet, the composer's To menu): the narrow host's page anatomy (flat
        // sections, one inset, bordered fields), never the menu's grouped look or cards inside a popover.
        <SidePaneInspectorSections>
        {/* One form: every field is its label above a field on the same edge, at one step (lab flows `sel`). */}
        <FieldCardRowsContext.Provider value>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            {/* Who runs it first, then where (lab flows `sel`): the agent's fields lead the recipe. */}
            <ItemGroup>
                <View style={styles.form}>
                {agentsReady ? (
                    <SessionAuthoringControls
                        presentation="fields"
                        fields={AGENT_FIELDS}
                        approvalProfileMode="draft"
                        values={selection}
                        facts={facts}
                        onChangeFields={changeFields}
                        onChangeField={changeField}
                        testIDPrefix="server-start-draft-control"
                    />
                ) : <RecipeAgentChoiceState model={props.model} machineCatalogReason={props.machineCatalogReason} loadingRows={2} />}
            {/* Where the recipe runs: a form row of New Session's Machine and folder fields, as Agent and model
                is one (owner rulings 2026-11-13); a saved project may move the Machine. */}
                <SessionPlacementChips
                    presentation="fields"
                    title={t('workflows.page.sections.whereTitle')}
                    {...(showPlacementWarning ? { subtitle: t('newSession.recipeComposerMachineNotReady') } : {})}
                    rowTestID="server-start-draft-placement"
                    serverId={selectedTarget.serverId}
                    machine={machine}
                    path={directory}
                    onSelectPath={changeDirectory}
                    onSelectNoFolder={clearDirectory}
                    {...(placementCandidates ? { placementCandidates } : {})}
                />
                </View>
            </ItemGroup>
            {/* Where its sessions are listed (the Session organization folder, not the working folder). */}
            {showFolder ? <ItemGroup>
                <View ref={folderAnchorRef} collapsable={false}>
                    <Item
                        testID="server-start-draft-folder"
                        title={t('settingsSession.sessionPlacement.title')}
                        detail={resolveSessionFolderSelectionLabel(retainedFolderId, organization.folderTargets)}
                        subtitle={folderChoosable && folderResolved
                            ? t('settingsSession.sessionPlacement.description')
                            : t('newSession.recipeComposerFolderRetained')}
                        subtitleLines={0}
                        showChevron={folderChoosable}
                        onPress={folderChoosable ? () => setFolderMenuOpen(true) : undefined}
                    />
                    {folderChoosable ? <AgentInputSelectionListPopover
                        testID="server-start-draft-folder-options"
                        anchorRef={folderAnchorRef}
                        anchor="field"
                        phonePresentation="sheet"
                        accessibilityLabel={t('settingsSession.sessionPlacement.title')}
                        open={folderMenuOpen}
                        onRequestClose={() => setFolderMenuOpen(false)}
                        selectedOptionId={retainedFolderId ?? SESSION_FOLDER_SELECTION_ROOT_ID}
                        rootStep={{
                            id: 'server-start-draft-folder',
                            title: t('settingsSession.sessionPlacement.title'),
                            inputPlaceholder: t('sessionsList.moveSheetSearchPlaceholder'),
                            searchAcrossSections: true,
                            sections: buildSessionFolderSelectionSections(folderOptions, option => ({ id: option.id, label: option.label })),
                        }}
                        onSelect={id => {
                            const choice = folderOptions.find(option => option.id === id);
                            if (choice) organization.setFolderId(choice.folderId);
                        }}
                    /> : null}
                </View>
            </ItemGroup> : null}
            {agentsReady ? (
                // Tools are rarely changed for a recipe: one closed disclosure, as in the lab's "Profile and tools".
                <ExpandableItem
                    testID="server-start-draft-tools"
                    expanded={toolsOpen}
                    onExpandedChange={setToolsOpen}
                    showDivider={false}
                    header={({ headerProps }) => (
                        <HappierPressable
                            testID="server-start-draft-tools-header"
                            onPress={headerProps.onPress}
                            accessibilityRole="button"
                            accessibilityLabel={t('settingsSession.toolPolicy.sectionTitle')}
                            expanded={toolsOpen}
                        >
                            <ItemGroup
                                title={t('settingsSession.toolPolicy.sectionTitle')}
                                description={t('settingsSession.toolPolicy.sectionDescription')}
                                action={<DisclosureCaret expanded={toolsOpen} size={14} />}
                                actionLayout="trailing"
                                surface="none"
                            >{null}</ItemGroup>
                        </HappierPressable>
                    )}
                >
                    <ItemGroup headerStyle={styles.toolsGroup}>
                        <SessionAuthoringControls
                            presentation="fields"
                            fields={TOOL_FIELDS}
                            values={selection}
                            facts={facts}
                            onChangeField={changeField}
                            testIDPrefix="server-start-draft-control"
                        />
                    </ItemGroup>
                </ExpandableItem>
            ) : null}
            {error ? (
                <Text accessibilityLiveRegion="polite" style={styles.error}>
                    {t('newSession.failedToStart')}
                </Text>
            ) : null}
        </ScrollView>
        </FieldCardRowsContext.Provider>
        </SidePaneInspectorSections>
    );
}

const styles = StyleSheet.create((theme) => ({
    content: { paddingBottom: theme.space.s16 },
    form: { gap: theme.space.s12 },
    chips: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s6, paddingHorizontal: theme.space.s16, paddingVertical: theme.space.s8 },
    chipsFlush: { paddingHorizontal: 0, paddingVertical: 0 },
    authoringChips: { maxWidth: '100%' },
    agentState: { width: '100%' },
    note: { ...Typography.variant('meta'), color: theme.colors.text.secondary },
    chipError: { ...Typography.variant('meta'), color: theme.colors.state.danger.textForeground },
    toolsGroup: { paddingTop: 0 },
    error: { marginHorizontal: theme.space.s24, marginTop: theme.space.s12, color: theme.colors.state.danger.textForeground },
}));
