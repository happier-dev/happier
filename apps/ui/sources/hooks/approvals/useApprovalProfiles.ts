import * as React from 'react';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { parseApprovalProfileIdV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import type { ApprovalProfileV1, ReadableApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { useActiveServerAccountScope } from '@/sync/store/hooks';
import type { ApprovalProfileMachineDefault } from '@/components/approvals/ApprovalProfileSelect';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding, type ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { subscribeScopedAccountSettings } from '@/sync/ops/account/scopedAccountSettings';
import { requestApprovalProfileCatalog, requestApprovalProfileDescriptors, subscribeApprovalProfileCatalog,
    type ApprovalProfileDescriptor } from '@/sync/engine/settings/approvalProfileCatalog';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { builtInApprovalProfileTitle, withAskMeTitle } from '@/components/approvals/builtInApprovalProfileTitle';

const PROFILE_SETTINGS_KEYS = ['actionsSettingsV1'] as const;
const EMPTY_PROFILES: readonly ApprovalProfileV1[] = Object.freeze([]);
const EMPTY_ROWS: readonly ReadableApprovalProfileV1[] = Object.freeze([]);
const NO_OTHER_IDS: readonly string[] = Object.freeze([]);
const EMPTY_MACHINE_DEFAULTS: Readonly<Record<string, string>> = Object.freeze({});

/** Profile documents use the held Artifact catalog; only Machine defaults remain Account preferences. */
export function useApprovalProfiles(approvalProfileId?: string | null, scopeOrHome?: ServerAccountScope | string | null,
    options?: Readonly<{ demand?: boolean; machineId?: string | null;
        /** Other profiles this reader names beside its own choice; keep the array stable. */
        alsoNamed?: readonly string[] }>) {
    const activeScope = useActiveServerAccountScope();
    const target = scopeOrHome === undefined ? activeScope : scopeOrHome;
    const { binding: resolved } = useServerCredentialAccountScopeBinding(typeof target === 'string' ? target : target?.serverId);
    const binding = resolved?.isCurrent() && (typeof target === 'string' || areServerAccountScopesEqual(resolved.scope, target))
        ? resolved : null;
    const [catalog, setCatalog] = React.useState<Readonly<{ binding: ServerCredentialAccountScopeBinding;
        rows: readonly ReadableApprovalProfileV1[] | null; descriptors: Readonly<Record<string, ApprovalProfileDescriptor | null>>;
        stale: boolean; unavailable: boolean }> | null>(null);
    const [preferences, setPreferences] = React.useState<Readonly<{ binding: ServerCredentialAccountScopeBinding;
        machineApprovalProfiles: Readonly<Record<string, string>> }> | null>(null);
    const demand = options?.demand !== false;
    React.useEffect(() => {
        if (!binding) return;
        return subscribeApprovalProfileCatalog(binding, snapshot => {
            setCatalog(previous => previous?.binding === binding && previous.rows === snapshot.rows && previous.descriptors === snapshot.descriptors
                && previous.stale === snapshot.stale && previous.unavailable === snapshot.unavailable
                ? previous : { binding, ...snapshot });
        }, demand);
    }, [binding, demand]);
    React.useEffect(() => {
        if (!binding) return;
        return subscribeScopedAccountSettings(binding, PROFILE_SETTINGS_KEYS, settings => {
            const machineApprovalProfiles = settings?.actionsSettingsV1.machineApprovalProfiles ?? EMPTY_MACHINE_DEFAULTS;
            setPreferences(previous => previous?.binding === binding && previous.machineApprovalProfiles === machineApprovalProfiles
                ? previous : { binding, machineApprovalProfiles });
        });
    }, [binding]);
    const current = catalog?.binding === binding ? catalog : null;
    const profileRows = current?.rows ?? EMPTY_ROWS;
    const profiles = React.useMemo(() => profileRows.length ? profileRows.map(row => row.profile) : EMPTY_PROFILES, [profileRows]);
    const ready = current?.rows !== null && current !== null && !current.stale;
    const unavailable = current?.unavailable ?? false;
    const machineApprovalProfiles = preferences?.binding === binding
        ? preferences.machineApprovalProfiles : EMPTY_MACHINE_DEFAULTS;
    const savedId = parseApprovalProfileIdV1(approvalProfileId).profileId;
    const displayId = typeof approvalProfileId === 'string' ? savedId ?? undefined
        : options?.machineId ? machineApprovalProfiles[options.machineId] : undefined;
    const alsoNamed = options?.alsoNamed ?? NO_OTHER_IDS;
    React.useEffect(() => {
        const ids = displayId ? [displayId, ...alsoNamed] : alsoNamed;
        if (!binding || demand || ids.length === 0) return;
        fireAndForget(requestApprovalProfileDescriptors(binding, ids), { tag: 'ApprovalProfile.descriptor' });
    }, [alsoNamed, binding, demand, displayId]);
    const displayProfiles = React.useMemo<readonly ApprovalProfileDescriptor[]>(() => {
        const rows = ready ? profiles
            : Object.values(current?.descriptors ?? {}).filter((row): row is ApprovalProfileDescriptor => row !== null);
        const saved = approvalProfileId && approvalProfileId !== savedId ? rows.find(row => row.id === savedId) : undefined;
        return approvalProfileId && saved ? [...rows, { id: approvalProfileId, name: withAskMeTitle(approvalProfileId, saved.name) }] : rows;
    }, [ready, profiles, current?.descriptors, approvalProfileId, savedId]);
    const selectedDescriptor = typeof displayId === 'string' ? current?.descriptors[displayId] : undefined;
    const selection = React.useMemo(() => !ready || approvalProfileId == null ? null
        : bindApprovalProfileV1(profileRows, approvalProfileId), [profileRows, approvalProfileId, ready]);
    const selectionRow = React.useMemo(() => approvalProfileId == null ? null
        : profileRows.find(row => row.id === savedId) ?? null, [profileRows, approvalProfileId, savedId]);
    const requestCatalog = React.useCallback(async () => {
        if (binding?.isCurrent()) await requestApprovalProfileCatalog(binding);
    }, [binding]);
    return React.useMemo(() => ({ profiles, profileRows, displayProfiles, selectedDescriptor, machineApprovalProfiles, selection, selectionRow, ready, unavailable,
        requestCatalog, binding }),
    [profiles, profileRows, displayProfiles, selectedDescriptor, machineApprovalProfiles, selection, selectionRow, ready, unavailable, requestCatalog, binding]);
}

export function resolveApprovalProfileMachineDefault(
    source: Pick<ReturnType<typeof useApprovalProfiles>, 'displayProfiles' | 'machineApprovalProfiles'>,
    machineId: string | null | undefined,
): ApprovalProfileMachineDefault {
    if (!machineId) return null;
    const id = source.machineApprovalProfiles[machineId];
    const builtInTitle = builtInApprovalProfileTitle(id);
    return { profile: id && builtInTitle ? { id, name: builtInTitle }
        : id ? source.displayProfiles.find(profile => profile.id === id) ?? null : null };
}
