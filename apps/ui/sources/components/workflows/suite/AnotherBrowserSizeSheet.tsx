import { readWorkflowBrowserSizeV1, type WorkflowBrowserSizeV1 } from '@happier-dev/protocol/workflows/workflowReviewCaptureV1';
import { HappierFieldRow } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldItem } from '@/components/ui/forms/FieldItem';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { t } from '@/text';

import { showSuiteSheet, SuiteSheetBody, type SuiteSheetFrame } from './SuiteSheet';

type Props = SuiteSheetFrame & Readonly<{
    /** Takes the size; a sentence says why it can't. */
    onUse: (size: WorkflowBrowserSizeV1) => string | null | Promise<string | null>;
}>;

const sideOf = (text: string) => text.trim() === '' ? null : Number(text);

/** "Another size…": a browser window by its two sides. */
function AnotherBrowserSizeSheet({ onClose, onUse, setChrome, testID }: Props): React.ReactElement {
    const [width, setWidth] = React.useState('');
    const [height, setHeight] = React.useState('');
    const [refusal, setRefusal] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const size = readWorkflowBrowserSizeV1({ kind: 'custom', width: sideOf(width), height: sideOf(height) });
    const use = async () => {
        if (size === undefined || busy) return;
        setBusy(true);
        const refused = await onUse(size);
        setBusy(false);
        setRefusal(refused);
        if (refused === null) onClose();
    };
    const field = (side: 'width' | 'height', value: string, onChange: (text: string) => void) => {
        // The other side stands in as a whole number, so only this one is judged.
        const wrong = value.trim() !== '' && readWorkflowBrowserSizeV1({ kind: 'custom', width: 1, height: 1, [side]: sideOf(value) }) === undefined;
        return (
            <FieldItem label={t(`workflowSuites.sizes.${side}`)}>
                <FieldTextInput testID={`${testID}-${side}`} accessibilityLabel={t(`workflowSuites.sizes.${side}`)} value={value} inputMode="numeric" autoFocus={side === 'width'}
                    error={wrong ? t('workflowSuites.sizes.wholeNumber') : null} onChangeText={(text) => { setRefusal(null); onChange(text); }} onSubmitEditing={() => { void use(); }} />
            </FieldItem>
        );
    };
    const footer = (
        <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${testID}-cancel` }} status={refusal} statusTone="danger">
            <RoundButton testID={`${testID}-use`} title={t('workflowSuites.sizes.use')} disabled={size === undefined} loading={busy} onPress={() => { void use(); }} />
        </ModalCardFooterActions>
    );
    return (
        <SuiteSheetBody width="question" setChrome={setChrome} title={t('workflowSuites.sizes.anotherTitle')} subtitle={t('workflowSuites.sizes.anotherLead')} testID={testID} footer={footer}>
            <HappierFieldRow>{[field('width', width, setWidth), field('height', height, setHeight)]}</HappierFieldRow>
        </SuiteSheetBody>
    );
}

export const showAnotherBrowserSizeSheet = (props: Pick<Props, 'onUse' | 'testID'>): void =>
    showSuiteSheet(AnotherBrowserSizeSheet, { title: t('workflowSuites.sizes.anotherTitle'), subtitle: t('workflowSuites.sizes.anotherLead'), width: 'question' }, props);
