import type { AgentType } from '@/sync/domains/models/modelOptions';
import type { PermissionMode } from '@/sync/domains/permissions/permissionTypes';
import type { Metadata } from '@happier-dev/session-core/state';
import type { ResolvedManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';
import { getAgentCore, resolveAgentIdFromFlavor } from '@/agents/catalog/catalog';
import { getPermissionModeLabelForAgentType, normalizePermissionModeForAgentType } from '@/sync/domains/permissions/permissionModeOptions';
import {
    readSessionConfigOptionsState,
    readSessionModelsState,
    readSessionModesState,
} from '@/sync/domains/sessionControl/readSessionControlMetadata';
import {
    areSameAgentRoutingIdentity,
    getAgentSessionModeDescriptor,
    parsePermissionIntentAlias,
    resolveProviderNativePermissionModeForAgent,
    VENDOR_PERMISSION_MODE_CONFIG_CATEGORY,
    type AgentSessionModeDescriptor,
} from '@happier-dev/agents';
import { applySessionModePermissionCeiling, resolveSessionModeKind } from '@happier-dev/agents/sessionModes';
import { computeSessionModePickerControl } from '@/sync/domains/sessionControl/sessionModeControl';
import { t } from '@/text';

export type EffectivePermissionModeDescription = Readonly<{
    effectiveMode: PermissionMode;
    nextPromptMode?: PermissionMode;
    /** Provider-reported approval preset; host permission enforcement remains separate. */
    nativeModeLabel?: string;
    reasons: EffectivePermissionModeReason[];
    notes: string[];
}>;

export type EffectivePermissionModeReasonCode =
    | 'plan_not_supported_for_provider'
    | 'mode_mapped_for_provider'
    | 'approval_setting_controls_auto_approval'
    | 'mcp_sandbox_restrictions_apply_on_spawn'
    | 'native_mode_overrides_permissions'
    | 'native_mode_pending'
    | 'agent_default_permissions'
    | 'vendor_permission_mode_read_only'
    | 'native_sandbox_on'
    | 'native_sandbox_off'
    | 'native_sandbox_unavailable'
    | 'applies_on_next_message';

export type EffectivePermissionModeReason = Readonly<{
    code: EffectivePermissionModeReasonCode;
    params?: Readonly<Record<string, string>>;
}>;

function nativeSandboxReason(nativeSandbox: Pick<ResolvedManagedSessionDefaults['agentSandbox'], 'value' | 'availability'>): EffectivePermissionModeReason | null {
    if (nativeSandbox.availability?.status === 'unavailable') {
        return { code: 'native_sandbox_unavailable', params: { reason: nativeSandbox.availability.reason } };
    }
    return nativeSandbox.value ? { code: nativeSandbox.value === 'off' ? 'native_sandbox_off' : 'native_sandbox_on' } : null;
}

export function describeNativeSandbox(nativeSandbox: ResolvedManagedSessionDefaults['agentSandbox'] | undefined): string {
    const reason = nativeSandbox ? nativeSandboxReason(nativeSandbox) : null;
    return reason ? noteForReason(reason) : '';
}

function noteForReason(reason: EffectivePermissionModeReason): string {
    switch (reason.code) {
        case 'native_sandbox_on':
            return t('agentInput.permissionMode.nativeSandboxOn');
        case 'native_sandbox_off':
            return t('agentInput.permissionMode.nativeSandboxOff');
        case 'native_sandbox_unavailable':
            return t('agentInput.permissionMode.nativeSandboxUnavailable');
        case 'native_mode_overrides_permissions':
            return t('agentInput.permissionMode.nativeModeOverrides', { mode: reason.params?.mode ?? '' });
        case 'agent_default_permissions':
            return t('agentInput.permissionMode.agentDefaultPermissions', { agent: reason.params?.agent ?? '' });
        case 'native_mode_pending':
            return reason.params?.from
                ? t('agentInput.mode.pendingSwitching', { from: reason.params.from, to: reason.params.to ?? '' })
                : t('agentInput.mode.badgePending', { name: reason.params?.to ?? '' });
        case 'vendor_permission_mode_read_only':
            return t('agentInput.permissionMode.vendorModeReadOnly', { agent: reason.params?.agent ?? '', mode: reason.params?.mode ?? '' });
        case 'plan_not_supported_for_provider':
            return 'Plan mode is not a permission for this provider; fallback to Read-only. Tip: use the separate “Mode” control when it is available.';
        case 'mode_mapped_for_provider':
            return `Mapped to ${reason.params?.providerMode ?? 'default'} for this provider.`;
        case 'approval_setting_controls_auto_approval':
            return 'This setting controls tool auto-approval; sandbox limits may not change for the running session.';
        case 'mcp_sandbox_restrictions_apply_on_spawn':
            return 'This session uses MCP-style sandboxing: changing permissions mid-session updates approval behavior, but sandbox/environment restrictions apply at session start.';
        case 'applies_on_next_message':
            return reason.params?.mode
                ? t('agentInput.permissionMode.fromNextMessage', { mode: reason.params.mode })
                : t('agentInput.model.applyTimingNextMessage');
        default:
            return '';
    }
}

export function describeEffectivePermissionMode(_params: {
    agentType: AgentType;
    selectedMode: PermissionMode;
    nextPromptMode?: PermissionMode;
    /**
     * What the answer under way still works with, where the Agent keeps it to the end (`activeTurnPermissionV1`).
     * The Session's current mode, its Plan mode included, holds from the next message.
     */
    runningMode?: PermissionMode;
    metadata: Metadata | null;
    applyTiming: 'immediate' | 'next_prompt';
    sessionModeDescriptor?: AgentSessionModeDescriptor | null;
    nativeSandbox?: ResolvedManagedSessionDefaults['agentSandbox'];
}): EffectivePermissionModeDescription {
    const appliesOnNextMessage = (mode: PermissionMode | undefined): EffectivePermissionModeReason => ({
        code: 'applies_on_next_message',
        ...(mode === undefined ? {} : { params: { mode: getPermissionModeLabelForAgentType(_params.agentType, mode) } }),
    });
    if (_params.runningMode !== undefined) {
        const next = describeEffectivePermissionMode({ ..._params, runningMode: undefined, nextPromptMode: undefined,
            selectedMode: _params.nextPromptMode ?? _params.selectedMode, applyTiming: 'immediate' });
        const reasons = [appliesOnNextMessage(next.effectiveMode)];
        return { effectiveMode: _params.runningMode, nextPromptMode: next.effectiveMode, reasons, notes: reasons.map(noteForReason) };
    }
    const agentId = resolveAgentIdFromFlavor(_params.agentType);
    const core = agentId ? getAgentCore(agentId) : null;
    const configOptionsState = readSessionConfigOptionsState(_params.metadata);
    const hasAcpSessionMetadata = Boolean(
        readSessionModesState(_params.metadata) ||
        readSessionModelsState(_params.metadata) ||
        configOptionsState,
    );

    const selected = parsePermissionIntentAlias(_params.selectedMode) ?? 'default';
    const descriptor = _params.sessionModeDescriptor === undefined && agentId
        ? getAgentSessionModeDescriptor(agentId) : _params.sessionModeDescriptor;
    const normalized = normalizePermissionModeForAgentType(selected, _params.agentType, descriptor);
    const reasons: EffectivePermissionModeReason[] = [];
    const savedSandbox = _params.metadata?.nativeSandbox;
    const sandboxReason = nativeSandboxReason(_params.nativeSandbox
        ?? { value: savedSandbox === 'on' || savedSandbox === 'off' ? savedSandbox : undefined, availability: undefined });
    if (sandboxReason) reasons.push(sandboxReason);

    let effectiveMode: PermissionMode = normalized;

    if (!agentId || !core) {
        if (_params.applyTiming === 'next_prompt') {
            reasons.push(appliesOnNextMessage(_params.nextPromptMode));
        }
        const notes = reasons.map(noteForReason).filter(Boolean);
        return { effectiveMode, nextPromptMode: _params.nextPromptMode, reasons, notes };
    }

    const permissionMapping = core.permissions.permissionModeMapping;
    const nativePolicy = permissionMapping
        ? computeSessionModePickerControl({ agentId, metadata: _params.metadata, permissionMode: selected })
        : null;
    if (permissionMapping?.[selected]) effectiveMode = selected;
    const sessionModeKind = resolveSessionModeKind(_params.metadata,
        (id) => areSameAgentRoutingIdentity(id, agentId) ? descriptor : undefined);
    const askFirst = sessionModeKind === 'ask-first';
    effectiveMode = applySessionModePermissionCeiling(effectiveMode, sessionModeKind);
    const nextPromptMode = _params.nextPromptMode === undefined ? undefined
        : applySessionModePermissionCeiling(_params.nextPromptMode, sessionModeKind);
    const nativeModeLabel = nativePolicy?.currentModeId != null ? nativePolicy.currentModeName : null;
    if (askFirst) {
        reasons.push({ code: 'native_mode_overrides_permissions', params: { mode: t('settingsActions.modes.askFirst') } });
    } else if (nativePolicy?.isExplicitOverride && nativePolicy.requestedModeId) {
        reasons.push({ code: 'native_mode_overrides_permissions', params: { mode: nativePolicy.requestedModeName ?? nativePolicy.requestedModeId } });
        if (nativePolicy.isPending) {
            reasons.push({ code: 'native_mode_pending', params: {
                ...(nativePolicy.currentModeId !== null ? { from: nativePolicy.currentModeName } : {}),
                to: nativePolicy.requestedModeName ?? nativePolicy.requestedModeId,
            } });
        }
    }

    const vendorMode = configOptionsState && areSameAgentRoutingIdentity(configOptionsState.agentId, agentId)
        ? configOptionsState.configOptions.find(option => option.category === VENDOR_PERMISSION_MODE_CONFIG_CATEGORY)
        : undefined;
    // With a permission mapping the chosen permission mode sets it, so there is nothing to explain.
    if (vendorMode?.currentValue != null && !permissionMapping) {
        const mode = vendorMode.options?.find(choice => choice.value === vendorMode.currentValue)?.name
            ?? String(vendorMode.currentValue);
        reasons.push({ code: 'vendor_permission_mode_read_only', params: { agent: t(core.displayNameKey), mode } });
    }

    if (selected === 'default' && !askFirst && !nativeModeLabel && !nativePolicy?.isExplicitOverride && vendorMode?.currentValue == null) {
        reasons.push({ code: 'agent_default_permissions', params: { agent: t(core.displayNameKey) } });
    }

    if (selected === 'plan' && normalized !== 'plan' && !permissionMapping?.[selected]) {
        reasons.push({ code: 'plan_not_supported_for_provider' });
    }

    // A candidate list selects its first advertised id; describe the preferred candidate.
    const mapped = permissionMapping?.[parsePermissionIntentAlias(effectiveMode) ?? 'default'];
    const providerNative = (Array.isArray(mapped) ? mapped[0] : mapped) ?? resolveProviderNativePermissionModeForAgent({ agentId, mode: _params.selectedMode });
    if (!askFirst && !nativePolicy?.isExplicitOverride && providerNative !== effectiveMode) {
        reasons.push({ code: 'mode_mapped_for_provider', params: { providerMode: providerNative } });
    }

    if (descriptor?.source !== 'provider-native' && (effectiveMode === 'safe-yolo' || effectiveMode === 'yolo')) {
        reasons.push({ code: 'approval_setting_controls_auto_approval' });
    }

    if (core.sessionModes.kind === 'acpPolicyPresets' && !hasAcpSessionMetadata) {
        reasons.push({ code: 'mcp_sandbox_restrictions_apply_on_spawn' });
    }

    if (_params.applyTiming === 'next_prompt') {
        reasons.push(appliesOnNextMessage(nextPromptMode));
    }

    const notes = reasons.map(noteForReason).filter(Boolean);
    return { effectiveMode, nextPromptMode, ...(nativeModeLabel !== null ? { nativeModeLabel } : {}), reasons, notes };
}
