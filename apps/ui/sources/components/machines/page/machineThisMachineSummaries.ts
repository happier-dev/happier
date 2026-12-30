import type { InstallablesSummary } from '@/capabilities/installablesSummary';
import { t } from '@/text';
import type { ComputerProviderIdV1, ComputerUseSettingsV1 } from '@happier-dev/protocol/computer/v1';
import type { MachineAgent } from '@/agents/machineAgents/machineAgentTypes';
import type { MachineAgentsSnapshot } from '@/agents/machineAgents/machineAgentInventoryStore';
import { COMPUTER_PROVIDER_DISPLAY_NAMES, type ComputerProviderSettingsRow } from '@/sync/domains/computer/computerProviderSettings';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

/** "Claude and Codex are ready": the agents the last inventory read found ready, from what the app holds. */
export function describeMachineAgentsReady(titles: readonly string[]): string | null {
    if (titles.length === 0) return null;
    if (titles.length === 1) return t('machineDetailPage.summaries.agentReady', { agent: titles[0]! });
    if (titles.length === 2) return t('machineDetailPage.summaries.agentsReadyPair', { first: titles[0]!, second: titles[1]! });
    return t('machineDetailPage.summaries.agentsReadyCount', { count: titles.length });
}

/**
 * Sharing's row says who can use the machine: a machine shared with you names its owner; one you own says "Only you" or how
 * many people it is shared with once its grants are read (never a bare count).
 */
export function describeMachineSharingSummary(
    machine: Readonly<{ isShared?: boolean; access?: Readonly<{ custodian: Readonly<{ displayName?: string | null }> }> | null }>,
    grantCount?: number,
): string | undefined {
    if (machine.isShared) {
        const owner = machine.access?.custodian.displayName?.trim();
        return owner ? t('machineDetailPage.summaries.sharedByOwner', { owner }) : t('machineDetailPage.summaries.sharedWithYou');
    }
    if (grantCount === undefined) return undefined;
    return grantCount === 0 ? t('machineDetailPage.summaries.onlyYou') : t('machineDetailPage.summaries.sharedWithCount', { count: grantCount });
}

/**
 * How it's set up › Agents: how many agents are ready, and one that needs a sign-in. A count is a claim about a finished
 * check, so while any listed agent is still being checked (or nothing is listed yet) the value is null, never "0 ready".
 * An agent whose check ended without an answer (`unknown` once the read settled) holds nothing back: the known ones are
 * counted (D5-3). Only when no agent answered is there no count to state.
 */
export function describeMachineAgentsTile(
    agents: readonly Pick<MachineAgent, 'title' | 'state'>[],
    status: MachineAgentsSnapshot['status'],
): Readonly<{ value: string | null; signedOut: string | null }> {
    const signedOut = agents.find((agent) => agent.state === 'needsSignIn')?.title ?? null;
    const reading = status === 'idle' || status === 'loading';
    const unanswered = agents.every((agent) => agent.state === 'unknown');
    const checking = agents.some((agent) => agent.state === 'checking' || (reading && agent.state === 'unknown'));
    if (unanswered || checking) return { value: null, signedOut };
    const ready = agents.filter((agent) => agent.state === 'ready' || agent.state === 'updateAvailable').length;
    return { value: t('machineDetailPage.setupTiles.agentsReady', { count: ready }), signedOut };
}

/** The names of the sandboxes on this computer; one whose launch facts didn't arrive has no name to say. */
export function describeMachineSandboxNames(sandboxes: readonly Readonly<{ launch?: Readonly<{ name: string }> }>[]): string | null {
    return sandboxes.flatMap((sandbox) => sandbox.launch?.name ?? []).join(' · ') || null;
}

/** "Checked <time>" from the persisted last Doctor snapshot; a machine never checked has no summary. */
export function describeMachineDoctorSummary(snapshot: Readonly<{ cachedAt: number }> | null): string | undefined {
    if (!snapshot) return undefined;
    return t('machineDetailPage.summaries.doctorChecked', { time: formatAsOfTime(snapshot.cachedAt) });
}

/** "3 installed · 2 ready" from the inventory the Tools page already read; anything not yet observed leaves the row's title alone. */
export function describeMachineToolsSummary(summary: InstallablesSummary): string | undefined {
    if (summary.status !== 'ready') return undefined;
    return t('machineDetailPage.summaries.toolsInstalledReady', { installed: summary.installed, ready: summary.ready });
}

/**
 * Computer control's row names the providers agents may use, the default first ("Cua", "Cua and Agent Desktop"). With the
 * machine's provider rows it states real availability: a default that is not installed (or cannot run here) says so, an
 * enabled provider that is missing is not offered beside it, and the first read still out is no claim (null). Rows never
 * read (offline, nothing cached) leave the preference as what is known.
 */
export function describeMachineComputerUse(
    settings: ComputerUseSettingsV1,
    rows?: readonly Pick<ComputerProviderSettingsRow, 'provider' | 'availability'>[],
): string | null {
    const availability = (provider: ComputerProviderIdV1) => rows?.find((row) => row.provider === provider)?.availability ?? 'unknown';
    const unusable = (provider: ComputerProviderIdV1) => availability(provider) === 'not_installed' || availability(provider) === 'unavailable';
    const name = COMPUTER_PROVIDER_DISPLAY_NAMES[settings.defaultProvider];
    if (availability(settings.defaultProvider) === 'loading') return null;
    if (availability(settings.defaultProvider) === 'not_installed') return t('computerUse.providers.summaryNotInstalled', { name });
    if (availability(settings.defaultProvider) === 'unavailable') return t('computerUse.providers.summaryUnavailable', { name });
    const names = [settings.defaultProvider, ...settings.enabledProviders.filter((provider) => provider !== settings.defaultProvider && !unusable(provider))]
        .map((provider) => COMPUTER_PROVIDER_DISPLAY_NAMES[provider]);
    return names.length === 2 ? t('computerUse.providers.summaryPair', { first: names[0]!, second: names[1]! }) : names[0]!;
}

/**
 * Details' row: the host name and platform. A machine Happier created is named by its provider with a generated
 * instance id, so its row says the platform alone; the Details page keeps every fact (copy rule: no raw ids).
 */
export function describeMachineDetailsSummary(input: Readonly<{ host: string | undefined; platform: string | undefined; managed: boolean }>): string | undefined {
    return [input.managed ? undefined : input.host, input.platform].filter(Boolean).join(' · ') || undefined;
}

/**
 * The Security tab's Setup row, from the daemon's published setup observation (MR7: a row fact read when the tab opens,
 * never a plan). Before the Machine publishes one, the row names what Setup holds.
 */
export function describeMachineSetupRowSummary(observation: Readonly<{ status: string; recipes: readonly unknown[] }> | null | undefined):
    Readonly<{ title: string; subtitle: string | undefined }> {
    if (!observation) return { title: t('machineDetailPage.security.setupRowUnknown'), subtitle: undefined };
    const count = observation.recipes.length;
    const title = count === 0 ? t('machineDetailPage.security.setupRowNone') : t('machineDetailPage.security.setupRowRecipes', { count });
    const subtitle = observation.status === 'drifted' ? t('machineDetailPage.security.setupRowDrifted')
        : observation.status === 'checking' ? t('machineDetailPage.security.setupRowChecking') : undefined;
    return { title, subtitle };
}
