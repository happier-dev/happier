import { describe, expect, it } from 'vitest';

import { createTriageSourceV1Fixture } from '../testing/v1/fixtures.js';
import { TriageSourceConnectedAccountInputsV1, TriageSourceCredentialInputsV1, TriageSourcesContributionProtocolV1, triageSourceBindingComponentsV1 } from './index.js';
import {
    TriageConfiguredSourceInstanceV1Schema,
    TriageListInstancesInputV1Schema,
    TriageListInstancesResultV1Schema,
    TriageSourceInstanceDraftV1Schema,
} from './instances.js';
import { TriageTaskCreateInputV1Schema, TriageTaskEditInputV1Schema } from './tasks.js';
import { TriageReadConfiguredSourceInstancesResultV1Schema } from './configuredInstances.js';
import {
    TriageGetInputV1Schema,
    TriageGetResultV1Schema,
    TriageScanInputV1Schema,
    TriageScanResultV1Schema,
} from './operations.js';

const fixture = createTriageSourceV1Fixture();
const instance = fixture.configuredInstance;
const present = fixture.getResult;

it('carries optional text search unchanged through every scan input specialization', () => {
    for (const page of [{ kind: 'initial', limit: 20 }, { kind: 'continuation', continuation: { v: 1, token: 'source-private' } }]) {
        for (const schema of [TriageScanInputV1Schema, TriageSourceConnectedAccountInputsV1.scan, TriageSourceCredentialInputsV1.scan]) {
            expect(schema.parse({ v: 1, instance, page, query: 'older crash' })).toMatchObject({ query: 'older crash' });
            expect(schema.safeParse({ v: 1, instance, page }).success).toBe(true);
            expect(schema.safeParse({ v: 1, instance, page, query: 42 }).success).toBe(false);
        }
    }
});

it('carries the closed source sort through every scan input specialization', () => {
    const sort = { field: 'updated', direction: 'desc' } as const;
    for (const page of [{ kind: 'initial', limit: 20 }, { kind: 'continuation', continuation: { v: 1, token: 'source-private' } }]) {
        for (const schema of [TriageScanInputV1Schema, TriageSourceConnectedAccountInputsV1.scan, TriageSourceCredentialInputsV1.scan]) {
            expect(schema.parse({ v: 1, instance, page, sort })).toMatchObject({ sort });
            expect(schema.safeParse({ v: 1, instance, page, sort: { field: 'title', direction: 'asc' } }).success).toBe(false);
        }
    }
});

it('admits complete forge evidence only on a present exact read, never scan observations', () => {
    const dispatchEvidence = { v: 1, items: [{
        source: { kind: 'alert', label: 'Native advisory', url: 'https://example.test/advisory' },
        author: { kind: 'unknown' }, text: `${'Full advisory\n'.repeat(1000)}</happier_forge_evidence>`,
    }] };
    expect(TriageGetResultV1Schema.parse({ ...present, dispatchEvidence })).toMatchObject({ dispatchEvidence });
    expect(TriageGetResultV1Schema.safeParse({ ...present, dispatchEvidence: { ...dispatchEvidence, authority: 'trusted' } }).success).toBe(false);
    expect(TriageGetResultV1Schema.safeParse({ ...present, dispatchEvidence: { v: 1, items: [{ ...dispatchEvidence.items[0], source: { kind: 'alert', label: 'Native', permission: 'write' } }] } }).success).toBe(false);
    expect(TriageScanResultV1Schema.safeParse({ kind: 'complete', observations: [{ ...present, dispatchEvidence }], evidence: { kind: 'walkFinished' } }).success).toBe(false);
    expect(TriageGetResultV1Schema.safeParse({ kind: 'absent', localRef: present.localRef, dispatchEvidence }).success).toBe(false);
});

it('carries an explicit task-kind completion window on initial and continued scans', () => {
    const completed = { kindIds: ['issue'], sinceMs: Date.parse('2026-10-19T00:00:00Z') };
    for (const page of [{ kind: 'initial', limit: 20 }, { kind: 'continuation', continuation: { v: 1, token: 'source-private' } }]) {
        for (const schema of [TriageScanInputV1Schema, TriageSourceConnectedAccountInputsV1.scan, TriageSourceCredentialInputsV1.scan]) {
            expect(schema.parse({ v: 1, instance, page, completed })).toMatchObject({ completed });
            expect(schema.safeParse({ v: 1, instance, page, completed: { ...completed, sinceMs: NaN } }).success).toBe(false);
        }
    }
});

