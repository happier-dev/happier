import { getAgentCore } from '@/agents/catalog/catalog';
import type { Metadata } from '@happier-dev/session-core/state';
import {
    getAgentSessionModeDescriptor,
    LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY,
    normalizeBundledAgentRoutingId,
    parsePermissionIntentAlias,
    readAcpSessionModeIntentFromMetadata,
    readMetadataAliasValue,
    resolveSessionAgentModeId,
    resolveSessionModeKind,
    resolvePermissionIntentFromSessionMetadata,
    SESSION_MODE_OVERRIDE_KEY,
} from '@happier-dev/agents';
import { resolveRequestedSessionModeId } from '@happier-dev/protocol/actions/sessionModeIds';
import { tLoose } from '@/text';

import { getPermissionModeLabel } from '../permissions/permissionModeOptions';
import { parseSessionModeOverrideState } from './schema';
import { readSessionModesState } from './readSessionControlMetadata';

function supportsSessionModeOverrides(agentId: string): boolean {
    // An Agent with no bundled core contributes its session modes through its
    // own plugin; the static bundled table has nothing to say about it.
    const kind = getAgentCore(agentId)?.sessionModes.kind;
    return kind !== undefined && kind !== 'none';
}

export type SessionModeOption = Readonly<{
    id: string;
    name: string;
    description?: string;
}>;

function readAgentModeDescriptor(agentId: string) {
    return getAgentSessionModeDescriptor(normalizeBundledAgentRoutingId(agentId));
}

/** The advertised modes that count as a Mode under this permission mode. */
export function filterAgentModeOptions(
    options: readonly SessionModeOption[],
    agentId: string,
    permissionMode: string | null | undefined,
): readonly SessionModeOption[] {
    const descriptor = readAgentModeDescriptor(agentId);
    return options.filter((option) => !option.id.trim() || resolveSessionAgentModeId(descriptor, option.id, permissionMode) !== null);
}

/** A selected mode id as Mode shows it: one that doesn't count under this permission mode is Build (''). */
export function resolveSessionModeSelectionId(agentId: string, modeId: string, permissionMode: string | null | undefined): string {
    return resolveSessionAgentModeId(readAgentModeDescriptor(agentId), modeId, permissionMode) ?? '';
}

// Build clears the mode override, so the permission mapping chooses the native approval mode.
function buildModeOption(): SessionModeOption {
    return { id: '', name: tLoose('agentInput.mode.build'), description: tLoose('agentInput.mode.buildDescription') };
}

// The empty id reuses clear intent without hiding the provider's native Default.
export function getSessionModePickerOptions(
    options: readonly SessionModeOption[], agentId: string, permissionMode: string | null | undefined,
): readonly SessionModeOption[] {
    const nativeOptions = filterAgentModeOptions(
        Array.from(new Map(options.map((option) => [option.id, option])).values()), agentId, permissionMode);
    if (readAgentModeDescriptor(agentId)?.agentModeIds) return [buildModeOption(), ...nativeOptions];
    const hasNativeDefault = nativeOptions.some((option) => option.id === 'default');
    if (hasNativeDefault && !getAgentCore(normalizeBundledAgentRoutingId(agentId))?.permissions.permissionModeMapping) return nativeOptions;
    return [
        {
            id: hasNativeDefault ? '' : 'default',
            name: tLoose(hasNativeDefault ? 'agentInput.permissionMode.usePermissionSetting' : 'common.default'),
        },
        ...nativeOptions,
    ];
}

export type SessionModePickerControl = Readonly<{
    agentId: string;
    options: readonly SessionModeOption[];
    currentModeId: string | null;
    currentModeName: string;
    requestedModeId: string | null;
    isExplicitOverride: boolean;
    requestedModeName: string | null;
    effectiveModeId: string | null;
    effectiveModeName: string;
    isPending: boolean;
}>;

export function resolveRequestedSessionModeIdForMetadata(
    control: SessionModePickerControl | null | undefined,
    requestedModeId: string,
): string {
    return resolveRequestedSessionModeId(requestedModeId, control?.options ?? []);
}

function computeLegacyRequestedModeIdFromPermissionMode(metadata: Metadata | null | undefined, options: readonly SessionModeOption[]): string | null {
    const raw = typeof metadata?.permissionMode === 'string' ? metadata.permissionMode : '';
    const intent = raw ? parsePermissionIntentAlias(raw) : null;
    return intent === 'plan' && options.some((option) => option.id === 'plan') ? 'plan' : null;
}

