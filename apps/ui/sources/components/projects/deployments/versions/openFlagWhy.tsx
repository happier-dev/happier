import * as React from 'react';
import { View } from 'react-native';

import { Modal } from '@/modal';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { t } from '@/text';

import type { DeploymentChangeView, DeploymentVersionView } from './deploymentVersionViews';
import { FlagWhy, type VersionExplanation, type VersionVisitor } from './FlagWhy';
import { changeTitle } from './versionWords';

type Input = Readonly<{
    change: Pick<DeploymentChangeView, 'title' | 'key'>;
    version: DeploymentVersionView;
    nowMs: number;
    groups: React.ComponentProps<typeof FlagWhy>['groups'];
    /** Runs the published rule for one visitor, as the Home does for a page. */
    useExplanation: (visitor: VersionVisitor) => Readonly<{ status: 'loading' | 'ready' | 'unavailable'; value: VersionExplanation | null; retry: () => void }>;
}>;

export function openFlagWhy(input: Input): void {
    Modal.show({
        component: FlagWhySheet,
        props: input,
        closeOnBackdrop: true,
        chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto', dimensions: { size: 'dialog', maxHeightRatio: 0.9 }, testID: 'visitor-why',
            title: t('visitorVersions.whyThis'), subtitle: `${changeTitle(input.change)} · ${input.version.environmentName}` },
    });
}

function FlagWhySheet({ version, groups, nowMs, useExplanation }: Input) {
    const gutter = useFlowSheetGutterPx();
    const [visitor, setVisitor] = React.useState<VersionVisitor>({ personId: null, groupIds: [], path: '/' });
    const { status, value, retry } = useExplanation(visitor);
    return <View style={{ paddingHorizontal: gutter, paddingBottom: 20 }}><FlagWhy version={version} groups={groups} visitor={visitor} onVisitorChange={setVisitor} answer={value} status={status} nowMs={nowMs} onRetry={retry} /></View>;
}
