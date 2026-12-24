import * as React from 'react';
import type { AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';

import type { ProjectSurfaceTargetV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import { resolveWorkspaceRefDisplayName } from '@/components/projects/resolveWorkspaceRefDisplayName';
import { getProjectSourceSharingAudience } from '@/components/projects/sources/projectSourcesController';
import { SubjectTriggersSection } from '@/components/workflows/triggers/SubjectTriggersSection';
import { workflowProjectTargetFromCheckout } from '@/sync/domains/workflows/workflowProjectTarget';

/**
 * The Project Overview's Automations widget (Plan 05 S5, lab automations-v-project): the shared resource section on
 * the logical Project, headed by its widget frame. The selected checkout only places execution; it is never the
 * attachment's identity.
 */
export function ProjectAutomationsWidgetBody(props: Readonly<{ target: ProjectSurfaceTargetV1; serverId: string }>): React.ReactElement {
    const { projectKey, checkout } = props.target;
    const subject = React.useMemo((): AutomationSubjectV1 => ({ kind: 'project', serverId: props.serverId, projectKey }),
        [props.serverId, projectKey]);
    const placement = React.useMemo(() => checkout ? workflowProjectTargetFromCheckout(checkout) : undefined, [checkout]);
    // A checkout in a remote workspace can't run a Workflow: the person picks another place, nothing is guessed.
    const executionContext = placement?.kind === 'machine' ? placement.target : placement ? null : undefined;
    const source = props.target.source?.source ?? null;
    const sourceAudience = React.useMemo(
        () => getProjectSourceSharingAudience({ current: source, canManage: true, detailStatus: 'ready' }),
        [source],
    );
    const name = source?.name ?? (checkout ? resolveWorkspaceRefDisplayName(checkout) : projectKey);
    return (
        <SubjectTriggersSection
            subject={subject}
            subjectName={name}
            sourceAudience={sourceAudience}
            executionContext={executionContext}
            presentation="widget"
        />
    );
}
