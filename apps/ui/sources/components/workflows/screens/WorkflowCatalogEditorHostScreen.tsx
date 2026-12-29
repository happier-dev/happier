import * as React from 'react';
import { View } from 'react-native';
import { Modal } from '@/modal';
import { getBuiltinWorkflowCatalogV1 } from '@happier-dev/protocol/workflows/builtins/catalog';

import { useOpenAppSection, useRouter } from '@/components/appShell/workspace/destinationRoute';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMountedRef } from '@/hooks/ui/useMountedRef';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useServerScopedMachine } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';

const selectCatalogMachineName = (machine: Machine | null): string | null => (machine ? getMachineDisplayName(machine) : null);
import { exportWorkflowDocumentViaAction } from '@/sync/domains/workflows/workflowInterchange';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { buildWorkflowEditorDraftFromDefinition } from '@/sync/domains/workflows/workflowAuthoring';
import { preparePluginWorkflowTemplateDraft, storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

import { confirmWorkflowDocumentExport } from '../actions/confirmWorkflowDocumentExport';
import { useWorkflowPluginSource } from '../library/workflowLibraryReads';
import { formatWorkflowProblemMessage } from '../presentation/workflowProblemPresentation';
import { useWorkflowTriggerSets } from '../triggers/useWorkflowTriggerSets';
import { accountWorkflowTriggerSets } from '@/sync/domains/workflows/workflowTriggerQuery';
import { readablePluginVersion } from '@/sync/domains/plugins/ui/installedPluginText';
import { AccountTriggersReadContent } from '../triggers/AccountTriggersSection';
import { WorkflowSentenceWord } from '../sentence/WorkflowSentenceChip';
import { workflowSentenceStyles } from '../sentence/workflowSentenceStyles';
import { formatTriggerSetSentence } from '../triggers/formatTriggerSummary';
import { readWorkflowCatalogEntry, useWorkflowCatalogStart, type WorkflowCatalogEntry } from '../run/useWorkflowCatalogStart';
import { WorkflowMissingDefinitionState } from './WorkflowMissingDefinitionState';
import { WorkflowBuiltinSessionButton } from '../library/WorkflowBuiltinsSection';
import { useDeviceType } from '@/utils/platform/responsive';
import { resolveDefaultWorkflowEditorView, WorkflowEditorBody, type WorkflowEditorView } from './WorkflowEditorBody';
import { useWorkflowAuthoringHost } from './useWorkflowAuthoringHost';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { useControlledWorkflowEditorDraftStore } from '../editor/workflowEditorDraftStore';

/** A read-only catalog source, resolved exactly through the shared definition Action owner. */
export function WorkflowPluginEditorHostScreen(props: Readonly<{ workflow: string; intent?: 'run' }>): React.ReactElement {
    const openSection = useOpenAppSection();
    const catalog = useWorkflowPluginSource(props.workflow);
    const focusedScope = useActiveServerAccountScope();
    const accountLifetime = useWorkflowAccountLifetime();
    const scope = accountLifetime === undefined ? focusedScope : accountLifetime?.scope;
    const plugin = catalog.source;
    if (plugin === null) {
        if (catalog.status === 'failed') return <SurfaceStateCard kind="error"
            title={t('workflows.loadFailedTitle')}
            reason={catalog.failure ? formatWorkflowProblemMessage(catalog.failure) : t('workflows.loadFailedBody')}
            action={{ label: t('workflows.retry'), onPress: catalog.retry }} />;
        if (catalog.status !== 'missing') return <SurfaceStateCard kind="loading" title={t('workflows.editor.loadingTitle')} />;
        return <WorkflowMissingDefinitionState onOpenCollection={() => openSection('/workflows', true)} />;
    }
    return <CatalogDefinition key={`${scope?.serverId}/${scope?.accountId}/${plugin.workflow}/${plugin.version}`}
        plugin={plugin} serverId={scope?.serverId ?? null} intent={props.intent} />;
}

/** Local built-ins do not depend on the Account library being available. */
export function WorkflowBuiltinEditorHostScreen(props: Readonly<{ workflow: string; intent?: 'run' }>): React.ReactElement {
    const openSection = useOpenAppSection();
    const focusedScope = useActiveServerAccountScope();
    const accountLifetime = useWorkflowAccountLifetime();
    const scope = accountLifetime === undefined ? focusedScope : accountLifetime?.scope;
    const entry = getBuiltinWorkflowCatalogV1().find((item) => item.id === props.workflow);
    if (entry === undefined) return <WorkflowMissingDefinitionState onOpenCollection={() => openSection('/workflows', true)} />;
    return <CatalogDefinition key={`${scope?.serverId}/${scope?.accountId}/${entry.id}/${entry.version}`}
        plugin={entry} serverId={scope?.serverId ?? null} intent={props.intent} />;
}

/** Catalog loading and admission only; the canonical editor owns the document. */
function CatalogDefinition(props: Readonly<{ plugin: WorkflowCatalogEntry; serverId: string | null; intent?: 'run' }>): React.ReactElement {
    const plugin = React.useMemo(() => readWorkflowCatalogEntry(props.plugin), [props.plugin]);
    const { builtin, testIDPrefix: prefix } = plugin;
    const sessionBound = builtin?.requiresOriginSession === true;
    const router = useRouter();
    const accountLifetime = useWorkflowAccountLifetime();
    const [open, setOpen] = React.useState(props.intent === 'run' && !sessionBound);
    const triggerRequest = React.useMemo(() => ({ workflow: plugin.workflow }), [plugin.workflow]);
    const workflowRead = useWorkflowTriggerSets(triggerRequest, accountLifetime);
    const accountSets = React.useMemo(() => accountWorkflowTriggerSets(workflowRead.sets), [workflowRead.sets]);
    const triggerRead = React.useMemo(() => ({ ...workflowRead, sets: accountSets }), [workflowRead, accountSets]);
    const triggers = React.useMemo(() => accountSets.flatMap(set => set.triggers), [accountSets]);
    const unmetTriggerRead = triggers.length === 0 && triggerRead.status !== 'ready';
    const triggerSummary = unmetTriggerRead
        ? t(triggerRead.status === 'failed' ? 'workflows.triggers.section.accountLoadFailed' : 'common.loading')
        : formatTriggerSetSentence(triggers);
    const [focusedLifetime] = React.useState(captureActiveServerAccountScopeLifetime);
    const lifetime = accountLifetime === undefined ? focusedLifetime : accountLifetime;
    const mounted = useMountedRef();
    const isCurrent = React.useCallback(() => mounted.current && lifetime?.isCurrent() === true, [lifetime, mounted]);
    // Run now anchors its composer under itself, as in the editor (convo-N7).
    const runAnchorRef = React.useRef<View | null>(null);
    const closeStart = React.useCallback(() => setOpen(false), []);
    const { review, target, machines } = useWorkflowCatalogStart({ entry: props.plugin, serverId: props.serverId,
        open, onClose: closeStart, anchorRef: runAnchorRef });
    const machineName = useServerScopedMachine(accountLifetime?.scope.serverId ?? props.serverId, target?.machineId ?? null, selectCatalogMachineName);
    const draft = React.useMemo(() => buildWorkflowEditorDraftFromDefinition({
        draftId: `catalog:${plugin.workflow}:${plugin.version}`, name: plugin.title, definition: plugin.definition,
    }), [plugin.definition, plugin.title, plugin.version, plugin.workflow]);
    const draftStore = useControlledWorkflowEditorDraftStore(draft);
    const [selectedBlockId, setSelectedBlockId] = React.useState<string | null>(null);
    const isPhone = useDeviceType() === 'phone';
    const [view, setView] = React.useState<WorkflowEditorView>(() => resolveDefaultWorkflowEditorView(isPhone));
    const host = useWorkflowAuthoringHost({ projectTarget: target, serverId: props.serverId });

    const duplicate = async () => {
        if (!isCurrent() || !lifetime) return;
        if ('workflow' in props.plugin) {
            const route = await preparePluginWorkflowTemplateDraft({ source: props.plugin, accountLifetime: lifetime,
                name: t('workflows.copyName', { name: plugin.title }) });
            if (route && isCurrent()) router.push(route as never);
            return;
        }
        const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ definition: plugin.definition,
            name: t('workflows.copyName', { name: plugin.title }),
            ...(plugin.description === undefined ? {} : { description: plugin.description }) }, accountLifetime);
        router.push({ pathname: '/workflows/new', params: { definitionDraftSeedId,
            ...(accountLifetime ? { serverId: accountLifetime.scope.serverId } : {}) } } as never);
    };
    const exportSource = async () => {
        if (!isCurrent()) return;
        try {
            const result = await exportWorkflowDocumentViaAction({
                definition: plugin.definition, title: plugin.title, description: plugin.description, accountLifetime: lifetime,
            });
            if (isCurrent()) await confirmWorkflowDocumentExport({ name: plugin.title, json: result.json, isCurrent });
        } catch {
            if (isCurrent()) Modal.alert(t('workflows.destination.exportFailedTitle'), t('workflows.loadFailedBody'));
        }
    };
    return <>
        {review}
        <WorkflowEditorBody
            draftStore={draftStore} onChange={() => {}} documentPresentation={{ editable: false,
                note: builtin === null ? t('workflows.plugins.readOnly') : t('workflows.examples.builtInDescription') }}
            machineName={machineName}
            projectTarget={target} projectMachines={machines}
            selectedBlockId={selectedBlockId} onSelectBlock={setSelectedBlockId} onCustomizeBlock={() => {}}
            view={view} onChangeView={setView}
            {...(sessionBound && builtin !== null
                ? { runNowAction: <WorkflowBuiltinSessionButton entry={builtin} primary testID={`${prefix}-run-now`} /> }
                : { onRunNow: () => setOpen(true), runNowAnchorRef: runAnchorRef })}
            onDuplicate={duplicate} onExportJson={() => { void exportSource(); }}
            menuActions={[{ id: 'export', title: t('workflows.exportJson'), onSelect: () => { void exportSource(); } }]}
            description={plugin.description}
            headerMeta={[{ key: 'catalog', text: 'workflow' in props.plugin ? [props.plugin.pluginId, readablePluginVersion(props.plugin.version)].filter(Boolean).join(' · ') : t('workflows.page.blocks.builtin') }]}
            authoringFacts={host.authoringFacts} composerScope={host.composerScope}
            triggersSummary={triggerSummary}
            triggersSentence={unmetTriggerRead ? (
                <SurfaceStateCard size="line" kind={triggerRead.status === 'failed' ? 'error' : 'loading'} title={triggerSummary}
                    {...(triggerRead.status === 'failed' ? { action: { label: t('workflows.triggers.popover.tryAgain'), onPress: triggerRead.retry } } : {})} />
            ) : (
                <View style={workflowSentenceStyles.line}><WorkflowSentenceWord>{triggerSummary}</WorkflowSentenceWord></View>
            )}
            triggersSection={<AccountTriggersReadContent first read={triggerRead} accountLifetime={accountLifetime} />}
            currentWorkflowRef={plugin.workflow} testIDPrefix={prefix}
        />
    </>;
}
