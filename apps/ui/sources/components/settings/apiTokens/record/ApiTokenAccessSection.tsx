import * as React from 'react';
import { hasApiTokenGrantLimitsV1 } from '@happier-dev/protocol/auth/apiTokenGrant';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { actionIdFamilyTitleKey } from '@/components/settings/actions/actionSettingsFamily';
import { buildApprovalProfileSettingsRoute } from '@/components/settings/actions/approvalProfileSettingsRoute';
import { showNewApprovalProfile } from '@/components/settings/actions/profile/NewApprovalProfileModal';
import { useActionPolicyWriter } from '@/components/settings/actions/useActionPolicyWriter';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { RecordFactColumn, RecordFacts, type RecordFact } from '@/components/ui/lists/RecordFacts';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { isMachineVisibleForSelection } from '@/sync/domains/machines/identity/filterVisibleMachines';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { applyApprovalProfileToApiToken } from '@/sync/engine/settings/approvalProfileConnections';
import { useAutomations, useServerScopedMachineRecordSelection } from '@/sync/store/hooks';
import type { StorageState } from '@/sync/store/types';
import { t } from '@/text';
import { getMachineDisplayName, getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';

import type { ApiTokenSettingsToken } from '../apiTokenSettingsController';
import { opensOnlyOwnSessions } from '../apiTokenSettingsPresentation';
import { useApiTokenSettingsScopeController } from '../collection/ApiTokenSettingsScope';
import { resolveApiTokenGrantAudience } from '../grant/apiTokenGrantComputerReach';
import { readApiTokenGrantActionCatalog, readApiTokenGrantSelectedActions } from '../grant/apiTokenGrantCatalog';
import { apiTokenGrantModelKey, apiTokenGrantOffersAutomations } from '../grant/apiTokenGrantDraft';
import { summarizeApiTokenGrantPermissionModes, useApiTokenGrantModeAgentType } from '../grant/apiTokenGrantPermissionModes';
import { useApiTokenGrantEnvironmentName, useApiTokenGrantModelGroups, useApiTokenGrantProfileName, useApiTokenSessionFacts } from '../grant/useApiTokenGrantCatalogs';
import { describeApplyFailure, useApiTokenProfileState } from '../profile/approvalProfileConnectionPresentation';
import { builtInApprovalProfileTitle } from '@/components/approvals/builtInApprovalProfileTitle';

/** Names a fact shows before it only counts the rest. */
const NAMED = 12;

function nameFacts(entries: readonly Readonly<{ key: string; label: string; icon?: 'desktop' }>[]): RecordFact['names'] {
    if (entries.length <= NAMED) return entries;
    return [...entries.slice(0, NAMED), { key: 'more', label: t('apiTokenRecord.more', { count: entries.length - NAMED }) }];
}

/**
 * Access: what a key can do, where, with which models, and who answers permission requests (lab r4 `m-*`). Limits a key
 * doesn't have say nothing, except the ones whose absence is the answer (everywhere, full access). A fact that reads the
 * store or a catalog is its own component, mounted only when the key has that limit, so an unrestricted key reads none.
 */
export const ApiTokenAccessSection = React.memo(function ApiTokenAccessSection(props: Readonly<{
    token: ApiTokenSettingsToken;
    home: string;
    /** A connection's own switch, part of what it can do (r5b `m-encrypted`). */
    children?: React.ReactNode;
}>) {
    const { token } = props;
    const { grant } = token;
    const also = (value: string) => grant.approve ? `${value} · ${t('apiTokenRecord.canAnswer')}` : value;
    const items: (RecordFact | React.ReactElement)[] = [
        grant.approvalProfile ? <ProfileCanDoFact key="canDo" token={token} />
            : grant.actions === null ? { ...CAN_DO, value: also(t('settingsApiTokens.summary.full')) }
                : <CustomCanDoFact key="canDo" token={token} />,
        grant.targets === null ? { ...WHERE, value: t('apiTokenRecord.everywhere') } : <WhereFact key="where" token={token} />,
        ...(apiTokenGrantOffersAutomations(grant) ? [<AutomationsFact key="automations" token={token} />] : []),
        ...(grant.models === null ? [] : [<ModelsFact key="models" token={token} />]),
        ...(grant.permissionModes === null ? [] : [<ModesFact key="modes" token={token} />]),
        ...(grant.create ? [<CreatesFact key="creates" machineId={grant.create.machineId} />] : []),
        {
            key: 'requests',
            testID: 'settings-api-token-detail-approve',
            label: t('apiTokenRecord.requests'),
            value: grant.approve ? t('apiTokenRecord.itAnswers', { label: token.label }) : t('apiTokenRecord.youAnswer'),
            detail: t(!grant.approve ? 'apiTokenRecord.youAnswerDetail' : hasApiTokenGrantLimitsV1(grant)
                ? 'apiTokenRecord.itAnswersDetail' : 'apiTokenRecord.itAnswersDetailWithBackgroundRuns', { label: token.label }),
        },
        // An assistant's own switch beneath says this for a connection; a key carries the content key itself.
        ...(grant.oauth ? [] : [{
            key: 'content',
            label: t('settingsApiTokens.detail.content'),
            // "Encryption access" is the Account's own key, which a limited key never carries.
            ...(token.hasEncryptionAccess && opensOnlyOwnSessions(token) ? { value: t('settingsApiTokens.detail.contentOwnSessions') } : {
                value: t(token.hasEncryptionAccess ? 'settingsApiTokens.encryption.enabled' : 'settingsApiTokens.encryption.bearerOnly'),
                detail: t(token.hasEncryptionAccess ? 'settingsApiTokens.detail.contentOn' : 'settingsApiTokens.detail.contentOff'),
            }),
        }]),
        ...(token.hasUnattendedTeamAccess ? [{
            key: 'team', label: t('settingsApiTokens.unattended.choice'), value: t('settingsApiTokens.unattended.authorized'),
        }] : []),
    ];
    return (
        <ItemGroup surface="none" title={t('apiTokenRecord.access')} description={t('apiTokenRecord.accessDescription', { home: props.home })}>
            <RecordFacts testID="settings-api-token-detail-access" facts={items} />
            {props.children}
        </ItemGroup>
    );
});

const CAN_DO = { key: 'canDo', testID: 'settings-api-token-detail-can-do', get label() { return t('apiTokenRecord.canDo'); } };
const WHERE = { key: 'where', testID: 'settings-api-token-detail-where', get label() { return t('settingsApiTokens.detail.where'); } };
const fact = (base: typeof CAN_DO | typeof WHERE): Pick<RecordFact, 'key' | 'testID' | 'label'> => ({ key: base.key, testID: base.testID, label: base.label });

/** A key bound to a profile: the profile, and whether the Home lets it run anything. */
function ProfileCanDoFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const router = useRouter();
    const { token } = props;
    const profileId = token.grant.approvalProfile!.profileId;
    const { state } = useApiTokenProfileState(token);
    const name = useApiTokenGrantProfileName(token.grant);
    const also = (value: string) => token.grant.approve ? `${value} · ${t('apiTokenRecord.canAnswer')}` : value;
    const base = fact(CAN_DO);
    // Its profile is gone or no longer only theirs: the key is refused everything until another is chosen.
    if (state.status === 'unavailable') return <RecordFactColumn fact={{ ...base, value: t('approvalProfileConnections.nothing') }} />;
    const link = { label: t('apiTokenRecord.openProfile'), testID: 'settings-api-token-detail-profile',
        onPress: () => router.push(buildApprovalProfileSettingsRoute(profileId)) };
    const builtInTitle = builtInApprovalProfileTitle(profileId);
    if (builtInTitle) {
        return <RecordFactColumn fact={{ ...base, value: also(builtInTitle), link,
            detail: [t('approvalProfilePage.readOnlyDescription'), token.grant.approve ? t('apiTokenRecord.readOnlyCanAnswer') : null].filter(Boolean).join(' ') }} />;
    }
    return <RecordFactColumn fact={{ ...base, value: also(name ? t('apiTokenRecord.profileNamed', { name }) : t('settingsApiTokens.create.accessLimited')), link }} />;
}

