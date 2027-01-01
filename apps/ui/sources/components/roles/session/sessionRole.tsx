import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { useRouter } from 'expo-router';
import { readSessionRoleIdV1, readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { readSessionWorkspaceWritesPolicyV1, resolveRoleSelectionV1 } from '@happier-dev/protocol/prompts/roles/resolveRoleSelectionV1';
import { resolveWorkspaceWritesV1, type RoleWorkspaceWritesV1 } from '@happier-dev/protocol/prompts/roles/roleWorkspaceWritesV1';
import type { ResolvedRoleV1 } from '@happier-dev/protocol/prompts/roles/rolesV1';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { resolvedRoleToArtifact, roleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { resolveBackendTargetKeyV2 } from '@/agents/backendCatalog/backendTargetKeyV2';
import { useRoleCatalogEntry, useRoleCatalogEntryValue, type RoleCatalogState } from '@/components/roles/catalog/useRoleCatalog';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { RolesRailDetail } from '@/components/roles/rail/RolesRailDetail';
import type { RolesRailPickerOptionParams } from '@/components/roles/rail/buildRolesRailPickerOption';
import type { RoleRailItem } from '@/components/roles/rail/rolesRailTypes';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { Popover } from '@/components/ui/popover';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Modal } from '@/modal';
import {
    resolveSessionActionDefaultBackend,
    resolveSessionActionDefaultTarget,
} from '@/sync/domains/session/resolveSessionActionDefaultBackend';
import { useSessionSelector } from '@/sync/domains/state/storage';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionModelSelectionFromMetadata } from '@/sync/domains/models/readSessionModelSelectionIntent';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { roleActions } from '@/sync/ops/roles/roleActions';
import { t } from '@/text';
import type { Session } from '@/sync/domains/state/storageTypes';
import { isSessionAccessOwner } from '@/sync/engine/sessions/normalizeSessionAccessProjection';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';

/** Inheritance alone does not make a same-owner worker's configuration read-only. */
export function isSessionRoleSnapshotCopiedAcrossOwners(session: Session | null, lead: Session | null, accountId: string | null): boolean {
    const inheritedFrom = readSessionRolesV1(session ? readSessionOwnerMetadataView(session) : null)?.inheritedFrom;
    if (!session || !lead || inheritedFrom !== lead.id || !session.serverId || !lead.serverId
        || !areServerProfileIdentifiersEquivalent(session.serverId, lead.serverId)) return false;
    const owner = (row: Session) => row.owner ?? (isSessionAccessOwner(row.access, row.accessLevel) ? accountId : null);
    const workerOwner = owner(session);
    const leadOwner = owner(lead);
    return workerOwner !== null && leadOwner !== null && workerOwner !== leadOwner;
}

/** The session's own role id, as a primitive: closed chrome re-renders only when the role changes. */
export function useSessionRoleId(sessionId: string, serverId?: string | null): string | null {
    return useSessionSelector(sessionId, serverId, (session) => readSessionRoleIdV1(session ? readSessionOwnerMetadataView(session) : null));
}

/**
 * The Agent target this session runs on, as a primitive, through the session-action default owner
 * (the same resolvers the composer uses). Role details use it to resolve unspecified engines and
 * explain when another Agent applies on start. The session already runs on its Agent, so no
 * enabled-Agents filter.
 */
function useSessionAgentTargetKey(sessionId: string, serverId?: string | null): string | null {
    return useSessionSelector(sessionId, serverId, (session) => {
        const target = resolveSessionActionDefaultTarget(resolveSessionActionDefaultBackend({
            session,
        }));
        return target ? resolveBackendTargetKeyV2(target) : null;
    });
}

/** The Session engine default, through the canonical target and persisted model intent readers. */
export function useSessionRoleDefaultEngine(sessionId: string, serverId?: string | null): RoleEngineV1 | undefined {
    const agentTargetKey = useSessionAgentTargetKey(sessionId, serverId);
    const modelId = useSessionSelector(sessionId, serverId, session => {
        if (!session || !agentTargetKey) return null;
        return readSessionModelSelectionFromMetadata(readSessionOwnerMetadataView(session), agentTargetKey)?.ref.modelId ?? null;
    });
    return React.useMemo(() => agentTargetKey
        ? { agentTargetKey, ...(modelId ? { modelId } : {}) }
        : undefined, [agentTargetKey, modelId]);
}

