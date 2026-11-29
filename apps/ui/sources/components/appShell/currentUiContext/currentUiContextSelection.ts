import type { ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { getActionContextualDefaults } from '@happier-dev/protocol/actions/actionSpecs';
import type { SessionBoundActionToolContext } from '@happier-dev/protocol/actions/actionToolContext';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactRevisionV1';

/** Host-private selected identities. They never enter the public UI snapshot. */
export type CurrentUiSelectedActionTarget = Readonly<{
    kind: 'session' | 'machine' | 'artifact' | 'workflowDefinition' | 'workflowRun' | 'discussion';
    id: string;
    serverId: string;
    label: string;
    machineId?: string;
    rootPath?: string;
    artifactRevision?: ArtifactRevisionV1;
}>;

/** Catalog declarations alone decide which selected kinds supply contextual operands. */
export function resolveSelectedActionTargets(spec: ActionSpec, targets: readonly CurrentUiSelectedActionTarget[]) {
    const defaults = getActionContextualDefaults(spec.id, {});
    const seen = new Set<string>();
    return targets.flatMap(target => {
        let context: SessionBoundActionToolContext;
        if (target.kind === 'session' && defaults?.sessionId === 'current_session') {
            context = { defaultSessionId: target.id, defaultSessionMachineId: target.machineId, defaultSessionRootPath: target.rootPath };
        } else if (target.kind === 'machine' && defaults?.machineId === 'current_session_machine' && !defaults.sessionId) {
            context = { defaultSessionMachineId: target.id };
        } else if (target.kind === 'discussion' && defaults?.discussionId === 'current_discussion') {
            context = { defaultDiscussionId: target.id };
        } else if (target.kind === 'artifact' && defaults?.artifactId === 'current_artifact') {
            context = { defaultArtifactId: target.id, defaultArtifactRevision: target.artifactRevision };
        } else {
            // Other kinds have no contextual-default declaration today. Publishing them
            // must not infer permission to overwrite arbitrary Action input fields.
            return [];
        }
        const key = JSON.stringify([target.kind, target.serverId, target.id]);
        if (seen.has(key)) return [];
        seen.add(key);
        return [{ target, context }];
    });
}
