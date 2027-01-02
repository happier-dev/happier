import * as React from 'react';
import { View } from 'react-native';

import type { InputFieldOptionsState } from '@/components/sessions/actions/inputFieldOptionsStore';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { CheckEventItems } from '@/components/workflows/checks/CheckEventRows';
import { CheckPluginReadingChoices, CheckPluginReadingItems, type OpenedPluginReading } from '@/components/workflows/checks/CheckPluginReadingRows';
import { CheckServiceGroup, CheckSourceGroup, CheckSourceRow } from '@/components/workflows/checks/CheckSourceRows';
import { CheckForm, VIEW_CHECK_SHEET } from '@/components/workflows/checks/ViewCheckSheet';
import type { QualifiedCheckSource } from '@/components/workflows/checks/viewCheck';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

const n = 'projects.deployments.monitoring.metric' as const;
const COMPUTER = 'Studio Mac';
const CONNECTION = 'Orders (production)';
const READING: OpenedPluginReading = { title: 'How long a statement takes', plugin: 'Database', computer: COMPUTER, projection: null, choice: {
    action: { pluginId: 'specimen.database', localId: 'stats' }, machineId: 'specimen', presentation: { title: 'How long a statement takes' },
    reading: { measure: 'specimen.mean_time', unit: 'ms', granularity: 'hour', subjectInput: 'statementKey', previousSampleInput: 'previousSample' }, canPreview: false, select: () => undefined } };
const CONNECTIONS: InputFieldOptionsState = { status: 'ready', options: [CONNECTION, 'Orders (staging)', 'Billing'].map(label => ({ value: label, label })) };
const STATEMENTS: InputFieldOptionsState = { status: 'ready', nextCursor: 'more', options: [
    'select o.id, o.total, c.name from orders o join customers c on c.id = o.customer_id where o.created_at > ? order by o.created_at desc limit ?',
    'update stock set left_over = left_over - ? where product_id = ?',
    'select count(*) from visits where day = ?',
].map(label => ({ value: label, label })) };
/** The duration of one statement, as the database plugin reads it. */
export const STATEMENT: QualifiedCheckSource = { kind: 'qualified', machineId: 'specimen', binding: { action: READING.choice.action, inputs: { statementKey: 'orders-by-customer' },
    measure: 'specimen.mean_time', unit: 'ms', granularity: 'hour', subject: 'orders-by-customer', previousSampleInput: 'previousSample' } };
const QUESTIONS: Readonly<Record<string, Readonly<{ question: string; about: string; state: InputFieldOptionsState }>>> = {
    'reading-connections': { question: 'Databases', about: COMPUTER, state: CONNECTIONS },
    'reading-statements': { question: 'Statements', about: CONNECTION, state: STATEMENTS },
    'reading-loading': { question: 'Statements', about: CONNECTION, state: { status: 'loading', options: [] } },
    'reading-empty': { question: 'Statements', about: CONNECTION, state: { status: 'ready', options: [] } },
    'reading-off': { question: 'Databases', about: COMPUTER, state: { status: 'failed', options: [], errorCode: 'machine_offline' } },
    'reading-removed': { question: 'Statements', about: CONNECTION, state: { status: 'failed', options: [], errorCode: 'database_target_unavailable' } },
};
const EVENTS: React.ComponentProps<typeof CheckEventItems>['events'] = [{ eventRef: { pluginId: 'specimen.messages', localId: 'mail' }, title: 'A new mail arrives', service: 'Mail', machineId: null }];
const nothing = () => {};

/** Dev-only: a number that a plugin reads: its row (`reading-pick`), then what it is read of (`-connections`, `-statements`, `-loading`, `-empty`, `-off`, `-removed`). */
function Window({ scene, setChrome }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    const gutter = useFlowSheetGutterPx();
    const step = QUESTIONS[scene];
    React.useEffect(() => { if (!step) setChrome?.({ kind: 'card', header: 'question', screenKey: 'pick', title: t(`${n}.pickTitle`),
        footer: <ModalCardFooterActions cancel={{ onPress: nothing, title: t('common.back') }} phoneCancel /> }); }, [setChrome, step]);
    return <View style={{ paddingHorizontal: gutter, paddingBottom: 16, gap: 12 }}>
        {step ? <CheckPluginReadingChoices {...step} setChrome={setChrome} retry={nothing} loadMore={nothing} onBack={nothing} onChoose={nothing} /> : <>
            <CompactSearchField value="" onChangeText={nothing} placeholder={t(`${n}.pickSearch`)} />
            <CheckSourceGroup><CheckSourceRow testID="check-number.specimen.orders-per-day" title="Orders per day" icon="chart-line" onPress={nothing} /></CheckSourceGroup>
            <CheckServiceGroup shown>
                <CheckEventItems events={EVENTS} onPick={nothing} />
                <CheckPluginReadingItems readings={[READING]} onOpen={nothing} />
            </CheckServiceGroup>
        </>}
    </View>;
}

/** What the bell on a statement opens (`reading-window`): the check of a statement that has no numbers yet. */
function CheckWindow({ scene: _scene, ...modal }: Readonly<{ scene: string }> & CustomModalInjectedProps) {
    return <CheckForm {...modal} source={STATEMENT} name="Statement duration" record={null} lifetime={useActiveServerAccountScopeLifetime()} sealed={false} canApprove={false} retry={nothing}
        read={{ kind: 'failed', message: null, reason: 'previous_sample_required', source: STATEMENT, machineId: 'specimen', homeCanLook: false }} />;
}

export function PluginReadingSpecimen({ scene }: Readonly<{ scene: string }>) {
    React.useEffect(() => {
        const id = Modal.show({ component: scene === 'reading-window' ? CheckWindow : Window, ...VIEW_CHECK_SHEET, props: { scene } });
        return () => Modal.hide(id);
    }, [scene]);
    return <View />;
}
