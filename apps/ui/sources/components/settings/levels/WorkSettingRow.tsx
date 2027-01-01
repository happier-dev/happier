import * as React from 'react';
import type { ScrollView } from 'react-native';
import type { LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { readRoleOwnership, listRolesByOrigin } from '@/components/roles/catalog/roleOrigins';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { AnchoredRows } from '@/components/settings/shell/SettingRow';
import { useLeveledSetting, type LeveledSettingPlace } from '@/hooks/settings/useLeveledSetting';
import { roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { t, type TranslationKeyNoParams } from '@/text';

import { LeveledSettingRow } from './LeveledSettingRow';
import type { LeveledSettingWords } from './leveledSettingWords';
import { WORK_SETTINGS, type WorkSettingId } from './offeredLeveledSettings';

type RowProps<Id extends WorkSettingId> = Readonly<{
    id: Id; testID: string; place: LeveledSettingPlace; shared?: boolean; projectName?: string;
    onApprovalPending?: Parameters<typeof useLeveledSetting>[2]; popoverBoundaryRef?: React.RefObject<ScrollView | null>;
    /** A page with its own control for this setting brings that, and what stands right below its row. */
    own?: Readonly<{
        title?: TranslationKeyNoParams;
        description?: TranslationKeyNoParams;
        /** Shorter words where the title already says what they are about. */
        words?: LeveledSettingWords<LeveledSettingValueV1<Id>>;
        control: (value: LeveledSettingValueV1<Id>, choose: (value: LeveledSettingValueV1<Id>) => void) => RowPresentation<Id>['control'];
        /** Without `choose` nobody can change it here. */
        after?: (value: LeveledSettingValueV1<Id>, choose: ((value: LeveledSettingValueV1<Id>) => void) | null) => readonly React.ReactNode[];
    }>;
}>;
type RowPresentation<Id extends WorkSettingId> = React.ComponentProps<typeof LeveledSettingRow<LeveledSettingValueV1<Id>>>;

/** One work setting on any page that can hold it: Me, a Project, a Team, a Group or the Home. */
export function WorkSettingRow<Id extends WorkSettingId>(props: RowProps<Id>) {
    const { options, words } = WORK_SETTINGS[props.id];
    if (!options || !words) return <CoordinatorRoleRow {...props} id="coordinationCoordinatorRoleId" own={undefined} />;
    return <ChoicesRow<Id> {...props} options={options} words={words} />;
}

function ChoicesRow<Id extends WorkSettingId>(props: RowProps<Id> & Pick<RowPresentation<Id>, 'options' | 'words'>) {
    const state = useLeveledSetting(props.id, props.place, props.onApprovalPending);
    const picked = React.useRef<LeveledSettingValueV1<Id> | null>(null);
    const { own } = props;
    if (!own || state.status !== 'ready' || state.counts.status !== 'available') return <Row<Id> {...props} words={own?.words ?? props.words} state={state} />;
    // A press shows at once; it goes back when it couldn't be saved.
    if (!state.saving) picked.current = null;
    const value = state.saving && picked.current !== null ? picked.current : state.counts.value;
    const choose = state.canEdit ? (next: LeveledSettingValueV1<Id>) => {
        picked.current = next;
        void state.choose(next);
    } : null;
    return <AnchoredRows>
        <Row<Id> {...props} words={own.words ?? props.words} state={state} control={choose ? own.control(value, choose) : undefined} />
        {own.after?.(value, choose)}
    </AnchoredRows>;
}

function Row<Id extends WorkSettingId>(props: RowProps<Id> & Omit<RowPresentation<Id>, 'title' | 'subtitle'>) {
    const { id, place: _place, onApprovalPending: _onApprovalPending, own, ...row } = props;
    return <LeveledSettingRow<LeveledSettingValueV1<Id>> {...row} title={t(own?.title ?? WORK_SETTINGS[id].title)} subtitle={t(own?.description ?? WORK_SETTINGS[id].description)} />;
}

/** The Role a new coordinator starts with, from the same Role catalog every Role picker reads. */
function CoordinatorRoleRow(props: RowProps<'coordinationCoordinatorRoleId'>) {
    const state = useLeveledSetting(props.id, props.place, props.onApprovalPending);
    const catalog = useRoleCatalog();
    const mark = useRoleMark();
    const { entries, status } = catalog;
    const find = (roleId: string) => entries.find(entry => entry.roleId === roleId);
    const personal = props.place.kind === 'me' || props.place.kind === 'project' && props.place.scope === 'personal';
    // What everybody starts with can only be a Role everybody has: never one that is mine alone.
    const forEverybody = (entry: typeof entries[number]) => entry.source === 'built_in' || entry.source === 'plugin'
        || state.team != null && readRoleOwnership(entry).teamId === state.team.teamId;
    const offered = entries.filter(entry => entry.role.enabled && (personal || forEverybody(entry)));
    const name = (roleId: string) => {
        const entry = find(roleId);
        return entry ? roleDisplayName(entry.role) : t(status === 'loading' ? 'common.loading' : status === 'failed' ? 'common.unavailable' : 'leveledSettings.roleGone');
    };
    const words: LeveledSettingWords<string> = { field: name, short: name };
    const markOf = (roleId: string, size: number) => {
        const entry = find(roleId);
        return entry ? mark(entry.role, size, roleId) : undefined;
    };
    return <Row<'coordinationCoordinatorRoleId'> {...props} state={state} words={words} mark={roleId => markOf(roleId, 16)}
        options={listRolesByOrigin(offered).map(({ entry, category }) => ({ id: entry.roleId, value: entry.roleId, category, icon: markOf(entry.roleId, 20) }))}
        optionsFailure={status === 'failed' ? { title: t('roles.settings.loadFailed'), retry: catalog.refresh } : null} />;
}
