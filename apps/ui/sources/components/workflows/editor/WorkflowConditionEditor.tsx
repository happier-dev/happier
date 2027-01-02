import { formatWorkflowComparisonMismatch, formatWorkflowConditionSentence, WORKFLOW_CONDITION_OPERATOR_LABEL_KEYS as OPERATOR_LABEL_KEYS, workflowPercentChangeDirectionLabels, workflowSeriesConditionKinds, workflowSeriesConditionLabels, workflowThresholdDirectionLabels } from '../presentation/workflowConditionPresentation';
import * as React from 'react';
import { View } from 'react-native';

import {
    collectWorkflowConditionValueReferences,
    isWorkflowSeriesCondition,
    type WorkflowCondition,
    type WorkflowSeriesCondition,
    type WorkflowValueReference,
} from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text, TextInput } from '@/components/ui/text/Text';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import {
    addWorkflowConditionRow,
    isWorkflowConditionUnset,
    listWorkflowConditionTests,
    readWorkflowConditionGroup,
    readWorkflowConditionRule,
    removeWorkflowConditionRow,
    workflowConditionWithTest,
    workflowConditionWithValue,
    WORKFLOW_CONDITION_UNSET,
    writeWorkflowConditionGroup,
    type WorkflowConditionGroupMode,
    type WorkflowConditionTest,
    type WorkflowConditionValueFacts,
} from '../presentation/workflowConditionRules';
import { workflowEditorStyles } from './workflowEditorStyles';
import { resolveWorkflowConditionValueFacts } from './workflowConditionValueOptions';
import { WorkflowFieldSelect, WorkflowReferenceSentence } from './WorkflowStepDataEditor';
import { WorkflowQuietAction } from './WorkflowStepInspector';
import { WorkflowValuePicker } from './WorkflowValuePicker';
import { WorkflowEventValueContext } from './WorkflowEventValueContext';
import { WorkflowAnomalyBacktest } from './WorkflowAnomalyBacktest';
import { parseAuthoredNumber } from './parseAuthoredNumber';
import { useWorkflowNumberText } from './WorkflowNumberField';

const GROUP_MODE_LABEL_KEYS = {
    all: 'workflows.condition.allOf',
    any: 'workflows.condition.anyOf',
    none: 'workflows.condition.noneOf',
    not_all: 'workflows.condition.notAllOf',
} as const;

function testLabel(test: WorkflowConditionTest): string {
    if (test === 'exists') return t('workflows.condition.exists');
    if (test === 'not_exists') return t('workflows.condition.notExists');
    return t(OPERATOR_LABEL_KEYS[test]);
}

type RuleContext = Readonly<{
    draft: WorkflowEditorDraft;
    consumerBlockId: string;
    continuation: boolean;
}>;

type Anomaly = Extract<WorkflowCondition, { kind: 'anomaly' }>;
type ThresholdDirection = Extract<WorkflowSeriesCondition, { kind: 'threshold' }>['direction'];
type PercentDirection = Extract<WorkflowSeriesCondition, { kind: 'percent_change' }>['direction'];
const seriesConditionChoices = [...workflowSeriesConditionKinds].reverse();
const seriesConditionTestSuffix = { anomaly: 'anomaly', percent_change: 'percent-change', threshold: 'threshold' } as const;
const seasonality = {
    none: 'workflows.condition.anomalyNoSeasonality',
    weekday: 'workflows.condition.anomalyWeekday',
    hour: 'workflows.condition.anomalyHour',
    weekday_hour: 'workflows.condition.anomalyWeekdayHour',
} as const satisfies Record<Anomaly['seasonality'], string>;
const MINUTE_MS = 60_000;
/** Where a new condition starts: the common cut for a robust score. */
const USUAL_ANOMALY_SCORE = 3;

function formatSeriesNumber(value: number): string {
    return Number.isNaN(value) ? '' : String(value);
}

