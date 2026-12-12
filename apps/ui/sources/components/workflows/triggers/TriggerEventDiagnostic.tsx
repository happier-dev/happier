import * as React from 'react';
import { StyleSheet } from 'react-native-unistyles';
import {
    AutomationEventTestResultV1Schema,
    type AutomationEventTestInputV1,
    type AutomationEventTestResultV1,
} from '@happier-dev/protocol/automations/automationEventTestV1';
import { evaluateAutomationEventFilterResultV1 } from '@happier-dev/protocol/automations/automationEventV1';

import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import { captureActiveServerAccountScopeLifetime, type ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import type { WorkflowRetainedEventDraftRef } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import { sync } from '@/sync/sync';
import { t } from '@/text';

const styles = StyleSheet.create((theme) => ({
    testResult: { color: theme.colors.text.primary },
}));

type TriggerFacts = NonNullable<AutomationEventTestInputV1['trigger']>;
type ObservationFacts = AutomationEventTestInputV1['observation'];
type SourceFacts = Pick<TriggerFacts, 'eventRef' | 'sourceInstanceId' | 'sourceContractVersion'>;

function readSourceFacts({ eventRef, sourceInstanceId, sourceContractVersion }: SourceFacts): SourceFacts {
    return { eventRef, sourceInstanceId, sourceContractVersion };
}

export function TriggerEventDiagnostic(props: Readonly<{
    testID: string;
    trigger: TriggerFacts | null;
    serverId: string | null;
    disabled?: boolean;
}> & (Readonly<{ kind: 'sample'; sample: ObservationFacts['payload'] }>
    | Readonly<{ kind: 'evidence'; evidence: ObservationFacts }>
    | Readonly<{ kind: 'retained'; retainedEvent: WorkflowRetainedEventDraftRef }>)) {
    const sample = props.kind === 'sample';
    const observationSource = props.kind === 'sample' ? props.sample : props.kind === 'evidence' ? props.evidence : props.retainedEvent;
    const [testing, setTesting] = React.useState(false);
    const [tested, setTested] = React.useState<Readonly<{
        trigger: TriggerFacts;
        observationSource: typeof observationSource;
        lifetime: ActiveServerAccountScopeLifetime;
        result: AutomationEventTestResultV1['result'] | 'filterRejected';
        field?: string;
    }> | null>(null);
    const current = React.useRef({ trigger: props.trigger, observationSource, disabled: props.disabled });
    current.current = { trigger: props.trigger, observationSource, disabled: props.disabled };
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);

    async function test() {
        const trigger = props.trigger;
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!trigger || !lifetime || props.disabled || testing) return;
        if (props.kind === 'retained' && props.serverId !== lifetime.scope.serverId) return;
        const isCurrent = () => mounted.current && lifetime.isCurrent() && !current.current.disabled
            && current.current.trigger === trigger && current.current.observationSource === observationSource;
        setTesting(true);
        setTested(null);
        try {
            if (props.kind === 'retained') {
                const ref = props.retainedEvent;
                const { detail, privateContent } = await sync.getAutomationRunDetailInspection(ref.automationId, ref.runId, {
                    accountLifetime: lifetime, eventOnly: true,
                });
                if (!isCurrent()) return;
                if (privateContent.event?.kind !== 'available' || detail.cause.kind !== 'trigger'
                    || detail.cause.occurrenceKey !== ref.occurrenceKey) {
                    void Modal.alert(t('common.error'), t('workflows.events.eventDraftUnavailable'));
                    return;
                }
                const match = evaluateAutomationEventFilterResultV1(trigger.filter, privateContent.event.evidence.payload);
                const field = !match.matched && match.filterRuleIndex !== undefined
                    ? trigger.filter?.all[match.filterRuleIndex]?.field : undefined;
                setTested({ trigger, observationSource, lifetime, result: match.matched ? 'matched' : 'filterRejected', field });
                return;
            }
            const source = readSourceFacts(trigger);
            const now = Date.now();
            const observation: ObservationFacts = props.kind === 'sample'
                ? { ...source, occurredAt: now, observationReceivedAt: now, payload: props.sample }
                : { ...readSourceFacts(props.evidence), occurredAt: props.evidence.occurredAt,
                    observationReceivedAt: props.evidence.observationReceivedAt, payload: props.evidence.payload };
            const { result } = await callWorkflowAction({
                actionId: 'workflow.trigger.test', accountLifetime: lifetime,
                ...(props.serverId ? { context: { serverId: props.serverId } } : {}),
                parseResult: (value) => AutomationEventTestResultV1Schema.parse(value),
                input: { trigger: { ...source, filter: trigger.filter, maximumObservationAgeMs: trigger.maximumObservationAgeMs }, observation },
            });
            if (isCurrent()) setTested({ trigger, observationSource, lifetime, result });
        } catch (error) {
            if (isCurrent()) void Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
        } finally {
            if (mounted.current) setTesting(false);
        }
    }

    return <>
        <Item testID={props.testID} title={t(props.kind === 'retained' ? 'workflows.triggers.activity.testRetainedFilter'
            : sample ? 'workflows.triggers.activity.testSample' : 'workflows.triggers.activity.test')}
            subtitle={sample ? t('workflows.triggers.activity.testSampleDescription') : undefined}
            disabled={!props.trigger || props.disabled || testing} loading={testing} onPress={test} showChevron={false} />
        {tested && tested.trigger === props.trigger && tested.observationSource === observationSource && tested.lifetime.isCurrent()
            ? <Text testID={`${props.testID}-result`} accessibilityLiveRegion="polite" style={styles.testResult}>
                {`${t(`workflows.triggers.activity.${tested.result}`)}${tested.field ? ` · ${tested.field}` : ''}`}
            </Text> : null}
    </>;
}
