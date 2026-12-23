import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { CrewRowV1 } from '@happier-dev/protocol/sessions';

import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { settleSessionRoleWrite } from '@/components/roles/session/sessionRole';
import { CrewEditField } from '@/components/settings/crews/CrewEditField';
import { acceptsCrewRole } from '@/components/settings/crews/CrewRosterRow';
import { CrewRowSetupField } from '@/components/settings/crews/CrewRowSetupField';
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

export type SessionCrewAddRowInput = Readonly<{
    sessionId: string;
    scope: ServerAccountScope;
    as: CrewRowV1['as'];
    /** Roles this Session's rows already use: using one again needs a name of its own. */
    usedRoleIds: readonly string[];
}>;

const NO_ROLE = 'no-role';
const roleChoiceId = (roleId: string) => `role:${roleId}`;

/** Adds one Session or Subagent to this Session's own list. It changes this Session only, never a saved Crew. */
export function SessionCrewAddRowSheet(props: CustomModalInjectedProps & SessionCrewAddRowInput) {
    const { as, scope } = props;
    const catalog = useRoleCatalog(scope.serverId);
    const [row, setRow] = React.useState<CrewRowV1>(() => ({ rowId: randomUUID(), as, job: '' }));
    const [customAgent, setCustomAgent] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const title = t(as === 'session' ? 'crews.addSession' : 'crews.addSubagent');
    const chrome = React.useMemo(() => ({ kind: 'card' as const, title, phonePresentation: 'sheet' as const }), [title]);
    useModalCardChrome(props.setChrome, chrome);

    const role = catalog.entries.find(entry => entry.roleId === row.roleId);
    const change = (next: Partial<CrewRowV1>) => setRow(current => ({ ...current, ...next }));
    const needsName = !row.roleId || props.usedRoleIds.includes(row.roleId);
    const add = async () => {
        setSaving(true);
        // The Session allocates the row's id when it admits the edit.
        const { rowId: _draftId, ...draft } = row;
        const saved = await settleSessionRoleWrite(await roleActions.setSessionCrewRow(props.sessionId, draft, { serverId: scope.serverId }));
        setSaving(false);
        if (saved) props.onClose();
    };
    return (
        <ScrollView testID="session-crew-add-row" contentContainerStyle={styles.body}>
            <View>
                <Text variant="label">{t('crews.role')}</Text>
                <ValueFieldSelect testID="session-crew-add-row.role" label={t('crews.role')} fill
                    items={[...catalog.entries.filter(entry => acceptsCrewRole(entry, as)).map(entry => ({
                        id: roleChoiceId(entry.roleId), title: roleDisplayName(entry.role), subtitle: describeRolePurpose(entry.role),
                    })), { id: NO_ROLE, title: t('crews.noRole'), subtitle: t('crews.noRoleHint') }]}
                    selectedId={row.roleId ? roleChoiceId(row.roleId) : NO_ROLE}
                    searchPlaceholder={t('roles.rail.searchPlaceholder')}
                    onSelect={id => change({ roleId: catalog.entries.find(entry => roleChoiceId(entry.roleId) === id)?.roleId })} />
            </View>
            <View>
                <CrewEditField testID="session-crew-add-row.name" label={needsName ? t('crews.rowName') : `${t('crews.rowName')} · ${t('crews.optional')}`}
                    value={row.label ?? ''} placeholder={role ? roleDisplayName(role.role) : undefined}
                    onDraftChange={label => change({ label: label.trim() || undefined })} />
                {needsName && row.roleId ? <Text variant="meta" style={styles.secondary}>{t('crews.labelRepeatedRole')}</Text> : null}
            </View>
            <View>
                <Text variant="label">{t('crews.setup')}</Text>
                <CrewRowSetupField row={row} role={role} scope={scope} lead={false} hasChildren={false}
                    editing={customAgent} onEditingChange={setCustomAgent} onSelect={setup => change({ setup })} />
            </View>
            <CrewEditField testID="session-crew-add-row.job" label={t(as === 'subagent' ? 'crews.useFor' : 'crews.job')} value={row.job}
                placeholder={t('crews.jobPlaceholder')} onDraftChange={job => change({ job })} />
            {row.roleId ? null : <CrewEditField testID="session-crew-add-row.instructions" label={t('roles.settings.instructionsTitle')}
                value={row.instructions ?? ''} multiline monospace onDraftChange={instructions => change({ instructions: instructions || undefined })} />}
            <View style={styles.actions}>
                <RoundButton size="small" display="secondary" title={t('common.cancel')} disabled={saving} onPress={props.onClose} />
                <RoundButton testID="session-crew-add-row.add" size="small" title={title}
                    disabled={saving || customAgent || (needsName && !row.label)} onPress={() => { void add(); }} />
            </View>
        </ScrollView>
    );
}

const styles = StyleSheet.create(theme => ({
    body: { padding: theme.space.s16, gap: theme.space.s12 },
    secondary: { color: theme.colors.text.secondary },
    actions: { flexDirection: 'row', justifyContent: 'flex-end', gap: theme.space.s8 },
}));
