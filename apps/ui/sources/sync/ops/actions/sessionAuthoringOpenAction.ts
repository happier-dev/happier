import { buildNewSessionAuthoringDraftFromTempData, buildNewSessionTempDataFromAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import type { SessionAuthoringPresentation } from '@/components/sessions/new/newSessionSeedNavigation';
import type { SessionAuthoringOpenResultV1 } from '@happier-dev/protocol/plugins/ui';
import type { ActionExecutorDeps } from '@happier-dev/protocol/actions/executor/types';
import { resolveSessionApprovalProfileReferenceV1 } from '@happier-dev/protocol/actions/approvalProfiles';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { openOrdinaryNewSessionSeed } from '@/components/sessions/new/newSessionSeedNavigation';
import { buildNewSessionConfigurationDraft, buildNewSessionTempDataFromSessionConfiguration } from '@/components/sessions/authoring/draft/sessionConfigurationSeed';
import { getStorage } from '@/sync/domains/state/storageStore';
import { resolveMachineControlTargetForSessionFromState } from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { readAuthoringSourceSession } from './authoringSourceSession';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from './actionAccountContext';
import { isSessionMachineAccessRemoved } from '@/components/sessions/access/sessionMachineAccessRemoved';
import type { AdmittedComposerDraftItems } from '@/components/sessions/composer/admitComposerDraftItems';

type AuthoringOpenArgs = Parameters<NonNullable<ActionExecutorDeps['sessionAuthoringOpen']>>[0];
type HandoffAuthoringArgs = Omit<Parameters<NonNullable<ActionExecutorDeps['sessionInputHandoffAuthor']>>[0], 'media'>;

async function openSourceSessionDraft({ input, context }: AuthoringOpenArgs,
    capturedAccount?: LazyActionAccountContext, presentation?: SessionAuthoringPresentation): Promise<SessionAuthoringOpenResultV1> {
    if (!('sourceSession' in input)) return { kind: 'invalid', reason: 'seed_invalid' };
    const address = input.sourceSession;
    if (context.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, address.serverId)) {
        return { kind: 'stale', reason: 'host_retired' };
    }
    let account = capturedAccount;
    try {
        account ??= await captureLazyActionAccountContext(address.serverId, context.signal);
        account.assertCurrent();
        if (!areServerProfileIdentifiersEquivalent(account.serverId, address.serverId)
            || (context.runtimeAccountId && context.runtimeAccountId !== account.accountId)) {
            return { kind: 'stale', reason: 'host_retired' };
        }
        const source = await readAuthoringSourceSession(account, address, {
            signal: context.signal, requireCurrent: presentation?.continuation !== undefined,
        });
        if (!source) return { kind: 'unavailable', reason: 'origin_unavailable' };
        const { session, metadata } = source;
        const replacement = presentation?.continuation ? session.replacementContinuation : undefined;
        const target = replacement?.status === 'resume' ? null : resolveMachineControlTargetForSessionFromState({ ...getStorage().getState(),
            sessions: { [session.id]: session }, sessionListRowsByServerId: {},
        }, { ...account.accountLifetime.scope, sessionId: session.id });
        const approvalProfileId = resolveSessionApprovalProfileReferenceV1(metadata);
        const approvalProfile = approvalProfileId && metadata.approvalProfileTeamOrGroupDerived !== true
            ? await account.readArtifactHeader(approvalProfileId, { signal: context.signal }) : null;
        const sourceMachineId = replacement?.status === 'resume' ? replacement.machineId
            : isSessionMachineAccessRemoved({ session, serverId: address.serverId }) ? null : target?.machineId ?? metadata.machineId ?? null;
        let configuration = buildNewSessionTempDataFromSessionConfiguration({ session,
            machineId: sourceMachineId,
            directoryOverride: target?.basePath ?? metadata.path ?? null, approvalProfile });
        if (input.seed?.directoryIntent && input.seed.directoryIntent.kind !== 'path') {
            configuration = { ...configuration, directory: '', directoryKind: input.seed.directoryIntent.kind };
        }
        if (input.connectedServices !== undefined) {
            configuration = buildNewSessionTempDataFromAuthoringDraft({
                draft: { ...buildNewSessionAuthoringDraftFromTempData(configuration), connectedServices: input.connectedServices },
                machineId: configuration.machineId ?? null,
            });
        }
        const machineId = configuration.machineId;
        const directory = configuration.directory;
        const outcome = await openOrdinaryNewSessionSeed({
            seed: { ...(machineId ? { placement: { kind: 'exactTarget', serverId: account.serverId, machineId, ...(directory ? { directory } : {}) } } : directory ? { placement: { kind: 'currentTarget', directory } } : {}), ...input.seed },
            ...(presentation ? { presentation } : {}),
            configurationDraft: { ...buildNewSessionConfigurationDraft(configuration), ...(input.replay ? { continuedSession: {
                sourceContext: { v: 1, kind: 'session_replay', sourceSessionId: address.sessionId, forkPoint: input.replay,
                    ...(presentation?.continuation ? { continuation: true } : {}) },
                ...(presentation?.continuation?.waiting ? { waiting: presentation.continuation.waiting } : {}),
            } } : {}) },
            scope: account.accountLifetime.scope, signal: context.signal, isCurrent: account.accountLifetime.isCurrent,
        });
        return outcome.kind === 'opened'
            ? { kind: 'opened', draftId: outcome.draftId, destination: 'newSession' } : outcome;
    } catch {
        if (context.signal?.aborted) return { kind: 'unavailable', reason: 'aborted' };
        return account && !account.accountLifetime.isCurrent()
            ? { kind: 'stale', reason: 'host_retired' }
            : { kind: 'unavailable', reason: 'origin_unavailable' };
    } finally {
        if (account && account !== capturedAccount) account.dispose();
    }
}

