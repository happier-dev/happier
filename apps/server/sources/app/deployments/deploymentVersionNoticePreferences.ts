import { z } from 'zod';
import {
    DeploymentVersionHostedCountedPlanV1Schema,
    DeploymentVersionNoticeChoicesV1Schema,
    DeploymentVersionServingV1Schema,
    type DeploymentVersionCountedResultV1,
    type DeploymentVersionNoticePreferencesInputV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { VersionComparisonInputV1, VersionComparisonResultV1 } from '@happier-dev/protocol/deployments/telemetryAnalyticsV1';
import { AccountNoticePushDataV1Schema } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { submitHomeAlert } from '@/app/activity/remoteAlerts/submitHomeAlert';
import { writeAccountNoticeInTx } from '@/app/activity/writeAccountNotice';
import { hasHostedDeploymentVersionOccurrenceInTx, hasHostedVersionComparisonFilter, setHostedDeploymentVersionMorningInTx } from '@/app/automations/deploymentVersionCloseOccurrence';
import { ACCOUNT_SCOPED_KV_RESERVED_PREFIX } from '@/app/kv/accountScopedKv';
import { assertUserKvKeyStorageAdmission } from '@/app/kv/userKvKeyStorage';
import { getDbProviderFromEnv } from '@/config/databaseProvider';
import { decryptString, encryptString } from '@/modules/encrypt';
import { resolveProjectSourceAudienceInTx } from '@/app/projects/sources/projectSourceService';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { afterTx, inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { canDeployDeploymentEnvironment, deploymentFailure, type DeploymentAuthentication } from './deploymentAdmission';
import { deploymentWriteIsolationLevel, loadDeploymentEnvironmentInTx, lockDeploymentEnvironmentInTx } from './deploymentEnvironmentService';

const storedPreference = z.strictObject({
    choices: DeploymentVersionNoticeChoicesV1Schema,
    sent: z.strictObject({ worse: z.number().int().optional(), few: z.number().int().optional() }),
});

type Preference = z.infer<typeof storedPreference>;
type PreferenceInput = z.infer<typeof DeploymentVersionNoticePreferencesInputV1Schema>;

const preferenceKey = (testId: string) => `${ACCOUNT_SCOPED_KV_RESERVED_PREFIX}deployment-version-notices/v1/${testId}`;
const keyPath = (accountId: string, key: string) => ['storage', 'deployment-version-notices', accountId, key];

function decodePreference(accountId: string, key: string, value: Uint8Array): Preference {
    return storedPreference.parse(JSON.parse(decryptString(keyPath(accountId, key), new Uint8Array(value))));
}

async function writePreferenceInTx(tx: Tx, accountId: string, key: string, preference: Preference) {
    assertUserKvKeyStorageAdmission(key, getDbProviderFromEnv(process.env, 'postgres'));
    const value = Buffer.from(encryptString(keyPath(accountId, key), JSON.stringify(preference)));
    await tx.userKVStore.upsert({
        where: { accountId_key: { accountId, key } },
        create: { accountId, key, value }, update: { value, version: { increment: 1 } },
    });
}

async function readPreferenceInTx(tx: Tx, accountId: string, key: string) {
    const row = await tx.userKVStore.findUnique({ where: { accountId_key: { accountId, key } }, select: { value: true } });
    return row?.value ? decodePreference(accountId, key, row.value) : null;
}

async function admitVersionNoticeRecipientInTx(
    tx: Tx, actor: string, serverId: string, environmentId: string, authentication?: DeploymentAuthentication,
) {
    const loaded = await loadDeploymentEnvironmentInTx(tx, actor, serverId, environmentId, authentication);
    return loaded.ok && !loaded.row.deletedAt && canDeployDeploymentEnvironment(loaded.admission, loaded.row) ? loaded.admission : null;
}

async function filterRefusedInTx(tx: Tx, actor: string, comparison: Parameters<typeof hasHostedVersionComparisonFilter>[0]) {
    if (!hasHostedVersionComparisonFilter(comparison)) return false;
    const account = await tx.account.findUnique({ where: { id: actor }, select: { encryptionMode: true } });
    return account?.encryptionMode !== 'plain';
}

export async function resolveDeploymentVersionNoticePreferences(
    actor: string, authentication: DeploymentAuthentication, input: PreferenceInput,
) {
    const { serverId, environmentId, key, testId, choices } = input;
    const resolve = async (tx: Tx) => {
        if (choices !== undefined) await lockDeploymentEnvironmentInTx(tx, environmentId);
        const admission = await admitVersionNoticeRecipientInTx(tx, actor, serverId, environmentId, authentication);
        if (!admission) {
            return deploymentFailure('deployment_access_denied');
        }
        const row = await tx.deploymentVersion.findUnique({
            where: { environmentId_key: { environmentId, key } },
            select: { serving: true, countedPlan: true },
        });
        const plan = row?.countedPlan == null ? null : DeploymentVersionHostedCountedPlanV1Schema.parse(row.countedPlan);
        if (!row || !plan || plan.comparison.testId !== testId ||
            DeploymentVersionServingV1Schema.parse(row.serving).test?.state !== 'running') {
            return deploymentFailure('deployment_unavailable');
        }
        if (await filterRefusedInTx(tx, actor, plan.comparison)) {
            return { ok: false as const, error: 'counted_filter_requires_plaintext' as const };
        }
        const { comparison } = plan;
        const address = { environmentId, key, allocationRevision: comparison.allocationRevision };
        if (Date.now() >= comparison.evidenceEndsAt || !await hasHostedDeploymentVersionOccurrenceInTx(tx, address)) {
            return deploymentFailure('deployment_unavailable');
        }
        const storageKey = preferenceKey(comparison.testId);
        const previous = await readPreferenceInTx(tx, actor, storageKey);
        if (choices === undefined) return { ok: true as const, choices: previous?.choices ?? null };
        await writePreferenceInTx(tx, actor, storageKey, { choices, sent: previous?.sent ?? {} });
        const requested = wantsMorning(choices) || (await readPreferencesInTx(tx, comparison.testId,
            await resolveProjectSourceAudienceInTx(tx, [admission.source]))).some(({ preference }) => wantsMorning(preference.choices));
        await setHostedDeploymentVersionMorningInTx(tx, address,
            comparison.evidenceEndsAt, Date.now(), requested);
        return { ok: true as const, choices };
    };
    return choices === undefined ? inReadSnapshot(resolve) : inTx(resolve, { isolationLevel: deploymentWriteIsolationLevel() });
}

export async function refreshDeploymentVersionMorningInTx(tx: Tx, address: { environmentId: string; key: string },
    comparison: Pick<VersionComparisonInputV1, 'testId' | 'allocationRevision' | 'evidenceEndsAt'>,
    accountIds: readonly string[], nowMs: number) {
    const requested = (await readPreferencesInTx(tx, comparison.testId, accountIds)).some(({ preference }) => wantsMorning(preference.choices));
    await setHostedDeploymentVersionMorningInTx(tx, { ...address, allocationRevision: comparison.allocationRevision },
        comparison.evidenceEndsAt, nowMs, requested);
}

type Choice = keyof Preference['choices'];
type Warning = Exclude<Choice, 'answer'>;
type NoticeAddress = Readonly<{ serverId: string; projectSourceId: string; environmentId: string; key: string }>;
const wantsMorning = (choices: Preference['choices']) => choices.worse || choices.few;

async function readPreferencesInTx(tx: Tx, testId: string, accountIds: readonly string[]) {
    const key = preferenceKey(testId);
    const preferences: { accountId: string; preference: Preference }[] = [];
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.userKVStore.findMany({ where: { accountId: { in: [...ids] }, key },
            select: { accountId: true, value: true } });
        for (const { accountId, value } of rows) {
            if (value) preferences.push({ accountId, preference: decodePreference(accountId, key, value) });
        }
    }
    return preferences;
}

export async function prepareDeploymentVersionNoticesInTx(tx: Tx, address: NoticeAddress, comparison: VersionComparisonInputV1,
    accountIds: readonly string[], options: { kind: 'answer'; choice: DeploymentVersionCountedResultV1['choice']['kind']; requesterAccountId: string }
        | { kind: 'morning'; result?: VersionComparisonResultV1 }) {
    const { serverId, environmentId } = address;
    const { testId, round } = comparison;
    const storageKey = preferenceKey(testId);
    const candidates = await readPreferencesInTx(tx, testId, accountIds);
    const requested: { accountId: string; preference: Preference; kinds: Choice[] }[] = [];
    const morning = options.kind === 'morning';
    const kinds: Choice[] = morning ? morningWarnings(comparison, options.result) : ['answer'];
    for (const { accountId, preference } of candidates) {
        if (morning ? !wantsMorning(preference.choices) : !preference.choices.answer) continue;
        if (!await admitVersionNoticeRecipientInTx(tx, accountId, serverId, environmentId) ||
            await filterRefusedInTx(tx, accountId, comparison)) continue;
        requested.push({ accountId, preference,
            kinds: kinds.filter(kind => preference.choices[kind] && (kind === 'answer' || preference.sent[kind] !== round)) });
    }
    const answerType = options.kind === 'answer' && options.choice === 'ask' ? 'decision' : 'update';
    const legacyRequester = options.kind === 'answer' && answerType === 'decision' ? options.requesterAccountId : null;
    const legacy = legacyRequester && accountIds.includes(legacyRequester)
        && !candidates.some(({ accountId }) => accountId === legacyRequester)
        && await admitVersionNoticeRecipientInTx(tx, legacyRequester, serverId, environmentId)
        && !await filterRefusedInTx(tx, legacyRequester, comparison) ? legacyRequester : null;

    return {
        requestedMorning: morning && requested.length > 0,
        apply: async () => {
            if (legacy) await writeVersionNoticeInTx(tx, legacy, address, round, { kind: 'answer', type: answerType });
            for (const { accountId, preference, kinds } of requested) {
                let sent = false;
                for (const kind of kinds) {
                    const warning = kind === 'answer' ? undefined : kind;
                    if (await writeVersionNoticeInTx(tx, accountId, address, round,
                        { kind, type: kind === 'answer' ? answerType : 'update', testId }) && warning) {
                        preference.sent[warning] = round;
                        sent = true;
                    }
                }
                if (sent) await writePreferenceInTx(tx, accountId, storageKey, preference);
            }
        },
    };
}

function morningWarnings(comparison: VersionComparisonInputV1, result?: VersionComparisonResultV1): Warning[] {
    if (!result) return [];
    const { enrollmentStartsAt, enrollmentEndsAt } = comparison;
    const elapsed = Math.min(result.readAt, enrollmentEndsAt) - enrollmentStartsAt;
    const duration = enrollmentEndsAt - enrollmentStartsAt;
    const warnings: Warning[] = [];
    if (result.limits.some(limit => limit.contrasts.some(contrast => contrast.judgment === 'worse'))) warnings.push('worse');
    if (result.readAt - enrollmentStartsAt >= 7 * 86_400_000 && elapsed > 0 && comparison.versions.some(({ version, needed }) => {
        if (needed === null) return false;
        const assigned = result.versions.find(counts => counts.version === version)?.assigned ?? 0;
        return assigned * duration < needed * elapsed;
    })) warnings.push('few');
    return warnings;
}

const noticeTitles = {
    answer: 'The result of your A/B test is there',
    worse: 'Something gets worse in your A/B test',
    few: 'Too few people come to your A/B test',
    stepGuardRestored: 'A step went back because a number got worse',
} satisfies Record<Choice | 'stepGuardRestored', string>;
const logModule = 'deployment-version-close';

export async function writeVersionNoticeInTx(tx: Tx, accountId: string, { key: versionKey, ...environment }: NoticeAddress,
    round: number, notice: { kind: Choice; type: 'decision' | 'update'; testId?: string }
        | { kind: 'stepGuardRestored'; type: 'update'; testId?: undefined }) {
    const { kind, type, testId } = notice;
    const title = noticeTitles[kind];
    const warning = kind === 'answer' ? undefined : kind;
    const source = { kind: 'host', topic: 'deployment_version_result', ...(warning ? { warning } : {}) } as const;
    const page = { kind: 'host', page: 'deployment_version_result', environment, versionKey, round,
        ...(testId ? { testId } : {}) } as const;
    const artifactId = await writeAccountNoticeInTx(tx, {
        accountId, title, logModule,
        body: { v: 1, source, type, resolved: false, page },
    });
    if (artifactId && testId) {
        afterTx(tx, () => submitHomeAlert({
            accountId, event: 'service_health', body: title, logModule,
            readData: ({ clientServerUrl }) => AccountNoticePushDataV1Schema.parse({
                v: 1, topic: 'account_notice', accountId, artifactId, source, page, serverId: environment.serverId,
                ...(clientServerUrl ? { serverUrl: clientServerUrl } : {}),
            }),
        }));
    }
    return artifactId;
}
