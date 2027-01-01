import * as React from 'react';
import { readLeveledSettingChoiceV1, type LeveledSettingChoicesV1, type LeveledSettingValueV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import {
    resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext,
} from '@happier-dev/protocol/teams/managedDefaults';

import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import { SessionAuthoringFieldMark } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldValueText } from '@/components/ui/forms/FieldValueText';
import { t } from '@/text';

import { LeveledSettingField } from './LeveledSettingField';
import { describeLeveledSettingReturn, type LeveledSettingNames } from './leveledSettingWords';
import { WORKFLOW_SETTING_IDS, WORKFLOW_SETTINGS, withoutLeveledSettingChoice, type WorkflowSettingId } from './offeredLeveledSettings';

type Value<Id extends WorkflowSettingId> = LeveledSettingValueV1<Id>;

const INHERITED = 'inherited';
const FIXED = 'fixed';
const MENU_WIDTH = 240;

function chipWords<Id extends WorkflowSettingId>(id: Id, value: Value<Id>): string {
    const { words } = WORKFLOW_SETTINGS[id];
    return (words.chip ?? words.field)(value);
}

/** The values to pick from. A number somebody wrote elsewhere stays choosable and is shown as it is. */
function optionsWith<Id extends WorkflowSettingId>(id: Id, value: Value<Id> | null) {
    const { options, words } = WORKFLOW_SETTINGS[id];
    const same = (entry: Value<Id>) => value !== null && words.short(entry) === words.short(value);
    const listed = value === null || options.some(option => same(option.value));
    const all = listed ? options : [{ id: words.figure?.(value)?.amount ?? 'own', value }, ...options];
    return { all, selectedId: all.find(option => same(option.value))?.id ?? null };
}

/** What the places behind this work say (you, its Project, its Team, this Home), and what those are called. */
export type WorkSettingsReading = Readonly<{
    context: ManagedSessionDefaultsContext; names: LeveledSettingNames;
    /** The Group whose choice counts, for each setting it chose. */
    groupNames?: Readonly<Partial<Record<WorkflowSettingId, string>>>;
}>;

/** Which value counts for some work. `unknown`: a place that could decide it isn't known here. */
export type WorkSettingDecision<Id extends WorkflowSettingId = WorkflowSettingId> =
    | Readonly<{ state: 'known'; value: Value<Id>; source: LeveledSettingDecisionV1<unknown>['source'];
        /** The Team or Home that fixed it: then nothing chosen here counts. */
        fixedBy?: string }>
    | Readonly<{ state: 'unknown' | 'unreadable' }>;

/** `reading` and `nearer` together are every place that counts, unless one is missing (`complete: false`, or no reading yet). */
export function decideWorkSetting<Id extends WorkflowSettingId>(id: Id, input: Readonly<{
    reading: WorkSettingsReading | null | undefined;
    nearer: readonly LeveledSettingNearerLayerV1[];
    complete?: boolean;
}>): WorkSettingDecision<Id> {
    const decision = resolveLeveledSettingV1({ ...input.reading?.context, id, nearer: input.nearer });
    if (decision.status !== 'available') return { state: 'unreadable' };
    // The work's own choice stands before every place that could be missing.
    const authored = decision.source === 'request' || decision.source === 'step' || decision.source === 'workflow';
    return authored || (input.reading && input.complete !== false)
        ? { state: 'known', value: decision.value, source: decision.source, ...(decision.lock ? { fixedBy: decision.lock.organization } : {}) }
        : { state: 'unknown' };
}

/** The decision for any one of these settings, for work whose places are the same for all of them. */
export type DecideWorkSetting = <Id extends WorkflowSettingId>(id: Id) => WorkSettingDecision<Id>;

export const hasOwnWorkSetting = (settings: LeveledSettingChoicesV1 | undefined, id: WorkflowSettingId): boolean =>
    readLeveledSettingChoiceV1(settings, id) !== undefined;

/** The decision in a chip's words, for a closed group's summary. */
export function describeWorkSettingDecision<Id extends WorkflowSettingId>(id: Id, decision: WorkSettingDecision<Id>): string {
    const { work } = WORKFLOW_SETTINGS[id];
    if (decision.state === 'known') return chipWords(id, decision.value);
    if (decision.state === 'unknown' && work.unset) return t(work.unset);
    return `${t(work.title)}: ${t(decision.state === 'unknown' ? 'common.default' : 'leveledSettings.source.unreadable')}`;
}

/** What the work itself says, for a closed group's summary. Nothing where it says nothing. */
export function describeOwnWorkSettings(settings: LeveledSettingChoicesV1 | undefined): string[] {
    return WORKFLOW_SETTING_IDS.flatMap(id => {
        const choice = readLeveledSettingChoiceV1(settings, id);
        return choice?.ok ? [chipWords(id, choice.value)] : [];
    });
}

type OptionProps = Readonly<{
    settings: LeveledSettingChoicesV1 | undefined;
    onChange: (settings: LeveledSettingChoicesV1 | undefined) => void;
    resetLabel: string;
    changedAccessibilityHint?: string;
    disabled?: boolean;
}>;

/**
 * A step's choice for one of these settings, among the Session options it already has: the same chip as its
 * neighbours. It names the value that counts for the step, its own or not, and its menu always begins with the
 * workflow's.
 */