function AnomalyNumber(props: Readonly<{ label: string; value: number; testID: string; allowNegative?: boolean; onChange(value: number): void }>) {
    const { allowNegative } = props;
    const valueMeant = React.useCallback((text: string) => {
        const value = parseAuthoredNumber(text);
        if (value !== undefined && Number.isFinite(value) && (allowNegative || value >= 0)) return value;
        return Number.NaN;
    }, [allowNegative]);
    const [text, setText] = useWorkflowNumberText(props.value, valueMeant, formatSeriesNumber);
    return <View style={workflowEditorStyles.conditionRule}>
        <Text style={workflowEditorStyles.conditionLead}>{props.label}</Text>
        <TextInput testID={props.testID}
            style={[workflowEditorStyles.inlineValue, workflowEditorStyles.conditionLiteral]}
            accessibilityLabel={props.label} keyboardType={props.allowNegative ? 'default' : 'decimal-pad'}
            value={text}
            onChangeText={(next) => {
                setText(next);
                props.onChange(valueMeant(next));
            }} />
    </View>;
}

function AnomalySeries(props: RuleContext & Readonly<{
    series: Anomaly['series'] | null;
    testID: string;
    onChange(series: Anomaly['series']): void;
}>) {
    return <WorkflowValuePicker draft={props.draft} consumerBlockId={props.consumerBlockId}
        continuation={props.continuation} reference={props.series} resultOnly
        label={t('workflows.condition.anomalySeries')} onChange={(series) => {
            if (series.kind === 'result') props.onChange(series);
        }} testID={props.testID} pathTestID={`${props.testID}-path`} />;
}

function ThresholdFields(props: Readonly<{
    testIDPrefix: string;
    direction: ThresholdDirection;
    threshold: number;
    onDirectionChange(direction: ThresholdDirection): void;
    onThresholdChange(value: number): void;
}>) {
    return <>
        <SegmentedTabBar tabs={Object.entries(workflowThresholdDirectionLabels).map(([id, label]) => ({ id, label: t(label) }))}
            activeTabId={props.direction} onSelectTab={(id) => {
                if (id === 'above' || id === 'below') props.onDirectionChange(id);
            }} segmentSizing="content" role="radiogroup" accessibilityLabel={t('workflows.bi.scheduledThreshold')}
            testIDPrefix={`${props.testIDPrefix}-threshold-direction`} />
        <AnomalyNumber label={t('workflows.bi.scheduledValue')} value={props.threshold} allowNegative
            testID={`${props.testIDPrefix}-threshold-value`} onChange={props.onThresholdChange} />
    </>;
}

function PercentChangeFields(props: Readonly<{
    testIDPrefix: string;
    direction: PercentDirection;
    threshold: number;
    onDirectionChange(direction: PercentDirection): void;
    onThresholdChange(value: number): void;
}>) {
    return <>
        <WorkflowFieldSelect testID={`${props.testIDPrefix}-percent-direction`}
            label={t('workflows.condition.percentChangeDirection')}
            items={Object.entries(workflowPercentChangeDirectionLabels).map(([id, key]) => ({ id, title: t(key) }))}
            selectedId={props.direction}
            onSelect={(id) => {
                if (Object.hasOwn(workflowPercentChangeDirectionLabels, id)) props.onDirectionChange(id as PercentDirection);
            }} />
        <AnomalyNumber label={t('workflows.condition.percentChangeThreshold')} value={props.threshold}
            testID={`${props.testIDPrefix}-percent-threshold`} onChange={props.onThresholdChange} />
    </>;
}

