import * as React from 'react';
import type { PassiveDocumentProps } from '@happier-dev/plugin-ui';
import { HtmlDocumentFrame } from '@/components/ui/surfaces/framed/HtmlDocumentFrame';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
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
        failure={deviceReason => <SurfaceStateCard
            testID={`${testID}-unavailable`}
            kind="error"
            title={t('common.unavailable')}
            reason={deviceReason ?? undefined}
            action={deviceReason ? undefined : {
                label: t('common.retry'),
                testID: `${testID}-unavailable-action`,
                onPress: () => setFailedBundle(undefined),
            }}
            accessibilitySemantics="alert"
        />}
        loading={null}
    />;
}