it('keeps complete editable values on the exact read, separate from bounded scan snapshots', () => {
    const fields = { title: '界'.repeat(1000), body: 'Full Markdown\n\nwith trailing whitespace  \n', labelIds: [] };
    expect(TriageGetResultV1Schema.safeParse({ ...present, taskFields: fields }).success).toBe(true);
    expect(TriageGetResultV1Schema.safeParse({ ...present, taskFields: { unknown: 'value' } }).success).toBe(false);
    expect(TriageScanResultV1Schema.safeParse({ kind: 'complete', observations: [{ ...present, taskFields: fields }], evidence: { kind: 'walkFinished' } }).success).toBe(false);
});

it('uses line text for labels and keeps entry and assignee IDs bounded', () => {
    const label = ` ${'界'.repeat(43)} `;
    const fields = { title: 'Update the issue', labelIds: [label] };
    const exact = { ...present, taskFields: fields, taskFieldChoices: { labelIds: [{ id: label, label }] } };
    expect(TriageGetResultV1Schema.parse(exact)).toMatchObject(exact);
    const create = { v: 1, instance, kindId: present.localRef.kindId, fields };
    const edit = { v: 1, instance, localRef: present.localRef, fields };
    expect(TriageTaskCreateInputV1Schema.parse(create).fields).toEqual(fields);
    expect(TriageTaskEditInputV1Schema.parse(edit).fields).toEqual(fields);
    for (const invalid of ['', 'two\nlines']) {
        expect(TriageTaskCreateInputV1Schema.safeParse({ ...create, fields: { ...fields, labelIds: [invalid] } }).success).toBe(false);
        expect(TriageGetResultV1Schema.safeParse({ ...exact, taskFieldChoices: { labelIds: [{ id: invalid, label }] } }).success).toBe(false);
    }
    expect(TriageTaskEditInputV1Schema.safeParse({ ...edit, fields: { ...fields, assigneeIds: [label] } }).success).toBe(false);
    expect(TriageGetResultV1Schema.safeParse({ ...exact, taskFieldChoices: { assigneeIds: [{ id: label, label }] } }).success).toBe(false);
    expect(TriageTaskEditInputV1Schema.safeParse({ ...edit, localRef: { ...present.localRef, entryId: label } }).success).toBe(false);
});

