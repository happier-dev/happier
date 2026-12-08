import { ProviderModelDescriptorV1Schema } from '@happier-dev/protocol/models/descriptor';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { t } from '@/text';
import { ProviderModelEditorField } from './ProviderReasoningEffortField';

export function parseProviderModelContextWindow(text: string) {
    const value = text.trim();
    return ProviderModelDescriptorV1Schema.shape.contextWindowTokens.safeParse(
        value === '' ? undefined : /^\d+$/.test(value) ? Number(value) : Number.NaN,
    );
}

export function ProviderModelContextWindowField(props: Readonly<{
    value: string;
    error: string | null;
    editable: boolean;
    onChangeText: (value: string) => void;
    onSubmitEditing?: () => void;
}>) {
    const label = t('settingsProviders.models.contextWindow');
    const labelNativeID = 'provider-manual-model-context-window-label';
    return (
        <ProviderModelEditorField
            label={label}
            description={t('settingsProviders.models.contextWindowDescription')}
            labelNativeID={labelNativeID}
        >
            <FieldTextInput
                testID="provider-manual-model-context-window"
                accessibilityLabel={label}
                accessibilityLabelledBy={labelNativeID}
                placeholder={t('settingsProviders.models.outputAllowancePlaceholder')}
                keyboardType="number-pad"
                inputMode="numeric"
                {...props}
                error={props.error ?? undefined}
            />
        </ProviderModelEditorField>
    );
}
