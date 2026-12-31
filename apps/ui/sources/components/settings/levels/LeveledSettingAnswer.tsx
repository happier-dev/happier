import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { HappierMaterialPlaneTransfer } from '@happier-dev/plugin-ui/presentation';
import type { LeveledSettingIdV1, LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Text } from '@/components/ui/text/Text';
import type { LeveledSettingState } from '@/hooks/settings/useLeveledSetting';
import { t } from '@/text';

import { LeveledSettingAskAction, type LeveledSettingAsk } from './LeveledSettingAsk';
import { LeveledSettingPlacesContext } from './leveledSettingPlaces';
import { LeveledSettingFan, LeveledSettingSheets, type LeveledSettingSheet } from './LeveledSettingSheets';
import {
    describeLeveledSettingPlace, describeLeveledSettingReturn, describeLeveledSettingSource, describeWhyLeveledSettingCounts,
    isOwnLeveledSettingSource, type LeveledSettingNames, type LeveledSettingWords,
} from './leveledSettingWords';

type Answer<Id extends LeveledSettingIdV1> = Readonly<{
    shown: LeveledSettingValueV1<Id> | undefined;
    unreadable: boolean;
    /** Whose value counts, in one quiet line; null while nobody chose anything. */
    source: string | null;
    /** The way back to what counts without this place's own choice. */
    backTitle: string;
    front: LeveledSettingSheet;
    behind: readonly LeveledSettingSheet[];
    apart: readonly LeveledSettingSheet[];
    sentence: string;
    /** Your own choice, where something else goes before it. */
    mine: LeveledSettingValueV1<Id> | undefined;
}>;

/** Whose value counts and which ones it beats, in words and sheets: read once by the row and by the list before a start. */
export function readLeveledSettingAnswer<Id extends LeveledSettingIdV1>(input: Readonly<{
    state: LeveledSettingState<Id>;
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
    names: LeveledSettingNames;
    started?: boolean;
}>): Answer<Id> {
    const { state, words } = input;
    const { counts, next } = state;
    type Candidate = LeveledSettingState<Id>['candidates'][number];
    const shown = counts.status === 'available' ? counts.value : undefined;
    const said = (candidate: Candidate) => 'value' in candidate ? words.short(candidate.value) : null;
    const chose = (source: Candidate['source']) => state.candidates.find(candidate => candidate.source === source);
    const inProject = chose('personal-project');
    const everywhere = chose('member');
    // The same choice of yours twice is one sheet, and so are Groups that agree.
    const ownTwice = !!inProject && !!everywhere && said(inProject) !== null && said(inProject) === said(everywhere);
    const groups = state.candidates.filter(candidate => candidate.source === 'group');
    const apart = counts.groupConflict ? groups : [];
    // Groups that agree speak with the first one's name; ones that disagree keep each their own.
    const names = { ...input.names, groupName: groups[0]?.names.groupName ?? input.names.groupName };
    const beaten = state.candidates.filter(candidate => candidate.source !== counts.source
        && !(candidate.source === 'group' && (counts.groupConflict || candidate !== groups[0]))
        && !(candidate.source === 'member' && ownTwice)
        && !(candidate.source === 'default' && shown !== undefined && said(candidate) === words.short(shown)));
    const sheet = (source: Candidate['source'], value: LeveledSettingValueV1<Id> | undefined, key: string, called = names): LeveledSettingSheet => ({
        // Your own choice is the same sheet wherever you made it, unless there are two.
        key: source === 'personal-project' && (!everywhere || ownTwice) ? 'member' : key, source, place: describeLeveledSettingPlace(source, called),
        value: value === undefined ? null : words.short(value), figure: value === undefined ? null : words.figure?.(value) ?? null,
    });
    const lying = (candidate: Candidate, key: string = candidate.source) => sheet(candidate.source,
        'value' in candidate ? candidate.value : undefined, key, candidate.source === 'group' ? { ...names, groupName: candidate.names.groupName } : names);
    const mine = beaten.find(candidate => isOwnLeveledSettingSource(candidate.source));
    // What would count without your choice. Before a start your choice stands elsewhere, so taking it out here changes nothing.
    const without = next.source !== counts.source ? next.status === 'available' ? next : undefined : beaten[0];
    const project = beaten.find(candidate => candidate.source === 'project');
    return {
        shown, unreadable: counts.status !== 'available',
        source: counts.status !== 'available' ? counts.lock
            ? t('leveledSettings.source.fixedUnreadable', { name: counts.lock.organization }) : t('leveledSettings.source.unreadable') : describeLeveledSettingSource(counts, names),
        backTitle: next.status === 'available' ? describeLeveledSettingReturn(next.source, words.short(next.value), names) : t('leveledSettings.notSet'),
        front: sheet(counts.source, shown, counts.source),
        behind: beaten.map(candidate => lying(candidate)),
        apart: apart.map((candidate, index) => lying(candidate, `group-${index}`)),
        sentence: describeWhyLeveledSettingCounts({
            counts, names, value: shown === undefined ? null : words.short(shown), sources: beaten.map(candidate => candidate.source), apart: apart.length,
            waitsWithout: without?.source === 'default' && 'value' in without ? words.waits?.(without.value) ?? null : null,
            projectWaits: project && 'value' in project ? words.waits?.(project.value) ?? null : null,
            ...(input.started ? { started: true } : {}),
        }),
        mine: mine && 'value' in mine ? mine.value : undefined,
    };
}