function NewSeriesCondition(props: RuleContext & Readonly<{
    kind: WorkflowSeriesCondition['kind'];
    testIDPrefix: string;
    onChange(condition: WorkflowSeriesCondition): void;
    onCancel(): void;
}>) {
    const { kind, testIDPrefix } = props;
    const [series, setSeries] = React.useState<WorkflowSeriesCondition['series'] | null>(null);
    const [value, setValue] = React.useState(kind === 'anomaly' ? USUAL_ANOMALY_SCORE : Number.NaN);
    const [thresholdDirection, setThresholdDirection] = React.useState<ThresholdDirection>('above');
    const [percentDirection, setPercentDirection] = React.useState<PercentDirection>('increase');
    const common = { series, seasonality: 'none', cooldownMs: 0 } as const;
    const minimums = { minAbsoluteChange: 0, minPercentChange: 0 };
    const condition: WorkflowSeriesCondition | null = series === null || !Number.isFinite(value) ? null
        : kind === 'threshold' ? { ...common, series, kind, direction: thresholdDirection, threshold: value }
        : kind === 'percent_change' ? { ...common, series, ...minimums, kind, direction: percentDirection, percentThreshold: value }
        : { ...common, series, ...minimums, kind, robustScoreThreshold: value };
    return <View style={workflowEditorStyles.conditionGroup}>
        <AnomalySeries {...props} series={series} onChange={setSeries} testID={`${testIDPrefix}-anomaly-series`} />
        {kind === 'threshold' ? <ThresholdFields testIDPrefix={testIDPrefix} direction={thresholdDirection} threshold={value}
            onDirectionChange={setThresholdDirection} onThresholdChange={setValue} />
            : kind === 'percent_change' ? <PercentChangeFields testIDPrefix={testIDPrefix} direction={percentDirection} threshold={value}
                onDirectionChange={setPercentDirection} onThresholdChange={setValue} />
            : <>
                <AnomalyNumber label={t('workflows.condition.anomalyScore')} value={value} onChange={setValue}
                    testID={`${testIDPrefix}-anomaly-score`} />
                <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyScoreHint')}</Text>
            </>}
        <View style={workflowEditorStyles.conditionRule}>
            {condition === null ? null : (
                <WorkflowQuietAction label={t(kind === 'anomaly' ? 'workflows.condition.anomalyApply' : 'common.add')}
                    testID={`${testIDPrefix}-apply-${seriesConditionTestSuffix[kind]}`} onPress={() => props.onChange(condition)} />
            )}
            <WorkflowQuietAction label={t('common.cancel')} onPress={props.onCancel} />
        </View>
    </View>;
}

function literalText(value: unknown): string {
    return typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
}

/** The compared value: the control its type asks for, or another value picked by name. */
function ConditionComparedValue(props: RuleContext & Readonly<{
    facts: WorkflowConditionValueFacts;
    right: WorkflowValueReference;
    onChange: (right: WorkflowValueReference) => void;
    testID: string;
}>): React.ReactElement {
    const { right, facts } = props;
    if (right.kind !== 'literal') {
        return <WorkflowValuePicker draft={props.draft} consumerBlockId={props.consumerBlockId} continuation={props.continuation} reference={right} label={t('workflows.condition.valuePlaceholder')}
            onChange={(next) => props.onChange(next)}
            onChooseFixedValue={() => props.onChange({ kind: 'literal', value: facts.type === 'boolean' ? true : facts.type === 'number' ? 0 : facts.choices?.[0] ?? '' })}
            testID={`${props.testID}-reference`} pathTestID={`${props.testID}-path`} />;
    }
    const swap = <ConditionCompareSwap {...props} testID={`${props.testID}-swap`} />;
    if (facts.type === 'boolean') {
        return <>
            <SegmentedTabBar<'yes' | 'no'> role="radiogroup" segmentSizing="content" accessibilityLabel={t('workflows.condition.valuePlaceholder')}
                testIDPrefix={`${props.testID}-boolean`} activeTabId={right.value === true ? 'yes' : right.value === false ? 'no' : null}
                tabs={[{ id: 'yes', label: t('common.yes') }, { id: 'no', label: t('common.no') }]}
                onSelectTab={(id) => props.onChange({ kind: 'literal', value: id === 'yes' })} />
            {swap}
        </>;
    }
    if (facts.type === 'choice' && facts.choices !== undefined && facts.choices.length > 0) {
        const selected = literalText(right.value);
        const items = facts.choices.map((choice) => ({ id: choice, testID: `${props.testID}-choice-${choice}`, title: choice }));
        return <>
            <WorkflowFieldSelect testID={`${props.testID}-choice`} label={t('workflows.condition.valuePlaceholder')}
                items={facts.choices.includes(selected) ? items : [{ id: selected, title: selected, disabled: true }, ...items]}
                selectedId={selected}
                onSelect={(value) => props.onChange({ kind: 'literal', value })} />
            {swap}
        </>;
    }
    return <>
        <ConditionLiteralInput value={right.value} numeric={facts.type === 'number'}
            onChange={(value) => props.onChange({ kind: 'literal', value })} testID={`${props.testID}-literal`} />
        {swap}
    </>;
}