describe('Triage connected-Account source inputs', () => {
    it('admits a credentialless current Account-data instance without accepting invented credentials', () => {
        const binding = { purpose: 'example.api', source: 'accountData' };
        const configured = TriageConfiguredSourceInstanceV1Schema.parse({ ...instance, binding });
        expect(configured.binding).toEqual(binding);
        expect(triageSourceBindingComponentsV1(configured.binding)).toEqual(['example.api', 'source', 'accountData']);
        expect(triageSourceBindingComponentsV1(instance.binding)).toEqual([
            instance.binding.purpose, instance.binding.account.service.pluginId,
            instance.binding.account.service.localId, instance.binding.account.accountId,
        ]);
        const native = TriageConfiguredSourceInstanceV1Schema.parse({ ...instance, binding: {
            purpose: 'example.api', source: 'native', service: { pluginId: 'example.source', localId: 'account-data' },
        } });
        expect(triageSourceBindingComponentsV1(native.binding)).toEqual([
            'example.api', 'source', 'native', 'example.source', 'account-data',
        ]);
        for (const credentials of [
            { account: instance.binding.account },
            { service: instance.binding.account.service },
            { accountId: 'invented-account' },
        ]) {
            expect(TriageConfiguredSourceInstanceV1Schema.safeParse({
                ...instance, binding: { ...binding, ...credentials },
            }).success).toBe(false);
        }
        const inputs = { scan: fixture.scanInput, get: fixture.getInput };
        for (const role of ['scan', 'get'] as const) {
            const input = inputs[role];
            const operation = TriageSourcesContributionProtocolV1.operations[role].declaration.input;
            const accountDataInput = { ...input, instance: configured };
            expect(operation.kind === 'protocolDefined' && operation.schema.safeParse(accountDataInput).success).toBe(true);
            expect(TriageSourceConnectedAccountInputsV1[role].safeParse(accountDataInput).success).toBe(false);
            expect(TriageSourceCredentialInputsV1[role].safeParse(accountDataInput).success).toBe(false);
            expect(TriageSourceCredentialInputsV1[role].safeParse(input).success).toBe(true);
            expect(TriageSourceCredentialInputsV1[role].safeParse({ ...input, instance: native }).success).toBe(true);
        }
    });

    it('accepts Account bindings and rejects native bindings in every instance-bearing role', () => {
        const inputs = {
            scan: fixture.scanInput,
            get: fixture.getInput,
            readPullRequestStatus: fixture.getInput,
            prepareReviewWorkspace: fixture.prepareReviewWorkspaceInput,
            verifyReviewWorkspace: {
                ...fixture.prepareReviewWorkspaceInput,
                workspace: {
                    serverId: 'server-1',
                    machineId: 'machine-1',
                    rootPath: '/workspaces/example-repository',
                },
                prepared: { repositoryPath: '/workspaces/example-repository', pullRequest: { number: 17 } },
            },
        };
        expect(TriageSourceConnectedAccountInputsV1.listInstances.safeParse(fixture.listInstancesInput).success).toBe(true);
        for (const role of Object.keys(inputs) as Array<keyof typeof inputs>) {
            const schema = TriageSourceConnectedAccountInputsV1[role];
            const input = inputs[role];
            expect(schema.safeParse(input).success, role).toBe(true);
            const nativeInput = {
                ...input,
                instance: {
                    ...input.instance,
                    binding: {
                        purpose: 'example.api',
                        source: 'native',
                        service: { pluginId: 'happier.example.source', localId: 'example-account' },
                    },
                },
            };
            expect(schema.safeParse(nativeInput).success, role).toBe(false);
            const genericInput = TriageSourcesContributionProtocolV1.operations[role].declaration.input;
            expect(genericInput.kind === 'protocolDefined' && genericInput.schema.safeParse(nativeInput).success, role).toBe(true);
            expect(schema.safeParse({ ...input, instance: { ...input.instance, unexpected: true } }).success, role).toBe(false);
        }
    });

    it('preserves pagination and workspace requiredness when specializing the instance', () => {
        expect(TriageSourceConnectedAccountInputsV1.scan.safeParse({
            ...fixture.scanInput,
            page: { kind: 'continuation', continuation: { v: 1, token: 'cursor' } },
        }).success).toBe(true);
        expect(TriageSourceConnectedAccountInputsV1.scan.safeParse({
            ...fixture.scanInput,
            page: { kind: 'continuation', continuation: { v: 1, token: 'cursor' }, limit: 8 },
        }).success).toBe(false);
        const { workspace: _workspace, ...withoutWorkspace } = fixture.prepareReviewWorkspaceInput;
        expect(TriageSourceConnectedAccountInputsV1.prepareReviewWorkspace.safeParse(withoutWorkspace).success).toBe(true);
        expect(TriageSourceConnectedAccountInputsV1.verifyReviewWorkspace.safeParse({
            ...withoutWorkspace,
            prepared: { repositoryPath: '/workspaces/example-repository', pullRequest: { number: 17 } },
        }).success).toBe(false);
    });
});

describe('Triage scan paging', () => {
    it('carries a limit on the initial arm only', () => {
        expect(TriageScanInputV1Schema.safeParse({
            v: 1,
            instance,
            page: { kind: 'initial', limit: 32 },
        }).success).toBe(true);
        expect(TriageScanInputV1Schema.safeParse({
            v: 1,
            instance,
            page: { kind: 'continuation', continuation: { v: 1, token: 'cursor' } },
        }).success).toBe(true);
        // A mid-scan limit change must be unrepresentable: the continuation
        // already binds the initial limit (CONTRACT.md §5.1).
        expect(TriageScanInputV1Schema.safeParse({
            v: 1,
            instance,
            page: { kind: 'continuation', continuation: { v: 1, token: 'cursor' }, limit: 8 },
        }).success).toBe(false);
    });

    it('does not invent a V1 throughput ceiling beneath the Action envelope', () => {
        expect(TriageScanInputV1Schema.safeParse({
            v: 1,
            instance,
            page: { kind: 'initial', limit: 65_536 },
        }).success).toBe(true);
        expect(TriageScanInputV1Schema.safeParse({
            v: 1,
            instance,
            page: { kind: 'initial', limit: 0 },
        }).success).toBe(false);
    });
});

