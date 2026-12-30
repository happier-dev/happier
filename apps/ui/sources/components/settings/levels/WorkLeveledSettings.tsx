import * as React from 'react';
import { readLeveledSettingChoiceV1, type LeveledSettingChoicesV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';
import {
    resolveLeveledSettingV1, type LeveledSettingDecisionV1, type LeveledSettingNearerLayerV1, type ManagedSessionDefaultsContext,
} from '@happier-dev/protocol/teams/managedDefaults';

import { SessionAuthoringChipTrigger } from '@/components/sessions/authoring/controls/SessionAuthoringChipTrigger';
import { SessionAuthoringFieldMark } from '@/components/sessions/authoring/controls/SessionAuthoringControls';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { t } from '@/text';

import { HELPER_QUIET_REPORT_OPTIONS, helperQuietReportWords, type HelperQuietReportChoice } from './helperQuietReportWords';
import { LeveledSettingField } from './LeveledSettingField';
import { describeLeveledSettingReturn, type LeveledSettingNames } from './leveledSettingWords';
import { withoutLeveledSettingChoice } from './offeredLeveledSettings';

const QUIET = 'coordinationHelperQuietReport';

const INHERITED = 'inherited';
const MENU_WIDTH = 240;

const optionId = ({ afterMinutes }: HelperQuietReportChoice) => afterMinutes === null ? 'never' : String(afterMinutes);
const chipWords = ({ afterMinutes }: HelperQuietReportChoice) => afterMinutes === null
    ? t('leveledSettings.work.never') : t('leveledSettings.work.tellLead', { count: afterMinutes });
/** The values to pick from. A number somebody wrote elsewhere stays choosable and is shown as it is. */
const valuesWith = (value: HelperQuietReportChoice | null) => {
    const listed: HelperQuietReportChoice[] = HELPER_QUIET_REPORT_OPTIONS.map(option => option.value);
    return value === null || listed.some(entry => entry.afterMinutes === value.afterMinutes) ? listed : [value, ...listed];
};
const choiceOf = (id: string): HelperQuietReportChoice => ({ afterMinutes: id === 'never' ? null : Number(id) });

/** What the places behind this work say (you, its Project, its Team, this Home), and what those are called. */
export type WorkSettingsReading = Readonly<{ context: ManagedSessionDefaultsContext; names: LeveledSettingNames }>;

/** Which value counts for some work. `unknown`: a place that could decide it isn't known here. */
export type WorkQuietHelperDecision =
    | Readonly<{ state: 'known'; value: HelperQuietReportChoice; source: LeveledSettingDecisionV1<unknown>['source'] }>
    | Readonly<{ state: 'unknown' | 'unreadable' }>;

/** `reading` and `nearer` together are every place that counts, unless one is missing (`complete: false`, or no reading yet). */
export function decideWorkQuietHelper(input: Readonly<{
    reading: WorkSettingsReading | null | undefined;
    nearer: readonly LeveledSettingNearerLayerV1[];
    complete?: boolean;
}>): WorkQuietHelperDecision {
    const decision = resolveLeveledSettingV1({ ...input.reading?.context, id: QUIET, nearer: input.nearer });
    if (decision.status !== 'available') return { state: 'unreadable' };
    // The work's own choice stands before every place that could be missing.
    const authored = decision.source === 'step' || decision.source === 'workflow';
    return authored || (input.reading && input.complete !== false)
        ? { state: 'known', value: decision.value, source: decision.source } : { state: 'unknown' };
}

export const hasOwnQuietHelper = (settings: LeveledSettingChoicesV1 | undefined): boolean =>
    readLeveledSettingChoiceV1(settings, QUIET) !== undefined;

/** The decision in a chip's words, for a closed group's summary. */
export function describeWorkQuietHelperDecision(decision: WorkQuietHelperDecision): string {
    return decision.state === 'known' ? chipWords(decision.value)
        : decision.state === 'unreadable' ? t('leveledSettings.source.unreadable') : t('leveledSettings.work.unset');
}

/** What the work itself says about a quiet helper, for a closed group's summary. Null while it says nothing. */
export function describeWorkQuietHelper(settings: LeveledSettingChoicesV1 | undefined): string | null {
    const choice = readLeveledSettingChoiceV1(settings, QUIET);
    return choice?.ok ? chipWords(choice.value) : null;
}

/**
 * A step's choice for a quiet helper, among the Session options it already has: the same chip as its
 * neighbours. It names the value that counts for the step, its own or not, and its menu always begins with the
 * workflow's.
 */
export const WorkQuietHelperOption = React.memo(function WorkQuietHelperOption(props: Readonly<{
    settings: LeveledSettingChoicesV1 | undefined;
    decision: WorkQuietHelperDecision;
    onChange: (settings: LeveledSettingChoicesV1 | undefined) => void;
    resetLabel: string;
    changedAccessibilityHint?: string;
    disabled?: boolean;
    testID: string;
}>) {
    const { decision, settings } = props;
    const [open, setOpen] = React.useState(false);
    const own = readLeveledSettingChoiceV1(settings, QUIET);
    const chosen = own?.ok ? own.value : null;
    // Its own choice is the one that is checked; without one the workflow's line is.
    const selectedId = own === undefined ? INHERITED : chosen === null ? null : optionId(chosen);
    const items = [{ id: INHERITED, title: props.resetLabel, category: INHERITED },
        ...valuesWith(chosen).map(entry => ({ id: optionId(entry), title: helperQuietReportWords.field(entry), category: 'values' }))];
    return <DropdownMenu
        open={open} onOpenChange={setOpen} variant="selectable" search={false} rowKind="item" separateCategories
        matchTriggerWidth={false} maxWidthCap={MENU_WIDTH} placement="auto-vertical" popoverPhonePresentation="sheet"
        popoverAccessibilityLabel={t('leveledSettings.quiet.title')} selectedId={selectedId}
        items={items.map(item => ({ ...item, testID: `${props.testID}:${item.id}`, checked: item.id === selectedId }))}
        trigger={({ open: shown, toggle }) => <SessionAuthoringChipTrigger
            testID={props.testID} title={t('leveledSettings.work.quietHelper')}
            // Changed, the chip names its field itself, so the value reads as the settings pages say it.
            label={own !== undefined && decision.state === 'known' ? helperQuietReportWords.field(decision.value) : describeWorkQuietHelperDecision(decision)}
            leading={<SessionAuthoringFieldMark name="bell" tone="chip" />}
            changed={own !== undefined} accessibilityHint={own === undefined ? undefined : props.changedAccessibilityHint}
            open={shown} disabled={props.disabled} onPress={toggle} />}
        onSelect={id => {
            setOpen(false);
            if (id !== INHERITED) props.onChange({ ...settings, [QUIET]: choiceOf(id) });
            else if (own !== undefined) props.onChange(withoutLeveledSettingChoice(settings, QUIET));
        }} />;
});

/** The workflow's own line: the settings pages' field with the value that counts, and a named way back once it chose one. */
export const WorkQuietHelperField = React.memo(function WorkQuietHelperField(props: Readonly<{
    settings: LeveledSettingChoicesV1 | undefined;
    decision: WorkQuietHelperDecision;
    /** What would count without the workflow's own choice. */
    next: WorkQuietHelperDecision;
    names: LeveledSettingNames;
    onChange: (settings: LeveledSettingChoicesV1 | undefined) => void;
    disabled?: boolean;
    testID: string;
}>) {
    const [open, setOpen] = React.useState(false);
    const { decision, next, settings } = props;
    const value = decision.state === 'known' ? decision.value : null;
    return <LeveledSettingField testID={props.testID} title={t('leveledSettings.work.quietHelper')}
        detail={value ? helperQuietReportWords.field(value) : decision.state === 'unreadable' ? t('leveledSettings.source.unreadable') : t('common.default')}
        quiet={value === null}
        secondary={decision.state === 'known' && decision.source === 'default' ? t('common.default') : null}
        options={valuesWith(value).map(entry => ({ id: optionId(entry), title: helperQuietReportWords.field(entry) }))}
        selectedId={value ? optionId(value) : null}
        back={hasOwnQuietHelper(settings) ? {
            title: next.state === 'known' ? describeLeveledSettingReturn(next.source, helperQuietReportWords.short(next.value), props.names)
                : t('leveledSettings.work.useDefault'),
            onBack: () => props.onChange(withoutLeveledSettingChoice(settings, QUIET)),
        } : undefined}
        disabled={props.disabled} open={open} onOpenChange={setOpen}
        onSelect={id => props.onChange({ ...settings, [QUIET]: choiceOf(id) })} />;
});