/** A key's own selection, by name, with Save as profile. */
function CustomCanDoFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const { token } = props;
    const actions = token.grant.actions!;
    const saveAsProfile = useSaveAsProfile(token);
    const catalog = readApiTokenGrantActionCatalog(resolveApiTokenGrantAudience(token.grant));
    const value = t('apiTokenRecord.custom', { count: actions.families.length + actions.ids.length });
    return <RecordFactColumn fact={{
        ...fact(CAN_DO),
        value: token.grant.approve ? `${value} · ${t('apiTokenRecord.canAnswer')}` : value,
        names: nameFacts([
            ...actions.families.map((family) => ({ key: `family:${family}`, label: t(actionIdFamilyTitleKey(family)) })),
            ...actions.ids.map((id) => ({ key: id, label: catalog.byId.get(id)?.title ?? id })),
        ]),
        detail: t('apiTokenRecord.ownSelection', { label: token.label }),
        link: { label: t('approvalProfilePage.saveAsTitle'), testID: 'settings-api-token-detail-save-as-profile', onPress: saveAsProfile },
    }} />;
}

/** The key's selection becomes a profile and the key uses it. Any change to a key stops the embeds made from it, so that is said first. */
function useSaveAsProfile(token: ApiTokenSettingsToken): () => void {
    const scope = useActiveServerAccountScope();
    const controller = useApiTokenSettingsScopeController();
    const write = useActionPolicyWriter();
    return useEventCallback(() => showNewApprovalProfile({
        profileRows: [],
        write,
        selection: readApiTokenGrantSelectedActions(token.grant, readApiTokenGrantActionCatalog(resolveApiTokenGrantAudience(token.grant))),
        ...(token.activeChildCount > 0 ? { note: t('approvalProfilePage.stopsEmbeds', { names: token.label, count: token.activeChildCount }) } : {}),
        onCreated: async (_profile, created) => {
            if (!scope) return;
            const result = await applyApprovalProfileToApiToken({ scope, tokenId: token.tokenId, profileId: created.id });
            if (result.ok) {
                await controller.adoptUpdatedTokens(scope, [result.apiToken]);
            } else {
                if (result.outcomeUnknown) await controller.refreshAfterChange(scope);
                Modal.alert(t('apiTokenRecord.savedNotUsed', { label: token.label }), describeApplyFailure(result.reason));
            }
        },
    }));
}