type SessionRoleWriteResult = Readonly<{ ok: boolean; errorCode?: string; error?: string }>;

/**
 * What a refused session-role write tells the person: the typed refusals the role Action host returns
 * (`apps/cli/src/session/actions/roleActions.ts`) in words, each with its next step. A hands-off role
 * on an agent that cannot hold back its own edits is `role_policy_unenforceable` (ORC §3.3); a
 * refusal with no words here keeps the host's own detail under the generic failure, never a bare code.
 */
export function describeSessionRoleRefusal(result: SessionRoleWriteResult): Readonly<{ title: string; message: string }> {
    switch (result.errorCode) {
        case 'session_role_runtime_unavailable':
        case 'target_unavailable':
            return { title: t('roles.session.refusal.runtimeUnavailableTitle'), message: t('roles.session.refusal.runtimeUnavailableBody') };
        case 'held_by_person':
            return { title: t('roles.session.refusal.stoppedTitle'), message: t('roles.session.refusal.stoppedBody') };
        case 'role_policy_unenforceable':
            return { title: t('roles.session.refusal.unenforceableTitle'), message: t('roles.session.refusal.unenforceableBody') };
        case 'role_policy_restart_required':
            return { title: t('roles.session.refusal.restartRequiredTitle'), message: t('roles.session.refusal.restartRequiredBody') };
        case 'role_target_unavailable':
            return { title: t('roles.session.refusal.roleUnavailableTitle'), message: t('roles.session.refusal.roleUnavailableBody') };
        default:
            return { title: t('roles.session.saveFailed'), message: resolveActionExecutionErrorMessage(result,
                result.error && result.error !== result.errorCode ? result.error : t('errors.tryAgain')) };
    }
}

/**
 * Settles one session-role write: a refusal is reported, and the answer says whether the write landed.
 * An editor closes (and drops what was typed) only on `true`; on `false` it keeps the draft for retry.
 */
export async function settleSessionRoleWrite(result: SessionRoleWriteResult): Promise<boolean> {
    if (result.ok) return true;
    const refusal = describeSessionRoleRefusal(result);
    await Modal.alertAsync(refusal.title, refusal.message);
    return false;
}

/**
 * One role of this session as the one resolver answers it (Settings → session): its name, engine and
 * whether it may change files. Null while the role is unknown or unresolvable here. The Work tab's Role row and the
 * popover's Hands-off switch read the same answer. Closed chrome reads only the cached selected
 * entry; opening the existing detail surface refreshes the catalog.
 */
export function useSessionRoleSelection(sessionId: string, roleId: string | null, serverId?: string | null, refreshOnMount = true): Readonly<{
    sessionRoles: ReturnType<typeof readSessionRolesV1>;
    selection: ResolvedRoleV1 | null;
    catalogStatus: RoleCatalogState['status'];
    handsOff: boolean;
    /** Not hands-off, but the Role or the Session asks before files change. */
    asksBeforeWrites: boolean;
    /** What the Role allows here once this Session's own Hands-off is taken away. */
    writesWithoutHandsOff: RoleWorkspaceWritesV1;
    sessionRestrictsWrites: boolean;
}> {
    const snapshot = useSessionSelector(sessionId, serverId, (session) => {
        const work = session ? readSessionOwnerMetadataView(session)?.work : null;
        return work && typeof work === 'object' && 'sessionRolesV1' in work ? work.sessionRolesV1 : null;
    });
    const sessionRoles = React.useMemo(() => readSessionRolesV1({ work: { sessionRolesV1: snapshot } }), [snapshot]);
    const { binding, resolution } = useServerCredentialAccountScopeBinding(roleId ? serverId : null);
    const catalogServerId = roleId && (serverId === undefined || binding) ? serverId : null;
    const entry = useRoleCatalogEntryValue(roleId, catalogServerId, refreshOnMount, binding ?? undefined);
    const { selection, asksByItself } = React.useMemo(() => {
        if (!roleId) return { selection: null, asksByItself: false };
        const resolve = (roles: typeof sessionRoles) => {
            const resolved = resolveRoleSelectionV1({
                roleId,
                settingsRoles: entry ? { [roleId]: resolvedRoleToArtifact(entry.role) } : {},
                settingsOverrides: entry?.override ? { [roleId]: entry.override } : {},
                ...(roles ? { sessionRoles: roles } : {}),
            });
            return resolved.ok ? resolved.selection : null;
        };
        return {
            selection: resolve(sessionRoles),
            asksByItself: resolve(sessionRoles && { ...sessionRoles, overrides: {} })?.workspaceWrites === 'ask',
        };
    }, [entry, roleId, sessionRoles]);
    const { status } = useRoleCatalogEntry(!refreshOnMount && !selection ? roleId : null, catalogServerId, binding ?? undefined);
    const catalogStatus = resolution.kind === 'resolving' ? 'loading' : status;
    const sessionWrites = useSessionSelector(sessionId, serverId, session => {
        const workspaceWrites = session ? readSessionOwnerMetadataView(session)?.workspaceWrites : undefined;
        return readSessionWorkspaceWritesPolicyV1({ workspaceWrites });
    });
    const writes = resolveWorkspaceWritesV1(sessionWrites, selection?.workspaceWrites);
    return { sessionRoles, selection, catalogStatus, sessionRestrictsWrites: sessionWrites === 'deny', handsOff: writes === 'deny',
        asksBeforeWrites: writes === 'ask', writesWithoutHandsOff: asksByItself ? 'ask' : 'allow' };
}

