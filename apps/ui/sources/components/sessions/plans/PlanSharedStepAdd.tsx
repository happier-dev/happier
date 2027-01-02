import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { SelectableRow } from '@/components/ui/lists/SelectableRow';
import { t } from '@/text';

import type { PlanSharedWorkflowModel } from './planSharedWorkflow';
import type { usePlanSharedStepWho } from './usePlanSharedStepWho';

/** A new step at this place: a few words, or one that was left out before. */
export function PlanSharedStepAdd(props: Readonly<{
    leftOut: PlanSharedWorkflowModel['leftOut'];
    testID: string;
    onWrite: (text: string) => void;
    describeWho: ReturnType<typeof usePlanSharedStepWho>;
    onBringBack: (step: PlanSharedWorkflowModel['leftOut'][number]) => void;
}>) {
    const { theme } = useUnistyles();
    const [text, setText] = React.useState('');
    const written = text.trim();
    const add = () => { if (written) props.onWrite(written); };
    return (
        <>
            <View style={styles.write}>
                <View style={styles.field}>
                    <FieldTextInput testID={`${props.testID}-text`} value={text} onChangeText={setText} autoFocus
                        accessibilityLabel={t('session.planOutput.sharedSteps.whatHere')} placeholder={t('session.planOutput.sharedSteps.whatHere')} onSubmitEditing={add} />
                </View>
                <RoundButton testID={`${props.testID}-add`} size="small" title={t('common.add')} disabled={!written} onPress={add} />
            </View>
            {props.leftOut.length ? <View style={styles.leftOut}>{props.leftOut.map(step => (
                <SelectableRow key={step.id} testID={`${props.testID}-back-${step.id}`} presentation="menu" title={step.name} subtitle={t('session.planOutput.sharedSteps.youLeftItOut')}
                    left={(step.who ? props.describeWho(step.who, 16).icon : null) ?? <Icon name={step.glyph} size={16} color={theme.colors.text.secondary} />} onPress={() => props.onBringBack(step)} />
            ))}</View> : null}
        </>
    );
}

const styles = StyleSheet.create(theme => ({
    write: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, paddingBottom: theme.space.s4 },
    field: { flex: 1, minWidth: 0 },
    leftOut: { marginHorizontal: -theme.space.s8 },
}));