/** Whether the Home has said which Machines this Account has: only then is an unknown one gone. */
function isMachineListAnswered(state: Pick<StorageState, 'machineListStatusByServerId'>, serverId: string | null | undefined): boolean {
    return serverId != null && state.machineListStatusByServerId[serverId] === 'idle';
}

/** Mounted only for a key that names targets: live publications never redraw another key's page. */
function WhereFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const targets = props.token.grant.targets!;
    const machineIds = targets.machines;
    const sessionIds = targets.sessions;
    const environmentIds = targets.environments ?? [];
    const scope = useActiveServerAccountScope();
    const sessions = useApiTokenSessionFacts(scope?.serverId, sessionIds);
    const isVisible = useSessionRecordingVisibility(sessionIds.length > 0);
    const visibleSessionIds = new Set(sessionIds.filter((sessionId) => isVisible({ sessionId, serverId: scope?.serverId })));
    const visibleSessions = sessions.filter(([id]) => visibleSessionIds.has(id));
    const namedMachineIds = new Set(machineIds);
    for (const [, , machineId] of visibleSessions) {
        if (machineId !== null) namedMachineIds.add(machineId);
    }
    const machineTargets = Array.from(namedMachineIds, (machineId) => ({ serverId: scope?.serverId, machineId }));
    const machineNames = useServerScopedMachineRecordSelection(machineTargets, (state) => {
        // `null`: gone from an answered list. A list that hasn't answered yet names nobody.
        const answered = isMachineListAnswered(state, scope?.serverId);
        const names: Record<string, string | null> = {};
        for (const { serverId, machineId } of machineTargets) {
            const machine = resolveServerScopedMachine(state, serverId, machineId);
            if (machine && isMachineVisibleForSelection(machine)) names[machineId] = getMachineDisplayName(machine);
            else if (answered) names[machineId] = null;
        }
        return names;
    }, true);
    const environment = useApiTokenGrantEnvironmentName(environmentIds.length === 1 ? environmentIds[0]! : null);
    const base = fact(WHERE);
    const named = new Map(visibleSessions.map(([id, name, machineId]) => [id, [name, machineId === null ? null : machineNames[machineId]].filter(Boolean).join(' · ')]));
    return <RecordFactColumn fact={{
        ...base,
        value: [
            machineIds.length > 0 ? t('settingsApiTokens.summary.computers', { count: machineIds.length }) : null,
            sessionIds.length > 0 ? t('settingsApiTokens.summary.sessions', { count: sessionIds.length }) : null,
            environmentIds.length > 0 ? environment.name ?? t('settingsApiTokens.summary.environments', { count: environmentIds.length }) : null,
        ].filter(Boolean).join(' · '),
        names: nameFacts([
            ...machineIds.filter((id) => machineNames[id] !== undefined)
                .map((id) => ({ key: `machine:${id}`, icon: 'desktop' as const, label: machineNames[id] ?? t('settingsApiTokens.detail.unknownComputer') })),
            ...sessionIds.map((id) => ({ key: `session:${id}`, label: !visibleSessionIds.has(id) ? t('settings.session')
                : named.get(id) ?? t('settingsApiTokens.detail.unknownSession') })),
        ]),
        ...(machineIds.length > 0 ? { detail: t('settingsApiTokens.detail.computerCovers', { count: machineIds.length }) } : {}),
    }} />;
}

