import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { readSessionCrewRowTitleV1, type SessionCrewRowV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readAuthoredCrewRowV1, type CrewRowV1 } from '@happier-dev/protocol/sessions';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { Modal } from '@/modal';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { CrewEditField } from '@/components/settings/crews/CrewEditField';
import { crewRoleChoices, CrewRowProblem } from '@/components/settings/crews/CrewRosterRow';
import { crewRoleProblem, crewRoleProblemText, crewRowTitle } from '@/components/settings/crews/crewRowPresentation';
import { CrewRowSetupField } from '@/components/settings/crews/CrewRowSetupField';
import { useSaveLaunchProfile, type LaunchProfileSaveRefusal } from '@/components/profiles/edit/useSaveLaunchProfile';
import { LaunchProfileSaveNotice } from '@/components/settings/profiles/LaunchProfileSaveNotice';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Text } from '@/components/ui/text/Text';
import type { CustomModalInjectedProps } from '@/modal';
import { useModalCardChrome } from '@/modal/components/card/useModalCardChrome';
import { randomUUID } from '@/platform/randomUUID';
import { describeRolePurpose, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';

export type SessionCrewRowSheetInput = Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    as: CrewRowV1['as'];
    /** The row to change; absent, a new one is added. */
    row?: SessionCrewRowV1;
    hasChildren?: boolean;
    /** Opens with the row's own Setup unfolded, for a start that needs something there. */
    opensSetup?: boolean;
    /** Whom a new row stands under; without a `rowId` that is the Session itself. */
    under?: Readonly<{ name: string; rowId?: string }>;
    /** Roles this Session's rows already use: using one again needs a name of its own. */
    usedRoleIds: readonly string[];
}>;

const NO_ROLE = 'no-role';
const roleChoiceId = (roleId: string) => `role:${roleId}`;

