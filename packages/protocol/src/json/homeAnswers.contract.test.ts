import { isDeepStrictEqual } from 'node:util';
import { relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it, vi } from 'vitest';
import { fromJSONSchema } from 'zod/v4';

import { discoverHomeAnswers, type SchemaPart, type Use } from '../../testkit/homeAnswers/discover.js';
import { answerMembers, fixtureExample, objectSites, validExample } from '../../testkit/homeAnswers/example.js';
import { exactAnswers } from '../../testkit/homeAnswers/exactAnswers.js';
import { sourceFixtureReader } from '../../testkit/homeAnswers/sourceFixtures.js';
import { getResolvedLazyDefinitionValue } from '../lazyZodSchema.js';
import { core, type ZodMiniType } from '../zodRuntimePolicy.js';
import * as policy from './storedReadSchema.js';

const repository = fileURLToPath(new URL('../../../../', import.meta.url));
const addedField = '__futureHomeField';
const addedValue = 'added by a newer Home';
type Result = { success: true; data: unknown } | { success: false };
type Read = (input: unknown) => Result;

function objectPath(path: readonly (string | number)[]): string {
    return '$' + path.map(key => typeof key === 'number' ? '[]' : `.${key}`).join('');
}

function addField(value: unknown, path: readonly (string | number)[]): unknown {
    if (value === null || typeof value !== 'object') {
        throw new Error('The forward-compatibility probe cannot reach its object');
    }
    const [key, ...rest] = path;
    if (key === undefined) {
        if (Object.hasOwn(value, addedField)) throw new Error('The probe needs an unused field name');
        return { ...value, [addedField]: addedValue };
    }
    if (Array.isArray(value) && typeof key === 'number') {
        return value.map((item, index) => index === key ? addField(item, rest) : item);
    }
    const object = value as Record<string, unknown>;
    return { ...object, [key]: addField(object[key], rest) };
}

function omitRow(value: unknown, path: readonly (string | number)[]): unknown {
    const [key, ...rest] = path;
    if (Array.isArray(value) && typeof key === 'number') {
        return rest.length === 0 ? value.filter((_, index) => index !== key)
            : value.map((item, index) => index === key ? omitRow(item, rest) : item);
    }
    if (!value || typeof value !== 'object' || typeof key !== 'string') return value;
    const object = value as Record<string, unknown>;
    return { ...object, [key]: omitRow(object[key], rest) };
}

function withoutAddedField(value: unknown): unknown {
    if (!value || typeof value !== 'object') return value;
    if (Array.isArray(value)) return value.map(withoutAddedField);
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) return value;
    const remaining = Reflect.ownKeys(value).flatMap(key => {
        if (!Object.prototype.propertyIsEnumerable.call(value, key)) return [];
        const item = (value as Record<PropertyKey, unknown>)[key];
        return key === addedField && item === addedValue ? [] : [[key, withoutAddedField(item)]];
    });
    return Object.setPrototypeOf(Object.fromEntries(remaining), prototype);
}

function isZod(schema: unknown): schema is core.$ZodType {
    return schema !== null && typeof schema === 'object' && '_zod' in schema;
}

function hasReader(value: unknown): value is { safeParse: Read } {
    return value !== null && typeof value === 'object' && 'safeParse' in value && typeof value.safeParse === 'function';
}

function schemaPart(schema: core.$ZodType, part: SchemaPart): core.$ZodType | undefined {
    const def = (schema as core.$ZodTypes)._zod.def;
    if (part === 'element') return def.type === 'array' ? def.element : undefined;
    if (part === 'innerType') return 'innerType' in def && isZod(def.innerType) ? def.innerType : undefined;
    if ('option' in part) return def.type === 'union' ? def.options[part.option] : undefined;
    return def.type === 'object' ? def.shape[part.field] : undefined;
}

function readerKey(use: Use): string {
    return JSON.stringify([use.member, use.parts, use.wrapped, use.reader?.module, use.reader?.name]);
}