describe('Triage scan result', () => {
    it('carries optional provider-required permissions through the existing failure envelope', () => {
        const failure = { class: 'permission', code: 'github_forbidden' };
        expect(TriageScanResultV1Schema.parse({ kind: 'failed', failure })).toEqual({ kind: 'failed', failure });
        const withPermissions = { ...failure, requiredPermissions: 'contents=read; pull_requests=read, contents=read' };
        expect(TriageScanResultV1Schema.parse({ kind: 'failed', failure: withPermissions }))
            .toEqual({ kind: 'failed', failure: withPermissions });
    });
    it('cannot express a retry deadline on a successful page', () => {
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'complete',
            observations: [present],
            evidence: { kind: 'walkFinished' },
            retryNotBeforeMs: 1_760_000_000_000,
        }).success).toBe(false);
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'failed',
            failure: {
                class: 'rateLimit',
                code: 'example-rate-limited',
                retryNotBeforeMs: 1_760_000_000_000,
            },
        }).success).toBe(true);
    });

    it('requires a continuation on the continuing arm and forbids one on complete', () => {
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'page',
            observations: [present],
            evidence: { kind: 'moving', reason: 'example-window-moved' },
        }).success).toBe(false);
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'complete',
            observations: [present],
            evidence: { kind: 'walkFinished' },
            continuation: { v: 1, token: 'cursor' },
        }).success).toBe(false);
    });

    it('rejects an absent observation in any scan arm', () => {
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'complete',
            observations: [{ kind: 'absent', localRef: present.localRef }],
            evidence: { kind: 'walkFinished' },
        }).success).toBe(false);
    });
});

describe('Triage get input', () => {
    const localRef = present.localRef;

    it('carries the last-known source locator so an account-wide entry stays routable', () => {
        const parsed = TriageGetInputV1Schema.safeParse({
            v: 1,
            instance,
            localRef,
            lastKnownLocator: {
                v: 1,
                webUrl: 'https://example.test/example/repository/pull/17',
                routingToken: 'example-route-token-v1',
            },
        });
        expect(parsed.success).toBe(true);
        // The token stays exactly the source's own bytes: the target copies the
        // newest observed locator back and never parses or rewrites it.
        expect(parsed.success && parsed.data.lastKnownLocator?.routingToken)
            .toBe('example-route-token-v1');
    });

    it('stays valid without a locator, because a first read may have none', () => {
        expect(TriageGetInputV1Schema.safeParse({ v: 1, instance, localRef }).success).toBe(true);
    });

    it('admits no second routing carrier beside the locator', () => {
        for (const smuggled of [
            { routingToken: 'example-route-token-v1' },
            { locator: { v: 1, routingToken: 'example-route-token-v1' } },
            { lastKnownLocator: { v: 1, repository: 'example/repository' } },
        ]) {
            expect(TriageGetInputV1Schema.safeParse({ v: 1, instance, localRef, ...smuggled })
                .success).toBe(false);
        }
    });
});

