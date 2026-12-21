import { VoiceTrackedSessionAddressV1Schema } from '@happier-dev/protocol/sessions/follow/voiceTrackedTargetsCompatibilityV1';
import { StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readInputPath } from '@happier-dev/protocol/inputs';
import { SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1 } from '@happier-dev/protocol/inputs/savedHealthCheckOptions';
import { TELEMETRY_KEY_FLOW_HEALTH_KIND_V1 } from '@happier-dev/database-protocol';
import { composeWidgetGroupContextV1, type WidgetInputBindingsV1, isWidgetTargetHostableV1, proposeWidgetInputDefaultBindingsV1, projectWidgetBindingInputV1, resolveConfiguredWidgetInputs, readWidgetInputTargetV1, widgetCandidateDefinitionV1, isSameWidgetDefinitionV1, countWidgetInstancesV1, type WidgetSizeV1, type WidgetInstanceV1, type WidgetSurfaceRefV1 } from '@happier-dev/protocol/widgets';

import type { SessionBoardCommandOutcome } from '@/components/sessions/board/useSessionBoardController';
import type { WidgetCandidate } from '@/components/widgets/widgetCatalog';
import { readWidgetGroupInputCandidate } from '@/components/widgets/group/widgetGroupInputs';
import {
    proposeWidgetSetupDraft,
    type WidgetSetup,
    type WidgetSetupDraft,
    type WidgetSetupField,
    type WidgetSetupSubmitResult,
} from '@/components/widgets/add/widgetSetupModel';
import { getPreferredLanguage, t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { normalizeWidgetSizeForSurfaceV1, resolveWidgetSizeChoicesV1 } from '@happier-dev/protocol/widgets';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { isPublicProfileWidgetSurfaceV1, projectWidgetPublicProfileDescriptorV1, translateWidgetPublicProfileCopyV1, resolveWidgetPublicProfileInputsV1 } from '@happier-dev/protocol/widgets';
import type { ProjectWidgetAreaContextV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';
import type { WidgetGroupInputReadings } from '../group/widgetGroupFollowedInputs';
import { describeWidgetPageBindingValue, type WidgetBindingValueLabel } from './widgetBindingValueLabel';

/**
 * One named slot a page or area fills (lab `dashboards` PG, P1): "This page" (a plugin page's
 * filter), "This project" or "This checkout". `value` is its current value for people, or `null`
 * while the host cannot supply one; a null slot is never followed, so its input is asked for.
 */
export type WidgetSurfaceContextSlot = Readonly<{
    /** The follow label: "This page", "This project", "The checkout you're on". */
    label: string;
    value: Readonly<{ value: JsonValue; label: WidgetBindingValueLabel; description?: string }> | null;
    /** A runtime scope value can remain admitted without being offered as an editor input. */
    offered?: false;
    group?: true;
    /** The originating surface slot of a group alias, which can override the intrinsic Session offer. */
    groupAlias?: string;
}>;

/**
 * What a hosting surface fills on its own (WidgetSurface `providedContext`). A Session Board or
 * Companion offers its Session ("This session"); Home offers none, so a Session input there is
 * chosen. A plugin page area or a Project aside offers named `slots`: an input follows the slot its
 * path names (the area's declared context, `filter` → `filter`). The binder
 * (`resolveConfiguredWidgetInputs`) re-resolves every slot on every read; this description only
 * names them for people.
 */
export type WidgetSurfaceContext = Readonly<{
    /** Exact host-owned Project admission; never persisted or exposed as an editable input. */
    projectContext?: ProjectWidgetAreaContextV1 | null;
    session?: Readonly<{ ref: Readonly<{ serverId: string; sessionId: string }>; label: string; description?: string }>;
    slots?: Readonly<Record<string, WidgetSurfaceContextSlot>>;
}>;

const NO_VIEWER_VALUES: Readonly<Record<string, JsonValue>> = Object.freeze({});

/** The binder's slot for a widget's declared Session input. */
export const WIDGET_SESSION_CONTEXT_SLOT = 'session';

/** The binder's provided context for a surface: its named slots and their current values. */
export function widgetProvidedContext(context: WidgetSurfaceContext): Readonly<Record<string, readonly JsonValue[]>> {
    const provided: Record<string, readonly JsonValue[]> = {};
    for (const [slot, entry] of Object.entries(context.slots ?? {})) if (entry.value) provided[slot] = [entry.value.value];
    if (context.session) provided[WIDGET_SESSION_CONTEXT_SLOT] = [context.session.ref];
    return provided;
}

export function readWidgetSurfaceSlotLabel(context: WidgetSurfaceContext, slot: string): WidgetBindingValueLabel {
    return slot === WIDGET_SESSION_CONTEXT_SLOT && context.session ? context.session.label : context.slots?.[slot]?.value?.label;
}

/** The group's slots for a child's own Edit inputs: following the group is one of its choices. */
export function widgetGroupSurfaceContext(
    base: WidgetSurfaceContext,
    context: WidgetInputBindingsV1 | undefined,
    readings?: WidgetGroupInputReadings,
    surfaceOwner?: WidgetSurfaceRefV1['owner'],
): WidgetSurfaceContext {
    if (!context) return base;
    const provided = composeWidgetGroupContextV1({ providedContext: widgetProvidedContext(base), surfaceOwner, groupBindings: context });
    const slots: Record<string, WidgetSurfaceContextSlot> = { ...base.slots };
    for (const [slot, binding] of Object.entries(context)) {
        if (binding.kind === 'viewer') continue;
        const value = provided[slot]?.[0];
        const alias = binding.kind === 'context';
        const label = alias ? readWidgetSurfaceSlotLabel(base, binding.slot) : readings?.labels[slot] ?? null;
        slots[slot] = {
            label: t('widgetFrame.followingGroup'),
            group: true,
            ...(alias ? { groupAlias: binding.slot } : {}),
            value: value === undefined ? null : { value, label },
        };
    }
    if (context[WIDGET_SESSION_CONTEXT_SLOT]?.kind === 'context') {
        const { session: _session, ...surface } = base;
        return { ...surface, slots };
    }
    return { ...base, slots };
}

/** Whether a candidate declares inputs: input-bound copies are counted independently in Add. */
export function isConfigurableWidgetCandidate(candidate: Pick<WidgetCandidate, 'inputs'>): boolean {
    return (candidate.inputs?.fields.length ?? 0) > 0;
}

export const widgetDefinitionOfCandidate = widgetCandidateDefinitionV1;

/**
 * The gallery's sources, by where a widget's definition comes from (lab `dashboards` dbind G):
 * Built in (Happier's own native widgets) and From plugins (installed surfaces). Account
 * definitions — Your widgets — are a third kind of definition and arrive with their own candidates.
 */
export function partitionWidgetCandidatesBySource<T extends Pick<WidgetCandidate, 'definition'>>(
    candidates: readonly T[],
): Readonly<{ builtIn: readonly T[]; fromPlugins: readonly T[]; yours: readonly T[] }> {
    const builtIn: T[] = [];
    const fromPlugins: T[] = [];
    // The Account's own definitions (made by the person or their agents): the gallery's "Your widgets".
    const yours: T[] = [];
    for (const candidate of candidates) {
        const kind = candidate.definition?.kind;
        (kind === 'builtin' ? builtIn : kind === 'artifact' ? yours : fromPlugins).push(candidate);
    }
    return { builtIn, fromPlugins, yours };
}

/**
 * The From plugins candidates grouped by the plugin that offers them, in first-seen order: the Add
 * surface lists each plugin under its own name (lab `widget-add` wsplit A). Two installed plugins
 * that share a display name stay apart, each named with its id.
 */
export function groupWidgetCandidatesByPlugin(
    candidates: readonly WidgetCandidate[],
    builtIns: readonly WidgetCandidate[] = [],
): readonly Readonly<{ id: string; title: string; candidates: readonly WidgetCandidate[] }>[] {
    const groups = new Map<string, { id: string; title: string; candidates: WidgetCandidate[] }>();
    for (const candidate of candidates) {
        const id = candidate.surface?.pluginId ?? candidate.pluginName;
        const group = groups.get(id);
        if (group) group.candidates.push(candidate);
        else groups.set(id, { id, title: describeWidgetCandidateSource(candidate), candidates: [candidate] });
    }
    const { pluginId, localId } = TELEMETRY_KEY_FLOW_HEALTH_KIND_V1;
    const telemetry = groups.get(pluginId);
    const serviceCheck = telemetry && builtIns.find(({ definition }) =>
        definition?.kind === 'builtin' && definition.id === 'service_check');
    if (telemetry && serviceCheck) {
        telemetry.candidates.unshift({
            ...serviceCheck, key: `${pluginId}/${localId}`, title: t('projects.deployments.monitoring.keyFlowTitle'),
            inputs: serviceCheck.inputs && { ...serviceCheck.inputs, fields: serviceCheck.inputs.fields.map(field => ({ ...field, required: true })) },
            addOptionsDraft: { scope: SAVED_ENVIRONMENT_KEY_FLOW_SCOPE_V1 },
        });
    }
    return [...groups.values()];
}

/** A plugin's name as people read it, with its id when another installed plugin shares the name. */
function describeWidgetCandidateSource(candidate: Pick<WidgetCandidate, 'pluginName' | 'sharedPluginName' | 'surface'>): string {
    return candidate.sharedPluginName && candidate.surface ? `${candidate.pluginName} (${candidate.surface.pluginId})` : candidate.pluginName;
}

/**
 * Who a candidate comes from and what it reads, for the Add pane's provenance line, from the
 * candidate's own facts only: Built in (and the Session it reads, when it has one), the plugin that
 * offers it (and that it reads with the viewer's own connection, when it declares one), or Your
 * widget (and the plugin source its saved read uses). Authorship and dates are not in the
 * definition summary, so the line never invents them.
 */
export function describeWidgetCandidateProvenance(candidate: WidgetCandidate): string {
    const kind = candidate.definition?.kind;
    if (kind === 'builtin') {
        return readWidgetInputTargetV1(candidate).kind === 'session' ? `${t('widgetAdd.builtIn')} · ${t('widgetAdd.readsChosenSession')}` : t('widgetAdd.builtIn');
    }
    if (kind === 'artifact') {
        const yours = t('widgetDefinition.yourWidget');
        const source = candidate.pluginName && candidate.pluginName !== candidate.title && candidate.pluginName !== yours ? candidate.pluginName : null;
        const read = source ? (candidate.bodyKind === 'declarative' ? t('widgetAdd.savedQueryOn', { source }) : t('widgetAdd.readsFrom', { source })) : null;
        const made = describeWidgetDefinitionMaker(candidate);
        const detail = [read, made].filter((part): part is string => part !== null).join(', ');
        return detail ? `${yours} · ${detail}` : yours;
    }
    const plugin = t('widgetAdd.pluginProvenance', { plugin: describeWidgetCandidateSource(candidate) });
    return (candidate.connectedAccountPurposeBindings?.length ?? 0) > 0 ? `${plugin} · ${t('widgetDefinition.withYourConnection')}` : plugin;
}

/** "made by your agent on Oct 3", from the definition's own provenance; nothing when it has none. */
function describeWidgetDefinitionMaker(candidate: WidgetCandidate): string | null {
    const made = candidate.madeBy;
    if (!made || made.createdAt === undefined) return null;
    const date = formatWithCachedDateTimeFormatter(made.createdAt, getPreferredLanguage(), { month: 'short', day: 'numeric' });
    switch (made.author.kind) {
        case 'agent': return t('widgetAdd.madeByAgent', { date });
        case 'plugin': return t('widgetAdd.madeByPlugin', { date });
        case 'person': return t('widgetAdd.madeByYou', { date });
    }
}

/** Gallery and Actions share declared-target admission; setup still requires an authorized target. */
export function selectHostableWidgetCandidates<T extends Parameters<typeof isWidgetTargetHostableV1>[0]>(
    candidates: readonly T[],
    surface: WidgetSurfaceRefV1['owner']['kind'],
): readonly T[] {
    const hostable = candidates.filter(candidate => isWidgetTargetHostableV1(candidate, surface));
    return hostable.length === candidates.length ? candidates : hostable;
}

/** Same widget definition: the gallery counts copies by it, never by title. */
export const isSameWidgetDefinition = isSameWidgetDefinitionV1;

export const countWidgetInstances = countWidgetInstancesV1;

/** The step's rows for a candidate on a surface: the Session input follows "This session" when offered. */
export function widgetSetupFieldsForCandidate(
    candidate: Pick<WidgetCandidate, 'inputs' | 'sessionInputPath' | 'connectedAccountPurposeBindings'>,
    context: WidgetSurfaceContext,
    audience: 'personal' | 'shared',
    bindings?: WidgetInstanceV1['bindings'],
): readonly WidgetSetupField[] {
    const target = readWidgetInputTargetV1(candidate);
    return (candidate.inputs?.fields ?? []).map((field): WidgetSetupField => {
        const binding = bindings?.[field.path];
        const name = binding?.kind === 'context' ? binding.slot : field.path;
        const slot = context.slots && Object.hasOwn(context.slots, name) ? context.slots[name] : undefined;
        if (field.contextMode !== 'own' && target.kind === 'session' && field.path === target.path && context.session && !slot?.groupAlias) {
            const session = context.session;
            return {
                field,
                follow: {
                    slot: WIDGET_SESSION_CONTEXT_SLOT,
                    label: t('widgetAdd.thisSession'),
                    values: [{ value: session.ref, label: session.label, ...(session.description ? { description: session.description } : {}) }],
                },
            };
        }
        if (field.contextMode !== 'own' && slot?.value) {
            const label = slot.groupAlias ? describeWidgetPageBindingValue(field, slot.value.value, slot.value.label) : slot.value.label;
            return { field, follow: {
                slot: name, label: slot.label, ...(slot.group ? { group: true } : {}),
                values: [{ ...slot.value, label: label ?? field.title }],
            } };
        }
        // On a shared surface a connection is each viewer's own; it is never stored in shared content.
        const purpose = candidate.connectedAccountPurposeBindings?.find(binding => binding.path === field.path)?.purpose;
        if (audience === 'shared' && field.connectedAccountOptions === true && purpose) return { field, viewer: { purpose } };
        return { field };
    });
}

/**
 * One Set up (add) or Edit inputs step for a widget on any surface. The surface supplies
 * where it goes (`submit`, its canonical Action/command) and how it previews; this owner supplies the
 * rows, the starting bindings and the binder's answer, so Home, Board and Companion share one step.
 */
export function buildWidgetCandidateSetup(input: Readonly<{
    candidate: WidgetCandidate;
    /** Group fields retain each child's declaration for discovery; the group grants no access. */
    fieldCandidates?: readonly (WidgetCandidate | null | undefined)[];
    context: WidgetSurfaceContext;
    audience: 'personal' | 'shared';
    mode: Readonly<{ kind: 'add'; submitLabel: string; copiedInput?: Readonly<Record<string, JsonValue>>; size?: WidgetSizeV1 }> | Readonly<{ kind: 'edit'; instance: WidgetInstanceV1 }>;
    submit: (draft: WidgetSetupDraft) => Promise<WidgetSetupSubmitResult>;
    renderPreview?: WidgetSetup['renderPreview'];
    /** The qualified surface: option reads are admitted for this widget on this surface only. */
    scope?: WidgetSurfaceRefV1 | null;
}>): WidgetSetup {
    const publicArea = input.scope && isPublicProfileWidgetSurfaceV1(input.scope);
    const publicCandidate = publicArea ? projectWidgetPublicProfileDescriptorV1(widgetDefinitionOfCandidate(input.candidate), input.candidate) : null;
    const candidate = publicCandidate ?? input.candidate;
    const mode = input.mode;
    const fields = publicArea && !publicCandidate ? [] : widgetSetupFieldsForCandidate(candidate, publicArea ? {} : input.context, input.audience, mode.kind === 'edit' ? mode.instance.bindings : undefined);
    const copied = publicArea && mode.kind === 'add' && mode.copiedInput ? translateWidgetPublicProfileCopyV1({ v: 1, id: 'draft',
        definition: widgetDefinitionOfCandidate(candidate), bindings: Object.fromEntries(Object.entries(mode.copiedInput).map(([path, value]) => [path, { kind: 'value', value }])) }, candidate) : null;
    const copiedInput = copied ? Object.fromEntries(Object.entries(copied.bindings).flatMap(([path, binding]) => binding.kind === 'value' ? [[path, binding.value]] : []))
        : mode.kind === 'add' ? mode.copiedInput : undefined;
    const proposed: WidgetSetupDraft = mode.kind === 'edit'
        ? { bindings: proposeWidgetInputDefaultBindingsV1(candidate, mode.instance.bindings) }
        : proposeWidgetCandidateSetupDraft(candidate, fields, copiedInput);
    // Input editing has its own mutation; size editing stays at the layout Action.
    const choices = mode.kind === 'add' && input.scope
        ? resolveWidgetSizeChoicesV1(input.scope.owner.kind, candidate.sizeDeclaration) : null;
    const size = mode.kind === 'add' && input.scope ? normalizeWidgetSizeForSurfaceV1(input.scope.owner.kind, mode.size, candidate.sizeDeclaration) : undefined;
    const initial = size ? { ...proposed, size } : proposed;
    const definition = mode.kind === 'edit' ? mode.instance.definition : widgetDefinitionOfCandidate(candidate);
    const instanceId = mode.kind === 'edit' ? mode.instance.id : 'draft';
    const providedContext = widgetProvidedContext(input.context);
    return {
        title: mode.kind === 'edit' ? t('widgetAdd.editTitle', { widget: candidate.title }) : candidate.title,
        ...(publicArea ? { hint: t('publicIdentity.editor.copyHint') }
            : mode.kind === 'edit' ? { hint: t('widgetAdd.editHint') } : candidate.description ? { hint: candidate.description } : {}),
        ...(mode.kind === 'add' ? { provenance: describeWidgetCandidateProvenance(candidate) } : {}),
        submitLabel: mode.kind === 'edit' ? t('common.save') : mode.submitLabel,
        widget: { title: (mode.kind === 'edit' ? mode.instance.displayName : undefined) ?? candidate.title, mark: candidate.icon,
            // The preview card names its source as the placed card will (lab wsplit A1).
            ...(candidate.pluginName ? { source: candidate.pluginName } : {}) },
        fields,
        contextSlots: [...Object.entries(input.context.slots ?? {}).filter(([, slot]) => slot.offered !== false).map(([path]) => path),
            ...(input.context.session ? [WIDGET_SESSION_CONTEXT_SLOT] : [])],
        initial,
        ...(choices?.sizes.length && input.scope ? { sizeChoices: { surface: input.scope.owner.kind, sizes: choices.sizes } } : {}),
        resolve: (draft) => publicArea ? resolveWidgetPublicProfileInputsV1({ v: 1, id: instanceId, definition, bindings: draft.bindings }, input.candidate) : resolveConfiguredWidgetInputs({
            instance: { v: 1, id: instanceId, definition, bindings: draft.bindings },
            descriptor: candidate,
            providedContext,
            // Per-viewer inputs resolve for each viewer when the widget reads, never from this step.
            viewerValues: NO_VIEWER_VALUES,
        }),
        ...(input.renderPreview ? { renderPreview: input.renderPreview } : {}),
        optionsContext: (draft, field) => {
            // Discovery needs the readable bound dependencies even before every required input is
            // chosen. The canonical binder projects intent; the Action still admits every read.
            const declaring = field && input.fieldCandidates ? readWidgetGroupInputCandidate(input.fieldCandidates, field.path) : undefined;
            const optionsCandidate = declaring ?? candidate;
            const optionsDefinition = declaring ? widgetDefinitionOfCandidate(declaring) : definition;
            const fields = optionsCandidate.inputs?.fields ?? [];
            const draftInput = projectWidgetBindingInputV1({ instance: { v: 1, id: instanceId, definition: optionsDefinition, bindings: draft.bindings },
                fields: input.fieldCandidates && field ? fields.filter(field => field.contextMode !== 'own' && !field.connectedAccountOptions) : fields,
                context: providedContext, viewerValues: NO_VIEWER_VALUES });
            const target = readWidgetInputTargetV1(optionsCandidate);
            const selected = target.kind === 'session'
                ? VoiceTrackedSessionAddressV1Schema.safeParse(readInputPath(draftInput, target.path)) : null;
            return { draftInput: mode.kind === 'add' && optionsCandidate.addOptionsDraft
                ? { ...optionsCandidate.addOptionsDraft, ...draftInput } : draftInput,
                ...(input.scope ? { consumer: { kind: 'widget' as const, surface: input.scope, definition: optionsDefinition,
                ...(selected?.success ? { selectedSession: selected.data } : {}) } } : {}) };
        },
        submit: (draft) => {
            if (!input.scope || mode.kind !== 'add') return input.submit(draft);
            const size = normalizeWidgetSizeForSurfaceV1(input.scope.owner.kind, draft.size, candidate.sizeDeclaration);
            return input.submit({ bindings: draft.bindings, ...(size ? { size } : {}) });
        },
    };
}

/** Schema defaults are proposals only; the same binder still validates every proposed value. */
function proposeWidgetCandidateSetupDraft(candidate: WidgetCandidate, fields: readonly WidgetSetupField[], copiedInput?: Readonly<Record<string, JsonValue>>): WidgetSetupDraft {
    const proposed = proposeWidgetSetupDraft(fields);
    const bindings = { ...proposed.bindings };
    for (const entry of fields) {
        if (Object.hasOwn(bindings, entry.field.path) || entry.follow || entry.viewer) continue;
        if (entry.field.connectedAccountOptions === true || entry.field.widget === 'secret') continue;
        // A copy carries resolved values, never the source's follow-slot promise or read authority.
        const copiedValue = copiedInput === undefined ? undefined : readInputPath(copiedInput, entry.field.path);
        if (copiedValue !== undefined) { bindings[entry.field.path] = { kind: 'value', value: StrictJsonValueSchema.parse(copiedValue) }; continue; }
    }
    return { bindings: proposeWidgetInputDefaultBindingsV1(candidate, bindings) };
}

/** An acknowledged step result, or a write that resolves only after success and throws on refusal. */
export type WidgetSetupCommandResult = void | WidgetSetupSubmitResult;

export function widgetSetupRefusal(error: unknown, fallback: string): WidgetSetupSubmitResult {
    const details = error && typeof error === 'object' && 'details' in error ? error.details : undefined;
    return { ok: false, message: resolveActionExecutionErrorMessage(error, fallback),
        ...(details === undefined ? {} : { details }) };
}

export async function runWidgetSetupCommand(run: () => Promise<WidgetSetupCommandResult> | WidgetSetupCommandResult, failure: string): Promise<WidgetSetupSubmitResult> {
    try {
        const result = await run();
        return result ?? { ok: true };
    } catch (error) {
        return widgetSetupRefusal(error, failure);
    }
}

/**
 * A Board or widget-area command as a step result. Applied (or waiting for someone's approval) finishes the step;
 * anything else keeps it open with the reason, so nothing reads as saved when it was not. The Board
 * controller has already said what happened in its own notice.
 */
export async function runAcknowledgedWidgetSetupCommand(
    run: () => Promise<Pick<SessionBoardCommandOutcome, 'kind'> | Readonly<{ kind: 'refused'; errorCode?: string; details?: unknown }> | null | void> | void,
    failure: string,
): Promise<WidgetSetupSubmitResult> {
    try {
        const outcome = await run();
        if (outcome && (outcome.kind === 'applied' || outcome.kind === 'approvalPending'))
            return { ok: true, ...(outcome.kind === 'approvalPending' ? { approvalPending: true } : {}) };
        // A returned typed refusal keeps its reason through the same presenter a thrown failure uses.
        return widgetSetupRefusal(outcome, failure);
    } catch (error) {
        return widgetSetupRefusal(error, failure);
    }
}