/** Presentation only: the ordinary composer retains sole ownership of edits and explicit Send. */
export async function openSessionAuthoringDraft(args: AuthoringOpenArgs | HandoffAuthoringArgs,
    capturedAccount?: LazyActionAccountContext, presentation?: SessionAuthoringPresentation,
    admittedMedia?: AdmittedComposerDraftItems,
    afterResponse?: (effect: () => Promise<void>) => void): Promise<SessionAuthoringOpenResultV1> {
    const { input, context } = args;
    if ('sourceSession' in input) return openSourceSessionDraft({ input, context }, capturedAccount, presentation);
    const lifetime = 'browserTab' in input
        ? captureActiveServerAccountScopeLifetime()
        : capturedAccount?.accountLifetime ?? captureActiveServerAccountScopeLifetime();
    if (!lifetime
        || (context.serverId && !areServerProfileIdentifiersEquivalent(context.serverId, lifetime.scope.serverId))
        || (context.runtimeAccountId && context.runtimeAccountId !== lifetime.scope.accountId)) {
        return { kind: 'stale', reason: 'host_retired' };
    }
    if ('browserTab' in input) {
        if (!afterResponse || context.surface !== 'ui' || context.authority !== 'account_automation'
            || context.actionCaller?.kind !== 'host' || context.externalActionCredential) {
            return { kind: 'unavailable', reason: 'origin_unavailable' };
        }
        afterResponse(async () => {
            const { presentBrowserTabHandoff } = await import('./browserTabHandoff');
            await presentBrowserTabHandoff(input, lifetime);
        });
        return { kind: 'browser_tab_handoff_opened' };
    }
    const pluginId = context.actionCaller?.kind === 'plugin' ? context.actionCaller.pluginId : undefined;
    const opensInvestigationSession = input.seed.forgeEvidence
        && input.seed.placement?.kind === 'exactTarget' && input.seed.placement.directory;
    const outcome = await openOrdinaryNewSessionSeed({
        seed: input.seed,
        ...(admittedMedia ? { media: admittedMedia } : {}),
        ...(opensInvestigationSession ? { afterSend: 'open' as const } : {}),
        ...(presentation ? { presentation } : {}),
        ...(pluginId ? { pluginId } : {}),
        scope: lifetime.scope,
        ...(context.signal ? { signal: context.signal } : {}),
        isCurrent: lifetime.isCurrent,
    });
    return outcome.kind === 'opened'
        ? { kind: 'opened', draftId: outcome.draftId, destination: 'newSession' }
        : outcome;
}
