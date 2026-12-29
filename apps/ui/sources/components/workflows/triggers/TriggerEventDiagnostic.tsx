import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import {
    AutomationEventTestResultV1Schema,
    type AutomationEventTestInputV1,
    type AutomationEventTestResultV1,
} from '@happier-dev/protocol/automations/automationEventTestV1';
import { evaluateAutomationEventFilterResultV1 } from '@happier-dev/protocol/automations/automationEventV1';
import { isFolderFileArrivedEventRefV1 } from '@happier-dev/protocol/plugins/events/machineServiceObservationV1';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';
import { buildPluginEventAutomationPayloadBrowser } from '@/components/automations/editor/pluginEventAutomationPayloadBrowser';

import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { WorkflowRetainedEventDraftRef } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { formatWorkflowConditionSentence } from '../presentation/workflowConditionPresentation';
import { formatWorkflowSummaryStepName } from '../presentation/workflowSummaryLine';
import { projectWorkflowSentenceEndLines, projectWorkflowSentenceLines } from '../sentence/workflowSentenceLines';
import type { WorkflowRoleDefinition } from '../run/WorkflowRunRoles';

const styles = StyleSheet.create((theme) => ({
    testResult: { color: theme.colors.text.primary },
    preview: { gap: 6 },
    previewHeading: { color: theme.colors.text.secondary },
}));

type WorkflowTriggerPreview = Readonly<{
    checks: readonly string[];
    lines: readonly Readonly<{ depth: number; text: string }>[];
}>;

function describeTriggerPreview(definition: WorkflowRoleDefinition): WorkflowTriggerPreview {
    const sentence = [
        ...projectWorkflowSentenceLines(definition.blocks, definition),
        ...projectWorkflowSentenceEndLines(definition, definition).flatMap(end => end.lines),
    ];
    const checks: string[] = [];
    const lines = sentence.map(line => ({
        depth: line.depth,
        text: line.parts.map(part => {
            if (part.kind === 'word') return part.text;
            if (part.kind === 'condition') {
                checks.push(part.sentence);
                return [part.word, part.sentence].join(' ');
            }
            const step = formatWorkflowSummaryStepName(part.block);
            const guard = 'onlyWhen' in part.block && part.block.onlyWhen
                ? formatWorkflowConditionSentence(definition, part.block.onlyWhen) : null;
            if (guard !== null) checks.push(guard);
            if (part.block.kind === 'step' && part.block.decisionMode) checks.push(step);
            return [part.word, step, guard === null ? null : `${t('workflows.sentence.if')} ${guard}`].filter(Boolean).join(' ');
        }).join(' '),
    })).filter(line => line.text.length > 0);
    return { checks, lines };
}

type TriggerFacts = NonNullable<AutomationEventTestInputV1['trigger']>;
type ObservationFacts = AutomationEventTestInputV1['observation'];
type SourceFacts = Pick<TriggerFacts, 'eventRef' | 'sourceInstanceId' | 'sourceContractVersion'>;

function readSourceFacts({ eventRef, sourceInstanceId, sourceContractVersion }: SourceFacts): SourceFacts {
    return { eventRef, sourceInstanceId, sourceContractVersion };
}