/** Adds one Session or Subagent to this Session's own list, or changes one of its rows. A saved Crew stays as it is. */
export function SessionCrewRowSheet(props: CustomModalInjectedProps & SessionCrewRowSheetInput) {
    const { as, scope } = props;
    const catalog = useRoleCatalog(scope.serverId);
    const { row: existing } = props;
    const [row, setRow] = React.useState<CrewRowV1>(() => existing ? readAuthoredCrewRowV1(existing) : { rowId: randomUUID(), as, job: '', parentRowId: props.under?.rowId });
    const [customAgent, setCustomAgent] = React.useState(props.opensSetup === true && existing?.setup?.kind === 'custom');
    const [saving, setSaving] = React.useState(false);
    const [presetRefusal, setPresetRefusal] = React.useState<LaunchProfileSaveRefusal | null>(null);
    const savePreset = useSaveLaunchProfile({ scope, onRefusal: setPresetRefusal });
    const add = t(as === 'session' ? 'crews.addSession' : 'crews.addSubagent');
    const title = existing ? readSessionCrewRowTitleV1(existing) : props.under
        ? t(as === 'session' ? 'crews.addSessionUnder' : 'crews.addSubagentUnder', { name: props.under.name }) : add;
    const chrome = React.useMemo(() => ({ kind: 'card' as const, title, phonePresentation: 'sheet' as const }), [title]);
    useModalCardChrome(props.setChrome, chrome);

    const role = catalog.entries.find(entry => entry.roleId === row.roleId);
    const roleProblem = crewRoleProblem(row, role, catalog.status);
    const change = (next: Partial<CrewRowV1>) => setRow(current => ({ ...current, ...next }));
    const needsName = !row.roleId || (row.roleId !== existing?.roleId && props.usedRoleIds.includes(row.roleId));
    const write = async (result: ReturnType<typeof roleActions.setSessionCrewRow>) => {
        setSaving(true);
        const saved = await result;
        setSaving(false);
        if (saved.ok) {
            props.onClose();
        } else {
            const title = t('crews.saveFailed');
            const reason = presentActionExecutionFailure(saved, title).reason;
            await Modal.alertAsync(title, reason === title ? undefined : reason);
        }
    };
    const save = () => {
        // The Session allocates a new row's id when it admits the edit.
        const { rowId: _draftId, ...draft } = row;
        return write(roleActions.setSessionCrewRow(props.sessionId, existing ? row : draft, { serverId: scope.serverId }));
    };
    return (
        <ScrollView testID="session-crew-row" contentContainerStyle={styles.body}>
            <View>
                <Text variant="label">{t('crews.role')}</Text>
                <ValueFieldSelect testID="session-crew-row.role" label={t('crews.role')} fill
                    items={[{ id: NO_ROLE, title: t('crews.noRole'), subtitle: t('crews.noRoleHint') },
                        ...crewRoleChoices(catalog.entries, as).map(({ entry, ...choice }) => ({ ...choice, subtitle: describeRolePurpose(entry.role) }))]}
                    selectedId={row.roleId ? roleChoiceId(row.roleId) : NO_ROLE}
                    // The field names the Role, never the row that lost it.
                    selectedLabel={row.roleId && !role ? crewRowTitle({ roleId: row.roleId }, role, catalog.status) : undefined}
                    invalid={roleProblem !== null}
                    searchPlaceholder={t('roles.rail.searchPlaceholder')}
                    onSelect={id => change({ roleId: catalog.entries.find(entry => roleChoiceId(entry.roleId) === id)?.roleId })} />
                {roleProblem ? <CrewRowProblem testID="session-crew-row.roleProblem" text={crewRoleProblemText(roleProblem, role, false)} /> : null}
            </View>
            <View>
                <CrewEditField testID="session-crew-row.name" label={needsName ? t('crews.rowName') : `${t('crews.rowName')} · ${t('crews.optional')}`}
                    value={row.label ?? ''} placeholder={role ? roleDisplayName(role.role) : undefined}
                    onDraftChange={label => change({ label: label.trim() || undefined })} />
                {needsName && row.roleId ? <Text variant="meta" style={styles.secondary}>{t('crews.labelRepeatedRole')}</Text> : null}
            </View>
            <View>
                <Text variant="label">{t('crews.setup')}</Text>
                <CrewRowSetupField row={row} role={role} scope={scope} lead={false} hasChildren={props.hasChildren ?? false} startedBySession
                    editing={customAgent} onEditingChange={setCustomAgent} onSelect={setup => change({ setup })}
                    onSavePreset={async preset => {
                        setPresetRefusal(null);
                        const saved = await savePreset(preset);
                        if (saved) change({ setup: { kind: 'preset', presetId: saved.profile.id, presetName: saved.profile.name } });
                        return saved !== null;
                    }} />
                {presetRefusal ? <LaunchProfileSaveNotice testID="session-crew-row.presetFailure" refusal={presetRefusal} /> : null}
            </View>
            <CrewEditField testID="session-crew-row.job" label={t(as === 'subagent' ? 'crews.useFor' : 'crews.job')} value={row.job}
                placeholder={t('crews.jobPlaceholder')} onDraftChange={job => change({ job })} />
            <CrewEditField testID="session-crew-row.instructions"
                label={role ? `${t(as === 'subagent' ? 'crews.alsoForSubagent' : 'crews.alsoForCrew')} · ${t('crews.optional')}` : t('roles.settings.instructionsTitle')}
                value={row.instructions ?? ''} multiline monospace={!role} onDraftChange={instructions => change({ instructions: instructions || undefined })} />
            <View style={styles.actions}>
                {existing ? <View style={styles.remove}>
                    <RoundButton testID="session-crew-row.remove" size="small" display="destructive" title={t('common.remove')} disabled={saving}
                        onPress={() => { void write(roleActions.removeSessionCrewRow(props.sessionId, existing.rowId, { serverId: scope.serverId })); }} />
                </View> : null}
                <RoundButton size="small" display="secondary" title={t('common.cancel')} disabled={saving} onPress={props.onClose} />
                <RoundButton testID="session-crew-row.save" size="small" title={existing ? t('common.save') : add}
                    disabled={saving || (needsName && !row.label)} onPress={() => { void save(); }} />
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    body: { padding: theme.space.s16, gap: theme.space.s12 },
    secondary: { color: theme.colors.text.secondary },
    remove: { marginRight: 'auto' },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
