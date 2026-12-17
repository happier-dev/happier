import { t } from '@/text';
import type { TranslationKey } from '@/text';
import type { AgentType } from '../models/modelOptions';
import type { PermissionMode } from './permissionTypes';
import type { Metadata } from '../state/storageTypes';
import { CLAUDE_PERMISSION_MODES, CODEX_LIKE_PERMISSION_MODES, normalizePermissionModeForGroup } from './permissionTypes';
import { DEFAULT_AGENT_ID, getAgentCore, resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { getBuiltInAcpConfig, parsePermissionIntentAlias } from '@happier-dev/agents';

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

const PERMISSION_MODE_ICONS: Partial<Record<PermissionMode, string>> = {
    'read-only': 'eye',
    'safe-yolo': 'shield-check',
    yolo: 'lightning',
};

function getApprovalPresetPresentation(agentType: AgentType, mode: PermissionMode) {
    const agentId = resolveAgentIdFromFlavor(agentType) ?? DEFAULT_AGENT_ID;
    return getBuiltInAcpConfig(agentId)?.approvalPresetPresentation?.[mode];
}

function getAgentPermissionModeI18nPrefix(agentType: AgentType): string {
    const agentId = resolveAgentIdFromFlavor(agentType) ?? DEFAULT_AGENT_ID;
    return getAgentCore(agentId).permissionModeI18nPrefix;
}

export function getPermissionModeTitleForAgentType(agentType: AgentType): string {
    const prefix = getAgentPermissionModeI18nPrefix(agentType);
    return t(`${prefix}.title` as TranslationKey);
}

export function getPermissionModeLabelForAgentType(agentType: AgentType, mode: PermissionMode): string {
    const preset = getApprovalPresetPresentation(agentType, mode);
    if (preset) return t(`agentInput.permissionMode.approvalPresets.${preset}.label`);
    const prefix = getAgentPermissionModeI18nPrefix(agentType);
    const seg = PERMISSION_MODE_KEY_SEGMENT[mode] ?? 'default';
    return t(`${prefix}.${seg}` as TranslationKey);
}

export function getPermissionModesForAgentType(agentType: AgentType): readonly PermissionMode[] {
    const agentId = resolveAgentIdFromFlavor(agentType) ?? DEFAULT_AGENT_ID;
    const group = getAgentCore(agentId).permissions.modeGroup;
    return group === 'codexLike' ? CODEX_LIKE_PERMISSION_MODES : CLAUDE_PERMISSION_MODES;
}

export function getPermissionModeOptionsForAgentType(agentType: AgentType): readonly PermissionModeOption[] {
    return getPermissionModesForAgentType(agentType).map((value) => {
        const preset = getApprovalPresetPresentation(agentType, value);
        const label = getPermissionModeLabelForAgentType(agentType, value);
        return {
            value,
            label,
            description: preset ? t(`agentInput.permissionMode.approvalPresets.${preset}.description`) : label,
            icon: preset === 'manualApproval' ? 'hand-left' : PERMISSION_MODE_ICONS[value] ?? 'shield',
        };
    });
}

export function getPermissionModeOptionsForSession(agentType: AgentType, metadata: Metadata | null): readonly PermissionModeOption[] {
    // ACP session modes (e.g. OpenCode plan/build) are surfaced via a separate UI control.
    // Permission modes represent approval/sandbox intent only.
    return getPermissionModeOptionsForAgentType(agentType);
}

export function normalizePermissionModeForAgentType(mode: PermissionMode, agentType: AgentType): PermissionMode {
    const agentId = resolveAgentIdFromFlavor(agentType) ?? DEFAULT_AGENT_ID;
    const group = getAgentCore(agentId).permissions.modeGroup;
    const normalized = (parsePermissionIntentAlias(mode) ?? 'default') as PermissionMode;
    return normalizePermissionModeForGroup(normalized, group);
}

export function getPermissionModeBadgeLabelForAgentType(agentType: AgentType, mode: PermissionMode): string {
    const agentId = resolveAgentIdFromFlavor(agentType) ?? DEFAULT_AGENT_ID;
    const core = getAgentCore(agentId);
    const normalized = normalizePermissionModeForAgentType(mode, agentType);
    if (normalized === 'default') return '';
    if (getApprovalPresetPresentation(agentType, normalized)) return getPermissionModeLabelForAgentType(agentType, normalized);

    const seg = BADGE_KEY_SEGMENT[normalized];
    if (!seg) return '';

    return t(`${core.permissionModeI18nPrefix}.${seg}` as TranslationKey);
}
