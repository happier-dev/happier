import { parseAutomationStoredWorkflowDefinitionRecipeV2, AutomationStoredWorkflowDefinitionV2ReadSchema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { summarizeWorkflowTriggerRowsV1, type WorkflowTriggerSummaryV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { resolveWorkflowRunAdmissionRecipientAccountIdsInTx, resolveWorkflowRunVisibilityScopesInTx } from '@/app/workflows/workflowRunAccess';
import { afterTx, inTx, inReadSnapshot, type Tx } from '@/storage/inTx';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { markAccountsChanged, type AccountChangePublication } from '@/app/changes/markAccountChanged';
import { automationDefinitionListItemSelect } from './automationPersistenceSelect';
import { toAutomationDefinitionListItemApiDto } from './automationApiProjection';
import { loadAutomationEventStatusProjections } from './automationEventStatusProjection';
import { loadAutomationSessionLifecycleStatusProjections } from './automationSessionLifecycleStatusProjection';
import type { AutomationListItem } from './automationTypes';
import { readArtifactCandidateAccess, resolveArtifactAccessBatchInTx, resolveArtifactAudienceInTx,
    type ArtifactHeaderForCaller } from '@/app/artifacts/artifactAccessService';
import { artifactAccessFactsSelect, artifactGrantFacts } from '@/app/artifacts/artifactGrantStorageAdapter';
import { withArtifactSourceReadersInTx } from '@/app/artifacts/artifactSourceReaders';
import { resolveResourceGrantAccessFromFacts } from '@/app/teams/resourceGrantAccess';
import { automationConsentReferenceSelect, readAutomationDefinitionConsentFor } from './automationActionTriggerConfiguration';
import { automationActionIndexSelect, canProjectSharedAutomationTriggerSummary, readAutomationActionWorkflowRevisionsInTx, projectAutomationActionIndexRows,
    type AutomationActionIndexDefinition } from './automationActionIndex';
import { emitAutomationUpsert } from './automationChangePublisher';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import type { ActionAutomationIndexSelectionV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import type { Prisma } from '@prisma/client';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { artifactVisibleWhere } from '@/app/artifacts/artifactClassification';
import { ArtifactCoarseKindV1Schema, getArtifactTeamResourceStoredKindsV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';

export type WorkflowSummaryArtifactAccess = Pick<ArtifactHeaderForCaller, 'ownerAccountId' | 'access'>;

/** Preserve the Artifact owner's admitted sharing facts for selected rows, without another access read. */
export async function readWorkflowSummaryArtifactAccessInTx(tx: Tx, input: Readonly<{
    accountId: string; workflowDefinitionIds: readonly string[];
}>): Promise<ReadonlyMap<string, WorkflowSummaryArtifactAccess>> {
    const access = await resolveArtifactAccessBatchInTx(tx, {
        actorAccountId: input.accountId, artifactIds: input.workflowDefinitionIds,
    });
    return new Map([...access].map(([artifactId, decision]) => [artifactId, {
        ownerAccountId: decision.ownerAccountId, access: decision.level,
    }]));
}

export const workflowSummaryArtifactCandidateKinds = [...getArtifactTeamResourceStoredKindsV1().workflows, ...ArtifactCoarseKindV1Schema.options];

/** Resolve Artifact access and bodyVersion in one Artifact pass so Action index never queries Artifacts twice. */
async function readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    artifactIds?: readonly string[];
    discoverCandidates?: boolean;
}>): Promise<Readonly<{
    accessById: ReadonlyMap<string, WorkflowSummaryArtifactAccess>;
    revisions: ReadonlyMap<string, number>;
}>> {
    const accessById = new Map<string, WorkflowSummaryArtifactAccess>();
    const revisions = new Map<string, number>();
    const rows = [];
    if (input.discoverCandidates) {
        const { owned, received } = readArtifactCandidateAccess(input.accountId);
        rows.push(...await tx.artifact.findMany({
            where: {
                ...artifactVisibleWhere,
                AND: [
                    { OR: [...(owned ? [owned] : []), ...received] },
                    // Retained Workflows may precede the persisted kind hint.
                    { OR: [{ kind: null }, { kind: { in: workflowSummaryArtifactCandidateKinds } }] },
                ],
            },
            select: { ...artifactAccessFactsSelect(input.accountId), bodyVersion: true },
        }));
    } else {
        for (const ids of portableQueryChunks({ values: [...new Set(input.artifactIds ?? [])], bindingsPerValue: 1, fixedBindings: 3 })) {
            rows.push(...await tx.artifact.findMany({
                where: { id: { in: [...ids] }, ...artifactVisibleWhere },
                select: { ...artifactAccessFactsSelect(input.accountId), bodyVersion: true },
            }));
        }
    }
    if (rows.length === 0) return { accessById, revisions };
    for (const row of await withArtifactSourceReadersInTx(tx, rows, input.accountId)) {
        const decision = resolveResourceGrantAccessFromFacts(artifactGrantFacts(row), input.accountId);
        if (!decision) continue;
        accessById.set(row.id, { ownerAccountId: row.accountId, access: decision.level });
        revisions.set(row.id, row.bodyVersion);
    }
    return { accessById, revisions };
}

/** Candidate-scoped Artifact admission includes direct-person grants without a Team selection. */
export async function readVisibleWorkflowSummaryIdsInTx(tx: Tx, input: Readonly<{
    accountId: string; workflowDefinitionIds: readonly string[];
}>): Promise<ReadonlySet<string>> {
    return new Set((await readWorkflowSummaryArtifactAccessInTx(tx, input)).keys());
}

function readSelectedTeam(row: Pick<SharedWorkflowSummaryDefinition, 'templateCiphertext' | 'account' | 'consentFor'>): string | null {
    if (row.consentFor) return null;
    const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(row.templateCiphertext);
    if (parsed.kind !== 'available') return null;
    const recipe = parsed.recipe;
    const mode = resolveEffectiveAccountEncryptionModeFromAccountRow(row.account);
    if (mode.status !== 'ready' || (mode.mode === 'plain' ? recipe.workflow.t !== 'plain' : recipe.workflow.t !== 'encrypted')) return null;
    // Retained plain recipes carry this fact in the explicit plain arm. Encrypted
    // predecessors without public audience metadata remain private until re-saved.
    return (recipe.workflow.t === 'plain'
        ? AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v).visibleTeamId
        : recipe.visibleTeamId) ?? null;
}

type SharedWorkflowSummaryDefinition = Readonly<{
    accountId: string; workflowDefinitionId: string | null; scopeSessionId: string | null;
    templateCiphertext: string; account: { encryptionMode: unknown };
    consentFor: ReturnType<typeof readAutomationDefinitionConsentFor>;
}>;

/** Team schedule invalidation is narrower than the Artifact Action-index publication audience. */
async function readSharedWorkflowTriggerSummaryRecipientsInTx(tx: Tx, row: SharedWorkflowSummaryDefinition): Promise<string[]> {
    if (row.scopeSessionId !== null || row.workflowDefinitionId === null) return [];
    const visibleTeamId = readSelectedTeam(row);
    if (visibleTeamId === null) return [];
    return resolveWorkflowRunAdmissionRecipientAccountIdsInTx(tx, {
        accountId: row.accountId, sourceArtifactId: row.workflowDefinitionId, visibleTeamId,
    });
}

/** Reuse Artifact invalidation so every mounted library consumer refreshes without private Automation events. */
export async function markSharedWorkflowTriggerSummaryChangedInTx(tx: Tx, automationId: string): Promise<void> {
    const row = await tx.automation.findUnique({ where: { id: automationId }, select: {
        accountId: true, workflowDefinitionId: true, scopeSessionId: true, templateCiphertext: true,
        account: { select: { encryptionMode: true } },
        triggers: { select: automationConsentReferenceSelect },
    } });
    if (!row || row.workflowDefinitionId === null) return;
    const recipients = await readSharedWorkflowTriggerSummaryRecipientsInTx(tx, {
        ...row, consentFor: readAutomationDefinitionConsentFor(row.triggers),
    });
    await markAccountsChanged(tx, { accountIds: recipients.filter(id => id !== row.accountId),
        kind: 'artifact', entityId: row.workflowDefinitionId });
}

/** The attachment and Workflow surfaces disclose the same Action facts. */
export function redactSharedWorkflowTriggerSubject(summary: WorkflowTriggerSummaryV1['triggers'][number]) {
    if (summary.kind !== 'action') return summary;
    const { subjectKind: _subjectKind, subjectKey: _subjectKey, ...shared } = summary;
    return shared;
}

/** Attached triggers follow Artifact access, while schedules follow the selected Team audience. */
export async function readSharedWorkflowTriggerSummaries(input: Readonly<{
    accountId: string; workflowDefinitionIds: readonly string[];
}>): Promise<WorkflowTriggerSummaryV1[]> {
    if (input.workflowDefinitionIds.length === 0) return [];
    const rows = await inTx(async tx => {
        const scopes = await resolveWorkflowRunVisibilityScopesInTx(tx, {
            actorAccountId: input.accountId, sourceArtifactIds: input.workflowDefinitionIds,
        });
        const teamsBySource = new Map(scopes.map(scope => [scope.sourceArtifactId, scope.visibleTeamIds]));
        const otherVisibleIds = await readVisibleWorkflowSummaryIdsInTx(tx, {
            accountId: input.accountId, workflowDefinitionIds: input.workflowDefinitionIds.filter(id => !teamsBySource.has(id)),
        });
        const visibleIds = [...teamsBySource.keys(), ...otherVisibleIds];
        if (visibleIds.length === 0) return [];
        const candidates = await tx.automation.findMany({ where: { accountId: { not: input.accountId }, deletedAt: null,
            scopeSessionId: null, workflowDefinitionId: { in: visibleIds } },
            select: { ...automationDefinitionListItemSelect, templateCiphertext: true,
                account: { select: { encryptionMode: true, ...ACCOUNT_DISPLAY_PROFILE_SELECT } },
                triggers: { ...automationDefinitionListItemSelect.triggers,
                    where: { OR: [{ deletedAt: null }, { consentForAutomationId: { not: null } }] } },
            } });
        // Match the canonical definition readers: stored trigger rows use the
        // current Automation domain, while Prisma retains legacy enum members.
        return candidates.flatMap(row => {
            const visibleTeamId = readSelectedTeam({ ...row, consentFor: readAutomationDefinitionConsentFor(row.triggers) });
            const visibleToTeam = visibleTeamId !== null && row.workflowDefinitionId !== null
                && teamsBySource.get(row.workflowDefinitionId)?.includes(visibleTeamId) === true;
            const triggers = row.triggers.filter(trigger => trigger.deletedAt === null
                && (visibleToTeam || canProjectSharedAutomationTriggerSummary(row, trigger)));
            return triggers.length === 0 ? [] : [{ definition: { ...row, triggers } as AutomationListItem,
                setUpBy: { accountId: row.accountId, displayName: resolveAccountDisplayLabelV1(row.account) } }];
        });
    });
    const [events, lifecycle] = await Promise.all([
        loadAutomationEventStatusProjections({ automations: rows.map(row => row.definition) }),
        loadAutomationSessionLifecycleStatusProjections({ automations: rows.map(row => row.definition) }),
    ]);
    return [...summarizeWorkflowTriggerRowsV1(rows.map(({ definition, setUpBy }) => ({
        ...toAutomationDefinitionListItemApiDto(definition, null, events, lifecycle.get(definition.id)), setUpBy,
    }))).values()].map(summary => ({ ...summary, triggers: summary.triggers.map(redactSharedWorkflowTriggerSubject) }));
}

export async function readAutomationActionIndex(input: Readonly<{
    accountId: string; selection?: ActionAutomationIndexSelectionV1;
}>) {
    const selectedScopes = input.selection ? [
        ...[...new Set(input.selection.automationIds)].map(id => ({ id })),
        ...[...new Set(input.selection.workflowDefinitionIds)].map(workflowDefinitionId => ({ workflowDefinitionId })),
    ] : undefined;
    if (selectedScopes?.length === 0) return { v: 1 as const, rows: [] };
    return inReadSnapshot(async tx => {
        const own = { accountId: input.accountId };
        const shared = { accountId: { not: input.accountId }, scopeSessionId: null,
            triggers: { some: { kind: 'action', enabled: true, deletedAt: null, reachesOthers: true,
                subjectKey: { not: null }, subjectKind: { not: 'plugin' } } },
        } satisfies Prisma.AutomationWhereInput;
        // Exact change recovery is already rooted in addressed definitions or Artifacts.
        // A seed has no such roots, so discover the caller's Workflow candidates once with access + revisions.
        const discovered = selectedScopes
            ? null
            : await readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx, { accountId: input.accountId, discoverCandidates: true });
        const scopes: Prisma.AutomationWhereInput[] = selectedScopes
            ? portableQueryChunks({ values: selectedScopes, bindingsPerValue: 1, fixedBindings: 12 }).map(scope => {
                const ids = scope.flatMap(item => 'id' in item ? [item.id] : []);
                const workflows = scope.flatMap(item => 'workflowDefinitionId' in item ? [item.workflowDefinitionId] : []);
                return { AND: [{ OR: [own, { ...shared, workflowDefinitionId: { not: null } }] }, { OR: [
                    ...(ids.length ? [{ id: { in: ids } }] : []),
                    ...(workflows.length ? [{ workflowDefinitionId: { in: workflows } }] : []),
                ] }] };
            })
            : (() => {
                const sharedChunks = portableQueryChunks({ values: [...discovered!.accessById.keys()], bindingsPerValue: 1, fixedBindings: 14 })
                    .map(ids => ({ ...shared, workflowDefinitionId: { in: [...ids] } }));
                return sharedChunks.length === 0
                    ? [own]
                    : [{ OR: [own, sharedChunks[0]!] }, ...sharedChunks.slice(1)];
            })();
        const candidateMeta = new Map<string, Readonly<{ accountId: string; workflowDefinitionId: string | null }>>();
        for (const scope of scopes) {
            const candidateWhere = { kind: 'action', enabled: true, deletedAt: null,
                automation: { is: { enabled: true, deletedAt: null, ...scope } } } satisfies Prisma.AutomationTriggerWhereInput;
            const rows = await tx.automationTrigger.findMany({ where: candidateWhere,
                select: { automationId: true, automation: { select: { accountId: true, workflowDefinitionId: true } } },
                distinct: ['automationId'] });
            for (const row of rows) candidateMeta.set(row.automationId, row.automation);
        }
        const sharedIds = [...new Set([...candidateMeta.values()].flatMap(meta => meta.accountId !== input.accountId
            && meta.workflowDefinitionId !== null ? [meta.workflowDefinitionId] : []))];
        const artifactAccess = discovered ?? (sharedIds.length === 0
            ? { accessById: new Map<string, WorkflowSummaryArtifactAccess>(), revisions: new Map<string, number>() }
            : await readWorkflowSummaryArtifactAccessAndRevisionsInTx(tx, { accountId: input.accountId, artifactIds: sharedIds }));
        // Admit before loading full Automation definitions so unauthorized shared rows are never opened.
        const admittedIds = [...candidateMeta.entries()].flatMap(([automationId, meta]) =>
            meta.accountId === input.accountId || (meta.workflowDefinitionId !== null && artifactAccess.accessById.has(meta.workflowDefinitionId))
                ? [automationId] : []);
        const admitted: AutomationActionIndexDefinition[] = [];
        for (const ids of portableQueryChunks({ values: admittedIds, bindingsPerValue: 1, fixedBindings: 3 })) {
            admitted.push(...await tx.automation.findMany({ where: { id: { in: [...ids] } }, select: automationActionIndexSelect }));
        }
        const revisions = await readAutomationActionWorkflowRevisionsInTx(tx, admitted, artifactAccess.revisions);
        return { v: 1 as const, rows: admitted.flatMap(row => projectAutomationActionIndexRows(row, revisions,
            row.accountId !== input.accountId)) };
    });
}