/** Mounted only for a key that can run Automations now, so other keys' pages never read Automations. */
function AutomationsFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const ids = props.token.grant.automationIds ?? null;
    const automations = useAutomations({ read: Boolean(ids?.length) });
    const byId = new Map(automations.map((automation) => [automation.id, automation]));
    return <RecordFactColumn fact={{
        key: 'automations',
        testID: 'settings-api-token-detail-automations',
        label: t('settingsApiTokens.grant.automations.title'),
        value: ids === null ? t('settingsApiTokens.grant.automations.any') : t('settingsApiTokens.summary.automations', { count: ids.length }),
        names: ids === null ? undefined : nameFacts(ids.map((id) => {
            const automation = byId.get(id);
            return { key: id, label: automation ? automation.name || t('settingsApiTokens.grant.automations.unnamed') : t('settingsApiTokens.grant.automations.unknown') };
        })),
    }} />;
}

/** Mounted only for a key limited to some models: only then are the model catalogs read. */
function ModelsFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const models = props.token.grant.models!;
    const groups = useApiTokenGrantModelGroups(models);
    const names = new Map(groups.flatMap((group) => group.models.map((model) => [model.key, model.name] as const)));
    return <RecordFactColumn fact={{
        key: 'models',
        label: t('settingsApiTokens.grant.models.title'),
        value: t('settingsApiTokens.summary.models', { count: models.length }),
        names: nameFacts(models.map((ref) => ({ key: apiTokenGrantModelKey(ref), label: names.get(apiTokenGrantModelKey(ref)) ?? ref.modelId }))),
    }} />;
}

function ModesFact(props: Readonly<{ token: ApiTokenSettingsToken }>) {
    const { create, permissionModes } = props.token.grant;
    const agentType = useApiTokenGrantModeAgentType(create?.agentTargetKey ?? null);
    return <RecordFactColumn fact={{
        key: 'modes',
        testID: 'settings-api-token-detail-permission-modes',
        label: t('settingsEmbeds.capabilities.permissionModes'),
        value: summarizeApiTokenGrantPermissionModes(permissionModes!, agentType),
    }} />;
}

/** Mounted only for a key that starts Sessions, so other keys' pages never read Machines. */
function CreatesFact(props: Readonly<{ machineId: string }>) {
    const { machineId } = props;
    const scope = useActiveServerAccountScope();
    const targets = React.useMemo(() => [{ serverId: scope?.serverId, machineId }], [scope?.serverId, machineId]);
    const machineName = useServerScopedMachineRecordSelection(targets, (state) => {
        const machine = resolveServerScopedMachine(state, scope?.serverId, machineId);
        if (machine && isMachineVisibleForSelection(machine)) return getMachineSentenceName(machine);
        return isMachineListAnswered(state, scope?.serverId) ? null : undefined;
    }, true);
    return <RecordFactColumn fact={{
        key: 'creates',
        testID: 'settings-api-token-detail-create',
        label: t('settingsApiTokens.detail.sessionLimits'),
        value: t('settingsApiTokens.detail.createsSessions'),
        ...(machineName === undefined ? {}
            : { detail: t('settingsApiTokens.detail.createsSessionsOn', { computer: machineName ?? t('settingsApiTokens.detail.unknownComputer') }) }),
    }} />;
}