it('reads the same Home answer when a newer Home adds fields', async () => {
    const started = performance.now();
    const answers = await discoverHomeAnswers(repository, exactAnswers);
    const discoveryMs = Math.round(performance.now() - started);
    const discovered = answers.flatMap(answer => answer.uses.map(use => [answer.name, use.file.split(':')[0]]));
    const requiredReaders = [
        ['FeaturesResponseSchema', 'apps/ui/sources/sync/api/capabilities/serverFeaturesParse.ts'],
        ['SessionDraftListResponseV2StoredContentSchema', 'apps/ui/sources/sync/api/account/apiSessionDrafts.ts'],
        ['SessionDraftReadResponseV2Schema', 'apps/ui/sources/sync/api/account/apiSessionDrafts.ts'],
        ['SessionDraftMutateResponseV2Schema', 'apps/ui/sources/sync/api/account/apiSessionDrafts.ts'],
        ['ArtifactReadBatchResponseV1Schema', 'apps/ui/sources/sync/api/artifacts/apiArtifacts.ts'],
        ['ExternalActionExecutionAuthorizationAnswerV1Schema', 'apps/ui/sources/sync/api/externalActionAccountTransport.ts'],
        ['ExternalActionExecutionAuthorizationAnswerV1Schema', 'apps/cli/src/api/externalActionAuthorizationHttp.ts'],
        ['ExternalActionResponseEnvelopeV1Schema', 'apps/ui/sources/sync/api/externalActionAccountTransport.ts'],
        ['SessionRunnerRuntimeStateV1AnswerSchema', 'apps/ui/sources/sync/ops/sessionRunnerRestart.ts'],
        ['SessionRunnerRuntimeStatusV2Schema', 'apps/ui/sources/sync/ops/sessionRunnerRestart.ts'],
        ['MachineGuardWatchResultV1Schema', 'apps/ui/sources/sync/domains/machines/guard/machineGuardRpc.ts'],
        ['ArtifactAccessGrantsListResponseV1Schema', 'apps/ui/sources/sync/api/artifacts/apiArtifacts.ts'],
        ['SavedSecretResourceMaterialsResponseV1Schema', 'apps/ui/sources/sync/api/account/apiSavedSecretCatalog.ts'],
        ['AutomationSchedulePreviewResultV2Schema', 'apps/ui/sources/sync/api/automations/apiAutomations.ts'],
        ['MachineVitalsSnapshotV1AnswerSchema', 'apps/ui/sources/sync/domains/machines/resources/machineRpc.ts'],
        ['MachineLiveStreamRelayEnvelopeV1Schema', 'apps/ui/sources/sync/domains/machines/peer/mediation/stream/socketTransport.ts'],
        ['PluginAccountAvailabilityMaterializationsReadResponseV1Schema', 'apps/ui/sources/sync/api/plugins/availability/pluginAvailabilityProjection.ts'],
        ['DaemonProviderModelProjectionResponseV1Schema', 'packages/protocol/src/providers/executeProviderActionV1.ts'],
        ['ManagedMachinePresetListResultV1Schema', 'packages/protocol/src/actions/executor/machine/managed.ts'],
        ['session.turn.cancel.outputSchema', 'packages/protocol/src/actions/specs/session/control.ts'],
        ['TaskResourcesListResponseV1Schema', 'packages/protocol/src/todos/taskResourceClientV1.ts'],
        ['AgentModelsProbeObservationSchema', 'apps/ui/sources/sync/domains/models/parsePreflightModelListFromProbeModelsResult.ts'],
    ];
    console.info(`Home answer discovery: ${answers.length} schemas in ${discoveryMs} ms`);
    // Observe registrations during imports and lazy resolution. Every call uses the real policy.
    for (const [name, entry] of Object.entries(exactAnswers)) {
        // CX112 owns the Team credential page and its exact parts.
        if (name === 'TeamCredentialResourcePageV1Schema') continue;
        expect.soft(entry.letter ?? '', name).toMatch(/^[ABCDE]$/);
        expect.soft(entry.reason.trim(), name).not.toBe('');
    }
    const registrations = vi.spyOn(policy, 'exactAnswerPart');
    try {
        const { AccountEncryptionModeResponseSchema, AccountScopedResealCompletionResponseSchema } = await import('../account/encryptionMode.js');
        const { ExternalOAuthParamsResponseSchema } = await import('../auth/externalOAuth.js');
        const { AccountRefreshCredentialResponseV1Schema, AccountRefreshCredentialErrorV1Schema } = await import('../auth/refreshCredential.js');
        const { ConnectedAccountAttemptResponseSchema } = await import('../connect/connectedAccountDaemonRpcV1.js');
        const { CapabilitiesSchema } = await import('../features/payload/capabilities/capabilitiesSchema.js');
        const { GuestCliIdentityV1Schema } = await import('../features/payload/capabilities/guestCliIdentityV1.js');
        const { QualifiedConnectedAccountRefreshLeaseResponseV4AnswerSchema } = await import('../connect/qualifiedConnectedAccountsV4.js');
        const { RequesterSignInRenewalsResponseV1Schema } = await import('../deployments/machineSessionSecretGrantV1.js');
        const { UserRecipientEnvelopeResponseSchema } = await import('../social/friends.js');
        const user = {
            id: 'target', firstName: 'Target', lastName: null, avatar: null, username: 'target',
            bio: null, status: 'none', publicKey: null, recipientEnvelopeReadiness: { status: 'available' },
        };
        const readUser = (readiness: unknown) =>
            UserRecipientEnvelopeResponseSchema.safeParse({ user: { ...user, recipientEnvelopeReadiness: readiness } });
        expect.soft(readUser(addField(user.recipientEnvelopeReadiness, []))).toEqual(readUser(user.recipientEnvelopeReadiness));
        expect.soft(readUser({ status: 'future-status' }).success).toBe(false);
        const completion = { accountScopedResealComplete: true };
        expect.soft(AccountScopedResealCompletionResponseSchema.safeParse(addField(completion, []))).toEqual({ success: true, data: completion });
        expect.soft(AccountScopedResealCompletionResponseSchema.safeParse({ accountScopedResealComplete: 'future-status' }).success).toBe(false);
        const renewals = { sessions: [{ sessionId: 'session', restoredAt: 123 }] };
        expect.soft(RequesterSignInRenewalsResponseV1Schema.safeParse(addField(renewals, ['sessions', 0]))).toEqual({ success: true, data: renewals });
        expect.soft(RequesterSignInRenewalsResponseV1Schema.safeParse({ sessions: [{ sessionId: 'session' }] }).success).toBe(false);
        const attempt = { status: 'awaitingOAuth', attemptId: 'attempt', callbackUrl: 'https://auth.example.invalid/' };
        expect.soft(ConnectedAccountAttemptResponseSchema.safeParse({
            ...attempt, newCallbackData: 'fixture', newSecretData: 'fixture',
        })).toEqual({ success: true, data: attempt });
        expect.soft(ConnectedAccountAttemptResponseSchema.safeParse({ ...attempt, status: 'future-status' }).success).toBe(false);
        const guest = { source: 'public-release', line: '0.3', channel: 'stable' };
        expect.soft(CapabilitiesSchema.parse({ guestCli: addField(guest, []) }).guestCli).toEqual(guest);
        expect.soft(CapabilitiesSchema.parse({ guestCli: { ...guest, source: 'future-source' } }).guestCli).toBeUndefined();
        expect.soft(GuestCliIdentityV1Schema.safeParse(addField(guest, [])).success).toBe(false);
        const lease = { acquired: false, leaseUntil: 123, ownerId: 'owner', credentialRevision: 'csr_fixture-revision-value' };
        expect.soft(QualifiedConnectedAccountRefreshLeaseResponseV4AnswerSchema.safeParse(addField(lease, []))).toEqual({ success: true, data: lease });
        const mode = { mode: 'e2ee', updatedAt: 123 };
        expect.soft(AccountEncryptionModeResponseSchema.safeParse(addField(mode, []))).toEqual({ success: true, data: mode });
        for (const invalid of [{ updatedAt: 123 }, { ...mode, mode: 'future-mode' }]) {
            expect.soft(AccountEncryptionModeResponseSchema.safeParse(addField(invalid, [])).success).toBe(false);
        }
        const teamOauth = { url: 'https://auth.example.invalid/', purpose: 'team_admission', teamId: 'team', admissionReference: 'ref' };
        expect.soft(ExternalOAuthParamsResponseSchema.safeParse(addField(teamOauth, []))).toEqual({ success: true, data: teamOauth });
        for (const invalid of [
            { url: teamOauth.url, purpose: teamOauth.purpose },
            { ...teamOauth, purpose: 'future-purpose' },
        ]) {
            expect.soft(ExternalOAuthParamsResponseSchema.safeParse(addField(invalid, [])).success).toBe(false);
        }
        const refresh = { token: 'access-token-fixture', refreshCredential: 'refresh-credential-fixture' };
        expect.soft(AccountRefreshCredentialResponseV1Schema.safeParse(addField(refresh, []))).toEqual({ success: true, data: refresh });
        expect.soft(AccountRefreshCredentialErrorV1Schema.safeParse(addField({ error: 'invalid_refresh_credential' }, [])).success).toBe(false);
        for (const reader of requiredReaders) expect.soft(discovered).toContainEqual(reader);
        expect.soft(discovered).not.toContainEqual([
            'ManagedIdentityProviderCreateInputV1Schema',
            'apps/ui/sources/components/settings/home/identity/managedIdentityProviderClient.ts',
        ]);
        // Load these only now: the spy above must see every exact part they register.
        const { executionAuthorization } = await import('../../testkit/homeAnswers/fixtures.js');
        const {
            ExternalActionDaemonDispatchRequestSchema,
            ExternalActionExecutionAuthorizationAnswerV1Schema,
            ExternalActionExecutionAuthorizationRequestV1Schema,
        } = await import('../actions/externalActionApi.js');
        const binding = executionAuthorization.binding;
        const envelope = { v: 1, requestId: binding.requestId, target: binding.target, input: { sessionId: binding.target.sessionId } };
        const mint = { v: 1, machineId: binding.machineId, envelope };
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(mint).success).toBe(true);
        expect(ExternalActionExecutionAuthorizationRequestV1Schema.safeParse(addField(mint, [])).success).toBe(false);
        const dispatch = {
            actionId: binding.actionId,
            envelope,
            principal: { accountId: binding.accountId, authority: 'present_user', authentication: binding.authentication },
            placement: { machineId: binding.machineId, target: { kind: 'machine', machineId: binding.machineId } },
            executionAuthorization,
        };
        expect(ExternalActionDaemonDispatchRequestSchema.safeParse(dispatch).success).toBe(true);
        expect(ExternalActionDaemonDispatchRequestSchema.safeParse(addField(dispatch, ['executionAuthorization'])).success).toBe(false);
        expect(ExternalActionExecutionAuthorizationAnswerV1Schema.safeParse(addField(executionAuthorization, [])).success).toBe(true);
        await checkAnswers(answers, started, discoveryMs, registrations);
    } finally {
        registrations.mockRestore();
    }
}, 180_000);

