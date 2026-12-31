import { t } from '@/text';
import type { TranslationKey } from '@/text';
import type { AgentType } from '../models/modelOptions';
import type { PermissionMode } from './permissionTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import { PERMISSION_MODE_OPTIONS, isPermissionMode } from './permissionTypes';
import { getAgentSessionModeDescriptor, normalizePermissionModeForSessionDescriptor, type AgentSessionModeDescriptor } from '@happier-dev/agents';
import { getAgentCore, resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { parsePermissionIntentAlias } from '@happier-dev/agents/permissions';
import { isPermissionModeGrantedV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { assertNonEscalatingPermissionMode } from '@happier-dev/protocol/actions/permissionPrivilege';
import type { PermissionIntent } from '@happier-dev/agents/permissions';
import { ExecutionRunActionPermissionModeSchema, executionRunPermissionIntentV1 } from '@happier-dev/protocol/actions/executionRunActionPermissionMode';

export type PermissionModeOption = Readonly<{
    value: PermissionMode;
    label: string;
    description: string;
    icon: string;
}>;

const PERMISSION_MODE_KEY_SEGMENT: Record<PermissionMode, string> = {
    default: 'default',
    acceptEdits: 'acceptEdits',
    bypassPermissions: 'bypassPermissions',
    plan: 'plan',
    'read-only': 'readOnly',
    'safe-yolo': 'safeYolo',
    yolo: 'yolo',
};

const BADGE_KEY_SEGMENT: Partial<Record<PermissionMode, string>> = {
    'read-only': 'badgeReadOnly',
    'safe-yolo': 'badgeSafeYolo',
    yolo: 'badgeYolo',
};

function getAgentPermissionModeCore(agentType: AgentType) {
    const agentId = resolveAgentIdFromFlavor(agentType);
    return agentId ? getAgentCore(agentId) : null;
}

function getAgentPermissionModeI18nPrefix(agentType: AgentType): string | null {
    return getAgentPermissionModeCore(agentType)?.permissionModeI18nPrefix ?? null;
}

export function getPermissionModeTitleForAgentType(agentType: AgentType): string {
    const prefix = getAgentPermissionModeI18nPrefix(agentType);
    if (!prefix) return t('settingsSession.permissions.title');
    return t(`${prefix}.title` as TranslationKey);
}

export function getPermissionModeLabel(mode: PermissionMode): string {
    return t(`agentInput.permissionMode.${PERMISSION_MODE_KEY_SEGMENT[mode]}` as TranslationKey);
}

export function getPermissionModeLabelForAgentType(agentType: AgentType, mode: PermissionMode): string {
    const prefix = getAgentPermissionModeI18nPrefix(agentType);
    if (!prefix) {
        const normalized = (parsePermissionIntentAlias(mode) ?? 'default') as PermissionMode;
        return getPermissionModeLabel(normalized);
    }
    const seg = PERMISSION_MODE_KEY_SEGMENT[mode] ?? 'default';
    return t(`${prefix}.${seg}` as TranslationKey);
}

/**
 * What a choice does and does not promise, in the one sentence that holds for every Agent: no Agent list says who
 * enforces it (P03 2026-12-14). Default depends on the Agent, so it has no shared sentence; a mode with none yields
 * '' and the pickers omit the line instead of repeating the label.
 */
function getSharedPermissionModeDescription(mode: PermissionMode): string {
    // An older stored mode keeps its own label, and says what the mode it runs as does.
    switch (parsePermissionIntentAlias(mode)) {
        case 'read-only': return t('agentInput.permissionMode.readOnlyDescription');
        case 'safe-yolo': return t('agentInput.permissionMode.safeYoloDescription');
        case 'yolo': return t('agentInput.permissionMode.yoloDescription');
        default: return '';
    }
}

function getPermissionModeDescriptionForAgentType(agentType: AgentType, mode: PermissionMode): string {
    if (mode === 'default') {
        const core = getAgentPermissionModeCore(agentType);
        if (core?.ownDefaultMayBeAuto) {
            return t('agentInput.permissionMode.ownDefaultDescription', { agent: t(core.displayNameKey) });
        }
        return core ? t(`${core.permissionModeI18nPrefix}.defaultDescription` as TranslationKey) : '';
    }
    return getSharedPermissionModeDescription(mode);
}

export type AssignmentStartDecisionFact = Readonly<{
    agentId?: string;
    mode?: string;
    outgoingAllowed?: boolean;
}>;

export type AssignmentStartOutgoing = Readonly<{
    kind: 'never' | 'sometimes' | 'ownDefault' | 'asks' | 'named';
    mode: PermissionIntent;
}>;

/** Maps plain Machine facts to the wording contract used by the assignment window. */
export function resolveAssignmentStartOutgoing(fact: AssignmentStartDecisionFact): AssignmentStartOutgoing | undefined {
    if (fact.mode === undefined || fact.outgoingAllowed === undefined) return undefined;
    const mode = parsePermissionIntentAlias(fact.mode);
    if (mode === null) return undefined;
    if (mode === 'default') {
        const core = fact.agentId === undefined ? null : getAgentCore(fact.agentId);
        if (!core) return undefined;
        if (core.ownDefaultMayBeAuto === true) return { kind: 'ownDefault', mode };
        return fact.outgoingAllowed ? { kind: 'sometimes', mode } : { kind: 'asks', mode };
    }
    if (mode === 'yolo') return { kind: 'never', mode };
    if (mode === 'safe-yolo') return { kind: 'sometimes', mode };
    return { kind: 'named', mode };
}

export type PermissionChoiceDescription = Readonly<{ label: string; note?: string }>;

/**
 * A stored permission, a Session's or a Run's, as the label and sentence its picker shows. `null` for a value this
 * owner cannot name: the surface shows it as it is, never as a stricter or looser choice.
 */
export function describePermissionChoice(value: unknown): PermissionChoiceDescription | null {
    // Removing every tool is a Run's own choice; its intent would read as Read only.
    if (value === 'no_tools') return { label: t('llmTaskRunner.permission.no_tools') };
    const parsed = isPermissionMode(value) ? null : ExecutionRunActionPermissionModeSchema.safeParse(value);
    const mode = isPermissionMode(value) ? value : parsed?.success ? executionRunPermissionIntentV1(parsed.data) : null;
    if (!mode) return null;
    const note = getSharedPermissionModeDescription(mode);
    return { label: getPermissionModeLabel(mode), ...(note ? { note } : {}) };
}

export function getPermissionModesForAgentType(agentType: AgentType): readonly PermissionMode[] {
    return getAgentPermissionModeCore(agentType) ? PERMISSION_MODE_OPTIONS : [];
}

type PermissionIntentOption = PermissionModeOption & Readonly<{ value: PermissionIntent }>;

function buildPermissionModeOptions(label: (mode: PermissionMode) => string, description: (mode: PermissionMode) => string): readonly PermissionIntentOption[] {
    return [
        { value: 'default', label: label('default'), description: description('default'), icon: 'shield' },
        { value: 'read-only', label: label('read-only'), description: description('read-only'), icon: 'eye' },
        { value: 'safe-yolo', label: label('safe-yolo'), description: description('safe-yolo'), icon: 'shield-check' },
        { value: 'yolo', label: label('yolo'), description: description('yolo'), icon: 'lightning' },
    ];
}

export function getPermissionModeOptionsForAgentType(agentType: AgentType, _presentation: 'menu' | 'settings' = 'menu'): readonly PermissionIntentOption[] {
    if (!getAgentPermissionModeCore(agentType)) return [];
    return buildPermissionModeOptions((mode) => getPermissionModeLabelForAgentType(agentType, mode),
        (mode) => getPermissionModeDescriptionForAgentType(agentType, mode));
}

/** The choices for a start whose Agent has no bundled entry (a configured ACP Agent): its Default stays undescribed. */
export function getGenericPermissionModeOptions(): readonly PermissionIntentOption[] {
    return buildPermissionModeOptions(getPermissionModeLabel, getSharedPermissionModeDescription);
}

export function getPermissionModeOptionsForAuthoring(agentType: AgentType, acceptsGenericPermissions: boolean): readonly PermissionIntentOption[] {
    const declared = getPermissionModeOptionsForAgentType(agentType);
    return declared.length === 0 && acceptsGenericPermissions ? getGenericPermissionModeOptions() : declared;
}

export function getPermissionModeOptionsForSession(agentType: AgentType, metadata: Metadata | null): readonly PermissionModeOption[] {
    // ACP session modes (e.g. OpenCode plan/build) are surfaced via a separate UI control.
    // Permission modes represent approval/sandbox intent only.
    return getPermissionModeOptionsForAgentType(agentType);
}

export function normalizePermissionModeForAgentType(
    mode: PermissionMode,
    agentType: AgentType,
    descriptor?: AgentSessionModeDescriptor | null,
): PermissionMode {
    const agentId = resolveAgentIdFromFlavor(agentType);
    return normalizePermissionModeForSessionDescriptor({
        mode,
        descriptor: descriptor === undefined && agentId ? getAgentSessionModeDescriptor(agentId) : descriptor,
    });
}

export function getPermissionModeBadgeLabelForAgentType(agentType: AgentType, mode: PermissionMode): string {
    const core = getAgentPermissionModeCore(agentType);
    if (!core) return '';
    const normalized = normalizePermissionModeForAgentType(mode, agentType);
    if (normalized === 'default') return '';

    const seg = BADGE_KEY_SEGMENT[normalized === 'plan' ? 'read-only' : normalized];
    if (!seg) return '';

    return t(`${core.permissionModeI18nPrefix}.${seg}` as TranslationKey);
}

export function getPermissionModesWithinCeiling(ceiling?: PermissionMode): readonly PermissionMode[] | undefined {
    if (ceiling === undefined) return undefined;
    return PERMISSION_MODE_OPTIONS.filter(requestedMode =>
        assertNonEscalatingPermissionMode({ requestedMode, callerMode: ceiling }).ok);
}

/**
 * Narrows the agent's mode options to an allowed subset (an embed grant's `permissionModes`), in the
 * catalogue's order; it never adds a mode. `null` means no narrowing.
 */
export function restrictPermissionModeOptions<T extends Readonly<{ value: PermissionMode }>>(
    options: readonly T[],
    allowed: readonly PermissionMode[] | null | undefined,
): readonly T[] {
    if (!allowed) return options;
    const constraints = { models: null, permissionModes: [...allowed] };
    return options.filter((option) => isPermissionModeGrantedV1(constraints, option.value));
}
