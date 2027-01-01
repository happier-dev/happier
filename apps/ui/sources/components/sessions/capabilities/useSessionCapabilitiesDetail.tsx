import * as React from 'react';
import { getAgentCore, isBundledAgentId, resolveAgentIdFromSessionMetadata } from '@happier-dev/agents';
import type { Metadata } from '@happier-dev/session-core/state';
import { SessionSkillCatalogListResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';
import {
  readSessionCapabilityNoticeV1,
  type SessionCapabilityNoticeV1,
} from '@happier-dev/protocol/sessions/messages/sessionCapabilityNoticeV1';
import { resolveSessionWorkspaceRootForMachine } from '@happier-dev/protocol/sessions/metadata/sessionWorkspaceLocationV1';
import { resolveSessionProjectKeyV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { resolveMcpToolDecisionV1 } from '@happier-dev/protocol/mcp/servers/tools/resolveMcpToolDecisionV1';
import { parseMcpPluginItemIdV1, projectMcpToolPromptDeliveryV1, resolveMcpToolLoadingV1 } from '@happier-dev/protocol/mcp/servers/settingsV1';
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import type { CapabilityCost } from '@/components/capabilities/facts/CapabilityFacts';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSavedSecretCatalog } from '@/components/secrets/useSavedSecretCatalog';
import { mcpServerRoute } from '@/components/settings/mcpServers/collection/mcpServerCollectionModel';
import { HappierBrandMark } from '@/components/ui/media/HappierBrandMark';
import { findMcpSignInGrant, mcpSignInFact, mcpSignInGrantView } from '@/components/settings/mcpServers/signIn/mcpSignInGrantView';
import { useMcpSignInGrantDiagnostics } from '@/components/settings/mcpServers/signIn/useMcpSignInGrantDiagnostics';
import { useMcpServerSignIn } from '@/components/settings/mcpServers/signIn/useMcpServerSignIn';
import { useReachMachines } from '@/sync/domains/capabilities/reach/useReachProjection';
import { usePluginAccountAvailabilityReader } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { describeCapabilityNoticeReason, readCapabilityNoticeReason } from '@/components/capabilities/status/capabilityNoticeReason';
import { mcpServerStatus } from '@/components/settings/mcpServers/status/mcpServerStatus';
import { skillStatus } from '@/components/settings/skills/status/skillStatus';
import { useSkillPlaces } from '@/components/settings/skills/useSkillPlaces';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useStorage } from '@/sync/domains/state/storageStore';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import type { StorageState } from '@/sync/store/types';
import { useSkillsLibrary } from '@/sync/domains/skills/useSkillsLibrary';
import { useFoundSkillsCache } from '@/sync/domains/skills/useFoundSkills';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { skillHref, useSkillsDestination } from '@/components/settings/skills/skillsCollectionModel';
import { useReachRulesLookup } from '@/sync/store/useReachRulesCatalog';
import { workspaceRefResolutionContextV1 } from '@/sync/domains/workspaces/workspaceRefs';
import type { SessionCapabilitiesLastKnown, SessionCapabilitiesModelInput } from './sessionCapabilitiesModel';
import type { NewSessionCapabilitiesDraft } from './useSessionCapabilitiesPopover';

export type Detail = Pick<SessionCapabilitiesModelInput, 'rules' | 'mcpProjectScope' | 'mcpStatus' | 'pendingMcpSignIn' | 'skillStatus' | 'names' | 'context' | 'nativeSkills' | 'cost'>;
export type SheetTarget = Readonly<{ sessionId?: string; metadata?: unknown; draft?: Pick<NewSessionCapabilitiesDraft, 'machineId' | 'directory' | 'agentId' | 'projectKey'> }>;
export type ModelInput = Pick<SessionCapabilitiesModelInput, 'view' | 'selection' | 'state' | 'readOnly' | 'change' | 'applyState' | 'bulk' | 'accountPreview'>;
const EMPTY_NOTICES: readonly SessionCapabilityNoticeV1[] = Object.freeze([]);
const EMPTY_MACHINE_IDS: readonly string[] = Object.freeze([]);
const GRANTS_STORAGE_SCOPE = Object.freeze({ profile: true as const, profileScope: true as const });