export type AutomationActorConsentReference = Readonly<{
    automationId: string;
    triggerId: string;
    consentFor: NonNullable<ReturnType<typeof readAutomationDefinitionConsentFor>>;
}>;

/** Selected history retains every actor reference; activation and currentness have separate owners. */
export async function readAutomationActorConsentReferencesInTx(tx: Tx, input: Readonly<{
    accountId: string;
    sourceTriggers: readonly Readonly<{ automationId: string; triggerId: string }>[];
}>): Promise<readonly AutomationActorConsentReference[]> {
    const references = new Map<string, AutomationActorConsentReference>();
    for (const sourceTriggers of portableQueryChunks({ values: input.sourceTriggers,
        bindingsPerValue: 2, fixedBindings: 2 })) {
        const rows = await tx.automationTrigger.findMany({ where: {
            kind: 'action', automation: { is: { accountId: input.accountId } },
            OR: sourceTriggers.map(source => ({ consentForAutomationId: source.automationId,
                consentForTriggerId: source.triggerId })),
        }, select: { id: true, automationId: true, ...automationConsentReferenceSelect } });
        for (const row of rows) {
            const consentFor = readAutomationDefinitionConsentFor([row]);
            if (consentFor) references.set(row.id, { automationId: row.automationId, triggerId: row.id, consentFor });
        }
    }
    return [...references.values()];
}