function readSessionModeOverride(metadata: Metadata | null | undefined) {
    return readAcpSessionModeIntentFromMetadata((metadata as any) ?? {})
        ?? parseSessionModeOverrideState(
            readMetadataAliasValue((metadata as any) ?? {}, SESSION_MODE_OVERRIDE_KEY, LEGACY_ACP_SESSION_MODE_OVERRIDE_KEY),
        );
}

function createExplicitSessionModePickerControl(params: Readonly<{
    agentId: string;
    modeId: string;
    currentModeId?: string | null;
}>): SessionModePickerControl {
    const currentModeId = params.currentModeId ?? null;
    return {
        agentId: params.agentId,
        options: [{ id: params.modeId, name: params.modeId }],
        currentModeId,
        currentModeName: currentModeId ?? tLoose('agentInput.mode.sectionTitle'),
        requestedModeId: params.modeId,
        isExplicitOverride: true,
        requestedModeName: params.modeId,
        effectiveModeId: params.modeId,
        effectiveModeName: params.modeId,
        isPending: params.modeId !== currentModeId,
    };
}

function computeStaticSessionModePickerControl(params: {
    agentId: string;
    metadata: Metadata | null | undefined;
    modeOverride: ReturnType<typeof readSessionModeOverride>;
}): SessionModePickerControl | null {
    const core = getAgentCore(params.agentId);
    if (core?.sessionModes.kind !== 'staticAgentModes') return null;
    const staticOptionsRaw = core.sessionModes.staticOptions ?? [];
    if (!Array.isArray(staticOptionsRaw) || staticOptionsRaw.length === 0) return null;

    const options: SessionModeOption[] = staticOptionsRaw
        .filter((opt) => opt && typeof opt.id === 'string' && typeof opt.nameKey === 'string')
        .map((opt) => ({
            id: opt.id,
            name: tLoose(opt.nameKey),
            ...(typeof opt.descriptionKey === 'string' ? { description: tLoose(opt.descriptionKey) } : {}),
        }))
        .filter((opt) => opt.id.trim().length > 0 && opt.name.trim().length > 0);

    const defaultOption = options.find((o) => o.id === 'default') ?? null;
    if (!defaultOption) return null;

    const { modeOverride } = params;
    const legacy = computeLegacyRequestedModeIdFromPermissionMode(params.metadata, options);
    const requestedModeId = modeOverride ? modeOverride.modeId : legacy;
    const requestedMode = requestedModeId ? options.find((mode) => mode.id === requestedModeId) ?? null : null;

    const currentModeId = 'default';
    const currentModeName = defaultOption.name;
    const effectiveModeId = requestedModeId ?? currentModeId;
    const requestedModeName = requestedMode?.name
        ?? (requestedModeId === 'acceptEdits' ? getPermissionModeLabel('acceptEdits') : null);

    // Static modes have no provider-ack current mode signal, so we cannot report a meaningful pending state.
    const isPending = false;

    return {
        agentId: params.agentId,
        options,
        currentModeId,
        currentModeName,
        requestedModeId,
        isExplicitOverride: modeOverride?.modeId != null,
        requestedModeName: requestedModeName ?? requestedModeId,
        effectiveModeId,
        effectiveModeName: requestedModeName ?? currentModeName,
        isPending,
    };
}