type ConditionLiteral = Extract<WorkflowValueReference, { kind: 'literal' }>['value'];

function ConditionLiteralInput(props: Readonly<{
    value: ConditionLiteral;
    numeric: boolean;
    onChange(value: ConditionLiteral): void;
    testID: string;
}>) {
    const { numeric } = props;
    const valueMeant = React.useCallback((next: string) => {
        const value = numeric ? parseAuthoredNumber(next) : undefined;
        return value !== undefined && Number.isFinite(value) ? value : next;
    }, [numeric]);
    const [text, setText] = useWorkflowNumberText<ConditionLiteral>(props.value, valueMeant, literalText);
    return <TextInput testID={props.testID}
        style={[workflowEditorStyles.inlineValue, workflowEditorStyles.conditionLiteral]}
        value={text}
        placeholder={t('workflows.condition.literalPlaceholder')}
        accessibilityLabel={t('workflows.condition.valuePlaceholder')}
        keyboardType={numeric ? 'numeric' : 'default'}
        onChangeText={(next) => {
            setText(next);
            props.onChange(valueMeant(next));
        }} />;
}

/** A compared value is usually typed; comparing to another value stays one quiet press away. */
function ConditionCompareSwap(props: RuleContext & Readonly<{
    onChange: (right: WorkflowValueReference) => void;
    testID: string;
}>): React.ReactElement {
    return <WorkflowValuePicker draft={props.draft} consumerBlockId={props.consumerBlockId} continuation={props.continuation}
        reference={null} label={t('workflows.condition.compareToValue')} onChange={(next) => props.onChange(next)} testID={props.testID}
        renderTrigger={({ toggle }) => (
            <IconButton testID={`${props.testID}-trigger`} variant="plain" iconName="link"
                accessibilityLabel={t('workflows.condition.compareToValue')} tooltip={t('workflows.condition.compareToValue')} onPress={toggle} />
        )} />;
}

