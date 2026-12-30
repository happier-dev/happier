import * as React from 'react';
import type { WorkflowSessionCaptureResultV1, WorkflowSessionCaptureSourcesV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { workflowStepPromptLabel } from '@happier-dev/protocol/workflows/workflowStepLabel';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { useRouter, type Href } from '@/components/appShell/workspace/destinationRoute';
import { toggled, WorkflowCapturePanel, type WorkflowCaptureOpenPoint, type WorkflowCaptureStep,
    type WorkflowCaptureStepPatch } from '@/components/discussions/DiscussionPatternCapturePanel';
import { useRoleCatalog } from '@/components/roles/catalog/useRoleCatalog';
import { readExecutionRunAgentActivityStatus, resolveAgentActivityStatusPresentation } from '@/components/sessions/agents/presentation/sessionAgentActivityPresentation';
import type { PopoverAnchor } from '@/components/ui/popover';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import type { WorkflowSessionCaptureSelection } from '@/sync/domains/workflows/workflowDefinitionActions';
import { t } from '@/text';

import { useSessionWorkflowCapture } from './useSessionWorkflowCapture';

type SourceItem = WorkflowSessionCaptureSourcesV1['items'][number];
type Choice = NonNullable<WorkflowSessionCaptureSelection['choices']>[number];
type Choices = ReadonlyMap<string, Omit<Choice, 'id'>>;
type Sources = Readonly<{ items: readonly SourceItem[] | null; error: unknown }>;
/** One reading of the chosen work. A new object reads again, also when nothing in it changed (Try again). */
type Reading = Readonly<{ itemIds: readonly string[]; choices: Choices; forEditor: boolean }>;
type Outcome = Readonly<{ reading: Reading; draft: WorkflowSessionCaptureResultV1 | null; error: unknown }>;
type UnresolvedPoint = WorkflowSessionCaptureResultV1['unresolved'][number];

const NO_CHOICES: Choices = new Map();
const NO_ITEMS: readonly SourceItem[] = [];
const GROUPS = [['plan_item', 'planTitle'], ['helper_run', 'helpersTitle'], ['request', 'requestsTitle']] as const;

/** What a session did, step by step, is chosen from the start; its messages are a choice of their own. */
function suggestedItems(items: readonly SourceItem[]): ReadonlySet<string> {
    const kind = (['plan_item', 'helper_run'] as const).find(candidate => items.some(item => item.kind === candidate));
    return new Set(items.filter(item => item.kind === kind && item.outcome !== 'cancelled').map(item => item.id));
}

/** A piece goes by the name its step gets in the editor: what it asks for. */
function stepName(text: string): string | null {
    return workflowStepPromptLabel({ document: { text, references: [], attachments: [] } });
}

function itemTitle(item: SourceItem): string {
    return stepName(item.requestText) ?? item.title;
}

function itemState(item: SourceItem): string | null {
    if (item.kind === 'helper_run') return resolveAgentActivityStatusPresentation(readExecutionRunAgentActivityStatus(item.outcome), item.outcome === 'running').label;
    if (item.kind === 'plan_item' && item.outcome === 'complete') return t('sessionCompanion.plan.stepDone');
    if (item.kind === 'plan_item' && item.outcome === 'active') return t('sessionCompanion.plan.stepCurrent');
    return null;
}

/**
 * Save as workflow (Use again in a Session's ⋯): choose from what the Session did, settle what is open and open the
 * unsaved draft in the ordinary editor. Closed, it reads nothing and keeps what was chosen.
 */
export function SessionWorkflowCapture(props: Readonly<{
    sessionId: string;
    serverId: string;
    title: string;
    accountLifetime: ServerAccountScopeLifetime;
    open: boolean;
    anchor?: PopoverAnchor;
    onClose: () => void;
}>) {
    const { sessionId, serverId, title, accountLifetime, open, onClose } = props;
    const router = useRouter();
    const session = React.useMemo(() => ({ sessionId, serverId }), [serverId, sessionId]);
    const capture = useSessionWorkflowCapture({ session, accountLifetime });
    const [sources, setSources] = React.useState<Sources>({ items: null, error: null });
    const [sourcesAttempt, setSourcesAttempt] = React.useState(0);
    const [picked, setPicked] = React.useState<ReadonlySet<string> | null>(null);
    const [choices, setChoices] = React.useState<Choices>(NO_CHOICES);
    const [reading, setReading] = React.useState<Reading | null>(null);
    const [outcome, setOutcome] = React.useState<Outcome | null>(null);
    const [typedName, setTypedName] = React.useState<string | null>(null);
    const name = (typedName ?? title).trim() || title;
    const latestName = React.useRef(name);
    latestName.current = name;

    const openEntry = useEventCallback((entry: Href) => {
        onClose();
        router.push(entry);
    });

    React.useEffect(() => {
        if (!open) return;
        const controller = new AbortController();
        setSources(current => ({ ...current, error: null }));
        capture.loadSources(controller.signal).then(
            ({ items }) => { if (!controller.signal.aborted) setSources({ items, error: null }); },
            (error: unknown) => { if (!controller.signal.aborted) setSources(current => ({ ...current, error })); },
        );
        return () => controller.abort();
    }, [capture, open, sourcesAttempt]);

    React.useEffect(() => {
        if (!open || !reading) return;
        const controller = new AbortController();
        void (async () => {
            try {
                const result = await capture.capture({ itemIds: [...reading.itemIds], name: latestName.current,
                    choices: [...reading.choices].map(([id, choice]) => ({ id, ...choice })) }, controller.signal);
                if (!result || controller.signal.aborted) return;
                const entry = reading.forEditor ? result.prepareEditorEntry() : null;
                if (!entry) return setOutcome({ reading, draft: result.draft, error: null });
                // Opened again later, the panel shows this review; only the person opens the editor.
                setReading({ ...reading, forEditor: false });
                openEntry(entry);
            } catch (error) {
                if (!controller.signal.aborted) setOutcome(current => ({ reading, draft: current?.draft ?? null, error }));
            }
        })();
        return () => controller.abort();
    }, [capture, open, openEntry, reading]);

    const items = sources.items ?? NO_ITEMS;
    const itemById = React.useMemo(() => new Map(items.map(item => [item.id, item])), [items]);
    const chosen = React.useMemo(() => picked === null ? suggestedItems(items)
        : new Set(items.filter(item => picked.has(item.id)).map(item => item.id)), [items, picked]);
    const roles = useRoleCatalog(serverId, accountLifetime, items.some(item => item.actor?.kind === 'role'));
    const who = (item: SourceItem | undefined): string | null => {
        const actor = item?.actor;
        if (!actor) return null;
        return actor.kind === 'agent' ? resolveAgentCatalogTitle(actor.agentTarget.identity.localId)
            : resolveRoleDisplayName(actor.roleId, undefined, {
                entry: roles.entries.find(entry => entry.roleId === actor.roleId) ?? null, status: roles.status });
    };

    const close = () => {
        // Closing also takes back "Open in editor" while its last reading runs.
        if (reading?.forEditor) setReading({ ...reading, forEditor: false });
        onClose();
    };
    const read = (itemIds: readonly string[], next: Choices, forEditor = false) => setReading({ itemIds, choices: next, forEditor });
    const change = (id: string, role: Choice['role'], patch: Partial<Omit<Choice, 'id'>>): Choices =>
        new Map(choices).set(id, { role, ...choices.get(id), ...patch });
    const apply = (next: Choices, itemIds = reading?.itemIds ?? []) => {
        setChoices(next);
        read(itemIds, next);
    };
    const choose = (step: WorkflowCaptureStep, { role, usesIds }: WorkflowCaptureStepPatch) => apply(change(step.id, step.role, {
        ...(role ? { role } : {}), ...(usesIds ? { dependsOnIds: [...usesIds] } : {}) }));

    const draft = outcome?.draft ?? null;
    const steps = draft?.steps.map(({ dependsOnIds, instruction, ...step }): WorkflowCaptureStep => {
        const item = itemById.get(step.id);
        return { ...step, usesIds: dependsOnIds, perRun: true, work: {
            title: stepName(instruction ?? step.text) ?? (item?.title || t('workflows.start.capture.roleStep')),
            who: who(item), instruction: choices.get(step.id)?.instruction ?? instruction ?? step.text } };
    });
    const describe = (point: UnresolvedPoint): WorkflowCaptureOpenPoint => {
        const { id, reason, dependencyId } = point;
        const base = { stepId: id ?? null, blocks: draft?.definition === null
            && (reason === 'missing_dependency' || reason === 'dependency_cycle' || reason === 'no_steps' || reason === 'instruction_required') };
        if (reason !== 'missing_dependency') return { ...base, text: t(`workflows.start.capture.session.reasons.${reason}`) };
        const missing = dependencyId === undefined ? undefined : itemById.get(dependencyId);
        const step = steps?.find(candidate => candidate.id === id);
        return { ...base, text: t('workflows.start.capture.session.missingUse', { name: missing ? itemTitle(missing) : t('common.unavailable') }),
            actions: !step || !reading || dependencyId === undefined ? [] : [
                ...(missing ? [{ id: 'add', label: t('workflows.start.capture.session.addUse'), onPress: () => {
                    const itemIds = items.map(item => item.id).filter(itemId => itemId === dependencyId || reading.itemIds.includes(itemId));
                    setPicked(new Set(itemIds));
                    // Left out before, it is a step again.
                    apply(choices.get(dependencyId)?.role === 'exclude' ? change(dependencyId, 'step', { role: 'step' }) : choices, itemIds);
                } }] : []),
                { id: 'drop', label: t('workflows.start.capture.session.dropUse'),
                    onPress: () => choose(step, { usesIds: step.usesIds.filter(used => used !== dependencyId) }) },
            ] };
    };
    const openPoints = draft?.unresolved.map(describe) ?? [];
    const blocked = new Set(openPoints.filter(point => point.blocks).map(point => point.stepId)).size;
    const settled = outcome !== null && outcome.reading === reading;
    const failed = settled && outcome.error !== null;
    const opening = reading?.forEditor === true && !settled;
    // Words typed since the last reading may settle what blocked it: opening reads them first.
    const edited = reading !== null && choices !== reading.choices;

    return (
        <WorkflowCapturePanel
            open={open}
            anchor={props.anchor}
            onClose={close}
            copy={{
                icon: 'tree-structure',
                title: t('crews.useAgainWorkflow'),
                subtitle: t('workflows.start.capture.subtitle', { title }),
                choose: t('workflows.start.capture.session.choose'),
                empty: t('workflows.start.capture.session.empty'),
                change: t('workflows.start.capture.session.change'),
                needsReview: t('workflows.start.capture.session.needsReview', { count: blocked }),
                privacy: t('workflows.start.capture.session.privacy'),
                roleInput: t('workflows.start.capture.session.roleInput'),
            }}
            name={typedName ?? title}
            onNameChange={setTypedName}
            choices={reading ? null : {
                groups: GROUPS.flatMap(([kind, label]) => {
                    const group = items.filter(item => item.kind === kind);
                    return group.length === 0 ? [] : [{ id: kind, title: t(`workflows.start.capture.session.${label}`), items: group.map(item => {
                        const facts = [item.kind === 'helper_run' ? item.title : null, who(item), itemState(item)].filter(Boolean);
                        return { id: item.id, title: itemTitle(item), detail: facts.length ? facts.join(' · ') : undefined };
                    }) }];
                }),
                chosen,
                onToggle: id => setPicked(toggled(chosen, id)),
                onReview: () => read(items.map(item => item.id).filter(id => chosen.has(id)), choices),
                state: sources.error !== null && sources.items === null ? { kind: 'failed', error: sources.error, onRetry: () => setSourcesAttempt(attempt => attempt + 1) }
                    : sources.items === null ? { kind: 'loading' } : undefined,
            }}
            review={{
                status: failed ? 'failed' : settled ? 'review' : 'loading',
                error: outcome?.error ?? null,
                draft: draft && steps ? { definition: draft.definition, inputs: draft.inputs, steps } : null,
                openPoints,
                blocked,
                onRetry: () => { if (reading) read(reading.itemIds, choices); },
                onChooseAgain: () => { setPicked(new Set(reading?.itemIds)); setReading(null); setOutcome(null); },
                onChoose: choose,
                onInstruction: (step, instruction) => setChoices(change(step.id, step.role, { instruction })),
                onInstructionDone: () => { if (edited) read(reading.itemIds, choices); },
            }}
            canOpenEditor={!failed && draft !== null && (draft.definition !== null || edited)}
            openingEditor={opening}
            onOpenEditor={() => { if (reading) read(reading.itemIds, choices, true); }}
            accountLifetime={accountLifetime}
        />
    );
}