export type AutomationMutationPublication = Readonly<{
    previous: AutomationActionIndexDefinition | null;
    current: AutomationActionIndexDefinition | null;
}>;

/** Routing changes carry complete replacements; ordinary editor changes retain their upsert. */
export async function publishAutomationMutationInTx(tx: Tx, input: AutomationMutationPublication & Readonly<{
    ownerCursor: AccountChangePublication;
}>): Promise<void> {
    const definition = input.current ?? input.previous;
    if (!definition) return;
    const revisions = await readAutomationActionWorkflowRevisionsInTx(tx,
        [input.previous, input.current].filter((row): row is AutomationActionIndexDefinition => row !== null));
    const oldOwn = input.previous ? projectAutomationActionIndexRows(input.previous, revisions) : [];
    const newOwn = input.current ? projectAutomationActionIndexRows(input.current, revisions) : [];
    const currentDefinition = input.current;
    if (currentDefinition && currentDefinition.deletedAt == null) {
        afterTx(tx, () => emitAutomationUpsert({ accountId: definition.accountId, automation: currentDefinition,
            cursor: input.ownerCursor.resolveCursor(),
            ...(JSON.stringify(oldOwn) !== JSON.stringify(newOwn)
                ? { actionIndex: { automationId: definition.id, rows: newOwn } } : {}),
        }));
    }
    const oldShared = input.previous ? projectAutomationActionIndexRows(input.previous, revisions, true) : [];
    const newShared = input.current ? projectAutomationActionIndexRows(input.current, revisions, true) : [];
    if (JSON.stringify(oldShared) === JSON.stringify(newShared)) return;
    const oldWorkflowId = oldShared.length ? input.previous?.workflowDefinitionId : null;
    const newWorkflowId = newShared.length ? input.current?.workflowDefinitionId : null;
    const oldAudience = oldWorkflowId ? await resolveArtifactAudienceInTx(tx, oldWorkflowId) : [];
    const newAudience = newWorkflowId === oldWorkflowId ? oldAudience
        : newWorkflowId ? await resolveArtifactAudienceInTx(tx, newWorkflowId) : [];
    const previous = new Set(oldAudience);
    const current = new Set(newAudience);
    const recipients = [...new Set([...oldAudience, ...newAudience])].filter(id => id !== definition.accountId);
    const changes = recipients.flatMap(accountId => {
        const before = previous.has(accountId) ? oldShared : [];
        const rows = current.has(accountId) ? newShared : [];
        return JSON.stringify(before) === JSON.stringify(rows) ? [] : [{ accountId, rows }];
    });
    const cursors = await markAccountsChanged(tx, { accountIds: changes.map(change => change.accountId),
        kind: 'artifact', entityId: newWorkflowId ?? oldWorkflowId! });
    for (const change of changes) {
        const cursor = cursors.find(cursor => cursor.accountId === change.accountId)!;
        afterTx(tx, () => emitAutomationUpsert({ accountId: change.accountId, automation: definition,
            cursor: cursor.resolveCursor(), actionIndex: { automationId: definition.id, rows: change.rows } }));
    }
}