function computeDynamicSessionModePickerControlInternal(params: {
    agentId: string;
    metadata: Metadata | null | undefined;
    state: NonNullable<ReturnType<typeof readSessionModesState>>;
    modeOverride: ReturnType<typeof readSessionModeOverride>;
    permissionMode: string | null | undefined;
}): SessionModePickerControl | null {
    const { state, modeOverride } = params;
    if (state.availableModes.length === 0) {
        return modeOverride?.modeId
            ? createExplicitSessionModePickerControl({
                agentId: params.agentId,
                modeId: modeOverride.modeId,
                currentModeId: state.currentModeId,
            })
            : null;
    }

    // A splitting agent projects its native approval levels onto Build (the empty id).
    const descriptor = readAgentModeDescriptor(params.agentId);
    const split = descriptor?.agentModeIds !== undefined;
    const options = filterAgentModeOptions(state.availableModes, params.agentId, params.permissionMode);
    // Build alone is no choice: an agent whose advertised modes are all approval levels has no Mode control.
    if (options.length === 0) return null;
    const namedOptions = split ? [buildModeOption(), ...options] : options;
    const currentModeId = split && state.currentModeId !== null
        ? resolveSessionModeSelectionId(params.agentId, state.currentModeId, params.permissionMode)
        : state.currentModeId;

    const legacy = computeLegacyRequestedModeIdFromPermissionMode(params.metadata, options);
    const requestedModeId = modeOverride ? modeOverride.modeId : legacy;
    const pickerOptions = getSessionModePickerOptions(options, params.agentId, params.permissionMode);
    const completedPlan = modeOverride?.modeId === null && state.currentModeId === descriptor?.planModeId
        && resolveSessionModeKind(params.metadata) !== 'plan';
    const defaultMode = completedPlan ? pickerOptions.find((mode) => mode.id === '' || mode.id === 'default') : undefined;
    const effectiveModeId = requestedModeId ?? defaultMode?.id ?? currentModeId;

    // The running mode keeps its name even when it can't be chosen under this permission mode.
    const currentMode = [...namedOptions, ...state.availableModes, ...pickerOptions].find((mode) => mode.id === currentModeId) ?? null;
    const requestedMode = requestedModeId ? options.find((mode) => mode.id === requestedModeId) ?? null : null;
    const effectiveMode = defaultMode ?? (effectiveModeId === currentModeId
        ? currentMode : namedOptions.find((mode) => mode.id === effectiveModeId) ?? null);
    const isPending = Boolean(requestedModeId && requestedModeId !== currentModeId);

    return {
        agentId: params.agentId,
        options,
        currentModeId,
        currentModeName: currentMode?.name ?? currentModeId ?? tLoose('agentInput.mode.sectionTitle'),
        requestedModeId,
        isExplicitOverride: modeOverride?.modeId != null,
        requestedModeName: requestedMode?.name ?? requestedModeId,
        effectiveModeId,
        effectiveModeName: effectiveMode?.name ?? effectiveModeId ?? tLoose('agentInput.mode.sectionTitle'),
        isPending,
    };
}

export function computeSessionModePickerControl(params: {
    agentId: string;
    metadata: Metadata | null | undefined;
    /** The chosen permission mode; the Session's saved one when omitted. */
    permissionMode?: string | null;
}): SessionModePickerControl | null {
    const permissionMode = params.permissionMode ?? params.metadata?.permissionMode;
    const agentId = normalizeBundledAgentRoutingId(params.agentId);
    const state = readSessionModesState(params.metadata);
    const currentState = state && normalizeBundledAgentRoutingId(state.agentId) === agentId ? state : null;
    // An override belongs to this Agent while it has the current catalog or the catalog has yet to arrive.
    const storedModeOverride = !state || currentState ? readSessionModeOverride(params.metadata) : null;
    // A stored choice that doesn't count (an approval level, or a stricter permission mode since) is shown as Build.
    const descriptor = readAgentModeDescriptor(agentId);
    const split = descriptor?.agentModeIds !== undefined;
    const staleAcceptEdits = storedModeOverride?.modeId === 'acceptEdits'
        && descriptor?.runtimeSwitch === 'provider-native'
        && storedModeOverride.updatedAt < (resolvePermissionIntentFromSessionMetadata(params.metadata)?.updatedAt ?? 0);
    const modeOverride = storedModeOverride && storedModeOverride.modeId !== null
        ? { ...storedModeOverride, modeId: staleAcceptEdits
            ? null : resolveSessionAgentModeId(descriptor, storedModeOverride.modeId, permissionMode) }
        : storedModeOverride;
    const control = currentState
        ? computeDynamicSessionModePickerControlInternal({ ...params, state: currentState, modeOverride, permissionMode }) : null;
    // A published workflow catalog can resolve to Build alone even when a saved Plan exists.
    if (control || (split && currentState && currentState.availableModes.length > 0) || !supportsSessionModeOverrides(agentId)) return control;
    return computeStaticSessionModePickerControl({ ...params, agentId, modeOverride })
        ?? (modeOverride?.modeId ? createExplicitSessionModePickerControl({ agentId, modeId: modeOverride.modeId }) : null);
}