function asSessionMetadata(value: unknown): Metadata | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Metadata) : null;
}

const NO_RULES: ReturnType<Detail['rules']> = [];
const NO_STATUSES: ReturnType<Detail['mcpStatus']> = [];
/**
 * The always-mounted chip needs no rules, statuses or names: its counts come from the preview alone.
 * The detail owners mount only in the open sheet, which reports back the one summary fact the closed
 * chip shows (its attention dot).
 */
export const CLOSED_DETAIL: Detail = {
  rules: () => NO_RULES,
  mcpStatus: () => NO_STATUSES,
  skillStatus: () => NO_STATUSES,
  names: {
    agentName: (id) => id,
    agentNames: (ids) => ids,
    machineName: (id) => id,
    projectName: (key) => key,
    folderLabel: (_machineId, root) => root,
  },
};

/**
 * The sheet's detail inputs, from their canonical owners: rules from the Account rows (P2), skill and MCP
 * statuses from P6/P7's status owners, names from the places owner.
 */
export function useSessionCapabilitiesDetail(
  serverId: string | null,
  machineOnline: boolean | null,
  onFactsChanged: (factsKey: string) => void,
  target: SheetTarget,
  modelInput: ModelInput,
  machineName: string,
  /** The cost facts the sheet last knew: shown while the Account rows they come from are read again. */
  lastKnownCosts?: SessionCapabilitiesLastKnown['costs'],
  demand?: Readonly<{ skillIds: readonly string[]; enabled: boolean }>,
  kind?: 'skills' | 'mcp',
) {
  const router = useRouter();
  const active = useActiveServerSnapshot(!serverId);
  const { binding } = useServerCredentialAccountScopeBinding(
    serverId ?? active.serverId,
  );
  const scope = binding?.scope ?? null;
  const destination = useSkillsDestination(scope);
  const openSettings = React.useCallback((kind: 'skills' | 'mcp') => {
    if (destination.available) router.push((kind === 'skills' ? SETTINGS_ROUTES.skills : SETTINGS_ROUTES.mcp) as never);
  }, [destination.available, router]);
  const { rules, skillRules, skillRulesRevision, mcpCatalog, mcpCatalogRevision, mcpBrandMarks } = useReachRulesLookup(scope);
  const pluginAvailability = usePluginAccountAvailabilityReader(scope, undefined, {
    enabled: kind !== 'skills' && modelInput.view?.mcp.items.some(item => item.source === 'plugin') === true,
  });
  const savedSecretCatalog = useSavedSecretCatalog({ scope });
  // The Account's sign-in grants (P7's one reading of a grant): a row says "Sign-in expired" or
  // "Sign in" with its fix, as the server page does when no attempt is running.
  const grants = useStorage(
    (state) => areServerAccountScopesEqual(scope, state.profileScope) ? state.profile.connectedAccountsV4 : null,
    GRANTS_STORAGE_SCOPE,
  );
  const reach = useReachMachines();
  const metadata = asSessionMetadata(target.metadata);
  const nativeCatalogInput = metadata ? Reflect.get(metadata, 'sessionSkillCatalogV1') : undefined;
  const machineId = target.draft?.machineId ?? metadata?.machineId ?? null;
  const machine = areServerAccountScopesEqual(scope, reach.scope) ? reach.machines.find(row => row.machineId === machineId) : null;
  const agentId = target.draft?.agentId ?? (metadata ? resolveAgentIdFromSessionMetadata(metadata) : null);
  const diagnosticGrants = React.useMemo(() => {
    if (kind === 'skills' || !grants || !modelInput.view?.mcp.items.length) return null;
    const serverIds = new Set(modelInput.view.mcp.items.map(item => item.id));
    const filtered = grants.filter(grant => serverIds.has(grant.ref.accountId));
    return filtered.length > 0 ? filtered : null;
  }, [kind, grants, modelInput.view?.mcp.items]);
  const diagnostics = useMcpSignInGrantDiagnostics(diagnosticGrants, scope);
  const library = useSkillsLibrary(scope, demand);
  const libraryFactsKey = React.useMemo(
    () => (demand ? null : library.items.map(item => `${item.skillId}:${item.revision}`).join(',')),
    [demand, library.items],
  );
  const selectionFactsKey = React.useMemo(
    () => (target.draft ? null : JSON.stringify(modelInput.selection ?? null)),
    [target.draft, modelInput.selection],
  );
  const scopeKey = scope ? `${scope.serverId}:${scope.accountId}` : null;
  const skillRulesHydrated = skillRules !== null;
  const mcpCatalogHydrated = mcpCatalog !== null;
  const libraryHydrated = !demand && library.status === 'ready';
  const baseFactsKey = React.useMemo(
    () => JSON.stringify([
      machineId,
      agentId,
      metadata?.path,
      metadata?.workspaceId,
      metadata?.projectId,
      selectionFactsKey,
    ]),
    [machineId, agentId, metadata?.path, metadata?.workspaceId, metadata?.projectId, selectionFactsKey],
  );
  // The open detail leaf observes the actual Account inputs by revision/identity (never serializing full catalogs).
  const factsKey = React.useMemo(
    () => JSON.stringify([
      scope?.serverId,
      scope?.accountId,
      skillRulesRevision,
      skillRulesHydrated ? 1 : 0,
      mcpCatalogRevision,
      mcpCatalogHydrated ? 1 : 0,
      baseFactsKey,
      libraryFactsKey,
    ]),
    [
      scope?.serverId,
      scope?.accountId,
      skillRulesRevision,
      skillRulesHydrated,
      mcpCatalogRevision,
      mcpCatalogHydrated,
      baseFactsKey,
      libraryFactsKey,
    ],
  );
  const observedFacts = React.useRef<{
    scopeKey: string | null;
    baseFactsKey: string;
    skillRulesHydrated: boolean;
    skillRulesRevision: typeof skillRulesRevision;
    mcpCatalogHydrated: boolean;
    mcpCatalogRevision: typeof mcpCatalogRevision;
    libraryHydrated: boolean;
    libraryFactsKey: string | null;
  }>({
    scopeKey,
    baseFactsKey,
    skillRulesHydrated,
    skillRulesRevision,
    mcpCatalogHydrated,
    mcpCatalogRevision,
    libraryHydrated,
    libraryFactsKey,
  });
  const factsChanged = React.useRef(onFactsChanged);
  factsChanged.current = onFactsChanged;
  React.useEffect(() => {
    const prev = observedFacts.current;
    let changed = false;

    if (scopeKey !== null) {
      if (prev.scopeKey === null) {
        prev.scopeKey = scopeKey;
      } else if (prev.scopeKey !== scopeKey) {
        prev.scopeKey = scopeKey;
        prev.baseFactsKey = baseFactsKey;
        prev.skillRulesHydrated = skillRulesHydrated;
        prev.skillRulesRevision = skillRulesRevision;
        prev.mcpCatalogHydrated = mcpCatalogHydrated;
        prev.mcpCatalogRevision = mcpCatalogRevision;
        prev.libraryHydrated = libraryHydrated;
        prev.libraryFactsKey = libraryFactsKey;
        factsChanged.current(factsKey);
        return;
      }
    }

    if (prev.baseFactsKey !== baseFactsKey) {
      prev.baseFactsKey = baseFactsKey;
      changed = true;
    }

    if (skillRulesHydrated) {
      if (!prev.skillRulesHydrated) {
        prev.skillRulesHydrated = true;
        prev.skillRulesRevision = skillRulesRevision;
      } else if (prev.skillRulesRevision !== skillRulesRevision) {
        prev.skillRulesRevision = skillRulesRevision;
        changed = true;
      }
    }

    if (mcpCatalogHydrated) {
      if (!prev.mcpCatalogHydrated) {
        prev.mcpCatalogHydrated = true;
        prev.mcpCatalogRevision = mcpCatalogRevision;
      } else if (prev.mcpCatalogRevision !== mcpCatalogRevision) {
        prev.mcpCatalogRevision = mcpCatalogRevision;
        changed = true;
      }
    }

    if (libraryHydrated) {
      if (!prev.libraryHydrated) {
        prev.libraryHydrated = true;
        prev.libraryFactsKey = libraryFactsKey;
      } else if (prev.libraryFactsKey !== libraryFactsKey) {
        prev.libraryFactsKey = libraryFactsKey;
        changed = true;
      }
    }

    if (changed) {
      factsChanged.current(factsKey);
    }
  }, [
    factsKey,
    scopeKey,
    baseFactsKey,
    skillRulesHydrated,
    skillRulesRevision,
    mcpCatalogHydrated,
    mcpCatalogRevision,
    libraryHydrated,
    libraryFactsKey,
  ]);
  const { names, workspaceRefs } = useSkillPlaces(scope?.serverId ?? serverId);
  const accountOnly = modelInput.accountPreview !== undefined;
  const context = React.useMemo(() => {
    if (accountOnly || !machineId || !scope) return undefined;
    const candidatePath = target.draft?.directory ?? metadata?.path ?? '';
    const directory = metadata ? resolveSessionWorkspaceRootForMachine({ metadata, machineId, candidatePath }).machinePath : candidatePath;
    const project = resolveSessionProjectKeyV1(metadata ?? {}, scope.serverId, workspaceRefs,
      { ...workspaceRefResolutionContextV1(), projectKey: target.draft?.projectKey });
    // Until the accepted Project association is available, keep the Machine's resolved preview.
    if (project.kind === 'unavailable') return undefined;
    const projectKey = project.kind === 'resolved' ? project.projectKey.projectKey : null;
    return { machineId, machinePlatform: modelInput.view && 'machinePlatform' in modelInput.view ? modelInput.view.machinePlatform : machine?.platform ?? null,
      directory: directory || null, projectKey, agentId };
  }, [accountOnly, machineId, target.draft?.directory, target.draft?.projectKey, metadata, scope, workspaceRefs, modelInput.view, machine?.platform, agentId]);
  const sharedNativeSource = !accountOnly && modelInput.bulk?.sharedNativeSource !== false;
  const ids = React.useMemo(
    () => kind !== 'mcp' && machineId && sharedNativeSource ? [machineId] : EMPTY_MACHINE_IDS,
    [kind, machineId, sharedNativeSource],
  );
  const found = useFoundSkillsCache(ids, scope);
  const nativeSkills = React.useMemo(() => {
    if (!machineId || !agentId || !sharedNativeSource) return undefined;
    const catalog = SessionSkillCatalogListResponseV1Schema.safeParse(nativeCatalogInput);
    const items = new Map<string, Readonly<{ name: string; path: string }>>();
    // A Session's published catalog takes precedence over last-known Machine Found facts.
    if (catalog.success) {
      for (const item of catalog.data.skills) {
        if (item.origin === 'vendor' && item.path && (!item.backendId || item.backendId === agentId)) items.set(item.name, { name: item.name, path: item.path });
      }
    } else {
      for (const item of found[machineId]?.items ?? []) {
        if (item.agents.some(agent => agent === agentId) && !item.happierInstalled && item.scope === 'user') items.set(item.name, { name: item.name, path: item.path });
      }
    }
    for (const item of modelInput.view?.skills.plan.nativeDisables ?? []) if (!items.has(item.name)) items.set(item.name, { name: item.name, path: item.path });
    const declaration = machine?.agentDeclarationsById?.[agentId]?.capabilities?.skills;
    const bundled = !machine?.agentDeclarationsById && isBundledAgentId(agentId) ? getAgentCore(agentId)?.skills : null;
    return { items: [...items.values()], canDisable: (declaration ?? bundled)?.nativeDisable === 'supported',
      machineName, agentName: names.agentName(agentId), applyTiming: modelInput.applyState?.applyTiming?.mcp ?? modelInput.view?.applyTiming.mcp ?? { t: 'session_not_running' as const } };
  }, [machineId, agentId, sharedNativeSource, nativeCatalogInput, found, modelInput.view?.skills.plan, modelInput.view?.applyTiming.mcp,
    modelInput.applyState?.applyTiming?.mcp, machine?.agentDeclarationsById, machineName, names]);
  const noticesScope = React.useMemo(
    () => ({
      sessionMessages: target.sessionId ? [target.sessionId] : ([] as string[]),
      sessionLocalStateScope: true as const,
    }),
    [target.sessionId],
  );
  const noticesSelector = React.useMemo(() => {
    let previousVersion: number | undefined;
    let previousMatchedScope = false;
    let previousNotices: readonly SessionCapabilityNoticeV1[] = EMPTY_NOTICES;
    return (state: StorageState): readonly SessionCapabilityNoticeV1[] => {
      const matchedScope = Boolean(target.sessionId) && areServerAccountScopesEqual(scope, state.sessionLocalStateScope);
      if (!matchedScope || !target.sessionId) {
        previousVersion = undefined;
        previousMatchedScope = false;
        previousNotices = EMPTY_NOTICES;
        return EMPTY_NOTICES;
      }
      const transcript = state.sessionMessages[target.sessionId];
      const version = transcript?.transcriptStructureVersion ?? transcript?.messagesVersion ?? 0;
      if (previousMatchedScope && previousVersion === version) {
        return previousNotices;
      }
      previousMatchedScope = true;
      previousVersion = version;
      const messagesById = transcript?.messagesById;
      if (!messagesById) {
        previousNotices = EMPTY_NOTICES;
        return EMPTY_NOTICES;
      }
      const next: SessionCapabilityNoticeV1[] = [];
      for (const message of Object.values(messagesById)) {
        if (message.kind !== 'agent-event') continue;
        const notice = readSessionCapabilityNoticeV1(message.event);
        if (notice) next.push(notice);
      }
      if (next.length === 0 && previousNotices.length === 0) {
        return previousNotices;
      }
      const retained = retainDeep(previousNotices, next);
      previousNotices = retained;
      return previousNotices;
    };
  }, [scope, target.sessionId]);
  const notices = useStorage(noticesSelector, noticesScope);
  const servers = React.useMemo(
    () =>
      new Map((mcpCatalog?.servers ?? []).map((entry) => [entry.id, entry])),
    [mcpCatalog],
  );
  const skills = React.useMemo(
    () => new Map(library.items.map((item) => [item.skillId, item])),
    [library.items],
  );
  const [signInRequest, setSignInRequest] = React.useState<Readonly<{ id: string; stepUp: boolean }> | null>(null);
  const signInMachines = React.useMemo(() => machineId ? [{ machineId, name: machineName, online: machineOnline }] : [], [machineId, machineName, machineOnline]);
  const signIn = useMcpServerSignIn(signInRequest ? servers.get(signInRequest.id) ?? null : null, signInMachines, {
    scope, ...(target.sessionId ? { returnTo: `/session/${encodeURIComponent(target.sessionId)}?serverId=${encodeURIComponent(scope?.serverId ?? '')}&capabilities=open` } : {}),
  });
  const startSignIn = React.useRef(signIn.start);
  startSignIn.current = signIn.start;
  React.useEffect(() => { if (signInRequest) void startSignIn.current({ stepUp: signInRequest.stepUp }); }, [signInRequest]);
  // A draft previews configured delivery. An existing Session has no observed delivery reading here.
  const codeModeEnabled = useFeatureEnabled('sessions.codeMode');
  const isDraft = target.draft !== undefined;
  const freshCost = React.useCallback((kind: 'skill' | 'mcp_server', id: string): CapabilityCost | null => {
    if (kind === 'skill') {
      const cost = skills.get(id)?.cost;
      return cost ? { tokensWhenUsed: cost.bodyTokens } : null;
    }
    const entry = servers.get(id) ?? mcpCatalog?.pluginServers?.[id];
    const snapshot = entry?.toolsSnapshot;
    if (!entry || !snapshot) return null;
    const toolsDeclaration = agentId ? machine?.agentDeclarationsById?.[agentId]?.capabilities?.tools
      ?? (!machine?.agentDeclarationsById && isBundledAgentId(agentId) ? getAgentCore(agentId)?.tools : null) : null;
    const hidesOff = toolsDeclaration?.mcpToolControl?.off === 'hidden';
    let toolCount = 0;
    let baselineTokens = 0;
    for (const tool of snapshot.tools) {
      if (hidesOff && !resolveMcpToolDecisionV1({ policy: entry.tools, toolName: tool.name,
        annotations: tool.annotations, permissionMode: 'default' }).exposed) continue;
      toolCount += 1;
      baselineTokens += tool.tokens;
    }
    const loading = codeModeEnabled ? resolveMcpToolLoadingV1(entry.tools) : 'every_turn';
    if (!isDraft || !codeModeEnabled) return loading === 'on_demand' ? { toolCount } : { toolCount, tokensPerTurn: baselineTokens };
    const delivery = projectMcpToolPromptDeliveryV1(loading, baselineTokens);
    return { onDemand: delivery.loading === 'on_demand', toolCount, tokensPerTurn: delivery.effectivePromptTokens ?? undefined };
  }, [skills, servers, mcpCatalog?.pluginServers, agentId, machine?.agentDeclarationsById, codeModeEnabled, isDraft]);
  const mcpView = modelInput.view?.mcp;
  const startNotice = mcpView && 'notice' in mcpView ? mcpView.notice : undefined;
  const detail = React.useMemo<Detail>(
    () => ({
      rules,
      mcpProjectScope: (serverId) => {
        const ref = parseMcpPluginItemIdV1(serverId);
        const intent = ref && pluginAvailability ? pluginAvailability.readCurrentAccountIntent(ref.pluginId) : undefined;
        return intent === undefined ? undefined : intent?.projectScope ?? null;
      },
      names,
      context,
      nativeSkills,
      cost: (kind, id) => freshCost(kind, id) ?? lastKnownCosts?.get(`${kind}:${id}`) ?? null,
      skillStatus: (skillId) => {
        const item = skills.get(skillId);
        return skillStatus(item ?? null, undefined, { skillId, plan: modelInput.view?.skills.plan ?? null, notices, machineName,
          onFix: destination.available ? () => router.push(skillHref(skillId) as never) : undefined });
      },
      pendingMcpSignIn: signInRequest && signIn.view?.state === 'signing'
        ? { serverId: signInRequest.id, authorizationUrl: signIn.view.authorizationUrl, cancel: signIn.cancel }
        : undefined,
      mcpStatus: (serverId) => {
        const entry = servers.get(serverId);
        // What the Session says now comes before what its transcript said at an earlier start.
        const notStarted = startNotice?.items.find(item => item.itemId === serverId);
        if (!entry) {
          const reason = notStarted ? readCapabilityNoticeReason(notStarted) : null;
          return notStarted ? [{ kind: 'error', machineName, ...(reason ? { detail: describeCapabilityNoticeReason(reason) } : {}) }] : NO_STATUSES;
        }
        const open = destination.available ? () => router.push(mcpServerRoute(serverId) as never) : undefined;
        return mcpServerStatus({
          entry,
          signIn: signInRequest?.id === serverId ? signIn.fact : mcpSignInFact(
            mcpSignInGrantView(
              entry,
              findMcpSignInGrant(grants, serverId),
              machineOnline,
              diagnostics[serverId],
            ),
          ),
          tests: {},
          machines: signInMachines,
          sessionNotices: startNotice && notStarted ? [startNotice] : notices,
          savedSecretCatalog,
          fixes: {
            signIn: () => setSignInRequest({ id: serverId, stepUp: false }),
            reconnect: () => setSignInRequest({ id: serverId, stepUp: false }),
            grantAccess: () => setSignInRequest({ id: serverId, stepUp: true }),
            addKey: open,
            howToFix: open,
            tryAgain: open,
          },
        });
      },
    }),
    [context, nativeSkills, freshCost, lastKnownCosts, notices, startNotice, machineName, modelInput.view?.skills.plan, signInRequest, signIn.fact, signIn.view, signIn.cancel,
      signInMachines, diagnostics, rules, pluginAvailability, names, skills, servers, savedSecretCatalog, grants, machineOnline, destination.available, router],
  );
  const renderMark = React.useCallback(
    (id: string) => (
      <HappierBrandMark
        brand={mcpBrandMarks?.[id] ?? { displayName: servers.get(id)?.title ?? servers.get(id)?.name ?? id }} externallyLabelled
        pixelSize={20}
      />
    ),
    [servers, mcpBrandMarks],
  );
  return { detail, renderMark, library, destination, openSettings };
}