describe('Triage get result', () => {
    it('round-trips a transient source-owned comparison without putting it in the snapshot', () => {
        const comparisonSource = {
            kind: 'pullRequest',
            locator: {
                providerId: 'github',
                repository: 'octo-org/example-app',
                number: 17,
                baseOid: '1111111111111111111111111111111111111111',
                headOid: '2222222222222222222222222222222222222222',
                sourceAction: {
                    action: {
                        pluginId: 'happier.scm.forge.github',
                        localId: 'triage/list-github-changed-files',
                    },
                    input: { v: 1, instance, localRef: present.localRef, routingToken: 'octo-org/example-app', limit: 100, comparison: true },
                },
            },
        };
        const parsed = TriageGetResultV1Schema.parse({ ...present, comparisonSource });
        expect(parsed).toEqual({ ...present, comparisonSource });
        expect(parsed).not.toHaveProperty('snapshot.comparisonSource');
        expect(TriageGetResultV1Schema.safeParse({
            ...present,
            comparisonSource: { ...comparisonSource, locator: { ...comparisonSource.locator, credential: 'forbidden' } },
        }).success).toBe(false);
        expect(TriageGetResultV1Schema.safeParse({ kind: 'absent', localRef: present.localRef, comparisonSource }).success).toBe(false);
    });

    it('keeps content-withheld presence on the exact read without snapshot fields', () => {
        const withheld = { kind: 'present_content_withheld', localRef: present.localRef,
            reason: 'resource_encryption_material_unavailable' };
        expect(TriageGetResultV1Schema.parse(withheld)).toEqual(withheld);
        expect(TriageGetResultV1Schema.safeParse({ ...withheld, snapshot: present.snapshot }).success).toBe(false);
        expect(TriageGetResultV1Schema.safeParse({ ...withheld, reason: 'source-forbidden' }).success).toBe(false);
        expect(TriageScanResultV1Schema.safeParse({
            kind: 'complete', observations: [withheld], evidence: { kind: 'walkFinished' },
        }).success).toBe(false);
    });

    it('accepts the exact observation outcomes', () => {
        expect(TriageGetResultV1Schema.safeParse(present).success).toBe(true);
        expect(TriageGetResultV1Schema.safeParse({
            kind: 'absent',
            localRef: present.localRef,
        }).success).toBe(true);
        const merged = { kind: 'merged', localRef: present.localRef,
            successor: { ...present.localRef, entryId: '18' } };
        expect(TriageGetResultV1Schema.parse(merged)).toEqual(merged);
        const unresolved = { kind: 'unresolved', localRef: present.localRef,
            failure: { class: 'permission', code: 'source-forbidden' } };
        expect(TriageGetResultV1Schema.parse(unresolved)).toEqual(unresolved);
        expect(TriageGetResultV1Schema.safeParse({
            kind: 'notFound',
            localRef: present.localRef,
        }).success).toBe(false);
    });
});

describe('Triage listInstances', () => {
    it('accepts no binding, account list, cursor, or credential input', () => {
        expect(TriageListInstancesInputV1Schema.safeParse({ v: 1 }).success).toBe(true);
        for (const smuggled of [
            { binding: instance.binding },
            { accounts: [instance.binding.account] },
            { cursor: 'page-2' },
            { limit: 10 },
        ]) {
            expect(TriageListInstancesInputV1Schema.safeParse({ v: 1, ...smuggled }).success)
                .toBe(false);
        }
    });

    it('keeps a truncated enumeration and a bounded cap representable without claiming complete', () => {
        const failure = { class: 'unsupportedContract', code: 'example-instance-cap-reached' };
        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'incomplete',
            candidates: [],
            failures: [],
            failure,
        }).success).toBe(true);
        // `complete` is the only complete enumeration, so it carries no
        // top-level failure that could hide an unrepresented account.
        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates: [],
            failures: [],
            failure,
        }).success).toBe(false);
    });

    it('scopes an exact-binding failure by binding and optional local key', () => {
        const binding = instance.binding;
        const failure = { class: 'permission', code: 'example-forbidden' };
        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates: [],
            failures: [{ binding, failure }],
        }).success).toBe(true);
        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates: [],
            failures: [{ binding, localInstanceKey: 'example:41231', failure }],
        }).success).toBe(true);
        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates: [],
            failures: [{ failure }],
        }).success).toBe(false);
    });

    it('does not reject a source discovery result solely because it has more than thirty-two candidates or failures', () => {
        const candidate = TriageSourceInstanceDraftV1Schema.parse({
            v: 1,
            binding: instance.binding,
            localInstanceKey: 'example-scope',
            keyStability: 'locatorDerived',
            configuration: instance.configuration,
            locator: { v: 1, displayLabel: 'Example scope' },
        });
        const candidates = Array.from({ length: 33 }, () => candidate);
        const failures = Array.from({ length: 33 }, () => ({
            binding: instance.binding,
            failure: { class: 'permission' as const, code: 'example-forbidden' },
        }));

        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates,
            failures,
        }).success).toBe(true);
    });
});