export function TriggerEventDiagnostic(props: Readonly<{
    testID: string;
    serverId: string | null;
    disabled?: boolean;
    accountLifetime?: ServerAccountScopeLifetime | null;
}> & (Readonly<{ kind: 'savedSample'; automationId: string; triggerId: string; triggerRevision: number; accountLifetime: ServerAccountScopeLifetime }>
    | (Readonly<{ trigger: TriggerFacts | null }> & (
        | Readonly<{ kind: 'sample'; sample: ObservationFacts['payload'] }>
        | Readonly<{ kind: 'evidence'; evidence: ObservationFacts }>
        | Readonly<{ kind: 'retained'; retainedEvent: WorkflowRetainedEventDraftRef;
            readPreviewDefinition?: () => WorkflowRoleDefinition | undefined }>
    )))) {
    const savedSample = props.kind === 'savedSample';
    const sample = props.kind === 'sample' || savedSample;
    const trigger = savedSample ? null : props.trigger;
    const addressedLifetime = props.accountLifetime;
    const observationSource = savedSample ? JSON.stringify([props.automationId, props.triggerId, props.triggerRevision])
        : props.kind === 'sample' ? props.sample : props.kind === 'evidence' ? props.evidence : props.retainedEvent;
    const [testing, setTesting] = React.useState(false);
    const [tested, setTested] = React.useState<Readonly<{
        trigger: TriggerFacts | null;
        observationSource: typeof observationSource;
        lifetime: ServerAccountScopeLifetime;
        result: AutomationEventTestResultV1['result'] | 'filterRejected';
        field?: string;
        fileSummary?: string;
        preview?: WorkflowTriggerPreview;
    }> | null>(null);
    const current = React.useRef({ trigger, addressedLifetime, observationSource, disabled: props.disabled });
    current.current = { trigger, addressedLifetime, observationSource, disabled: props.disabled };
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    async function test() {
        const lifetime = addressedLifetime === undefined ? captureActiveServerAccountScopeLifetime() : addressedLifetime;
        if ((!savedSample && !trigger) || !lifetime?.isCurrent() || props.disabled || testing) return;
        if (props.kind === 'retained' && props.serverId !== lifetime.scope.serverId) return;
        const isCurrent = () => mounted.current && lifetime.isCurrent() && !current.current.disabled
            && current.current.trigger === trigger && current.current.addressedLifetime === addressedLifetime
            && current.current.observationSource === observationSource;
        setTesting(true);
        setTested(null);
        try {
            if (props.kind === 'retained' && trigger) {
                const ref = props.retainedEvent;
                const definition = props.readPreviewDefinition?.();
                const { detail, privateContent } = await sync.getAutomationRunDetailInspection(ref.automationId, ref.runId, {
                    accountLifetime: lifetime, eventOnly: true,
                });
                if (!isCurrent()) return;
                if (privateContent.event?.kind !== 'available' || detail.cause.kind !== 'trigger'
                    || detail.cause.occurrenceKey !== ref.occurrenceKey) {
                    void Modal.alert(t('common.error'), t('workflows.events.eventDraftUnavailable'));
                    return;
                }
                const { eventRef, payload } = privateContent.event.evidence;
                const match = evaluateAutomationEventFilterResultV1(trigger.filter, payload);
                const field = !match.matched && match.filterRuleIndex !== undefined
                    ? trigger.filter?.all[match.filterRuleIndex]?.field : undefined;
                const fileSummary = isFolderFileArrivedEventRefV1(eventRef)
                    && payload !== null && typeof payload === 'object' && !Array.isArray(payload)
                    && typeof payload.relativePath === 'string' && typeof payload.sizeBytes === 'number'
                    ? `${payload.relativePath} · ${formatAppDataBytes(payload.sizeBytes, { kind: 'storage' })}` : undefined;
                setTested({ trigger, observationSource, lifetime, result: match.matched ? 'matched' : 'filterRejected', field,
                    fileSummary, preview: definition ? describeTriggerPreview(definition) : undefined });
                return;
            }
            let testedTrigger = trigger;
            let samplePayload = props.kind === 'sample' ? props.sample : null;
            if (props.kind === 'savedSample') {
                const seed = await sync.getAutomationPluginEventEditSeed(props.automationId, props.triggerId, { accountLifetime: lifetime });
                if (!isCurrent()) return;
                if (seed?.expectedTriggerRevision === props.triggerRevision) {
                    samplePayload = buildPluginEventAutomationPayloadBrowser(seed.payloadSchema).samplePayload;
                    testedTrigger = { eventRef: seed.eventRef, sourceInstanceId: seed.source.sourceInstanceId,
                        sourceContractVersion: seed.source.sourceContractVersion,
                        filter: seed.filter, maximumObservationAgeMs: seed.maximumObservationAgeMs };
                }
            }
            if (!testedTrigger || (props.kind !== 'evidence' && samplePayload === null)) {
                if (isCurrent()) setTested({ trigger, observationSource, lifetime, result: 'invalid' });
                return;
            }
            const source = readSourceFacts(testedTrigger);
            const now = Date.now();
            const observation: ObservationFacts = props.kind === 'evidence'
                ? { ...readSourceFacts(props.evidence), occurredAt: props.evidence.occurredAt,
                    observationReceivedAt: props.evidence.observationReceivedAt, payload: props.evidence.payload }
                : { ...source, occurredAt: now, observationReceivedAt: now, payload: samplePayload };
            const { result } = await callWorkflowAction({
                actionId: 'workflow.trigger.test', accountLifetime: lifetime,
                ...(props.serverId ? { context: { serverId: props.serverId } } : {}),
                parseResult: (value) => AutomationEventTestResultV1Schema.parse(value),
                input: { trigger: { ...source, filter: testedTrigger.filter, maximumObservationAgeMs: testedTrigger.maximumObservationAgeMs }, observation },
            });
            if (isCurrent()) setTested({ trigger, observationSource, lifetime, result });
        } catch (error) {
            if (isCurrent()) void Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
        } finally {
            if (mounted.current) setTesting(false);
        }
    }

    const result = tested && tested.trigger === trigger && tested.observationSource === observationSource
        && tested.lifetime.isCurrent() && (addressedLifetime === undefined || tested.lifetime === addressedLifetime) ? tested : null;
    return <>
        <Item testID={props.testID} title={t(props.kind === 'retained' ? 'workflows.triggers.activity.testRetainedFilter'
            : sample ? 'workflows.triggers.activity.testSample' : 'workflows.triggers.activity.test')}
            subtitle={sample ? t('workflows.triggers.activity.testSampleDescription') : undefined}
            disabled={(!savedSample && !trigger) || props.disabled || testing} loading={testing} onPress={test} showChevron={false} />
        {result ? <Text testID={`${props.testID}-result`} accessibilityLiveRegion="polite" style={styles.testResult}>
            {[t(`workflows.triggers.activity.${result.result}`), result.field, result.fileSummary].filter(Boolean).join(' · ')}
        </Text> : null}
        {result?.preview ? <View testID={`${props.testID}-preview`} style={styles.preview}>
            {result.result === 'filterRejected' ? <Text style={styles.previewHeading}>
                {t('workflows.triggers.activity.previewIfMatched')}
            </Text> : null}
            <Text variant="body" emphasis="semiBold">{t('workflows.triggers.activity.previewDecide')}</Text>
            <Text style={styles.testResult}>
                {result.preview.checks.length > 0 ? result.preview.checks.join(' · ') : t('workflows.triggers.activity.previewNoChecks')}
            </Text>
            {result.preview.lines.length > 0 ? <>
                <Text variant="body" emphasis="semiBold">{t('workflows.triggers.activity.previewThen')}</Text>
                {result.preview.lines.map((line, index) => <Text key={index}
                    style={[styles.testResult, { marginStart: line.depth * 12 }]}>{line.text}</Text>)}
            </> : null}
        </View> : null}
    </>;
}
