import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderHook, flushHookEffects, renderScreen } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1 } from '@happier-dev/protocol/teams';
import { PROVIDER_ACTION_INPUT_SCHEMAS_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { describeApprovalActionFields } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { createMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { DEFAULT_PROVIDER_SETTINGS_V1 } from '@happier-dev/protocol/providers/settings/v1';
import { ProviderConnectionsCatalogV1Schema, splitProviderSettingsV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import type { ApprovalFieldsRequest } from './ActionApprovalFieldsCard';

await vi.hoisted(async () => {
    const { installApprovalCommonModuleMocks } = await import('./approvalsTestHelpers');
    installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { readActionApprovalSubject } = await import('./actionApprovalPresentation');
const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
const { resolveApprovalRequestTitle, useApprovalRequestTitle } = await import('./approvalRequestTitle');
const { useApprovalReferenceReading, readApprovalReferenceForConfirmation } = await import('./approvalReferenceReading');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
const { resetTeamActionClientForTests } = await import('@/sync/ops/teams/teamActionClient');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { applySavedSecretCatalogPage, resetSavedSecretCatalogSnapshotsForTests } = await import('@/sync/store/settings/savedSecretCatalogSnapshot');

const actionId = 'providers.binding.status';
const input = { scope: 'account', connectionId: 'pc_approval',
    agentTargetKey: 'agent:happier.agent.codex/codex', modelId: 'gpt-5.6-luna' };
function modelReference(actionArgs: Readonly<Record<string, unknown>>) {
    const row = describeApprovalActionFields({ actionId, actionArgs }).rows.find(candidate => candidate.path === 'modelId');
    if (row?.kind !== 'value') throw new Error('Missing model field');
    return row.reference;
}

describe('Provider approval reference reading', () => {
    beforeEach(async () => {
        standardCleanup();
        resetTeamsSnapshotsForTests();
        resetTeamsDirectoryEngineForTests();
        resetTeamActionClientForTests();
        resetServerFeaturesClientForTests();
        resetSavedSecretCatalogSnapshotsForTests();
        await harness.reset();
    });
    afterEach(() => standardCleanup());

    it('reads a Provider approval computer through its captured Home Machine reference', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://provider-machine-reference.test',
            accountId: 'recipient', serverIdentityId: 'srv_approval' });
        const { storage } = await import('@/sync/domains/state/storage');
        const machine = createMachineFixture({ id: 'machine-provider', metadata: {
            ...createMachineFixture().metadata!, displayName: 'Studio computer',
        } });
        storage.setState({ machineListByServerId: { [home]: [machine] },
            machineListStatusByServerId: { [home]: 'idle' } });
        const fields = describeApprovalActionFields({ actionId, actionArgs: { machineId: machine.id, sessionId: 'session-a' } });
        const field = fields.rows.find(row => row.path === 'machineId');
        if (!field || field.kind !== 'value') throw new Error('Missing computer field');
        const hook = await renderHook(() => useApprovalReferenceReading(field.reference, field.value, home));
        expect(hook.getCurrent()).toMatchObject({ text: 'Studio computer', named: true });
        const account = await captureLazyActionAccountContext(home);
        try {
            expect(await readApprovalReferenceForConfirmation(field.reference, account))
                .toMatchObject({ text: 'Studio computer', named: true });
        } finally { account.dispose(); }
    });

    it('keeps retired Team aliases unavailable without hydrating Team catalogs for a personal approval', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://retired-team-reference.test',
            accountId: 'recipient', serverIdentityId: 'srv_retired_team', teamsEnabled: true, credentialResourcesEnabled: true });
        await harness.selectHomes([home]);
        const reference = { kind: 'providerConnection' as const, id: 'connected-source:retired', agentTargetKey: input.agentTargetKey };
        const hook = await renderHook(() => useApprovalReferenceReading(reference, input.connectionId, home));
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({ text: 'Unavailable', named: true });
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
        const account = await captureLazyActionAccountContext(home);
        try {
            expect(await readApprovalReferenceForConfirmation(reference, account))
                .toMatchObject({ text: 'Unavailable', named: true });
        } finally { account.dispose(); }
        expect(harness.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
    });

    it('reads a Saved Secret by its name, and a deleted one as unavailable rather than by its id', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://saved-secret-reference.test',
            accountId: 'recipient', serverIdentityId: 'srv_saved_secret' });
        const scope = { serverId: 'srv_saved_secret', accountId: 'recipient' };
        const ref = 'happier:shared-secret:v1:resource-a';
        applySavedSecretCatalogPage({ scope, observedAt: 1, entries: [{ ref, source: 'shared_resource', relationship: 'owner',
            name: 'OpenRouter key', kind: 'apiKey', encryptionMode: null, owner: null, accessSources: [], audience: null,
            ownerAccountId: null, revision: 1, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } }] });
        const account = await captureLazyActionAccountContext(home);
        try {
            expect(await readApprovalReferenceForConfirmation({ kind: 'savedSecret', id: ref }, account))
                .toMatchObject({ text: 'OpenRouter key', named: true });
            expect(await readApprovalReferenceForConfirmation({ kind: 'savedSecret', id: 'happier:shared-secret:v1:deleted' }, account))
                .toMatchObject({ text: 'Unavailable', named: true });
        } finally { account.dispose(); }
    });

    it('names a subscription slot by the purpose title its Provider declares, not by the humanized purpose id', async () => {
        const home = await harness.addHome({ name: 'Approval Home', serverUrl: 'https://purpose-slot-reference.test',
            accountId: 'recipient', serverIdentityId: 'srv_purpose_slot' });
        const slot = { kind: 'connectedAccount' as const, id: 'pool-a', service: 'happier.agent.codex/openai-codex', pool: true as const,
            purpose: { id: 'openai-upstream', contributionKey: 'happier.provider.cliproxyapi/cliproxyapi' } };
        const hook = await renderHook(() => useApprovalReferenceReading(slot, 'pool-a', home));
        expect(hook.getCurrent().label).toBe('ChatGPT account or pool');
        // A purpose the Provider does not declare leaves the row with its own label.
        const unknown = await renderHook(() => useApprovalReferenceReading(
            { ...slot, purpose: { ...slot.purpose, id: 'not-declared' } }, 'pool-a', home));
        expect(unknown.getCurrent().label).toBeUndefined();
    });

    it('names the bundled DeepSeek Flash model in the mounted approval and in confirmation', async () => {
        const actionArgs = PROVIDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse({
            ...input, agentTargetKey: 'agent:happier.agent.opencode/opencode', modelId: 'deepseek-flash',
        });
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
            connections: [{ v: 1, id: actionArgs.connectionId, source: { kind: 'contribution', contributionKey: 'happier.provider.deepseek/deepseek' },
                role: 'named', displayName: 'Personal DeepSeek', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
        });
        const accountFixture = createProviderSettingsAccountHarness();
        onTestFinished(async () => {
            standardCleanup();
            await accountFixture.reset();
            installHomeGovernanceBoundaries(harness);
        });
        const { serverId: home } = await accountFixture.restore({ accountId: 'recipient',
            serverIdentityId: 'srv_approval', currentAccount: true, catalog });
        const request = { actionId, actionArgs, status: 'open' } as const;
        const presentation = describeApprovalActionFields(request);
        const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" serverId={home}
            request={request} presentation={presentation} />);
        const account = await captureLazyActionAccountContext(home);
        try {
            const missing = modelReference({ ...actionArgs, connectionId: 'pc_missing' });
            // Without its connection the catalog name is unknown; the model still reads by the id it is asked for by.
            expect(await readApprovalReferenceForConfirmation(missing, account)).toMatchObject({ text: 'deepseek-flash', named: true });
            const name = 'DeepSeek V4.1 Flash';
            const confirmation = await readApprovalReferenceForConfirmation(modelReference(actionArgs), account);
            expect({ mountedText: screen.getTextContent(), confirmation }).toMatchObject({
                mountedText: expect.stringContaining(name), confirmation: { text: name, named: true },
            });
        } finally {
            account.dispose();
            await screen.unmount();
        }
    });

    it.each<{ action: ApprovalFieldsRequest['actionId']; actionArgs: ApprovalFieldsRequest['actionArgs'] }>([
        { action: actionId, actionArgs: PROVIDER_ACTION_INPUT_SCHEMAS_V1[actionId].parse({ ...input, modelId: 'my-local-model' }) },
        { action: 'providers.defaults.set', actionArgs: { agentTargetKey: input.agentTargetKey, selection: { v: 1, updatedAt: 1,
            ref: { agentTargetKey: input.agentTargetKey, providerConnectionId: input.connectionId, modelId: 'my-local-model' } } } },
    ])('shows a hand-typed model by the id the person typed ($action)', async ({ action, actionArgs }) => {
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
            connections: [{ v: 1, id: input.connectionId, source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
                role: 'named', displayName: 'My gateway', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            manualModelsByConnectionId: { [input.connectionId]: [{ id: 'my-local-model', addedAt: 1 }] },
        });
        const accountFixture = createProviderSettingsAccountHarness();
        onTestFinished(async () => {
            standardCleanup();
            await accountFixture.reset();
            installHomeGovernanceBoundaries(harness);
        });
        const { serverId: home } = await accountFixture.restore({ accountId: 'recipient',
            serverIdentityId: 'srv_approval', currentAccount: true, catalog });
        const request = { actionId: action, actionArgs, status: 'open' } as const;
        const screen = await renderScreen(<ActionApprovalFieldsCard anatomy="page" serverId={home}
            request={request} presentation={describeApprovalActionFields(request)} />);
        expect(screen.getTextContent()).toContain('my-local-model');
        expect(screen.getTextContent()).not.toContain('Its name can’t be shown');
        await screen.unmount();
    });

    it('names the connection as the subject, and the declared model and the Agent, in the generic approval reader', async () => {
        const catalog = ProviderConnectionsCatalogV1Schema.parse({ ...splitProviderSettingsV1(DEFAULT_PROVIDER_SETTINGS_V1).catalog,
            connections: [{ v: 1, id: input.connectionId, source: { kind: 'contribution', contributionKey: 'acme.gateway/gateway' },
                role: 'named', displayName: 'Personal gateway', displayNameMode: 'custom', revision: 1, createdAt: 1, updatedAt: 1 }],
            manualModelsByConnectionId: { [input.connectionId]: [{ id: input.modelId, name: 'GPT-5.6 Luna', addedAt: 1 }] },
        });
        const accountFixture = createProviderSettingsAccountHarness();
        onTestFinished(async () => {
            standardCleanup();
            await accountFixture.reset();
            installHomeGovernanceBoundaries(harness);
        });
        const { serverId: home } = await accountFixture.restore({ accountId: 'recipient',
            serverIdentityId: 'srv_approval', currentAccount: true, catalog });
        const fields = describeApprovalActionFields({ actionId, actionArgs: input });
        const agent = fields.rows.find(row => row.path === 'agentTargetKey');
        expect(agent?.kind).toBe('value');
        if (!agent || agent.kind !== 'value') throw new Error('Missing Agent field');
        const subject = readActionApprovalSubject({ actionId, actionArgs: input });
        expect(subject).toMatchObject({ kind: 'providerConnection', id: input.connectionId });
        const model = modelReference(input);
        expect(model).toMatchObject({ kind: 'providerModel', id: input.modelId });
        const hook = await renderHook(() => useApprovalReferenceReading(agent.reference, agent.value, home));
        await flushHookEffects();
        expect(hook.getCurrent()).toMatchObject({ text: 'Codex', named: true });
        // Both presenters read the same personal catalog, without Team discovery.
        const title = await renderHook(() => useApprovalRequestTitle({ storedTitle: null, actionId, actionArgs: input }, home));
        await vi.waitFor(() => expect(title.getCurrent().title).toContain('Personal gateway'));
        const account = await captureLazyActionAccountContext(home);
        try {
            const reading = await readApprovalReferenceForConfirmation(subject, account);
            expect(reading.text).toBe('Personal gateway');
            expect((await readApprovalReferenceForConfirmation(model, account)).text).toBe('GPT-5.6 Luna');
            expect(resolveApprovalRequestTitle({ storedTitle: null, actionId, actionArgs: input, subject: reading.text }).title).toContain(reading.text);
        } finally { account.dispose(); }
        expect(accountFixture.home.requestsFor(TEAM_CREDENTIAL_RESOURCE_DISCOVERY_PATH_V1)).toHaveLength(0);
    });
});