async function checkAnswers(
    answers: Awaited<ReturnType<typeof discoverHomeAnswers>>,
    started: number,
    discoveryMs: number,
    registrations: { mock: { results: readonly { type: string; value: unknown }[] } },
): Promise<void> {
    const { examples, overlappingMembers } = await import('../../testkit/homeAnswers/fixtures.js');
    const exactSchemas = new WeakSet<core.$ZodType>();
    let registrationCursor = 0;
    function isExact(schema: core.$ZodType): boolean {
        void schema._zod;
        const results = registrations.mock.results;
        while (registrationCursor < results.length) {
            const result = results[registrationCursor++];
            if (result.type === 'return' && isZod(result.value)) exactSchemas.add(result.value);
        }
        return exactSchemas.has(schema) || exactSchemas.has(getResolvedLazyDefinitionValue(schema));
    }
    const readSourceFixtures = sourceFixtureReader();
    const failures: string[] = [];
    const memberNotes: string[] = [];
    const refusals = new Map<string, string>();
    const audit = process.env.HAPPIER_HOME_ANSWER_AUDIT === '1';
    const handwritten = new Set<string>();
    const uncheckedExact = new Map(Object.entries(exactAnswers).map(([name, entry]) =>
        [name, new Set(entry.parts ?? ['$'])]));
    const unvisitedDirectorySites = new Set(['$', '$.homes[]']);
    let checked = 0;
    let probes = 0;
    let exact = 0;
    let withoutExamples = 0;
    let incompatible = 0;
    let externalParsers = 0;
    let unionMembers = 0;
    let unionMembersProbed = 0;
    let unionRootProbes = 0;
    let unionNestedProbes = 0;
    let unionRowProbes = 0;

    const paths = new Set(answers.flatMap(answer => [answer.module, ...answer.uses.flatMap(use => use.reader ? [use.reader.module] : [])]));
    const modules = new Map([...paths].map(module => [module, import(/* @vite-ignore */ pathToFileURL(module).href).then(
        (exports: Record<string, unknown>) => ({ exports }),
        (error: unknown) => ({ error }),
    )]));
    async function exported(module: string, name: string): Promise<unknown> {
        const result = await modules.get(module)!;
        if ('error' in result) throw result.error;
        return result.exports[name];
    }

    for (const { module, name, uses, actionOutput } of answers) {
        const file = relative(repository, module);
        const registeredExact = exactAnswers[name]?.file === file ? exactAnswers[name] : undefined;
        const readers = new Map<string, Use[]>();
        for (const use of uses) {
            const key = readerKey(use);
            const group = readers.get(key) ?? [];
            group.push(use);
            readers.set(key, group);
        }
        let noExample = false;
        let hasRegression = false;
        let hasProbe = false;
        for (const group of readers.values()) {
            const use = group[0];
            const namedExact = use.parts?.length ? undefined : registeredExact;
            const httpBoundary = group.some(site => site.transport === 'http');
            const problems = new Set<string>();
            try {
                const candidate = !actionOutput ? await exported(module, name) : actionOutput.map
                    ? (await exported(module, actionOutput.specs) as Readonly<Record<string, unknown>>)[actionOutput.id]
                    : (await exported(module, actionOutput.specs) as readonly { id: string; outputSchema: unknown }[])
                        .find(spec => spec.id === actionOutput.id)?.outputSchema;
                const native = isZod(candidate);
                const neutral = !native && hasReader(candidate) && 'jsonSchema' in candidate ? candidate : undefined;
                if (!native && !neutral) throw new Error('export has no recognized schema definition');
                const shape = native ? candidate : fromJSONSchema(neutral!.jsonSchema as Parameters<typeof fromJSONSchema>[0]);
                if (neutral) externalParsers++;
                const def = (shape as core.$ZodTypes)._zod.def;
                let schema = use.member === undefined ? shape : def.type === 'union' ? def.options[use.member] : undefined;
                for (const part of use.parts ?? []) schema = schema && schemaPart(schema, part);
                if (!schema) throw new Error('could not find the extracted answer schema');
                const readerSchema = schema;
                let read: Read = value => neutral ? neutral.safeParse(value) : core.safeParse(readerSchema, value);
                if (use.reader) {
                    const shared = await exported(use.reader.module, use.reader.name);
                    if (isZod(shared)) read = value => core.safeParse(shared, value);
                    else if (hasReader(shared)) read = value => shared.safeParse(value);
                    else if (typeof shared === 'function') read = value => {
                        const data: unknown = shared(value);
                        return data == null ? { success: false } : { success: true, data };
                    };
                    else if (shared && typeof shared === 'object' && 'parse' in shared && typeof shared.parse === 'function') {
                        const parse = shared.parse;
                        read = value => {
                            try { return { success: true, data: parse.call(shared, value) }; }
                            catch (error) {
                                if (error instanceof core.$ZodError) return { success: false };
                                throw error;
                            }
                        };
                    } else throw new Error(`reader ${use.reader.name} is not callable`);
                } else if (use.wrapped) {
                    read = policy.answerReader(schema as ZodMiniType).safeParse;
                }

                const members = answerMembers(schema, isExact);
                const isUnion = members.length > 1;
                if (isUnion) unionMembers += members.length;
                for (const [index, { member, exact: exactMember }] of members.entries()) {
                    let memberProbed = false;
                    const memberName = `member ${index + 1}`;
                    const earlierMembers = native && isUnion ? members.slice(0, index) : [];
                    const baselines = new Map<unknown, Result>();
                    const usable = (value: unknown) => {
                        if (earlierMembers.some(option => core.safeParse(option.member, value).success)) return false;
                        const baseline = read(value);
                        if (baseline.success) baselines.set(value, baseline);
                        return baseline.success;
                    };
                    let generated = validExample(member, usable);
                    if (generated && namedExact?.omittableRows) {
                        // A manifest published by Home has already passed admission. The
                        // generator can reuse ids that load mode then resolves as duplicates.
                        const normalized = baselines.get(generated.value);
                        if (normalized?.success && usable(normalized.data)) generated = { value: normalized.data };
                    }
                    const hand = (examples[name] ?? []).filter(value => core.safeParse(member, value).success && usable(value));
                    const reused = generated ?? fixtureExample(member, await readSourceFixtures(module), usable);
                    const fixture = reused ?? fixtureExample(member, examples[name] ?? [], usable);
                    if (!fixture) {
                        const exemplar = native && isUnion ? validExample(member) : undefined;
                        const selected = exemplar ? members.findIndex(option => core.safeParse(option.member, exemplar.value).success) : -1;
                        if (exemplar && selected >= 0 && selected < index) {
                            const earlier = core.safeParse(members[selected].member, exemplar.value);
                            const later = core.safeParse(member, exemplar.value);
                            const same = earlier.success && later.success && isDeepStrictEqual(earlier.data, later.data);
                            const overlap = overlappingMembers[name]?.[index + 1];
                            if (same && overlap) {
                                memberNotes.push(`${name} ${memberName} (${use.file}): ${overlap} (member ${selected + 1})`);
                                continue;
                            }
                            problems.add(`${memberName} clean example selects member ${selected + 1} with ${same ? 'the same' : 'different'} parsed values`);
                        } else {
                            problems.add(`${memberName} has no valid example for the full reader`);
                        }
                        noExample = true;
                        continue;
                    }
                    const inputs = [fixture.value, ...hand.filter(value => !isDeepStrictEqual(value, fixture.value))];
                    if (!reused || hand.length > 0) handwritten.add(`${module}:${name}`);
                    for (const value of inputs) {
                        const baseline = baselines.get(value);
                        if (!baseline?.success) throw new Error(`${memberName} has no clean reading`);
                        // Clean inputs must select the intended member; the mutated input must
                        // preserve the full output, including member-specific fields and values.
                        const seen = new Set<string>();
                        for (const site of objectSites(member, value, isExact, [], exactMember ? { schema: exactMember, value, path: [] } : undefined)) {
                            const location = objectPath(site.path);
                            const key = JSON.stringify(site.path);
                            if (seen.has(key)) continue;
                            seen.add(key);
                            if (name === 'AccountDirectoryHomesResponseV1Schema') unvisitedDirectorySites.delete(location);
                            const within = (part: string) => location === part
                                || location.startsWith(`${part}.`) || location.startsWith(`${part}[]`);
                            const listedExact = namedExact?.parts
                                ? namedExact.parts.some(part => location === part || (site.strict && within(part)))
                                : Boolean(namedExact && !use.reader && !use.wrapped && site.strict
                                    && !namedExact.additiveParts?.some(within));
                            const nativeRefusal = site.exact && !core.safeParse(site.exact.schema,
                                addField(site.exact.value, site.path.slice(site.exact.path.length))).success;
                            // A marker preserves strict parsing. It does not record why an
                            // HTTP answer's whole member needs to refuse additive fields.
                            if (httpBoundary && location === '$' && nativeRefusal && !listedExact) {
                                problems.add(`${memberName} ${location} has an exact HTTP answer without a documented reason`);
                                hasRegression = true;
                            }
                            const expectsRefusal = listedExact || nativeRefusal;
                            hasProbe = true;
                            memberProbed = true;
                            probes++;
                            if (isUnion) {
                                if (location === '$') unionRootProbes++;
                                else if (typeof site.path.at(-1) === 'number') unionRowProbes++;
                                else unionNestedProbes++;
                            }
                            const probe = read(addField(value, site.path));
                            if (audit && !probe.success) {
                                for (const site of group) {
                                    if (site.transport === 'definition') continue;
                                    const part = (site.parts ?? []).map(item => typeof item === 'string' ? item
                                        : 'field' in item ? item.field : `option[${item.option}]`).join('.');
                                    const label = part ? `${name}.${part}` : name;
                                    const key = [site.file, label, site.transport].join('\t');
                                    const previous = refusals.get(key);
                                    const reason = !expectsRefusal ? 'unlisted' : listedExact && namedExact
                                        ? namedExact.reason : 'declared exact at the answer boundary';
                                    refusals.set(key, previous === 'unlisted' || reason === 'unlisted' ? 'unlisted' : previous ?? reason);
                                }
                            }
                            if (expectsRefusal) {
                                if (probe.success) {
                                    problems.add(`${memberName} ${location} accepted an extra field at an exact boundary`);
                                    hasRegression = true;
                                } else {
                                    if (listedExact) uncheckedExact.get(name)?.delete(location);
                                    exact++;
                                }
                                continue;
                            }
                            const observed = probe.success && site.preservesUnknown ? withoutAddedField(probe.data)
                                : probe.success ? probe.data : undefined;
                            const omitsUnsupportedRow = probe.success && namedExact?.omittableRows?.includes(location)
                                && isDeepStrictEqual(observed, omitRow(baseline.data, site.path));
                            if (!probe.success || (!isDeepStrictEqual(observed, baseline.data) && !omitsUnsupportedRow)) {
                                problems.add(`${memberName} ${location} ${probe.success ? 'changed the selected member or its parsed values' : 'refused the extra field'}`);
                                hasRegression = true;
                            }
                        }
                    }
                    if (isUnion) {
                        if (memberProbed) unionMembersProbed++;
                        else memberNotes.push(`${name} ${memberName} (${use.file}): the valid input has no object, nested object, or row to extend`);
                    }
                }
            } catch (error) {
                noExample = true;
                problems.add(`could not exercise the answer: ${error instanceof Error ? error.message : String(error)}`);
            }
            if (problems.size) {
                const sites = group.map(item => item.file).join(', ');
                failures.push(`${name} in ${file} (${sites}${use.reader ? ` via ${use.reader.name}` : ''}): ${[...problems].join('; ')}`);
            }
        }
        if (hasProbe) checked++;
        if (noExample) withoutExamples++;
        if (hasRegression) incompatible++;
    }

    for (const [name, paths] of uncheckedExact) {
        const { file, reason } = exactAnswers[name];
        for (const path of paths) {
            failures.push(`${name} in ${file}: exact exception at ${path} never refused an added field (${reason})`);
        }
    }
    for (const location of unvisitedDirectorySites) failures.push(`No AccountDirectoryHomesResponseV1Schema probe at ${location}`);
    const summary = `Home answers: ${answers.length} discovered, ${checked} probed, ${probes} added-field probes, ${incompatible} incompatible, ${withoutExamples} need examples, ${unionMembersProbed}/${unionMembers} union members probed (${unionRootProbes} root, ${unionNestedProbes} nested, ${unionRowProbes} row probes), ${exact} exact refusals, ${externalParsers} neutral readers, ${handwritten.size} schemas with handwritten examples (${Math.round(performance.now() - started)} ms, ${discoveryMs} ms discovery)`;
    if (audit) {
        const rows = [...refusals].sort(([left], [right]) => left.localeCompare(right));
        console.info(rows.map(([row, reason]) => `HOME_ANSWER_REFUSAL\t${row}\t${reason}`).join('\n'));
    }
    console.info(summary);
    if (memberNotes.length) console.info(memberNotes.join('\n'));
    if (checked === 0 || failures.length > 0) throw new Error(`${summary}\n${failures.join('\n')}`);
}