/** A quiet cross or arrow, as the lab draws them. */
export const QUIET_ICON_PX = 17;

/** What opens under a setting: the sheets, one sentence and what this person may do about it here. */
export function LeveledSettingAnswer<Id extends LeveledSettingIdV1>(props: Readonly<{
    testID: string;
    state: LeveledSettingState<Id>;
    answer: Answer<Id>;
    words: LeveledSettingWords<LeveledSettingValueV1<Id>>;
    names: LeveledSettingNames;
    /** Opens the field's menu; without it the answers already stand on the page. */
    onChooseMine?: () => void;
    /** Between other lines instead of on a page of its own. */
    compact?: boolean;
    /** The Bot's own face on its sheet. */
    botMark?: React.ReactNode;
    /** Asking whoever can change a fixed value. */
    ask?: LeveledSettingAsk;
    /** A start waits for this value: looking for it again is all there is to do. */
    tryAgain?: Readonly<{ looking: boolean; press: () => void }>;
}>) {
    const { answer, names, state, testID, words } = props;
    const { counts, own } = state;
    const places = React.useContext(LeveledSettingPlacesContext);
    const setup = counts.source === 'preset' && own.state === 'unset';
    // The shared part of this page, the Team's page or the Preset, for whoever may change something there.
    const openShared = !counts.lock && counts.source === 'project' ? places.openShared : undefined;
    const openTeam = counts.lock && counts.source === 'team' ? places.openTeam : undefined;
    const openPreset = setup ? places.openPreset : undefined;
    const { mine } = answer;
    const back = state.canEdit && own.state !== 'unset';
    const useMine = state.canEdit && !back && mine !== undefined;
    const chooseMine = state.canEdit && !back && !useMine ? props.onChooseMine : undefined;
    return <LeveledSettingFan testID={`${testID}.why`} compact={props.compact}>
        <LeveledSettingSheets testID={`${testID}.sheets`} locked={!!counts.lock} front={answer.front} behind={answer.behind} apart={answer.apart} botMark={props.botMark} />
        <View style={styles.answer}>
            <Text variant={props.compact ? 'body' : 'label'} style={styles.sentence}>{answer.sentence}</Text>
            {/* Buttons keep their white fill on a page with a cover too, as the field and the sheet in front do. */}
            {props.tryAgain ? <HappierMaterialPlaneTransfer plane={null}><View style={styles.actions}>
                <RoundButton testID={`${testID}.tryAgain`} size="small" display="secondary" disabled={props.tryAgain.looking} onPress={props.tryAgain.press}
                    title={t(props.tryAgain.looking ? 'leveledSettings.start.looking' : 'leveledSettings.ask.again')} />
            </View></HappierMaterialPlaneTransfer> : back || useMine || chooseMine || openShared || openTeam || openPreset ? <HappierMaterialPlaneTransfer plane={null}><View style={styles.actions}>
                {back ? <RoundButton testID={`${testID}.back`} size="small" display="secondary" title={answer.backTitle} titleNumberOfLines={2} style={styles.action}
                    disabled={state.saving} onPress={state.reset} />
                    : useMine ? <RoundButton testID={`${testID}.useMine`} size="small" display="secondary" titleNumberOfLines={2} style={styles.action} disabled={state.saving}
                        title={describeLeveledSettingReturn('member', words.short(mine), names)} onPress={() => state.choose(mine)} />
                        : chooseMine ? <RoundButton testID={`${testID}.chooseMine`} size="small" display="secondary" title={t('leveledSettings.chooseMine')} onPress={chooseMine} /> : null}
                {openShared ? <RoundButton testID={`${testID}.openShared`} size="small" display="ghost" title={t('leveledSettings.changeForEverybody')} onPress={openShared} /> : null}
                {openPreset ? <RoundButton testID={`${testID}.openPreset`} size="small" display="ghost"
                    title={t('leveledSettings.start.changeIn', { name: answer.front.place })} onPress={openPreset} /> : null}
                {openTeam ? <RoundButton testID={`${testID}.openTeam`} size="small" display="secondary" title={t('leveledSettings.changeForTeam')} onPress={openTeam} /> : null}
            </View></HappierMaterialPlaneTransfer> : counts.lock && props.ask ? <HappierMaterialPlaneTransfer plane={null}><View style={styles.actions}>
                <LeveledSettingAskAction testID={testID} ask={props.ask} organization={counts.lock.organization} />
            </View></HappierMaterialPlaneTransfer> : null}
        </View>
    </LeveledSettingFan>;
}

const styles = StyleSheet.create((theme) => ({
    answer: { gap: theme.space.s12 },
    sentence: { color: theme.colors.text.primary, maxWidth: 620 },
    // On two lines a finger reaches 8 past each button, so the lines keep that much apart.
    actions: { flexDirection: 'row', flexWrap: 'wrap', columnGap: theme.space.s8, rowGap: theme.space.s16 },
    // A choice said in words can be longer than a phone is wide.
    action: { maxWidth: '100%' },
}));