/**
 * Hands-off for the selected Role. The Switch edits the Role override when the Session permits it.
 */
export function SessionHandsOffRow(props: Readonly<{ sessionId: string; serverId?: string | null; roleId: string }>) {
    const { selection, handsOff, asksBeforeWrites, writesWithoutHandsOff, sessionRestrictsWrites } = useSessionRoleSelection(props.sessionId, props.roleId, props.serverId);
    if (!selection) return null;
    return (
        <Item
            testID="session-role.handsOff"
            title={t('roles.session.handsOffTitle')}
            subtitle={t(sessionRestrictsWrites ? 'roles.session.handsOffSessionRestriction'
                : asksBeforeWrites ? 'roles.session.asksDescription' : 'roles.session.handsOffDescription')}
            density="compact"
            showChevron={false}
            rightElement={(
                <Switch
                    value={handsOff}
                    disabled={sessionRestrictsWrites}
                    onValueChange={(on) => {
                        void roleActions.setSessionOverride(props.sessionId, {
                            roleId: props.roleId,
                            workspaceWrites: on ? 'deny' : writesWithoutHandsOff,
                        }, { serverId: props.serverId }).then(settleSessionRoleWrite);
                    }}
                />
            )}
        />
    );
}

/**
 * The Roles rail for one live session — the same controlled rail the composer and the Work tab's
 * Role popover show. Choosing writes `session.role.set`; a role on another Agent explains that its
 * engine applies when starting the role; Hands-off for the current role sits at the foot.
 */
export function useSessionRolesRailParams(input: Readonly<{
    sessionId: string;
    serverId?: string | null;
    currentAgentTargetKey: string | null;
}>): RolesRailPickerOptionParams {
    const { sessionId, serverId, currentAgentTargetKey } = input;
    const router = useRouter();
    const value = useSessionRoleId(sessionId, serverId);
    const onChange = React.useCallback((roleId: string) => {
        void roleActions.setSessionRole(sessionId, roleId, { serverId }).then(settleSessionRoleWrite);
    }, [sessionId, serverId]);
    const describeConsequence = React.useCallback((item: RoleRailItem) => (
        item.agentTargetKey && currentAgentTargetKey && item.agentTargetKey !== currentAgentTargetKey
            ? t('roles.rail.engineAppliesOnStart')
            : null
    ), [currentAgentTargetKey]);
    const onManageRoles = React.useCallback(() => { router.push('/settings/roles' as never); }, [router]);
    return React.useMemo(() => ({
        serverId,
        value,
        sessionId,
        onChange,
        describeConsequence,
        onManageRoles,
        footer: value ? <SessionHandsOffRow sessionId={sessionId} serverId={serverId} roleId={value} /> : undefined,
    }), [describeConsequence, onChange, onManageRoles, sessionId, serverId, value]);
}

/**
 * The Role popover: the session's Roles rail anchored to a row (the Work tab's "All roles ›"), with
 * Hands-off for the session's role at its foot.
 */
