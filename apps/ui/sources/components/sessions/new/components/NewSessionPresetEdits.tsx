import * as React from 'react';
import { View } from 'react-native';
import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

export function NewSessionPresetEdits({ presetName, onSave }: Readonly<{ presetName: string; onSave: () => void }>) {
    return <ComposerAuxiliaryFrame>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 8 }}>
            <Text variant="meta">{t('profilesPage.editedFrom', { name: presetName })}</Text>
            <TextLinkButton testID="new-session-save-as-preset" size="meta" label={t('profilesPage.saveAsPreset')} onPress={onSave} />
        </View>
    </ComposerAuxiliaryFrame>;
}
