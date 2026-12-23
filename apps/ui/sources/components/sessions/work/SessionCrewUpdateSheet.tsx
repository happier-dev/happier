import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { prepareCrewUpdateV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';
import type { SessionCrewRosterV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { createCrewEditorActions, type CrewActionFailure } from '@/components/settings/crews/crewEditorActions';
import { readCrewOwnership } from '@/components/settings/crews/crewOwnerGroups';
import { crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { useCrewDetail } from '@/components/settings/crews/useCrewCollection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { AttentionBanner } from '@/components/ui/lists/AttentionBanner';
import { Item } from '@/components/ui/lists/Item';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export type SessionCrewUpdateInput = Readonly<{
    /** The session whose saved edits the update acknowledges (`crews.update` operand). */
    sessionId: string;
    scope: ServerAccountScope;
    roster: SessionCrewRosterV1;
    source: Readonly<{ crewId: string; crewName: string }>;
    /** Saved. `acknowledged` is false when the Crew was saved but this session could not clear those edits. */
    onUpdated: (name: string, acknowledged: boolean) => void;
    /** Save as a new crew: the Crew page as a draft with these changes in it. */
    onCopy: () => void;
}>;

type UpdateState = 'idle' | 'saving' | CrewActionFailure;

/**
 * "Update Release crew?" (lab updateCrew:sum): each agent once as new, changed (with what it replaces) or removed,
 * applied by `rowId` to the Crew as this summary read it, through one `crews.update` checked against that revision.
 */
export function SessionCrewUpdateSheet(props: CustomModalInjectedProps & SessionCrewUpdateInput) {
    const { execute, ready } = useMountedActionExecution(props.scope);
    const api = React.useMemo(() => createCrewEditorActions(execute), [execute]);
    const { result, retry } = useCrewDetail(api, props.source.crewId, ready);
    const catalog = useRoleCatalog(props.scope.serverId);
    const roles = React.useMemo(() => new Map(catalog.entries.map(entry => [entry.roleId, entry])), [catalog.entries]);
    const [state, setState] = React.useState<UpdateState>('idle');
    const opened = result?.ok ? result.value : null;
    const reviewed = React.useMemo(() => opened ? prepareCrewUpdateV1({ roster: props.roster, crew: opened.crew, revision: opened.revision })
        : null, [opened, props.roster]);
    const name = opened?.crew.name ?? props.source.crewName;
    const chrome = React.useMemo(() => ({ kind: 'card' as const, title: t('crews.updateTitle', { name }), phonePresentation: 'sheet' as const }), [name]);
    useModalCardChrome(props.setChrome, chrome);

    const update = async () => {
        if (!reviewed || state === 'saving') return;
        setState('saving');
        const saved = await api.update(props.source.crewId, reviewed.expectedRevision, reviewed.crew, {
            sessionId: props.sessionId, editedRowIds: reviewed.saved.map(row => row.rowId),
        });
        if (!saved.ok) { setState(saved); return; }
        props.onUpdated(name, saved.value.sessionEditAcknowledged !== false);
        props.onClose();
    };
    const copy = () => { props.onCopy(); props.onClose(); };
    if (result === null) return <SurfaceStateCard kind="loading" title={t('common.loading')} testID="session-crew-update-loading" />;
    if (!result.ok) return (
        <SurfaceStateCard kind="error" title={presentActionExecutionFailure(result, t('crews.loadFailed')).reason}
            testID="session-crew-update-load-failed" action={{ label: t('common.retry'), onPress: retry }} />
    );
    const failure = typeof state === 'object' ? state : null;
    const team = opened !== null && readCrewOwnership(opened).teamId !== null;
    return (
        <ScrollView testID="session-crew-update-sheet" contentContainerStyle={styles.body}>
            <Text variant="body" style={styles.secondary}>{t(team ? 'crews.updateTeamDescription' : 'crews.updateDescription')}</Text>
            {reviewed?.changedSinceStart ? <AttentionBanner testID="session-crew-update-changed" tone="warning" placement="inline" title={t('crews.changedSinceStart')} /> : null}
            <View>
                {reviewed?.changes.map(change => {
                    const row = change.kind === 'removed' ? change.previous : change.row;
                    return <Item key={change.rowId} testID={`session-crew-update-row:${change.rowId}`} mode="info" density="compact"
                        title={crewRowTitle(row, roles.get(row.roleId ?? ''), catalog.status)} quietTitle={change.kind === 'removed'}
                        titleStyle={change.kind === 'removed' ? styles.removed : undefined}
                        subtitle={change.kind === 'changed' ? describeChange(change.previous, change.row) : row.job}
                        detail={change.kind === 'new' ? t(row.as === 'subagent' ? 'crews.changeNewSubagent' : 'crews.changeNewSession')
                            : t(change.kind === 'changed' ? 'crews.changeChanged' : 'crews.changeRemoved')} />;
                })}
            </View>
            <Text variant="meta" style={styles.secondary}>{t('crews.updateFootnote')}</Text>
            {failure ? <AttentionBanner testID="session-crew-update-failed" tone="danger" placement="inline" announce="alert"
                title={failure.errorCode === 'version_mismatch' ? t('crews.conflict') : presentActionExecutionFailure(failure, t('crews.saveFailed')).reason} /> : null}
            <View style={styles.actions}>
                <RoundButton testID="session-crew-update-copy" size="small" display="secondary" title={t('crews.saveAsNew')} onPress={copy} />
                <View style={styles.end}>
                    <RoundButton size="small" display="secondary" title={t('common.cancel')} disabled={state === 'saving'} onPress={props.onClose} />
                    {failure?.errorCode === 'version_mismatch'
                        ? <RoundButton size="small" title={t('crews.reviewAgain')} onPress={() => { retry(); setState('idle'); }} />
                        : <RoundButton testID="session-crew-update-confirm" size="small" title={t('crews.updateCrew')}
                            disabled={state === 'saving' || !reviewed || reviewed.changes.length === 0} onPress={() => { void update(); }} />}
                </View>
            </View>
        </ScrollView>
    );
}

function setupName(row: CrewRowV1): string | null {
    const setup = row.setup;
    return !setup ? null : setup.kind === 'preset' ? setup.presetName : setup.kind === 'crew' ? setup.crewName : t('crews.customSetup');
}

/** What a changed row replaces, in one line ("Runs on Gemini 3.5 Pro, was GPT-6 Sol"). */
function describeChange(previous: CrewRowV1, row: CrewRowV1): string {
    const before = setupName(previous);
    const after = setupName(row);
    if (before !== after) return t('crews.changeWas', { now: after ?? t('crews.roleDefault'), was: before ?? t('crews.roleDefault') });
    if (previous.job !== row.job) return t('crews.changeWas', { now: row.job, was: previous.job });
    return row.job;
}

const styles = StyleSheet.create(theme => ({
    body: { padding: theme.space.s16, gap: theme.space.s12 },
    secondary: { color: theme.colors.text.secondary },
    removed: { textDecorationLine: 'line-through' },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    end: { flexDirection: 'row', gap: theme.space.s8, marginLeft: 'auto' },
}));