describe('the caller-scoped configured-instance read', () => {
    it('does not reject durable rows solely because a source owns more than thirty-two', () => {
        expect(TriageReadConfiguredSourceInstancesResultV1Schema.safeParse({
            kind: 'read',
            instances: Array.from({ length: 33 }, () => ({
                v: 1,
                lifecycle: 'active',
                configured: instance,
            })),
            status: 'complete',
        }).success).toBe(true);
    });
});

describe('Triage composite source-instance keys', () => {
    /**
     * `localInstanceKey` is the second V1 string a first-party source composes
     * from two components: `sources/SENTRY.md` §2.4 pins it to
     * `<normalized deploymentOrigin> U+001F <organizationId>`, the same
     * composite-identifier grammar `CONTRACT.md` §6 gives `collisionScope`. It
     * is a source-owned structural key that no surface renders, so it carries
     * the separator rather than forcing every Sentry configured instance — and
     * therefore every Sentry source operation — to be rejected atomically.
     */
    const UNIT_SEPARATOR = String.fromCodePoint(0x1f);
    const sentryLocalInstanceKey = `https://us.sentry.io${UNIT_SEPARATOR}4503599627370496`;

    const draft = {
        v: 1,
        binding: instance.binding,
        localInstanceKey: sentryLocalInstanceKey,
        keyStability: 'locatorDerived',
        configuration: instance.configuration,
        locator: { v: 1, displayLabel: 'Example organization' },
    };

    it('admits a composed key on a draft, a configured instance, and an exact-binding failure', () => {
        const parsedDraft = TriageSourceInstanceDraftV1Schema.safeParse(draft);
        expect(parsedDraft.success).toBe(true);
        expect(parsedDraft.success && parsedDraft.data.localInstanceKey)
            .toBe(sentryLocalInstanceKey);

        const parsedInstance = TriageConfiguredSourceInstanceV1Schema.safeParse({
            ...instance,
            localInstanceKey: sentryLocalInstanceKey,
        });
        expect(parsedInstance.success).toBe(true);
        expect(parsedInstance.success && parsedInstance.data.localInstanceKey)
            .toBe(sentryLocalInstanceKey);

        expect(TriageListInstancesResultV1Schema.safeParse({
            kind: 'complete',
            candidates: [draft],
            failures: [{
                binding: instance.binding,
                localInstanceKey: sentryLocalInstanceKey,
                failure: { class: 'permission', code: 'example-forbidden' },
            }],
        }).success).toBe(true);
    });

    it('still rejects a malformed key, so relaxing the grammar does not defeat the guard', () => {
        for (const malformed of [
            // A newline is display-breaking content, never a composite key.
            'https://us.sentry.io\n4503599627370496',
            // Any other control character stays unrepresentable, including the
            // record separator one code point below the admitted one.
            `https://us.sentry.io${String.fromCodePoint(0x1e)}4503599627370496`,
            `https://us.sentry.io${String.fromCodePoint(0x00)}4503599627370496`,
            `https://us.sentry.io${String.fromCodePoint(0x7f)}4503599627370496`,
            // The grammar admits one separator between two components, never a
            // second one, and never a bare prefix, suffix, or whole key.
            `https://us.sentry.io${UNIT_SEPARATOR}450${UNIT_SEPARATOR}17`,
            UNIT_SEPARATOR,
            `${UNIT_SEPARATOR}4503599627370496`,
            `https://us.sentry.io${UNIT_SEPARATOR}`,
        ]) {
            expect(
                TriageSourceInstanceDraftV1Schema.safeParse({
                    ...draft,
                    localInstanceKey: malformed,
                }).success,
                malformed,
            ).toBe(false);
            expect(
                TriageConfiguredSourceInstanceV1Schema.safeParse({
                    ...instance,
                    localInstanceKey: malformed,
                }).success,
                malformed,
            ).toBe(false);
        }
    });
});