/** One rule, read as its sentence: the value, its test, and what it is compared to. */
function ConditionRule(props: RuleContext & Readonly<{
    condition: WorkflowCondition;
    /** The sentence's first word ("If", "Stop when"), when it is one rule alone. */
    lead?: string;
    onChange: (condition: WorkflowCondition) => void;
    onRemove?: () => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const valueContext = React.useContext(WorkflowEventValueContext);
    const rule = readWorkflowConditionRule(props.condition);
    const unset = isWorkflowConditionUnset(props.condition);
    const left = rule?.left ?? null;
    const readFacts = (reference: WorkflowValueReference) => resolveWorkflowConditionValueFacts(props.draft, reference, valueContext,
        { blockId: props.consumerBlockId, continuation: props.continuation });
    const facts = left === null || unset ? { type: 'unknown' as const } : readFacts(left);
    const remove = props.onRemove === undefined ? null : (
        <IconButton testID={`${props.testIDPrefix}-remove`} variant="plain" iconName="x"
            accessibilityLabel={t('workflows.condition.removeCondition')} tooltip={t('workflows.condition.removeCondition')} onPress={props.onRemove} />
    );
    if (isWorkflowSeriesCondition(props.condition)) {
        const condition = props.condition;
        return <View testID={props.testIDPrefix} style={workflowEditorStyles.conditionGroup}>
            <View style={workflowEditorStyles.conditionRule}>
                <Text style={workflowEditorStyles.conditionLead}>{t(workflowSeriesConditionLabels[condition.kind])}</Text>
                <AnomalySeries {...props} series={condition.series} testID={`${props.testIDPrefix}-anomaly-series`}
                    onChange={(series) => props.onChange({ ...condition, series })} />
                {remove === null ? null : <View style={workflowEditorStyles.conditionRemove}>{remove}</View>}
            </View>
            {condition.kind === 'threshold' ? <ThresholdFields testIDPrefix={props.testIDPrefix}
                direction={condition.direction} threshold={condition.threshold}
                onDirectionChange={(direction) => props.onChange({ ...condition, direction })}
                onThresholdChange={(threshold) => props.onChange({ ...condition, threshold })} /> : <>
                {condition.kind === 'anomaly' ? (
                    <AnomalyNumber label={t('workflows.condition.anomalyScore')} value={condition.robustScoreThreshold}
                        testID={`${props.testIDPrefix}-anomaly-score`}
                        onChange={(score) => props.onChange({ ...condition, robustScoreThreshold: score })} />
                ) : <PercentChangeFields testIDPrefix={props.testIDPrefix} direction={condition.direction} threshold={condition.percentThreshold}
                    onDirectionChange={(direction) => props.onChange({ ...condition, direction })}
                    onThresholdChange={(threshold) => props.onChange({ ...condition, percentThreshold: threshold })} />}
                <AnomalyNumber label={t('workflows.condition.anomalyMinAbsolute')} value={condition.minAbsoluteChange}
                    testID={`${props.testIDPrefix}-anomaly-min-absolute`}
                    onChange={(minimum) => props.onChange({ ...condition, minAbsoluteChange: minimum })} />
                <AnomalyNumber label={t('workflows.condition.anomalyMinPercent')} value={condition.minPercentChange}
                    testID={`${props.testIDPrefix}-anomaly-min-percent`}
                    onChange={(minimum) => props.onChange({ ...condition, minPercentChange: minimum })} />
                <WorkflowFieldSelect testID={`${props.testIDPrefix}-anomaly-seasonality`}
                    label={t('workflows.condition.anomalySeasonality')}
                    items={Object.entries(seasonality).map(([id, key]) => ({ id, title: t(key) }))}
                    selectedId={condition.seasonality}
                    onSelect={(id) => {
                        if (Object.hasOwn(seasonality, id)) props.onChange({ ...condition, seasonality: id as Anomaly['seasonality'] });
                    }} />
            </>}
            <AnomalyNumber label={t('workflows.condition.anomalyCooldownMinutes')} value={condition.cooldownMs / MINUTE_MS}
                testID={`${props.testIDPrefix}-anomaly-cooldown`} onChange={(minutes) => {
                    const cooldownMs = Math.round(minutes * MINUTE_MS);
                    props.onChange({ ...condition, cooldownMs: Number.isSafeInteger(cooldownMs) ? cooldownMs : Number.NaN });
                }} />
            <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyCooldownNote')}</Text>
            <WorkflowAnomalyBacktest condition={condition} draft={props.draft} testID={`${props.testIDPrefix}-preview-anomaly`} />
        </View>;
    }
    if (rule === null) return <ConditionNested {...props} />;
    const mismatch = unset || props.condition.kind !== 'compare' ? null : formatWorkflowComparisonMismatch(props.draft, props.condition, readFacts);
    return (
        <View testID={props.testIDPrefix}>
            <View style={workflowEditorStyles.conditionRule}>
                {props.lead === undefined ? null : <Text style={workflowEditorStyles.conditionLead}>{props.lead}</Text>}
                <WorkflowValuePicker draft={props.draft} consumerBlockId={props.consumerBlockId} continuation={props.continuation} reference={unset ? null : left} label={t('workflows.condition.valuePlaceholder')}
                    onChange={(next, nextFacts) => props.onChange(workflowConditionWithValue(props.condition, next, nextFacts))}
                    testID={`${props.testIDPrefix}-value`} pathTestID={`${props.testIDPrefix}-path`} />
                {unset ? null : <WorkflowFieldSelect testID={`${props.testIDPrefix}-test`} label={t('workflows.condition.operatorEq')}
                    items={listWorkflowConditionTests(facts, rule.test).map((test) => ({ id: test, testID: `${props.testIDPrefix}-test-${test}`, title: testLabel(test) }))}
                    selectedId={rule.test}
                    onSelect={(test) => props.onChange(workflowConditionWithTest(props.condition, test as WorkflowConditionTest, facts))} />}
                {unset || rule.right === undefined ? null : <ConditionComparedValue {...props} facts={facts} right={rule.right}
                    onChange={(right) => props.onChange({ kind: 'compare', operator: rule.test as Extract<WorkflowCondition, { kind: 'compare' }>['operator'], left: rule.left, right })}
                    testID={`${props.testIDPrefix}-right`} />}
                {remove === null ? null : <View style={workflowEditorStyles.conditionRemove}>{remove}</View>}
            </View>
            {unset ? <Text testID={`${props.testIDPrefix}-unset-hint`} style={[workflowEditorStyles.metaText, workflowEditorStyles.conditionHint]}>{t('workflows.condition.chooseValueHint')}</Text> : null}
            {mismatch === null ? null : <Text testID={`${props.testIDPrefix}-type-hint`} style={[workflowEditorStyles.metaText, workflowEditorStyles.conditionHint]}>{mismatch}</Text>}
        </View>
    );
}

/** A shape one sentence cannot say: a nested group, or a negation of something other than presence. */
function ConditionNested(props: RuleContext & Readonly<{
    condition: WorkflowCondition;
    onChange: (condition: WorkflowCondition) => void;
    onRemove?: () => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { condition } = props;
    const remove = props.onRemove === undefined ? null : (
        <IconButton testID={`${props.testIDPrefix}-remove`} variant="plain" iconName="x"
            accessibilityLabel={t('workflows.condition.removeCondition')} tooltip={t('workflows.condition.removeCondition')} onPress={props.onRemove} />
    );
    if (condition.kind === 'not' && readWorkflowConditionGroup(condition).mode === 'single') {
        return <View testID={`${props.testIDPrefix}-not`} style={workflowEditorStyles.conditionRule}>
            <Text style={workflowEditorStyles.conditionLead}>{t('workflows.condition.not')}</Text>
            <ConditionRule draft={props.draft} consumerBlockId={props.consumerBlockId} continuation={props.continuation} condition={condition.condition}
                onChange={(next) => props.onChange({ kind: 'not', condition: next })} testIDPrefix={`${props.testIDPrefix}-inner`} />
            {remove === null ? null : <View style={workflowEditorStyles.conditionRemove}>{remove}</View>}
        </View>;
    }
    return <View style={workflowEditorStyles.conditionNested}>
        <ConditionGroup draft={props.draft} consumerBlockId={props.consumerBlockId} continuation={props.continuation} condition={condition}
            onChange={props.onChange} label={t('workflows.condition.not')} hideLabel
            {...(props.onRemove === undefined ? {} : { removable: props.onRemove })} testIDPrefix={props.testIDPrefix} />
    </View>;
}

/** All the rules of one condition; a single rule stays a sentence, and only two or more ask how they combine. */
function ConditionGroup(props: RuleContext & Readonly<{
    condition: WorkflowCondition;
    label: string;
    hideLabel?: boolean;
    /** Removing the last rule leaves no condition, when the host allows that. */
    onRemoveAll?: () => void;
    removable?: () => void;
    onChange: (condition: WorkflowCondition) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const { mode, rows } = readWorkflowConditionGroup(props.condition);
    const add = <WorkflowQuietAction leadingPlus label={t('workflows.condition.addCondition')} testID={`${props.testIDPrefix}-add`}
        onPress={() => props.onChange(addWorkflowConditionRow(props.condition))} />;
    if (mode === 'single') {
        return <View style={workflowEditorStyles.conditionGroup}>
            <ConditionRule {...props} lead={props.label} condition={props.condition}
                {...(props.onRemoveAll === undefined ? {} : { onRemove: props.onRemoveAll })} />
            {isWorkflowConditionUnset(props.condition) || isWorkflowSeriesCondition(props.condition) ? null : add}
        </View>;
    }
    const modes: readonly WorkflowConditionGroupMode[] = mode === 'not_all' ? ['all', 'any', 'none', 'not_all'] : ['all', 'any', 'none'];
    return (
        <View style={workflowEditorStyles.conditionGroup}>
            <View style={workflowEditorStyles.conditionRule}>
                {props.hideLabel === true ? null : <Text style={workflowEditorStyles.conditionLead}>{props.label}</Text>}
                <WorkflowFieldSelect testID={`${props.testIDPrefix}-mode`} label={props.label}
                    items={modes.map((candidate) => ({ id: candidate, testID: `${props.testIDPrefix}-mode-${candidate}`, title: t(GROUP_MODE_LABEL_KEYS[candidate as keyof typeof GROUP_MODE_LABEL_KEYS]) }))}
                    selectedId={mode}
                    onSelect={(next) => props.onChange(writeWorkflowConditionGroup(next as WorkflowConditionGroupMode, rows))} />
                {props.removable === undefined ? null : <View style={workflowEditorStyles.conditionRemove}>
                    <IconButton testID={`${props.testIDPrefix}-remove`} variant="plain" iconName="x"
                        accessibilityLabel={t('workflows.condition.removeCondition')} onPress={props.removable} />
                </View>}
            </View>
            {rows.map((row, index) => (
                <ConditionRule
                    key={index}
                    draft={props.draft}
                    consumerBlockId={props.consumerBlockId}
                    continuation={props.continuation}
                    condition={row}
                    onChange={(next) => props.onChange(writeWorkflowConditionGroup(mode, rows.map((current, candidate) => candidate === index ? next : current)))}
                    onRemove={() => {
                        const next = removeWorkflowConditionRow(props.condition, index);
                        props.onChange(next ?? WORKFLOW_CONDITION_UNSET);
                    }}
                    testIDPrefix={`${props.testIDPrefix}-${index}`}
                />
            ))}
            {add}
        </View>
    );
}

/**
 * A condition: "Always" + Add condition while absent (unless required), then its rules as sentences
 * (lab round 1105 C1). If, Only run when and a loop's Stop when all read and edit the same way.
 */
export function WorkflowConditionEditor(props: Readonly<{
    label: string;
    condition: WorkflowCondition | undefined;
    draft: WorkflowEditorDraft;
    consumerBlockId: string;
    /** True for a loop's after-each-round condition (`stopWhen`), which resolves inside the body. */
    continuation?: boolean;
    required?: boolean;
    editable?: boolean;
    allowAnomaly?: boolean;
    onChange: (condition: WorkflowCondition | undefined) => void;
    testIDPrefix: string;
}>): React.ReactElement {
    const valueContext = React.useContext(WorkflowEventValueContext);
    const [newSeriesKind, setNewSeriesKind] = React.useState<WorkflowSeriesCondition['kind'] | null>(null);
    if (props.editable === false) {
        const presentation = { ...props.draft, triggerEvents: valueContext?.triggerEvents };
        return <View testID={props.testIDPrefix}>
            <Text style={workflowEditorStyles.metaText}>{props.label}</Text>
            <Text style={workflowEditorStyles.metaText}>{props.condition === undefined ? t('workflows.condition.always')
                : <WorkflowReferenceSentence draft={presentation} sentence={formatWorkflowConditionSentence(presentation, props.condition)}
                    references={collectWorkflowConditionValueReferences(props.condition)} />}</Text>
        </View>;
    }
    if (props.condition === undefined) {
        if (props.allowAnomaly && newSeriesKind !== null) return <NewSeriesCondition {...props} kind={newSeriesKind}
            continuation={props.continuation === true} onCancel={() => setNewSeriesKind(null)}
            onChange={(next) => { setNewSeriesKind(null); props.onChange(next); }} />;
        return (
            <View testID={props.testIDPrefix} style={workflowEditorStyles.metaRow}>
                <Text style={workflowEditorStyles.metaText}>{`${props.label} · ${t('workflows.condition.always')}`}</Text>
                <WorkflowQuietAction
                    label={t('workflows.condition.addCondition')}
                    onPress={() => props.onChange(WORKFLOW_CONDITION_UNSET)}
                    testID={`${props.testIDPrefix}-add-condition`}
                />
                {props.allowAnomaly ? seriesConditionChoices.map(kind => <WorkflowQuietAction key={kind}
                    label={t(workflowSeriesConditionLabels[kind])} testID={`${props.testIDPrefix}-add-${seriesConditionTestSuffix[kind]}`}
                    onPress={() => setNewSeriesKind(kind)} />) : null}
            </View>
        );
    }
    return (
        <View testID={props.testIDPrefix}>
            <ConditionGroup
                condition={props.condition}
                label={props.label}
                draft={props.draft}
                consumerBlockId={props.consumerBlockId}
                continuation={props.continuation === true}
                {...(props.required === true ? {} : { onRemoveAll: () => props.onChange(undefined) })}
                onChange={(condition) => props.onChange(condition)}
                testIDPrefix={props.testIDPrefix}
            />
        </View>
    );
}
