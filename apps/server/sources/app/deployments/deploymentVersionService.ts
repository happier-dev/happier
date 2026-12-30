import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER, DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1,
    DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1, DEPLOYMENT_VERSION_ARTIFACT_KIND_V1,
    DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1, encodePlainArtifactStoredContent,
    decideDeploymentVersionV1, deploymentVersionTargetsExistV1, DeploymentVersionServingV1Schema, sameStrictJsonValue,
    type DeploymentVersionAudienceFactsV1, type DeploymentVersionExplanationInputV1Schema,
    type DeploymentVersionAnswerInputV1, type DeploymentVersionAnswerV1, type DeploymentVersionListResultV1Schema, type DeploymentVersionServingV1,
    type DeploymentVersionKeepInputV1Schema, type DeploymentVersionListInputV1Schema, type DeploymentVersionSaveInputV1Schema,
    type DeploymentVersionSetAudienceInputV1Schema, type DeploymentVersionStartInputV1Schema, type DeploymentVersionStopInputV1Schema,
} from '@happier-dev/protocol';
import type { z } from 'zod';
import { readDeploymentEnvironmentArtifactV1 } from '@happier-dev/deployments';
import { deploymentEnvironmentPrincipalSelect } from './deploymentEnvironmentDeployers';
import {
    DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1, DeploymentVersionHistoryKindV1Schema, DeploymentVersionAudienceViewV1Schema, projectDeploymentVersionAudiencesV1,
    type DeploymentVersionDecisionAudienceV1, type DeploymentVersionHistoryKindV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { turnOffDeploymentVersionServing } from './deploymentVersionLifecycle';
import { publishDeploymentChangesInTx } from './deploymentPublication';
import { resolveAccountDisplayLabelV1 } from '@/app/account/profile/accountDisplayProfile';
import { createArtifactTx } from '@/app/artifacts/artifactWriteService';
import { resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';
import { inTx, type Tx } from '@/storage/inTx';
import { canDeployDeploymentEnvironment, deploymentFailure, resolveDeploymentEnvironmentAdmissionInTx,
    type DeploymentAuthentication, type DeploymentFailure, type DeploymentSourceAdmission } from './deploymentAdmission';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';
import { DeploymentPageFileEffect, prepareDeploymentPagePublication, storeDeploymentPageFiles } from './deploymentPagePublication';
import { readDeploymentDomainAnalyticsOrigins } from './deploymentReadService';
import { admitDeploymentStoredContentInTx, admitDeploymentStoredContentsInTx, readPlainDeploymentContentsInTx } from './deploymentStoredContent';

export type DeploymentVersionChange =
    | { kind: 'save'; input: z.infer<typeof DeploymentVersionSaveInputV1Schema> }
    | { kind: 'start'; input: z.infer<typeof DeploymentVersionStartInputV1Schema> }
    | { kind: 'stop' | 'turnOff'; input: z.infer<typeof DeploymentVersionStopInputV1Schema> }
    | { kind: 'keep'; input: z.infer<typeof DeploymentVersionKeepInputV1Schema> }
    | { kind: 'setAudience'; input: z.infer<typeof DeploymentVersionSetAudienceInputV1Schema> };

type VersionContent = { contentArtifactId: string; contentHeaderVersion: number; contentBodyVersion: number };
type PreparedVersionContent = { content: VersionContent; publicationAccountIds?: readonly string[] };

async function admitOriginsInTx(tx: Tx, actor: string, owner: DeploymentSourceAdmission['owner'],
    input: z.infer<typeof DeploymentVersionSaveInputV1Schema>, retainedOrigins: readonly string[]) {
    const requested = new Set(input.serving?.allowedOrigins);
    const supplied = new Map(input.originDomains?.map(binding => [binding.origin, binding.domainId]));
    const retained = new Set(retainedOrigins);
    const added = [...requested].filter(origin => !retained.has(origin));
    if (supplied.size !== (input.originDomains?.length ?? 0) ||
        [...supplied.keys()].some(origin => !requested.has(origin)) || added.some(origin => !supplied.has(origin))) {
        return deploymentFailure('deployment_access_denied');
    }
    if (added.length === 0) return null;
    const { origins, encryptedDomains } = await readDeploymentDomainAnalyticsOrigins(tx, [input.environmentId], 'id');
    const opaque = [];
    const usedOpaqueDomains = new Set<string>();
    for (const origin of added) {
        const domainId = supplied.get(origin);
        if (!domainId) return deploymentFailure('deployment_access_denied');
        if (origins.get(domainId)?.has(origin)) continue;
        const reference = encryptedDomains.get(domainId)?.[0];
        if (!reference || usedOpaqueDomains.has(domainId) || !origin.startsWith('https://')) {
            return deploymentFailure('deployment_access_denied');
        }
        usedOpaqueDomains.add(domainId);
        opaque.push({ reference, expectedStoredKind: DEPLOYMENT_DOMAIN_ARTIFACT_STORED_KIND_V1, access: 'read' as const });
    }
    if (!opaque.length) return null;
    const failures = await admitDeploymentStoredContentsInTx(tx, actor, owner, opaque);
    return failures.find(Boolean) ?? null;
}

async function prepareContentInTx(tx: Tx, actor: string, admission: DeploymentSourceAdmission,
    input: z.infer<typeof DeploymentVersionSaveInputV1Schema>): Promise<PreparedVersionContent | DeploymentFailure | undefined> {
    const { owner } = admission;
    if (input.content) {
        const content = {
            contentArtifactId: input.content.artifactId, contentHeaderVersion: input.content.headerVersion,
            contentBodyVersion: input.content.bodyVersion,
        };
        return await admitDeploymentStoredContentInTx(tx, actor, owner, content, DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1) ?? { content };
    }
    if (!input.draft) return undefined;
    if (owner.kind !== 'account' || owner.accountId !== actor) return deploymentFailure('deployment_access_denied');
    const account = await tx.account.findUnique({ where: { id: actor }, select: { encryptionMode: true } });
    if (account?.encryptionMode !== 'plain') return deploymentFailure('deployment_content_unavailable');
    const publicationAccountIds = await resolveProjectSourceAudienceInTx(tx, [admission.source]);
    const artifact = await createArtifactTx(tx, {
        actorUserId: actor, artifactId: randomUUID(), kind: DEPLOYMENT_VERSION_ARTIFACT_STORED_KIND_V1,
        additionalPublicationAccountIds: publicationAccountIds,
        header: Buffer.from(encodePlainArtifactStoredContent({
            kind: DEPLOYMENT_VERSION_ARTIFACT_KIND_V1, environmentId: input.environmentId, title: input.draft.title,
        }), 'base64'),
        body: Buffer.from(encodePlainArtifactStoredContent({ body: JSON.stringify(input.draft) }), 'base64'),
        dataEncryptionKey: Buffer.from(ARTIFACT_PLAIN_DATA_KEY_MARKER, 'base64'),
    });
    if (!artifact.ok) return deploymentFailure('deployment_content_unavailable');
    return {
        content: { contentArtifactId: artifact.artifact.id, contentHeaderVersion: artifact.artifact.headerVersion,
            contentBodyVersion: artifact.artifact.bodyVersion },
        publicationAccountIds,
    };
}

function changeOrdinaryServing(
    current: DeploymentVersionServingV1 | null, publication: Omit<DeploymentVersionServingV1, 'test'>,
) {
    const test = current?.test ?? null;
    const running = test?.state === 'running';
    if (running && current) {
        const protectedVersions = new Set([current.originalVersionId, ...test.shares.map(share => share.versionId)]);
        const testedRule = current.rules.find(rule => rule.id === test.ruleId);
        if (testedRule && !testedRule.off) protectedVersions.add(testedRule.versionId);
        const proposedValues = new Map(publication.versions.map(version => [version.id, version.value]));
        if (current.originalVersionId !== publication.originalVersionId ||
            !sameStrictJsonValue(current.rules, publication.rules) ||
            current.versions.some(({ id, value }) => protectedVersions.has(id) && !sameStrictJsonValue(value, proposedValues.get(id)))) {
            return { ...deploymentFailure('deployment_conflict'), errorCode: 'deployment_conflict' as const,
                details: { reason: DEPLOYMENT_VERSION_TEST_RUNNING_REASON_V1 } };
        }
    }
    const { originalVersionId, rules } = publication;
    const proposed: DeploymentVersionServingV1 = {
        ...publication,
        // The first publication needs a rule that Start can select while everyone still sees the original.
        rules: current === null && rules.length === 0
            ? [{ id: originalVersionId, versionId: originalVersionId, kind: 'everyone', off: false }]
            : rules,
        test,
    };
    if (deploymentVersionTargetsExistV1(proposed)) return proposed;
    if (test && !running && deploymentVersionTargetsExistV1({ ...proposed, test: null })) return { ...proposed, test: null };
    return deploymentFailure('deployment_invalid');
}

function applyChange(change: Exclude<DeploymentVersionChange, { kind: 'save' | 'setAudience' }>,
    serving: DeploymentVersionServingV1, nowMs: number): DeploymentVersionServingV1 | null {
    const { test } = serving;
    switch (change.kind) {
        case 'start': {
            if (test?.state === 'running') return null;
            const { shares, newVisitorsUntilMs, resultOnMs } = change.input;
            const ruleId = change.input.ruleId ?? serving.rules[0]?.id;
            if (!ruleId || (newVisitorsUntilMs !== null && newVisitorsUntilMs <= nowMs) ||
                (resultOnMs !== null && resultOnMs <= nowMs) ||
                (newVisitorsUntilMs !== null && resultOnMs !== null && resultOnMs < newVisitorsUntilMs)) return null;
            return { ...serving, test: {
                id: test?.id ?? randomUUID(), round: (test?.round ?? 0) + 1,
                allocationRevision: change.input.expectedRevision + 1, ruleId, shares, startedAtMs: nowMs,
                newVisitorsUntilMs, resultOnMs, state: 'running', endedAtMs: null, keptVersionId: null,
            } };
        }
        case 'stop':
        case 'turnOff':
            if (change.kind === 'stop' && test?.state !== 'running') return null;
            return turnOffDeploymentVersionServing(serving, nowMs, 'tested');
        case 'keep': {
            const { versionId } = change.input;
            if (test?.state !== 'running' || !test.shares.some(share => share.versionId === versionId)) return null;
            return { ...serving,
                rules: serving.rules.map(rule => rule.id === test.ruleId ? { ...rule, versionId, off: false } : rule),
                test: { ...test, state: 'kept', endedAtMs: nowMs, keptVersionId: versionId },
            };
        }
    }
}

export async function changeDeploymentVersion(actor: string, authentication: DeploymentAuthentication, change: DeploymentVersionChange) {
    const pageFiles = new DeploymentPageFileEffect<void>();
    return pageFiles.run(() => inTx(tx => changeDeploymentVersionInTx(tx, actor, authentication, change, Date.now(), pageFiles),
        { isolationLevel: deploymentWriteIsolationLevel() }));
}

export async function changeDeploymentVersionInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    change: DeploymentVersionChange, nowMs = Date.now(), fileEffect = new DeploymentPageFileEffect<void>()) {
    const { serverId, environmentId, key, expectedRevision } = change.input;
    if (change.kind === 'save' && change.input.serving?.versions.some(version => version.value.kind === 'page')) {
        await lockDeploymentEnvironmentInTx(tx, environmentId);
    }
    const loaded = await loadDeploymentEnvironmentInTx(tx, actor, serverId, environmentId, authentication);
    // Keep unavailable Environment details undisclosed to a caller without Source access.
    if (!loaded.ok || loaded.row.deletedAt || !canDeployDeploymentEnvironment(loaded.admission, loaded.row)) return deploymentFailure('deployment_access_denied');
    const where = { environmentId, key };
    const previous = await tx.deploymentVersion.findUnique({ where: { environmentId_key: where }, select: { id: true, revision: true, serving: true } });
    if ((previous?.revision ?? null) !== expectedRevision) return deploymentFailure('deployment_conflict');
    const retained = DeploymentVersionServingV1Schema.safeParse(previous?.serving);
    const current = retained.success ? retained.data : undefined;
    let serving: DeploymentVersionServingV1 | null;
    let preparedContent: PreparedVersionContent | undefined;
    if (change.kind === 'save') {
        if (previous?.serving != null && !retained.success) return deploymentFailure('deployment_content_unavailable');
        let pageFiles: Parameters<typeof storeDeploymentPageFiles>[1] | undefined;
        serving = retained.success ? retained.data : null;
        if (change.input.serving) {
            const updated = changeOrdinaryServing(serving, change.input.serving);
            if ('error' in updated) return updated;
            serving = updated;
            const originFailure = await admitOriginsInTx(tx, actor, loaded.admission.owner, change.input, current?.allowedOrigins ?? []);
            if (originFailure) return originFailure;
            const publication = await prepareDeploymentPagePublication(change.input, serving);
            if ('error' in publication) return publication;
            pageFiles = publication;
        }
        const prepared = await prepareContentInTx(tx, actor, loaded.admission, change.input);
        if (prepared && 'error' in prepared) return prepared;
        preparedContent = prepared;
        if (pageFiles && (pageFiles.files.length || pageFiles.retained.length)) {
            const publication = pageFiles;
            fileEffect.read(JSON.stringify([publication.files.map(file => file.filename), publication.retained]),
                () => storeDeploymentPageFiles(environmentId, publication));
        }
    } else {
        if (!retained.success) return deploymentFailure('deployment_content_unavailable');
        const updated = change.kind === 'setAudience'
            ? changeOrdinaryServing(retained.data, { ...retained.data, rules: change.input.rules })
            : applyChange(change, retained.data, nowMs);
        if (!updated) return deploymentFailure('deployment_invalid');
        if ('error' in updated) return updated;
        if (!deploymentVersionTargetsExistV1(updated)) return deploymentFailure('deployment_invalid');
        serving = updated;
    }
    const revision = (expectedRevision ?? 0) + 1;
    const publishes = change.kind !== 'save' || !!change.input.serving;
    const data = { ...(serving ? { serving } : {}), revision, ...preparedContent?.content,
        ...(publishes ? { lastAskedOnDay: null } : {}),
        keptOnPurpose: change.kind === 'save' ? change.input.keepOnPurpose : undefined };
    let versionId: string;
    if (!previous) {
        const created = await tx.deploymentVersion.create({ data: { ...where, ...data, createdByAccountId: actor }, select: { id: true } });
        versionId = created.id;
    } else {
        const updated = await tx.deploymentVersion.updateMany({ where: { id: previous.id, revision: previous.revision }, data });
        if (updated.count !== 1) throw new DeploymentVersionConflictError();
        versionId = previous.id;
    }
    if (publishes && serving) {
        const kind = historyKind(change.kind, current, serving);
        const audience = kind === 'created' || kind === 'audience' || kind === 'started' || kind === 'kept'
            ? projectDeploymentVersionAudiencesV1(serving, serving.rules.some(rule => rule.kind === 'group')
                ? new Map((await readDeploymentVersionAudienceChoices(tx, environmentId)).map(group => [group.id, group.name]))
                : new Map()).audience
            : undefined;
        await tx.deploymentVersionHistory.create({ data: {
            versionId, revision, actorAccountId: actor, createdAt: new Date(nowMs), kind, audience,
        } });
    }
    await publishDeploymentChangesInTx(tx, loaded.admission, environmentId, loaded.row.revision,
        undefined, false, preparedContent?.publicationAccountIds);
    return { environmentId, key, revision };
}

function historyKind(kind: DeploymentVersionChange['kind'], current: DeploymentVersionServingV1 | undefined,
    serving: DeploymentVersionServingV1): DeploymentVersionHistoryKindV1 {
    if (!current) return 'created';
    if (kind === 'start') return 'started';
    if (kind === 'stop') return 'stopped';
    if (kind === 'keep') return 'kept';
    if (kind === 'turnOff' || (current.rules.some(rule => !rule.off) && serving.rules.every(rule => rule.off))) return 'turnedOff';
    if (!isDeepStrictEqual(current.rules, serving.rules)) return 'audience';
    if (!isDeepStrictEqual(current.versions, serving.versions)) return 'value';
    return 'other';
}

const actorLabelSelect = { name: true, username: true } as const;

export async function readDeploymentVersionHistoryInTx(tx: Tx, environmentId: string, input: { key: string }) {
    const rows = await tx.deploymentVersionHistory.findMany({
        where: { version: { environmentId, key: input.key } }, include: { actor: { select: actorLabelSelect } },
        orderBy: { revision: 'desc' },
    });
    return { items: rows.map(row => {
        const kind = DeploymentVersionHistoryKindV1Schema.safeParse(row.kind);
        const audience = DeploymentVersionAudienceViewV1Schema.safeParse(row.audience);
        return { id: row.id, atMs: row.createdAt.getTime(), byName: row.actor ? resolveAccountDisplayLabelV1(row.actor) : null,
            kind: kind.success ? kind.data : 'other' as const, audience: audience.success ? audience.data : null };
    }) };
}

export class DeploymentVersionConflictError extends Error {}

export async function listDeploymentVersionsInTx(tx: Tx, actor: string, authentication: DeploymentAuthentication,
    input: z.infer<typeof DeploymentVersionListInputV1Schema>) {
    const source = await resolveDeploymentEnvironmentAdmissionInTx(tx, actor, input, authentication);
    if (!source.ok) return source;
    const environments = await tx.deploymentEnvironment.findMany({
        where: { projectSourceId: input.projectSourceId, deletedAt: null },
        select: {
            id: true, deletedAt: true, protection: true, deployerMode: true, principals: deploymentEnvironmentPrincipalSelect,
            contentArtifactId: true, contentHeaderVersion: true, contentBodyVersion: true,
            versionAudienceGroups: { select: { id: true, name: true } },
        },
        orderBy: { id: 'asc' },
    });
    const admitted = environments.filter(environment => canDeployDeploymentEnvironment(source.admission, environment));
    const withNames = admitted.flatMap(environment => environment.contentArtifactId
        ? [{ ...environment, contentArtifactId: environment.contentArtifactId }] : []);
    const opened = await readPlainDeploymentContentsInTx(tx, actor, withNames.map(environment => ({
        owner: source.admission.owner,
        reference: environment,
        expectedStoredKind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
        access: 'read' as const,
        open: readDeploymentEnvironmentArtifactV1,
    })));
    const names = new Map(withNames.map((environment, index) => {
        const content = opened[index];
        return [environment.id, content?.ok && content.content?.name ? content.content.name : environment.id];
    }));
    const rows = admitted.length === 0 ? [] : await tx.deploymentVersion.findMany({
        where: { environmentId: { in: admitted.map(environment => environment.id) } },
        include: { history: { orderBy: { revision: 'desc' }, take: 1, select: {
            revision: true, actorAccountId: true, createdAt: true, actor: { select: actorLabelSelect },
        } } },
        orderBy: [{ environmentId: 'asc' }, { key: 'asc' }],
    });
    const admittedById = new Map(admitted.map(environment => [environment.id, environment]));
    const groupNames = new Map(admitted.map(environment => [environment.id,
        new Map(environment.versionAudienceGroups.map(group => [group.id, group.name]))]));
    const items = rows.flatMap(row => {
        const environment = admittedById.get(row.environmentId);
        if (!environment) return [];
        const { contentArtifactId, contentHeaderVersion, contentBodyVersion } = row;
        const latest = row.history[0];
        const address = {
            environmentId: environment.id, environmentName: names.get(environment.id) ?? environment.id,
            production: environment.protection === 'production', key: row.key,
        };
        const serving = DeploymentVersionServingV1Schema.safeParse(row.serving);
        return {
            ...address, mayChange: true as const, revision: row.revision,
            serving: serving.success ? serving.data : null,
            content: contentArtifactId && contentHeaderVersion !== null && contentBodyVersion !== null
                ? { artifactId: contentArtifactId, headerVersion: contentHeaderVersion, bodyVersion: contentBodyVersion } : null,
            changedAtMs: row.updatedAt.getTime(), lastAskedOnDay: row.lastAskedOnDay,
            latestPublication: latest ? { revision: latest.revision, accountId: latest.actorAccountId, publishedAtMs: latest.createdAt.getTime() } : null,
            changedByName: row.history[0]?.actor ? resolveAccountDisplayLabelV1(row.history[0].actor) : null,
            keptOnPurpose: row.keptOnPurpose,
            ...(serving.success ? projectDeploymentVersionAudiencesV1(serving.data, groupNames.get(environment.id) ?? new Map()) : {}),
        };
    });
    const closed = environments.filter(environment => !admittedById.has(environment.id))
        .map(({ id: environmentId }) => ({ environmentId, mayChange: false as const }));
    return { items: [...items, ...closed] } satisfies z.infer<typeof DeploymentVersionListResultV1Schema>;
}

export async function readDeploymentVersionPublications(environmentId: string, origin: string | undefined) {
    const rows = await db.deploymentVersion.findMany({
        where: { environmentId, environment: { deletedAt: null } },
        select: { key: true, revision: true, serving: true, lastAskedOnDay: true }, orderBy: { key: 'asc' },
    });
    return rows.flatMap(row => {
        const serving = DeploymentVersionServingV1Schema.safeParse(row.serving);
        return serving.success && (!origin || serving.data.allowedOrigins.includes(origin)) ? [{ ...row, serving: serving.data }] : [];
    });
}

export async function answerDeploymentVersions(environmentId: string,
    rows: Awaited<ReturnType<typeof readDeploymentVersionPublications>>,
    input: DeploymentVersionAnswerInputV1, nowMs = Date.now(), audience?: DeploymentVersionDecisionAudienceV1): Promise<DeploymentVersionAnswerV1> {
    const visitorId = !audience?.team && input.consent === 'allowed' && rows.length ? input.visitorId ?? randomUUID() : undefined;
    const visitor = { ...input, visitorId };
    const day = new Date(nowMs).toISOString().slice(0, 10);
    const versions: DeploymentVersionAnswerV1['versions'] = [];
    const due: { key: string; revision: number }[] = [];
    for (const row of rows) {
        const decision = decideDeploymentVersionV1(row, visitor, nowMs, audience);
        if (!decision) continue;
        const { key, revision, versionId, value, assignment } = decision;
        versions.push({ key, revision, versionId, value, ...(assignment ? { assignment } : {}) });
        if (row.lastAskedOnDay === null || row.lastAskedOnDay < day) due.push(row);
    }
    const chunks = portableQueryChunks({ values: due, bindingsPerValue: 2, fixedBindings: 3 });
    if (chunks.length) {
        const { sql, identifier } = storageSql();
        const lastAsked = identifier('lastAskedOnDay');
        const keyColumn = identifier('key');
        const revisionColumn = identifier('revision');
        for (const chunk of chunks) {
            const matches = chunk.map(({ key, revision }) => sql.sql`(${keyColumn} = ${key} AND ${revisionColumn} = ${revision})`);
            try {
                await db.$executeRaw(sql.sql`
                    UPDATE ${identifier('DeploymentVersion')}
                    SET ${lastAsked} = ${day}
                    WHERE ${identifier('environmentId')} = ${environmentId}
                      AND (${lastAsked} IS NULL OR ${lastAsked} < ${day})
                      AND (${sql.join(matches, ' OR ')})
                `);
            } catch {
                log({ module: 'deploymentVersion', errorCode: 'deployment_version_last_asked_write_failed' });
            }
        }
    }
    return { ...(visitorId ? { visitorId } : {}), versions };
}

export function readDeploymentVersionAudienceChoices(tx: Tx, environmentId: string) {
    return tx.deploymentVersionAudienceGroup.findMany({
        where: { environmentId }, select: { id: true, name: true }, orderBy: { id: 'asc' },
    });
}

export async function rememberDeploymentVersionAudienceGroups(environmentId: string, groups: DeploymentVersionAudienceFactsV1['groups']) {
    if (groups.length === 0) return;
    const named = new Map(groups.map(({ id, name }) => [id, name]));
    const due: [string, string][] = [];
    for (const entries of portableQueryChunks({ values: [...named], bindingsPerValue: 1, fixedBindings: 1 })) {
        const retained = new Map((await db.deploymentVersionAudienceGroup.findMany({
            where: { environmentId, id: { in: entries.map(([id]) => id) } }, select: { id: true, name: true },
        })).map(group => [group.id, group.name]));
        for (const [id, name] of entries) {
            if (retained.get(id) !== name) due.push([id, name]);
        }
    }
    if (due.length === 0) return;
    const { sql, identifier, mysql } = storageSql();
    const env = identifier('environmentId'), id = identifier('id'), name = identifier('name');
    for (const chunk of portableQueryChunks({ values: due, bindingsPerValue: 3 })) {
        const values = chunk.map(([groupId, groupName]) => sql.sql`(${environmentId}, ${groupId}, ${groupName})`);
        const changed = mysql
            ? sql.sql`ON DUPLICATE KEY UPDATE ${name} = VALUES(${name})`
            : sql.sql`ON CONFLICT (${env}, ${id}) DO UPDATE SET ${name} = excluded.${name}
                WHERE ${identifier('DeploymentVersionAudienceGroup')}.${name} <> excluded.${name}`;
        await db.$executeRaw(sql.sql`INSERT INTO ${identifier('DeploymentVersionAudienceGroup')} (${env}, ${id}, ${name})
            VALUES ${sql.join(values, ', ')} ${changed}`);
    }
}

export async function explainDeploymentVersionInTx(tx: Tx, environmentId: string,
    input: z.infer<typeof DeploymentVersionExplanationInputV1Schema>, nowMs = Date.now()) {
    const row = await tx.deploymentVersion.findUnique({
        where: { environmentId_key: { environmentId, key: input.key } }, select: { key: true, revision: true, serving: true },
    });
    if (!row) return deploymentFailure('deployment_unavailable', { phase: 'deployment.version.explain', causeKind: 'not_found' });
    const serving = DeploymentVersionServingV1Schema.safeParse(row.serving);
    if (!serving.success) return deploymentFailure('deployment_content_unavailable');
    const requested = new Set(input.groupIds);
    const groups = requested.size === 0 ? [] : (await readDeploymentVersionAudienceChoices(tx, environmentId))
        .filter(group => requested.has(group.id));
    const selected = decideDeploymentVersionV1({ ...row, serving: serving.data }, {
        path: input.path, visitorId: input.visitorId, consent: input.visitorId ? 'allowed' : 'refused', pins: [],
    }, nowMs, { team: input.team, personId: input.personId, groups });
    if (!selected) return deploymentFailure('deployment_content_unavailable');
    const { versionId, reason, groupName, revision } = selected;
    return { versionId, reason, groupName, ruleRevision: revision, ranAtMs: nowMs };
}
