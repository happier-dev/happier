import { useRouter } from 'expo-router';
import * as React from 'react';
import { View } from 'react-native';

import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { WorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';

const LINK_ROW = { flexDirection: 'row' } as const;

/** The way from a refused start to the computer it names (its Agents page to set one up, or the computer itself), or to the Run on it. */
export function WorkflowRefusalMachineLink(props: Readonly<{
    link: NonNullable<WorkflowProblemPresentation['machineLink']>;
    /** Closes the panel that shows the refusal, so it doesn't stay over the page it leads to. */
    onLeave?: () => void;
    testID: string;
}>): React.ReactElement {
    const router = useRouter();
    const { link, onLeave } = props;
    return (
        <View style={LINK_ROW}>
            <RoundButton testID={props.testID} size="small" display="secondary" title={link.label} onPress={() => {
                onLeave?.();
                if ('runId' in link.target) router.push(createWorkflowRunRoute(link.target.runId, link.target.serverId) as never);
                else router.push(machinePageHref({ door: 'rail', target: link.target, ...(link.page ? { page: link.page } : {}),
                    ...(link.agentId ? { agentId: link.agentId } : {}) }) as never);
            }} />
        </View>
    );
}