export function WorkSettingOption<Id extends WorkflowSettingId>(props: OptionProps & Readonly<{
    id: Id; decision: WorkSettingDecision<Id>; testID: string;
}>) {
    const { decision, id, settings } = props;
    const { title, words, work } = WORKFLOW_SETTINGS[id];
    const [open, setOpen] = React.useState(false);
    const own = readLeveledSettingChoiceV1(settings, id);
    const values = optionsWith(id, own?.ok ? own.value : null);
    const fixed = decision.state === 'known' && decision.fixedBy !== undefined ? decision : null;
    // Its own choice is the one that is checked; without one the workflow's line is.
    const selectedId = fixed ? FIXED : own === undefined ? INHERITED : values.selectedId;
    // Changed, the chip names its field itself, so the value reads as the settings pages say it.
    const said = own === undefined ? describeWorkSettingDecision(id, decision)
        : decision.state === 'known' ? words.field(decision.value) : t('leveledSettings.source.unreadable');
    const inherited = { id: INHERITED, title: props.resetLabel, category: INHERITED };
    const items = fixed
        ? [{ id: FIXED, title: words.field(fixed.value), subtitle: t('leveledSettings.source.fixedBy', { name: fixed.fixedBy ?? '' }), category: 'values' },
            ...(own === undefined ? [] : [inherited])]
        : [inherited, ...values.all.map(option => ({ id: option.id, title: words.field(option.value), category: 'values' }))];
    return <DropdownMenu
        open={open} onOpenChange={setOpen} variant="selectable" search={false} rowKind="item" separateCategories
        matchTriggerWidth={false} maxWidthCap={MENU_WIDTH} placement="auto-vertical" popoverPhonePresentation="sheet"
        popoverAccessibilityLabel={t(title)} selectedId={selectedId}
        items={items.map(item => ({ ...item, testID: `${props.testID}:${item.id}`, checked: item.id === selectedId }))}
        trigger={({ open: shown, toggle }) => <SessionAuthoringChipTrigger
            testID={props.testID} title={own === undefined && decision.state === 'unreadable' ? said : t(work.title)} label={said}
            leading={<SessionAuthoringFieldMark name={work.mark} tone="chip" />}
            changed={own !== undefined} accessibilityHint={own === undefined ? undefined : props.changedAccessibilityHint}
            open={shown} disabled={props.disabled} onPress={toggle} />}
        onSelect={selected => {
            setOpen(false);
            if (selected === FIXED) return;
            const option = values.all.find(candidate => candidate.id === selected);
            if (option) props.onChange({ ...settings, [id]: option.value });
            else if (own !== undefined) props.onChange(withoutLeveledSettingChoice(settings, id));
        }} />;
}

/** The chips of a step's settings, in their order. */
export function WorkSettingOptions(props: OptionProps & Readonly<{
    ids: readonly WorkflowSettingId[]; decide: DecideWorkSetting; testIDPrefix: string;
}>) {
    const { decide, ids, testIDPrefix, ...option } = props;
    return <>{ids.map(id => <WorkSettingOption key={id} {...option} id={id} decision={decide(id)}
        testID={`${testIDPrefix}-${WORKFLOW_SETTINGS[id].work.testID}`} />)}</>;
}

/** The workflow's own line: the settings pages' field with the value that counts, and a named way back once it chose one. */
export function WorkSettingField<Id extends WorkflowSettingId>(props: Readonly<{
    id: Id;
    settings: LeveledSettingChoicesV1 | undefined;
    decision: WorkSettingDecision<Id>;
    /** What would count without the workflow's own choice. */
    next: WorkSettingDecision<Id>;
    names: LeveledSettingNames;
    onChange: (settings: LeveledSettingChoicesV1 | undefined) => void;
    /** The value alone, for somebody who can't change it. A fixed value always stands alone. */
    readOnly?: boolean;
    testID: string;
}>) {
    const [open, setOpen] = React.useState(false);
    const { decision, id, next, settings } = props;
    const { words, work } = WORKFLOW_SETTINGS[id];
    const value = decision.state === 'known' ? decision.value : null;
    const values = optionsWith(id, value);
    const detail = value ? words.field(value) : decision.state === 'unreadable' ? t('leveledSettings.source.unreadable') : t('common.default');
    const fixedBy = decision.state === 'known' ? decision.fixedBy : undefined;
    const secondary = fixedBy !== undefined ? t('leveledSettings.source.fixedBy', { name: fixedBy })
        : decision.state === 'known' && decision.source === 'default' ? t('common.default') : null;
    if (props.readOnly === true || fixedBy !== undefined) return <FieldValueText testID={props.testID}>{secondary === null ? detail : `${detail} \u00b7 ${secondary}`}</FieldValueText>;
    return <LeveledSettingField testID={props.testID} title={t(work.title)}
        detail={detail}
        quiet={value === null}
        secondary={secondary}
        options={values.all.map(option => ({ id: option.id, title: words.field(option.value) }))}
        selectedId={values.selectedId}
        back={hasOwnWorkSetting(settings, id) ? {
            title: next.state === 'known' ? describeLeveledSettingReturn(next.source, words.short(next.value), props.names)
                : t('leveledSettings.work.useDefault'),
            onBack: () => props.onChange(withoutLeveledSettingChoice(settings, id)),
        } : undefined}
        open={open} onOpenChange={setOpen}
        onSelect={selected => {
            const option = values.all.find(candidate => candidate.id === selected);
            if (option) props.onChange({ ...settings, [id]: option.value });
        }} />;
}
