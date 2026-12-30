import * as React from 'react';
import { randomUUID } from '@/platform/randomUUID';
import { useRouter } from 'expo-router';
import { getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { resolveWorkflowProblemPresentation, formatWorkflowDefinitionLibraryTitle } from '../presentation/workflowProblemPresentation';
import { useWorkflowDefinitionLibrary } from '../library/workflowLibraryReads';
import { useWorkflowRunNowController } from './useWorkflowRunNowController';
import { openWorkflowToRun } from './workflowRunPress';
import { useWorkflowRunComposerModal } from './useWorkflowRunComposerModal';
import { useWorkflowComposerStart } from './useWorkflowComposerStart';
import { buildSavedWorkflowCommands, prepareSavedWorkflowInputs } from './savedWorkflowCommands';
import type { ActionSessionAddressV1 } from '@happier-dev/protocol/actions/sessionAddressV1';
import { getKeyboardCommand } from '@/keyboard/commands';
import { t } from '@/text';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';

/** Listing demands headers only, shared with the library and kept current by its existing push owner. */
export function useSavedWorkflowKeyboardCommands(enabled: boolean, options?: Readonly<{ demanded?: boolean }>) {
    const demanded = options?.demanded !== false;
    const library = useWorkflowDefinitionLibrary({ enabled, demanded });
    React.useEffect(() => {
        if (enabled && demanded && library.hasMore && !library.loadingMore && !library.loadMoreFailed) library.loadMore();
    }, [enabled, demanded, library.hasMore, library.loadingMore, library.loadMoreFailed, library.loadMore, library.definitions]);
    const commands = React.useMemo(() => library.definitions.flatMap(definition => {
        const command = getKeyboardCommand(`workflow:${encodeURIComponent(definition.definitionId)}`);
        return command ? [{ ...command, settingsTitle: formatWorkflowDefinitionLibraryTitle(definition) }] : [];
    }), [library.definitions]);
    return { commands, definitions: library.definitions };
}

/** Palette and key share Home placement and Session-origin admission. */
export function useSavedWorkflowCommands(enabled: boolean, configuredIds: readonly string[], options?: Readonly<{ demanded?: boolean }>) {
    const lifetime = useActiveServerAccountScopeLifetime();
    const library = useSavedWorkflowKeyboardCommands(enabled, options);
    const runNow = useWorkflowRunNowController(lifetime);
    const preparation = useWorkflowComposerStart({ accountLifetime: lifetime, onStarted: () => {} });
    const router = useRouter();
    const runIds = React.useRef(new Map<string, string>());
    const invoke = React.useCallback(async (definitionId: string, originSession?: ActionSessionAddressV1) => {
        try {
            if (!originSession) {
                if (lifetime?.isCurrent()) openWorkflowToRun(router, definitionId);
                return;
            }
            if (!areServerProfileIdentifiersEquivalent(originSession.serverId, lifetime?.scope.serverId)) {
                throw new WorkflowActionError({ message: 'action_account_scope_changed', rawCode: 'action_account_scope_changed' });
            }
            const saved = await getWorkflowDefinition({ definitionId, accountLifetime: lifetime });
            if (!lifetime?.isCurrent()) return;
            const prepared = prepareSavedWorkflowInputs(saved.definition.inputs, originSession);
            if (!prepared.complete) {
                preparation.start({ id: saved.definitionId, name: saved.metadata.title, description: '', definition: saved.definition,
                    source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision } }, { originSession });
                return;
            }
            // An unconfirmed start is repeated only by the command that made it, with the same inputs.
            const press = JSON.stringify([saved.definitionId, originSession, prepared.inputs]);
            const earlier = runIds.current.get(press);
            const runId = earlier !== undefined && runNow.hasUnsettledAdmission(earlier) ? earlier : randomUUID();
            runIds.current.set(press, runId);
            await runNow.runNow({ runId, source: { kind: 'saved', definitionId: saved.definitionId, revision: saved.revision },
                reviewedDefinition: saved.definition, metadata: { title: saved.metadata.title },
                inputs: prepared.inputs, originSessionId: originSession.sessionId });
        } catch (error) {
            const problem = resolveWorkflowProblemPresentation(error);
            await Modal.alertAsync(t('workflows.start.workflow'), problem.message);
        }
    }, [lifetime, router, runNow, preparation]);
    useWorkflowRunComposerModal({ open: preparation.composerProps !== null, props: preparation.composerProps, accountLifetime: lifetime });
    const build = React.useCallback((originSession?: ActionSessionAddressV1) => buildSavedWorkflowCommands({
        definitions: library.definitions, configuredIds, invoke: definitionId => invoke(definitionId, originSession),
    }), [library.definitions, configuredIds, invoke]);
    return { build, commands: library.commands };
}
