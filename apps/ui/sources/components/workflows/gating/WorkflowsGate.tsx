import * as React from 'react';
import { useDestinationParams } from '@/components/appShell/workspace/DestinationInstanceHost';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { resolveFeatureToggleHref } from '@/components/settings/features/featuresSettings';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveWorkflowsUnavailablePresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { useSetting } from '@/sync/domains/state/storage';
import { t } from '@/text';

import { useWorkflowsDestinationAccess } from './workflowsDestinationAccess';

/**
 * Opens Workflow authoring on the canonical enabled decision. An explicit Home
 * disablement still allows addressed Run details. Loading keeps the shell stable,
 * and a local-policy disablement offers Open Settings.
 *
 * `surface="destination"` is the Workflows home, which also governs triggers.
 */
export function WorkflowsGate(props: Readonly<
    | { surface?: 'destination' | 'workflow'; children: React.ReactNode }
    | { surface: 'run'; children: (workflowsEnabled: boolean) => React.ReactNode }
>): React.ReactElement {
    const params = useDestinationParams<{ serverId?: string | string[] }>();
    const serverId = Array.isArray(params.serverId) ? params.serverId[0] : params.serverId;
    const access = useWorkflowsDestinationAccess(serverId);
    const router = useRouter();
    const experimentsEnabled = useSetting('experiments') === true;

    if (access.kind === 'resolving') {
        return (
            <SurfaceStateCard
                testID="workflows-gate-loading"
                kind="loading"
                title={t('workflows.editor.loadingTitle')}
                accessibilitySemantics="status"
            />
        );
    }

    if (access.kind === 'locallyDisabled') {
        const destination = props.surface === 'destination';
        const settingHref = resolveFeatureToggleHref('workflows', experimentsEnabled, access.serverId);
        return (
            <SurfaceStateCard replacesContent
                testID="workflows-gate-local"
                kind="unavailable"
                title={t(destination ? 'workflows.destination.gate.localTitle' : 'workflows.destination.gate.dependencyTitle')}
                reason={t(destination ? 'workflows.destination.gate.localBody' : 'workflows.destination.gate.dependencyBody')}
                {...(settingHref === undefined ? {} : {
                    action: {
                        label: t('workflows.destination.gate.openSettings'),
                        onPress: () => router.push(settingHref as never),
                    },
                })}
                accessibilitySemantics="status"
            />
        );
    }

    if (access.kind === 'workflows') {
        return <>{props.surface === 'run' ? props.children(true) : props.children}</>;
    }

    if (props.surface === 'run' && access.kind === 'serverDisabled') {
        return <>{props.children(false)}</>;
    }

    const unavailable = resolveWorkflowsUnavailablePresentation();
    const serverDisabled = access.kind === 'serverDisabled';
    return (
        <SurfaceStateCard replacesContent
            testID="workflows-gate-disabled"
            kind="unavailable"
            title={serverDisabled ? t('workflows.destination.gate.serverTitle') : unavailable.title}
            reason={serverDisabled ? t('workflows.destination.gate.serverBody') : unavailable.message}
            accessibilitySemantics={unavailable.accessibilitySemantics}
        />
    );
}
