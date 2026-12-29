import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { t } from '@/text';

export function SavedSecretReplaceButton(props: Readonly<{
    onPress: () => void;
    disabled?: boolean;
    testID?: string;
}>) {
    return <RoundButton size="small" display="secondary" title={t('secrets.actions.replace')} {...props} />;
}
