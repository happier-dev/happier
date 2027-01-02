import { collectWorkflowTeamReferencesV1 } from '@happier-dev/protocol/artifacts/teamArtifactReferenceV1';
import type { WorkflowDefinitionGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { omitWorkflowSavedFromV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows/workflowValidationV1';

import { showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { prepareTeamArtifactDraft } from '@/components/artifacts/owner/prepareTeamArtifactDraft';
import { formatWorkflowProblemMessage } from '@/components/workflows/presentation/workflowProblemPresentation';
import { Modal } from '@/modal';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { allocateWorkflowDefinitionId, createWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { t } from '@/text';

export function showWorkflowCopyTo({ lifetime, readSaved, sourceIsCurrent, onCopied, anchor }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    readSaved: (signal?: AbortSignal) => Promise<Pick<WorkflowDefinitionGetResultV1, 'definition' | 'metadata'>>;
    sourceIsCurrent?: () => boolean;
    onCopied: (definitionId: string) => void;
    anchor?: PopoverAnchor;
}>) {
    const isCurrent = () => lifetime.isCurrent() && (sourceIsCurrent?.() ?? true);
    const creates = new Map<string | undefined, Pick<Parameters<typeof createWorkflowDefinition>[0], 'definitionId' | 'definition' | 'metadata'>>();
    return showArtifactCopyDestinationSheet({ scope: lifetime.scope, copy: async (owner, action) => {
        if (!isCurrent()) return false;
        const key = owner?.teamId;
        try {
            let create = creates.get(key);
            if (!create) {
                const saved = await readSaved(action.getSignal());
                if (!isCurrent()) return false;
                const definition = await prepareTeamArtifactDraft({
                    body: omitWorkflowSavedFromV1(saved.definition), owner, scope: lifetime.scope, collect: collectWorkflowTeamReferencesV1,
                    // Leaving out the Role that chose the Agent leaves a Step without one: say so here, before the create refuses it.
                    parse: value => {
                        const checked = validateWorkflowDefinition(value);
                        if (!checked.valid || !checked.normalizedDefinition) throw new Error('workflow_definition_invalid');
                        return checked.normalizedDefinition;
                    }, isCurrent, signal: action.getSignal(),
                });
                if (!definition) return false;
                create = { definitionId: await allocateWorkflowDefinitionId(lifetime, owner, action.getSignal()), definition,
                    metadata: { ...saved.metadata, title: t('workflows.copyName', { name: saved.metadata.title }) } };
                creates.set(key, create);
            }
            const copied = await createWorkflowDefinition({ ...create, owner, accountLifetime: lifetime });
            if (!isCurrent()) return false;
            onCopied(copied.definitionId);
            return true;
        } catch (error) {
            if (isCurrent()) void Modal.alert(t('common.error'), formatWorkflowProblemMessage(error));
            return false;
        }
    } }, anchor);
}