export function SessionRolePopover(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    anchorRef: React.RefObject<View | null>;
    onRequestClose: () => void;
}>) {
    const currentAgentTargetKey = useSessionAgentTargetKey(props.sessionId, props.serverId);
    const params = useSessionRolesRailParams({ sessionId: props.sessionId, serverId: props.serverId, currentAgentTargetKey });
    return (
        <Popover
            open
            anchorRef={props.anchorRef}
            placement="bottom"
            maxWidthCap={560}
            maxHeightCap={560}
            edgePadding={ROLE_POPOVER_EDGE_PADDING}
            autoFocusOnOpen
            // On a phone the picker is the shared bottom sheet, as the composer pickers are (lab P2).
            phonePresentation="sheet"
            // The rail leads with its own "Role" title and effective line: the sheet adds no second one.
            sheetHeader="none"
            accessibilityLabel={t('roles.rail.title')}
            onRequestClose={props.onRequestClose}
            // The row sits in a right-hand pane: the popover keeps its right edge on the row's and
            // grows toward the transcript, never past the window edge.
            portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }}
        >
            {({ maxHeight, maxWidth, presentation }) => (
                <FloatingOverlay maxHeight={maxHeight} scrollEnabled={false} surfaceChrome="theme">
                    {/* A fixed frame, so the rail's grid scrolls inside it and its footer stays at the foot.
                        The Popover's bounds include its own edge padding, so the frame is that much smaller;
                        at the full bounds the right column and "Manage roles" were clipped at the edge. */}
                    <View testID="session-role-popover" style={[styles.rolePopover, presentation === 'sheet' ? null : {
                        height: Math.max(0, maxHeight - 2 * ROLE_POPOVER_EDGE_PADDING.vertical),
                        width: Math.max(0, maxWidth - 2 * ROLE_POPOVER_EDGE_PADDING.horizontal),
                    }]}>
                    <RolesRailDetail
                        serverId={props.serverId}
                        value={params.value}
                        sessionId={props.sessionId}
                        onChange={(roleId) => { params.onChange(roleId); props.onRequestClose(); }}
                        describeConsequence={params.describeConsequence}
                        onManageRoles={params.onManageRoles ? () => { params.onManageRoles?.(); props.onRequestClose(); } : undefined}
                        footer={params.footer}
                    />
                    </View>
                </FloatingOverlay>
            )}
        </Popover>
    );
}

const ROLE_POPOVER_EDGE_PADDING = { vertical: 8, horizontal: 8 } as const;

const styles = StyleSheet.create({
    // The composer picker's detail inset (`AgentInputChipPickerPanel` detail content), so the Roles
    // rail reads the same wherever it opens.
    rolePopover: { paddingHorizontal: 12, paddingVertical: 15 },
});

/**
 * The session's Role as a value row ("Role · Orchestrator · hands-off ›"; lab `convo-W8full`), which
 * opens the Role popover. The role is `readSessionRoleIdV1`, named through the one resolver; hands-off
 * is the role's attribute (its switch lives in the popover). No role says None; a role this device
 * cannot resolve still says which one it is, by its id.
 */
export const SessionRoleValueRow = React.memo(function SessionRoleValueRow(props: Readonly<{
    sessionId: string;
    serverId?: string | null;
    testID?: string;
    /** A row among glyph-led rows (Session Info's Setup) carries the same glyph column. */
    icon?: React.ReactNode;
}>) {
    const { sessionId } = props;
    const roleId = useSessionRoleId(sessionId, props.serverId);
    const { selection, handsOff, asksBeforeWrites } = useSessionRoleSelection(sessionId, roleId, props.serverId);
    const anchorRef = React.useRef<View>(null);
    const [popoverOpen, setPopoverOpen] = React.useState(false);
    const openPopover = React.useCallback(() => setPopoverOpen(true), []);
    const closePopover = React.useCallback(() => setPopoverOpen(false), []);
    const testID = props.testID ?? 'session-role.value';

    const roleName = selection ? roleDisplayName(selection) : roleId;
    const value = roleName === null
        ? t('sessionWork.role.none')
        : handsOff
            ? joinHappierFacts(roleName, t('sessionWork.role.handsOff'))
            : asksBeforeWrites
                ? joinHappierFacts(roleName, t('sessionWork.role.asks'))
                : roleName;

    return (
        <>
            <View ref={anchorRef} collapsable={false}>
                <Item
                    testID={testID}
                    title={t('roles.rail.title')}
                    icon={props.icon}
                    detail={value}
                    accessibilityLabel={t('sessionWork.role.a11y', { role: value })}
                    onPress={openPopover}
                />
            </View>
            {popoverOpen ? (
                <SessionRolePopover sessionId={sessionId} serverId={props.serverId} anchorRef={anchorRef} onRequestClose={closePopover} />
            ) : null}
        </>
    );
});
