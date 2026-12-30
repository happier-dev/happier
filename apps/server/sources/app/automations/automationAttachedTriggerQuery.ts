import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES } from '@happier-dev/protocol/actions/externalActionLimits';
import type { WorkflowRunLastStartedSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { AutomationActionTrigger } from '@happier-dev/protocol/automations/automationActionTriggerV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { appendBoundedPage, summarizeWorkflowRuns } from '@/app/workflows/workflowRunService';
import { automationSubjectKeyV1, type AutomationSubjectV1 } from '@happier-dev/protocol/automations/automationSubjectV1';
import { AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS } from '@happier-dev/protocol/automations/automationApiV3';
import { summarizeWorkflowTriggerInputsV1, type WorkflowAttachedTriggerPageV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { DEPLOYMENT_RECEIPT_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/deploymentReceiptEventsV1';
import { parseWorkflowDefinitionRefV1 } from '@happier-dev/protocol/workflows/workflowDefinitionRefV1';
import { ACCOUNT_DISPLAY_PROFILE_SELECT, resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { inReadSnapshot } from '@/storage/inTx';
import { getDbProviderFromEnv, prismaRuntime } from '@/storage/prisma';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { Prisma } from '@prisma/client';
import { resolveDbSqlDialect } from '@/config/databaseProvider';
import { artifactOrdinarySqlPredicate } from '@/app/artifacts/artifactClassification';
import { artifactAccessSqlPredicate } from '@/app/artifacts/artifactGrantStorageAdapter';
import { automationTriggerListItemSelect } from './automationPersistenceSelect';
import { automationActionTriggerConfigurationSelect } from './automationActionTriggerConfiguration';
import { toAutomationTriggerSummaryProjection } from './automationApiProjection';
import { readAutomationActorConsentReferencesInTx, readWorkflowSummaryArtifactAccessInTx, workflowSummaryArtifactCandidateKinds,
    redactSharedWorkflowTriggerSubject, type WorkflowSummaryArtifactAccess } from './automationSharedWorkflowSummaries';
import { loadAutomationEventStatusProjections } from './automationEventStatusProjection';
import { loadAutomationSessionLifecycleStatusProjections } from './automationSessionLifecycleStatusProjection';
import { automationPullRequestWatchDeadlineWhere } from './automationPullRequestWatch';
import { readAutomationScheduleKind } from './automationSchedulingService';
import type { AutomationTriggerSummarySource } from './automationTypes';
import { canProjectSharedAutomationTriggerSummary } from './automationActionIndex';
import { resolveAutomationActionSubjectAccessInTx } from './automationActionReachAdmission';
import type { DeploymentAuthentication } from '@/app/deployments/deploymentAdmission';
import { sessionAccessAuthenticationFromTeamOperation } from '@/app/session/access/sessionAccessAuthentication';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';

const { definitionEnvelope: _privateEnvelope, ...summaryTriggerSelect } = automationTriggerListItemSelect;

/** A saved Workflow attached to its Environment and started by that Environment's successful deployments. */
const environmentCheckTriggerWhere = { kind: 'pluginEvent', eventPluginId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.pluginId,
    eventLocalId: DEPLOYMENT_RECEIPT_EVENT_REFS_V1.succeeded.localId, automation: { workflowDefinitionId: { not: null } } } as const;
function isEnvironmentCheckTrigger(row: Readonly<{ kind: string; eventPluginId?: string | null; eventLocalId?: string | null;
    automation: Readonly<{ workflowDefinitionId: string | null }> }>): boolean {
    return row.kind === environmentCheckTriggerWhere.kind && row.eventPluginId === environmentCheckTriggerWhere.eventPluginId
        && row.eventLocalId === environmentCheckTriggerWhere.eventLocalId && row.automation.workflowDefinitionId !== null;
}

export type AutomationAttachedTriggerSelection = Readonly<{
    accountId: string;
    authentication?: DeploymentAuthentication;
    limit?: number;
    cursor?: string | null;
} & ({ subject: AutomationSubjectV1; contextSubjects?: readonly AutomationSubjectV1[] }
    | { actionId: string; phase?: AutomationActionTrigger['phase'] })>;

/** Structural selection owns direct/context discovery and its page-independent denied count. */
export async function listAutomationAttachedTriggers(params: AutomationAttachedTriggerSelection): Promise<WorkflowAttachedTriggerPageV1> {
    const directKey = 'subject' in params ? automationSubjectKeyV1(params.subject) : null;
    // The configured Backup stream belongs directly on its Environment. It is still
    // selected and admitted through the supplied context subjects, like any other stream.
    const backupKey = 'subject' in params && params.subject.kind === 'environment'
        ? automationSubjectKeyV1({ ...params.subject, kind: 'backup' }) : null;
    const subjects = 'subject' in params
        ? new Map([params.subject, ...(params.contextSubjects ?? [])].map(subject => [automationSubjectKeyV1(subject), subject]))
        : new Map<string, AutomationSubjectV1>();
    const limit = Math.min(Math.max(Math.floor(params.limit ?? AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS), 1), AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
    const { page, actorReferences } = await inReadSnapshot(async tx => {
        // First stage is structural identity only. No body or audience census is loaded.
        // The aggregate necessarily visits matching references, never unrelated definitions.
        const lifetimeSessionId = 'subject' in params && params.subject.kind === 'session'
            && params.subject.serverId === await readCurrentServerIdentityId(process.env, tx)
            ? params.subject.sessionId : null;
        const subjectKeysByKind = new Map<string, string[]>();
        for (const [subjectKey, subject] of subjects) {
            const keys = subjectKeysByKind.get(subject.kind);
            if (keys) keys.push(subjectKey);
            else subjectKeysByKind.set(subject.kind, [subjectKey]);
        }
        const broadAutomationIds = 'subject' in params && params.subject.kind === 'session'
            ? (await tx.automation.findMany({
                where: { accountId: params.accountId, scopeSessionId: null, deletedAt: null },
                select: { id: true },
            })).map(row => row.id)
            : [];
        const lifetimeAutomationIds = lifetimeSessionId === null
            ? []
            : (await tx.automation.findMany({
                where: { accountId: params.accountId, scopeSessionId: lifetimeSessionId, deletedAt: null },
                select: { id: true },
            })).map(row => row.id);
        const subjectReadability = new Map<string, boolean>();
        const environmentAttachments = new Map<string, string>();
        for (const [key, subject] of subjects) {
            if (subject.kind !== 'environment') continue;
            const readable = await resolveAutomationActionSubjectAccessInTx(tx, {
                accountId: params.accountId, authentication: params.authentication, subject, capability: 'read',
            });
            subjectReadability.set(key, readable);
            if (readable) environmentAttachments.set(subject.environmentId, key);
        }
        const scheduleAttachments = new Map<string, string>();
        if (environmentAttachments.size > 0) {
            const schedules = await tx.automation.findMany({
                where: { deploymentEnvironmentId: { in: [...environmentAttachments.keys()] }, deletedAt: null },
                select: { id: true, deploymentEnvironmentId: true },
            });
            for (const row of schedules) {
                if (row.deploymentEnvironmentId === null) continue;
                const subjectKey = environmentAttachments.get(row.deploymentEnvironmentId);
                if (subjectKey !== undefined) scheduleAttachments.set(row.id, subjectKey);
            }
        }
        const candidateSelect = {
            id: true, kind: true, eventPluginId: true, eventLocalId: true, subjectKind: true, subjectKey: true, reachesOthers: true,
            automation: { select: { id: true, accountId: true, workflowDefinitionId: true, scopeSessionId: true } },
        } as const;
        type SubjectCandidate = Prisma.AutomationTriggerGetPayload<{ select: typeof candidateSelect }>;
        type CandidateArm = {
            buffer: SubjectCandidate[];
            offset: number;
            dbCursor: string | null;
            exhausted: boolean;
            fetchMore: (take: number) => Promise<void>;
        };
        const createCandidateArm = (
            fetchPage: (cursor: string | null, take: number) => Promise<readonly SubjectCandidate[]>,
        ): CandidateArm => {
            const arm: CandidateArm = {
                buffer: [],
                offset: 0,
                dbCursor: params.cursor ?? null,
                exhausted: false,
                fetchMore: async (take: number) => {
                    const rows = await fetchPage(arm.dbCursor, take);
                    if (rows.length > 0) arm.dbCursor = rows.at(-1)!.id;
                    if (rows.length < take) arm.exhausted = true;
                    if (rows.length > 0) {
                        if (arm.offset >= arm.buffer.length) {
                            arm.buffer = [...rows];
                            arm.offset = 0;
                        } else {
                            arm.buffer.push(...rows);
                        }
                    }
                },
            };
            return arm;
        };
        // Split scalar subject, Account broad session-lifecycle, and session-lifetime arms into sequential,
        // DB-bounded (id > cursor, ORDER BY id ASC, LIMIT take) indexed streams merged in codepoint id order.
        const scalarArms: CandidateArm[] = [];
        const accountNullSubjectArms: CandidateArm[] = [];
        if ('subject' in params) {
            for (const [subjectKind, subjectKeys] of subjectKeysByKind) {
                for (const keyChunk of portableQueryChunks({ values: subjectKeys, bindingsPerValue: 1, fixedBindings: 5 })) {
                    scalarArms.push(createCandidateArm((cursor, take) => tx.automationTrigger.findMany({
                        where: {
                            deletedAt: null,
                            consentForAutomationId: null,
                            ...(cursor === null ? {} : { id: { gt: cursor } }),
                            automation: { deletedAt: null },
                            subjectKind,
                            subjectKey: keyChunk.length === 1 ? keyChunk[0]! : { in: [...keyChunk] },
                        },
                        select: candidateSelect,
                        orderBy: { id: 'asc' },
                        take,
                    })));
                }
            }
            // Start from admitted Environment Automations, then seek their schedule and after-deployment rows
            // through the existing per-Automation index and cursor merge.
            for (const ids of portableQueryChunks({ values: [...scheduleAttachments.keys()], bindingsPerValue: 1, fixedBindings: 6 })) {
                accountNullSubjectArms.push(createCandidateArm((cursor, take) => tx.automationTrigger.findMany({
                    where: {
                        automationId: ids.length === 1 ? ids[0]! : { in: [...ids] },
                        OR: [{ kind: 'schedule' }, environmentCheckTriggerWhere],
                        deletedAt: null,
                        consentForAutomationId: null,
                        ...(cursor === null ? {} : { id: { gt: cursor } }),
                    },
                    select: candidateSelect,
                    orderBy: { id: 'asc' },
                    take,
                })));
            }
            if (broadAutomationIds.length > 0) {
                // Push kind/consent/null-subject eligibility into SQL via NOT(OR(...)) so SQLite
                // drives via AutomationTrigger(automationId, enabled, updatedAt) instead of scanning
                // cross-tenant NULL-subject rows, while returning zero non-matching rows over the wire.
                for (const idChunk of portableQueryChunks({ values: broadAutomationIds, bindingsPerValue: 1, fixedBindings: 6 })) {
                    accountNullSubjectArms.push(createCandidateArm((cursor, take) => tx.automationTrigger.findMany({
                        where: {
                            automationId: idChunk.length === 1 ? idChunk[0]! : { in: [...idChunk] },
                            deletedAt: null,
                            definitionEnvelope: { not: null },
                            ...(cursor === null ? {} : { id: { gt: cursor } }),
                            NOT: {
                                OR: [
                                    { kind: { not: 'sessionLifecycle' } },
                                    { consentForAutomationId: { not: null } },
                                    { subjectKind: { not: null } },
                                    { subjectKey: { not: null } },
                                ],
                            },
                        },
                        select: candidateSelect,
                        orderBy: { id: 'asc' },
                        take,
                    })));
                }
            }
            if (lifetimeAutomationIds.length > 0) {
                for (const idChunk of portableQueryChunks({ values: lifetimeAutomationIds, bindingsPerValue: 1, fixedBindings: 5 })) {
                    accountNullSubjectArms.push(createCandidateArm((cursor, take) => tx.automationTrigger.findMany({
                        where: {
                            automationId: idChunk.length === 1 ? idChunk[0]! : { in: [...idChunk] },
                            deletedAt: null,
                            ...(cursor === null ? {} : { id: { gt: cursor } }),
                            NOT: {
                                OR: [
                                    automationPullRequestWatchDeadlineWhere,
                                    { consentForAutomationId: { not: null } },
                                    { subjectKind: { not: null } },
                                    { subjectKey: { not: null } },
                                ],
                            },
                        },
                        select: candidateSelect,
                        orderBy: { id: 'asc' },
                        take,
                    })));
                }
            }
        }
        const allSubjectArms: readonly CandidateArm[] = [...scalarArms, ...accountNullSubjectArms];
        let lastEmittedSubjectId: string | null = null;
        const readNextSubjectBatch = async (
            batchTake: number,
            includeAccountNullSubject: boolean,
        ): Promise<SubjectCandidate[]> => {
            const activeArms = includeAccountNullSubject ? allSubjectArms : scalarArms;
            const batch: SubjectCandidate[] = [];
            while (batch.length < batchTake) {
                let minArm: CandidateArm | null = null;
                let minRow: SubjectCandidate | null = null;
                for (const arm of activeArms) {
                    while (arm.offset >= arm.buffer.length && !arm.exhausted) {
                        await arm.fetchMore(batchTake);
                    }
                    if (arm.offset >= arm.buffer.length) continue;
                    const head = arm.buffer[arm.offset]!;
                    if (minRow === null || head.id < minRow.id) {
                        minRow = head;
                        minArm = arm;
                    }
                }
                if (minArm === null || minRow === null) break;
                minArm.offset += 1;
                if (minRow.id === lastEmittedSubjectId) continue;
                lastEmittedSubjectId = minRow.id;
                batch.push(minRow);
            }
            return batch;
        };
        const readActionCandidates = async (cursor: string | null): Promise<SubjectCandidate[]> => {
            if (!('actionId' in params)) return [];
            const dialect = resolveDbSqlDialect(getDbProviderFromEnv(process.env, 'postgres'));
            // Match the complete structural selector. The singleton actionId leaf
            // cannot answer a multi-Action lookup. PostgreSQL's phase-specific GIN
            // indexes cover this exact expression and live matching-row predicate.
            const { sql, raw, join, empty } = prismaRuntime;
            const membership = dialect === 'postgres'
                ? sql`t."actionIdsJson"::jsonb @> ${JSON.stringify([params.actionId])}::jsonb`
                : dialect === 'mysql'
                    ? sql`JSON_CONTAINS(t."actionIdsJson", JSON_QUOTE(${params.actionId}))`
                    : sql`EXISTS (SELECT 1 FROM json_each(t."actionIdsJson") selected_action WHERE selected_action.value = ${params.actionId})`;
            const phase = params.phase === undefined ? sql`t."phase" IN ('before', 'after')`
                : params.phase === 'before' ? sql`t."phase" = 'before'` : sql`t."phase" = 'after'`;
            const artifactGrant = artifactAccessSqlPredicate(params.accountId);
            // Use a scalar lookup on the Artifact primary key so this witness stays
            // correlated to a trigger match. Batch admission determines access.
            const sharedWorkflow = sql`(SELECT TRUE FROM "Artifact" a WHERE a."id" = d."workflowDefinitionId"
                    AND a."deletedAt" IS NULL AND ${raw(artifactOrdinarySqlPredicate(dialect === 'mysql'))}
                    AND (a."kind" IS NULL OR a."kind" IN (${join(workflowSummaryArtifactCandidateKinds)}))
                    AND ${artifactGrant})`;
            // Keep the witness in the shared arm. PostgreSQL can push a copy of
            // an equivalent OR predicate into the Automation join and run it twice.
            const selection = sql`SELECT t."id", t."subjectKind", t."subjectKey", t."reachesOthers",
                d."id" AS "automationId", d."accountId", d."workflowDefinitionId", d."scopeSessionId"
                FROM "AutomationTrigger" t JOIN "Automation" d ON d."id" = t."automationId"
                WHERE t."kind" = 'action' AND t."deletedAt" IS NULL AND t."consentForAutomationId" IS NULL
                  AND ${phase} AND ${membership}
                  AND d."deletedAt" IS NULL
                  AND CASE WHEN d."accountId" = ${params.accountId} THEN TRUE
                    WHEN d."scopeSessionId" IS NULL AND t."reachesOthers" = TRUE
                      AND (t."subjectKind" IS NULL OR t."subjectKind" <> 'plugin') AND t."subjectKey" IS NOT NULL
                    THEN ${sharedWorkflow} ELSE FALSE END
                  ${cursor === null ? empty : sql`AND t."id" > ${cursor}`}
                ORDER BY t."id" ASC LIMIT ${AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS}`;
            const query = dialect === 'postgres' ? selection.text
                : dialect === 'mysql' ? selection.sql.replaceAll('"', '`') : selection.sql;
            const rows = await tx.$queryRawUnsafe<Array<Pick<SubjectCandidate, 'id' | 'subjectKind' | 'subjectKey' | 'reachesOthers'>
                & SubjectCandidate['automation'] & { automationId: string }>>(query, ...selection.values);
            return rows.map(({ automationId, accountId, workflowDefinitionId, scopeSessionId, ...row }) => ({ ...row,
                kind: 'action' as const, eventPluginId: null, eventLocalId: null, reachesOthers: Boolean(row.reachesOthers),
                automation: { id: automationId, accountId, workflowDefinitionId, scopeSessionId } }));
        };
        const page: SubjectCandidate[] = [];
        const workflowAccess = new Map<string, WorkflowSummaryArtifactAccess>();
        const attachedEnvironmentKey = (row: SubjectCandidate) =>
            row.kind === 'schedule' || isEnvironmentCheckTrigger(row) ? scheduleAttachments.get(row.automation.id) : undefined;
        let skippedNotSharedCount = 0;
        let candidateCursor = params.cursor ?? null;
        for (;;) {
          // Account-owned broad/lifetime rows have subjectKey === null and can never increment
          // skippedNotSharedCount; once page has limit + 1 admitted rows, only scalar arms need to finish.
          const needsPageRows = page.length <= limit;
          const batchTake = 'actionId' in params
            ? AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS
            : (needsPageRows ? limit + 1 : AUTOMATION_V3_DEFINITION_LIST_MAX_ITEMS);
          const candidates = 'actionId' in params
            ? await readActionCandidates(candidateCursor)
            : await readNextSubjectBatch(batchTake, needsPageRows);
          if (candidates.length === 0) break;
          const scoped = candidates.filter(row => attachedEnvironmentKey(row) !== undefined || row.automation.accountId === params.accountId
            || (canProjectSharedAutomationTriggerSummary(row.automation, row) && row.automation.workflowDefinitionId !== null));
          const visible = await readWorkflowSummaryArtifactAccessInTx(tx, { accountId: params.accountId,
            authentication: sessionAccessAuthenticationFromTeamOperation(params.authentication),
            workflowDefinitionIds: [...new Set(scoped.flatMap(row => {
                const ref = parseWorkflowDefinitionRefV1(row.automation.workflowDefinitionId);
                return ref?.kind === 'artifact' ? [ref.artifactId] : [];
            }))] });
          const admitted = scoped.filter(row => {
            if (attachedEnvironmentKey(row) !== undefined) return true;
            const workflow = row.automation.workflowDefinitionId;
            if (workflow === null) return row.automation.accountId === params.accountId;
            const ref = parseWorkflowDefinitionRefV1(workflow);
            return ref?.kind === 'artifact' ? visible.has(ref.artifactId) : row.automation.accountId === params.accountId;
          });
          if ('subject' in params) {
            const admittedIds = new Set(admitted.map(row => row.id));
            const denied = scoped.filter(row => !admittedIds.has(row.id));
            const deniedKeys = new Set(denied.map(row => row.subjectKey));
            // Permission work follows distinct requested subjects, never trigger rows.
            const pendingSubjects = [...subjects].filter(([key]) => deniedKeys.has(key) && !subjectReadability.has(key));
            if (pendingSubjects.length > 0) {
              for (const [key, subject] of pendingSubjects) {
                const readable = await resolveAutomationActionSubjectAccessInTx(tx, {
                  accountId: params.accountId, authentication: params.authentication, subject, capability: 'read',
                });
                subjectReadability.set(key, readable);
              }
            }
            skippedNotSharedCount += denied.filter(row => row.subjectKey !== null
              && subjectReadability.get(row.subjectKey) === true).length;
          }
          for (const row of admitted) {
            if ((!params.cursor || row.id > params.cursor) && page.length <= limit) {
                page.push(row);
                const ref = parseWorkflowDefinitionRefV1(row.automation.workflowDefinitionId);
                const access = ref?.kind === 'artifact' ? visible.get(ref.artifactId) : undefined;
                if (access) workflowAccess.set(row.id, access);
            }
          }
          // Action detail and continuation pages do not rescan beyond their page boundary.
          if ((('actionId' in params) || params.cursor != null) && page.length > limit) break;
          if (candidates.length < batchTake) break;
          candidateCursor = candidates.at(-1)!.id;
        }
        const selected = page.slice(0, limit);
        if (selected.length === 0) return { page: { attached: [], nextCursor: null, skippedNotSharedCount }, actorReferences: [] };
        const ids = selected.map(row => row.id);
        const rows = await tx.automation.findMany({ where: { id: { in: [...new Set(selected.map(row => row.automation.id))] } },
            select: { id: true, accountId: true, workflowDefinitionId: true, enabled: true, deploymentEnvironmentId: true,
                triggers: { where: { deletedAt: null, id: { in: ids } },
                    select: { ...summaryTriggerSelect, ...automationActionTriggerConfigurationSelect } },
                account: { select: ACCOUNT_DISPLAY_PROFILE_SELECT } } });
        const sources: AutomationTriggerSummarySource[] = rows.map(row => ({ ...row, triggers: row.triggers.map(trigger => ({
            ...trigger, scheduleKind: readAutomationScheduleKind(trigger.scheduleKind) })) }));
        const events = await loadAutomationEventStatusProjections({ automations: sources, tx });
        const lifecycle = await loadAutomationSessionLifecycleStatusProjections({ automations: sources, tx });
        const sourcesById = new Map(sources.map(source => [source.id, source]));
        const factsById = new Map(selected.map(row => [row.id, row]));
        const attached: WorkflowAttachedTriggerPageV1['attached'] = [];
        for (const row of rows) {
            const source = sourcesById.get(row.id)!;
            const projection = { id: row.id, enabled: row.enabled, triggers: source.triggers.map(trigger =>
                toAutomationTriggerSummaryProjection(trigger, events, lifecycle.get(row.id) ?? new Map())) };
            const summaries = new Map(summarizeWorkflowTriggerInputsV1(projection).triggers.map(summary => [summary.triggerId, summary]));
            for (const trigger of row.triggers) {
                const fact = factsById.get(trigger.id);
                const triggerId = AutomationTriggerIdSchema.parse(trigger.id);
                const triggerSummary = summaries.get(triggerId);
                if (!fact || !triggerSummary) continue;
                // Another Account's authored operand stays private; relation is already selected.
                const peer = row.accountId !== params.accountId;
                const safeSummary = peer ? redactSharedWorkflowTriggerSubject(triggerSummary) : triggerSummary;
                const environmentKey = attachedEnvironmentKey(fact);
                const exactEnvironmentSchedule = environmentKey === directKey;
                const canRevealWorkflow = !peer || environmentKey === undefined || workflowAccess.has(trigger.id);
                attached.push({ automationId: row.id, triggerId,
                    workflowDefinitionId: canRevealWorkflow ? row.workflowDefinitionId : null,
                    revision: trigger.revision, enabled: row.enabled && trigger.enabled,
                    relation: directKey === null || fact.subjectKey === directKey || exactEnvironmentSchedule
                        || (backupKey !== null && fact.subjectKey === backupKey)
                        || (fact.subjectKey === null && lifetimeSessionId !== null && fact.automation.scopeSessionId === lifetimeSessionId)
                        ? 'direct' : 'context', summary: safeSummary,
                    ...(peer && exactEnvironmentSchedule ? { environmentScheduleAttachment: true as const } : {}),
                    ...(workflowAccess.has(trigger.id) ? { workflowAccess: workflowAccess.get(trigger.id)! } : {}),
                    ...(trigger.kind === 'pluginEvent' && !peer ? { sourceStatus: events.get(trigger.id)?.sourceStatus ?? null,
                        sourceCatalogStatus: events.get(trigger.id)?.sourceCatalogStatus ?? null,
                        webhookTerminationReason: events.get(trigger.id)?.webhookTerminationReason } : {}),
                    setUpBy: { accountId: row.accountId, displayName: resolveAccountDisplayLabelV1(row.account) } });
            }
        }
        attached.sort((a, b) => a.triggerId.localeCompare(b.triggerId));
        const sourceTriggers = attached.filter(row => row.setUpBy.accountId !== params.accountId)
            .map(row => ({ automationId: row.automationId, triggerId: row.triggerId }));
        const actorReferences = await readAutomationActorConsentReferencesInTx(tx, { accountId: params.accountId, sourceTriggers });
        return { page: { attached, skippedNotSharedCount, nextCursor: page.length > limit ? selected.at(-1)!.id : null }, actorReferences };
    }, { transactionClass: 'automation-attached-trigger-list' });
    // The consent owner returns all historical actor references. This identity
    // join does not decide currentness, pending approval or the latest Run.
    const actorTriggers = new Map<string, Map<string, string[]>>();
    for (const row of actorReferences) {
        let sourceTriggers = actorTriggers.get(row.consentFor.automationId);
        if (!sourceTriggers) actorTriggers.set(row.consentFor.automationId, sourceTriggers = new Map());
        const triggers = sourceTriggers.get(row.consentFor.triggerId) ?? [];
        triggers.push(row.triggerId);
        sourceTriggers.set(row.consentFor.triggerId, triggers);
    }
    const actualTriggerIdsByTriggerId = new Map(page.attached.flatMap(row => {
        const actualIds = row.setUpBy.accountId === params.accountId ? [row.triggerId]
            : actorTriggers.get(row.automationId)?.get(row.triggerId);
        return actualIds ? [[row.triggerId, actualIds] as const] : [];
    }));
    const sourceArtifactIds = [...new Set(page.attached.flatMap(row => {
        const ref = parseWorkflowDefinitionRefV1(row.workflowDefinitionId);
        return ref?.kind === 'artifact' ? [ref.artifactId] : [];
    }))];
    const lastRuns = new Map<string, WorkflowRunLastStartedSummaryV1 | null>();
    let remaining: readonly string[] = [...actualTriggerIdsByTriggerId.keys()];
    while (remaining.length > 0) {
        const summaries = await summarizeWorkflowRuns({ accountId: params.accountId, triggerIds: remaining,
            sourceArtifactIds, actualTriggerIdsByTriggerId, pageByteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES });
        for (const summary of summaries.triggerSummaries) lastRuns.set(summary.triggerId, summary.lastRun);
        remaining = summaries.remainingTriggerIds;
    }
    const attached = page.attached.map(row => {
        return lastRuns.has(row.triggerId) ? { ...row, lastRun: lastRuns.get(row.triggerId)! } : row;
    });
    const bounded = appendBoundedPage({ existing: [], existingBytes: 2, candidates: attached,
        byteLimit: EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES,
        serializeMembers: row => [JSON.stringify(row)], nextCursorFor: row => row.triggerId,
        hasMoreAfter: index => index < attached.length - 1 || page.nextCursor !== null,
        emptyPage: nextCursor => ({ sets: [], attached: [], nextCursor: nextCursor ?? null,
            skippedNotSharedCount: page.skippedNotSharedCount }),
    });
    return { ...page, attached: bounded.rows,
        nextCursor: bounded.shortened ? bounded.rows.at(-1)!.triggerId : page.nextCursor };
}
