import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { t } from '@/text';

/** A template page whose address names no template: the whole page says why it can't open, and offers Home. */
export function BotTemplateAddressUnavailable(props: Readonly<{ testID?: string }>) {
    const router = useRouter();
    const testID = props.testID ?? 'bot-template-invalid-route';
    return <SurfaceStateCard replacesContent testID={testID} kind="error" title={t('botTemplates.unavailable')}
        reason={t('terminal.invalidConnectionLink')}
        action={{ label: t('common.home'), testID: `${testID}-home`, onPress: () => router.replace('/') }} />;
}
