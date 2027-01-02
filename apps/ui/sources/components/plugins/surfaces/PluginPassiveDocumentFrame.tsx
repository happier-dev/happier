import * as React from 'react';
import type { PassiveDocumentProps } from '@happier-dev/plugin-ui';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

export function PluginPassiveDocumentFrame({ title, bundle, testID = 'plugin-passive-document' }: PassiveDocumentProps) {
    const [failedBundle, setFailedBundle] = React.useState<typeof bundle>();
    const frameKey = React.useId();
    return <HtmlDocumentFrame
        state={failedBundle === bundle ? { phase: 'failed' } : { phase: 'ready', bundle }}
        frameKey={frameKey}
        title={title}
        testID={testID}
        frameTestID={`${testID}-frame`}
        onError={() => setFailedBundle(bundle)}
        failure={deviceReason => <Text>{deviceReason ?? t('common.unavailable')}</Text>}
        loading={null}
    />;
}
