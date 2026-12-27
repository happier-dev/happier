import * as React from 'react';
import { View } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { describeApprovalActionFields, getApprovalFieldValues, resolveApprovalPresentationInput } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { buildApprovalPreviewSummary } from '@happier-dev/protocol/actions/actionExecutor';
import { matchesConfidentialInputPath, readActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { MACHINE_PRESET_ACTION_IDS_V1, machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { MACHINE_POOL_ACTION_IDS_V1 } from '@happier-dev/protocol/machines/pools/actionsV1';
import { getActionSpec, type ActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { PrivateLabelStoredV1Schema } from '@happier-dev/protocol/crypto/privateLabelV1';
import { ManagedMachinePresetGetResultV1Schema, ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import { TEAM_CREATE_ACTION_ID_V1, TEAM_POLICY_SET_ACTION_ID_V1, TEAM_SETUP_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/teams/actionIdsV1';
import { flushHookEffects, renderScreen, standardCleanup } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createMachineFixture, createMachineMetadataFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { applyProjectAccountRowsFixture } from '@/dev/testkit/fixtures/projectAccountRows';
import { teamCredentialResourceFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { storage } from '@/sync/domains/state/storage';
import { applyTeamCredentialResource } from '@/sync/store/teams/teamsSnapshots';
import { preloadTranslations, setPreferredLanguageFromSettings, t } from '@/text';
import machineCatalogCases from './ApprovalReviewFacts.machineCatalog.cases.json';
import namedTargetCases from './ApprovalReviewFacts.namedTargets.cases.json';
import signInCases from './ApprovalReviewFacts.signIn.cases.json';
import teamSetupCases from './ApprovalReviewFacts.teamSetup.cases.json';
import teamCredentialCases from './ApprovalReviewFacts.teamCredential.cases.json';
import { installApprovalCommonModuleMocks } from './approvalsTestHelpers';

installApprovalCommonModuleMocks({ text: () => vi.importActual<typeof import('@/text')>('@/text') });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalReviewFacts } = await import('./ApprovalReviewFacts');

const presetId = '3d703df7-5a51-4be7-91ec-dc877ae861ab';
const poolId = 'f20c797b-449f-4aa6-8b89-01fcfcaed022';
const machineId = '67cffe92-bd4e-4b28-8512-706b1cc4ab77';
const homeId = 'srv_preset_review';
const workspaceId = '299c21a2-4015-40ad-8940-38867c442c2c';

beforeEach(async () => { standardCleanup(); await harness.reset(); });
afterEach(() => {
    setPreferredLanguageFromSettings('en');
    standardCleanup();
});

it.each([
    { readable: true, description: null },
    { readable: false, description: null },
    { readable: true, description: undefined },
])('reads a Pool replacement under the viewing Account ($readable, description $description)', async ({ readable, description }) => {
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://pool-review.test', accountId: 'reviewer' });
    if (readable) storage.getState().applyMachines([createMachineFixture({ id: machineId,
        metadata: createMachineMetadataFixture({ displayName: 'Build runner' }) })], true, { sourceServerId: serverId });
    harness.answer(serverId, 'POST /v1/machines/pools/get', readable ? {
        body: { pool: { id: poolId, name: { kind: 'available', label: { content: { t: 'plain', v: 'Compile farm' }, recipientEnvelope: null } },
            description: null, revision: 1, createdAt: 1, updatedAt: 1, members: [] },
        availability: { state: 'unknown' } },
    } : { status: 404, body: { code: 'pool_not_found' } });
    const actionId = 'machines.pools.update';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({ poolId, expectedRevision: 1,
        name: 'Build farm', ...(description === undefined ? {} : { description }),
        members: [{ machineId, priorityTier: 1, enabled: true }] });
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={null} status="open" serverId={serverId} testID="pool-review" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(readable ? 'Compile farm' : '—'));
        expect(screen.getTextContent()).toContain(readable ? 'Build runner' : '—');
        expect(screen.getTextContent()).toContain(t('approvals.clearsField', { field: 'Description' }));
        expect(screen.getTextContent()).not.toContain(poolId);
        expect(screen.getTextContent()).not.toContain(machineId);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(screen.getTextContent()).toContain(poolId);
        expect(screen.getTextContent()).toContain(machineId);
    } finally { await screen.unmount(); }
});

it.each(['named', 'archived', 'unreadable'])('reads a %s preset by its name', async (state) => {
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://preset-review.test',
        serverIdentityId: homeId, accountId: 'reviewer' });
    const name = state === 'archived' ? 'Original build image' : 'Current build image';
    const preset = ManagedMachinePresetV1Schema.parse({ id: presetId, homeId, revision: 1,
        owner: { kind: 'account', accountId: 'reviewer' }, contentEncryptionMode: 'plain', recipients: [],
        ...(state === 'archived' ? { archivedAt: 1 } : {}),
        content: { t: 'plain', v: { v: 1, name, launch: { name: 'Guest',
            provider: { pluginId: 'developer.example', localId: 'machines' }, schemaVersion: 1, choices: {} } } } });
    harness.answer(serverId, 'POST /v1/machines/presets/get', { body: state === 'unreadable'
        ? { kind: 'refused', code: 'preset_not_found' }
        : { kind: 'found', preset } });
    const actionId = state === 'archived' ? 'machines.presets.restore' : 'machines.presets.archive';
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId} status="open" preview={null}
        serverId={serverId} actionArgs={getActionSpec(actionId).inputSchema.parse({ homeId, id: presetId, expectedRevision: 1 })}
        testID="preset-reference" />);
    try {
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(state === 'unreadable' ? '—' : name));
        expect(screen.getTextContent()).not.toContain(presetId);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(screen.getTextContent()).toContain(presetId);
    } finally { await screen.unmount(); }
});

it.each([
    ['controller', 'Controller'],
    ['controllerPoolId', 'Controller pool'],
    ['retention', 'Retention policy'],
    ['wakeOnAcceptedMessage', 'Wake on accepted message'],
    ['simultaneousLimit', 'Simultaneous machine limit'],
])('shows a cleared preset %s distinctly from an omitted patch', async (field, label) => {
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://preset-review.test', accountId: 'reviewer' });
    const actionId = 'machines.presets.update';
    const spec = getActionSpec(actionId);
    const input = { homeId: serverId, id: presetId, expectedRevision: 1 };
    const screen = await renderScreen(<ApprovalReviewFacts actionId={actionId}
        actionArgs={spec.inputSchema.parse({ ...input, patch: { [field]: null } })}
        preview={null} status="open" serverId={serverId} testID="preset-review" />);
    try {
        expect(screen.getTextContent()).toContain(t('approvals.clearsField', { field: label }));
    } finally { await screen.unmount(); }
    const omitted = await renderScreen(<ApprovalReviewFacts actionId={actionId}
        actionArgs={spec.inputSchema.parse({ ...input, patch: {} })}
        preview={null} status="open" serverId={serverId} testID="preset-review" />);
    try {
        expect(omitted.getTextContent()).not.toContain(label);
    } finally { await omitted.unmount(); }
});

it.each([true, false])('names the Team setup checkout from the viewer’s census (readable %s)', async readable => {
    const accountId = readable ? 'setup-reviewer' : 'other-reviewer';
    const setupHomeId = readable ? 'srv_setup_review' : 'srv_setup_other';
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: `https://${accountId}.test`,
        serverIdentityId: setupHomeId, accountId, currentAccount: true });
    storage.getState().activateProfileScope({ serverId, accountId });
    storage.setState({ settingsScope: { serverId, accountId } });
    if (readable) storage.getState().applyMachines([createMachineFixture({ id: machineId,
        metadata: createMachineMetadataFixture({ displayName: 'Setup runner' }) })], true, { sourceServerId: serverId, sourceAccountId: accountId });
    applyProjectAccountRowsFixture(storage, { workspaceRefs: readable ? [
        { id: workspaceId, serverId, machineId, rootPath: '/work/release-notes', createdAtMs: 1 },
    ] : [] });
    const spec = getActionSpec(TEAM_SETUP_RUN_ACTION_ID_V1);
    const actionArgs = spec.inputSchema.parse({ serverId, homeId: setupHomeId, machineId, repositories: [{ id: presetId, input: {
        serverId, machineId, source: { kind: 'workspace', workspaceId }, materialization: { kind: 'attach' },
    } }] });
    const screen = await renderScreen(<ApprovalReviewFacts actionId={TEAM_SETUP_RUN_ACTION_ID_V1} actionArgs={actionArgs}
        preview={{ summary: buildApprovalPreviewSummary(spec, actionArgs) }} status="open" serverId={serverId} testID="setup-review" />);
    try {
        expect(screen.getTextContent()).toContain(readable ? 'Setup runner' : '—');
        if (readable) expect(screen.getTextContent()).toContain('release-notes');
        else expect(screen.getTextContent()).not.toContain('release-notes');
        expect(screen.getTextContent()).not.toContain(machineId);
        expect(screen.getTextContent()).not.toContain(workspaceId);
        await screen.pressByTestIdAsync('approvals.technical-details.header');
        expect(screen.getTextContent()).toContain(machineId);
        expect(screen.getTextContent()).toContain(workspaceId);
    } finally { await screen.unmount(); }
});

const authoredFields = new Set(['name', 'description', 'path', 'url', 'address', 'modelId']);
const opaqueIdentifier = /\b(?:[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}|c[a-z0-9]{24})\b/gi;
const codeLiteral = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$/;

function reviewOperands(input: unknown, authored = false): { value: string; authored: boolean }[] {
    if (typeof input === 'string') return [{ value: input, authored }];
    if (Array.isArray(input)) return input.flatMap(value => reviewOperands(value, authored));
    if (input === null || typeof input !== 'object') return [];
    return Object.entries(input).flatMap(([key, value]) => reviewOperands(value, authored || authoredFields.has(key)));
}

// Authored name and description values may appear verbatim. Their stored envelopes may not.
function serializedPrivateLabels(input: unknown): string[] {
    if (Array.isArray(input)) return input.flatMap(serializedPrivateLabels);
    if (input === null || typeof input !== 'object') return [];
    if ('content' in input && 'recipients' in input && PrivateLabelStoredV1Schema.safeParse(input).success) {
        return [JSON.stringify(input)];
    }
    return Object.values(input).flatMap(serializedPrivateLabels);
}

function teamGroupIds(input: unknown): string[] {
    if (Array.isArray(input)) return input.flatMap(teamGroupIds);
    if (input === null || typeof input !== 'object') return [];
    return Object.entries(input).flatMap(([key, value]) => key === 'teamGroupId' ? [String(value)]
        : key === 'groups' && value !== null && typeof value === 'object' ? Object.keys(value) : teamGroupIds(value));
}

function hostText(node: ReactTestInstance): string {
    return node.children.map(child => typeof child === 'string' ? child : hostText(child)).join(' ');
}

it('has schema-valid review cases for every Preset and Pool Action', () => {
    expect(new Set(machineCatalogCases.map(row => row.actionId))).toEqual(new Set([
        ...MACHINE_PRESET_ACTION_IDS_V1, ...MACHINE_POOL_ACTION_IDS_V1,
    ]));
});

const zeroDefectCases: readonly { actionId: string; cases: readonly unknown[] }[] = [
    ...machineCatalogCases,
    ...signInCases, { actionId: TEAM_SETUP_RUN_ACTION_ID_V1, cases: teamSetupCases }, ...teamCredentialCases, ...namedTargetCases,
    { actionId: TEAM_CREATE_ACTION_ID_V1, cases: [{ v: 1, name: 'Design Team', requestKey: 'private-team-retry-key' }] },
];

function inputLeaves(value: unknown, path: readonly string[] = []): { path: readonly string[]; value: unknown }[] {
    if (Array.isArray(value)) return value.flatMap(item => inputLeaves(item, [...path, '[]']));
    if (value !== null && typeof value === 'object') {
        return Object.entries(value).flatMap(([key, item]) => inputLeaves(item, [...path, key]));
    }
    return [{ path, value }];
}

function expectPrivateOperandsOmitted(spec: ActionSpec, actionArgs: unknown): void {
    const review = spec.approvalPresentation;
    const declared = !review?.inputSchema && !review?.projectInput ? review?.inputHints?.fields : undefined;
    const secrets = readActionSecretInputPaths(spec, actionArgs).map(path => path.split('.'));
    const invocation = { actionId: spec.id, actionArgs };
    const observed = resolveApprovalPresentationInput(invocation);
    const leaves = inputLeaves(actionArgs);
    const withheld = leaves.filter(({ path, value }) => {
        if (value === null || value === undefined) return false;
        const field = path.join('.');
        return secrets.some(secret => matchesConfidentialInputPath([...secret, '**'], path))
            || (declared !== undefined && !declared.some(hint => field === hint.path || field.startsWith(hint.path + '.')))
            || (!review?.projectInput && !review?.inputSchema
                && !getApprovalFieldValues(observed, field).some(value => value !== undefined));
    });
    const withheldPaths = new Set(withheld.map(({ path }) => path.join('.')));
    if (withheldPaths.size === 0) return;
    for (const status of ['open', 'rejected', 'executed'] as const) {
        const rows = describeApprovalActionFields({ ...invocation, status }).rows;
        expect(rows.filter(row => withheldPaths.has(row.path))).toEqual([]);
        // A structured or technical row can carry an operand without giving it a row of its own.
        const renderedOperands = JSON.stringify(rows);
        for (const { path, value } of withheld) {
            if (typeof value !== 'string' || !value || leaves.some(leaf => leaf.value === value && !withheldPaths.has(leaf.path.join('.')))) continue;
            expect(renderedOperands, `${spec.id} ${status} ${path.join('.')}`).not.toContain(JSON.stringify(value));
        }
    }
}

it.each(zeroDefectCases)('keeps $actionId free of technical operands and untranslated sentences', async ({ actionId, cases }) => {
    await preloadTranslations('fr');
    setPreferredLanguageFromSettings('fr');
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://catalog-review.test',
        serverIdentityId: homeId, accountId: 'reviewer' });
    if (teamCredentialCases.some(row => row.actionId === actionId)) {
        for (const [id, displayName, enabled] of [[presetId, 'Studio credential', true], [poolId, 'Retired credential', false]] as const) {
            const resource = teamCredentialResourceFixture({ id, displayName, enabled });
            applyTeamCredentialResource({ scope: { serverId, accountId: 'reviewer' },
                address: { serverId, teamId: resource.teamId }, resource, observedAt: 1 });
        }
    }
    const spec = getActionSpec(ActionIdSchema.parse(actionId));
    const scenarios = cases.map(input => {
        const actionArgs = spec.inputSchema.parse(input);
        expectPrivateOperandsOmitted(spec, actionArgs);
        return { actionArgs, summary: buildApprovalPreviewSummary(spec, actionArgs) };
    });
    expect(scenarios.length).toBeGreaterThan(0);
    const defects: { index: number; visible: string[] }[] = [];
    for (let offset = 0; offset < scenarios.length; offset += 12) {
        const batch = scenarios.slice(offset, offset + 12);
        const screen = await renderScreen(<>{batch.map(({ actionArgs, summary }, index) => (
            <View key={index} testID={`catalog-case-${index}`}>
                <ApprovalReviewFacts actionId={spec.id} status="open" actionArgs={actionArgs}
                    preview={{ summary }} serverId={serverId} testID={`catalog-review-${index}`} />
            </View>
        ))}</>);
        try {
            await flushHookEffects({ cycles: 12 });
            batch.forEach(({ actionArgs, summary }, index) => {
                let text = hostText(screen.findHostByTestId(`catalog-case-${index}`)!);
                const exposedEnvelopes = serializedPrivateLabels(actionArgs).filter(envelope => text.includes(envelope));
                const operands = reviewOperands(actionArgs);
                for (const operand of operands) {
                    if (!operand.authored || !operand.value || operands.some(other => !other.authored && other.value === operand.value)) continue;
                    // The exact author-supplied value is permitted. Coincident routing operands stay checked.
                    text = text.replaceAll(operand.value, '');
                }
                // Deleting a person this reviewer can't read names them by the whole ID, once; every other ID stays checked.
                if (actionId === 'home.accounts.delete' && typeof actionArgs === 'object' && actionArgs !== null && 'accountId' in actionArgs) text = text.replace(String(actionArgs.accountId), '');
                // A Group this reviewer can't read heads its defaults as "Group <ID>"; the same ID anywhere else stays checked.
                if (actionId === TEAM_POLICY_SET_ACTION_ID_V1) for (const groupId of teamGroupIds(actionArgs)) {
                    text = text.replaceAll(`${t('approvals.teamFields.group')} ${groupId}`, '');
                }
                const visibleTokens = new Set(text.match(/[a-z][a-z0-9]*(?:_[a-z0-9]+)+/g));
                const visible = [
                    ...exposedEnvelopes,
                    ...new Set(text.match(opaqueIdentifier)),
                    ...operands.filter(operand => !operand.authored && codeLiteral.test(operand.value)
                        && visibleTokens.has(operand.value)).map(operand => operand.value),
                    ...(spec.approvalPresentation?.summary?.(actionArgs) && summary !== spec.title + '.' && text.includes(summary) ? [summary] : []),
                ];
                if (visible.length > 0) defects.push({ index: offset + index, visible });
            });
        } finally {
            await screen.unmount();
        }
    }
    expect(defects).toEqual([]);
});

it.each([
    { name: 'a cloud computer on the person’s own provider account', pluginId: 'happier.machine.e2b', localId: 'e2b',
        choices: { templateId: 'happier' }, label: () => t('managedMachines.receipt.newCloudComputer'),
        note: () => ['E2B', `${t('managedMachines.receipt.paidBy')} · ${t('managedMachines.receipt.paidByAccount', { provider: 'E2B' })}`] },
    { name: 'a cloud computer the Home pays for', funding: { kind: 'home', size: 'standard' },
        label: () => t('managedMachines.receipt.newCloudComputer'),
        note: () => [t('managedMachines.receipt.cores', { count: 4 }), '8 GiB', `${t('managedMachines.receipt.paidBy')} · ${t('common.homeProductName')}`] },
    { name: 'a cloud computer a Team’s hours pay for', funding: { kind: 'home', size: 'standard', teamId: 'team-research' },
        label: () => t('managedMachines.receipt.newCloudComputer'),
        note: () => [`${t('managedMachines.receipt.paidBy')} · ${t('cloudComputers.teamHours', { team: 'Research' })}`] },
    { name: 'a machine on a computer of one’s own', pluginId: 'happier.machine.lima', localId: 'lima', choices: {},
        label: () => t('newSession.managedMachine.title'), note: () => ['Lima'], unpaid: true },
])('says that agreeing makes $name, from which preset, before Details', async ({ pluginId, localId, choices, funding, label, note, unpaid }) => {
    const serverIdentityId = 'srv_preset_start';
    const serverId = await harness.addHome({ name: 'Studio Home', serverUrl: 'https://preset-start.test', accountId: 'reviewer',
        serverIdentityId, currentAccount: true });
    storage.getState().activateProfileScope({ serverId, accountId: 'reviewer' });
    storage.getState().applyMachines([createMachineFixture({ id: machineId,
        metadata: createMachineMetadataFixture({ displayName: 'Asking laptop' }) })], true, { sourceServerId: serverId });
    harness.answer(serverId, `POST ${machinePresetActionEndpointPathV1('machines.presets.get')}`, {
        body: ManagedMachinePresetGetResultV1Schema.parse({ kind: 'found', preset: {
            id: 'preset-cloud', homeId: serverIdentityId, revision: 3, owner: { kind: 'account', accountId: 'reviewer' },
            contentEncryptionMode: 'plain', recipients: [], content: { t: 'plain', v: { v: 1, name: 'Cloud dev', ...(funding ? { funding } : {}),
                ...(pluginId ? { launch: { provider: { pluginId, localId }, schemaVersion: 1, name: 'Guest', choices } } : {}) } },
        } }) });
    harness.answer(serverId, 'POST /v1/session-access/principals/resolve', { body: { v: 1, principals: [
        { kind: 'team', teamId: 'team-research', name: 'Research' }] } });
    const actionId = 'session.spawn_new';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        executionTarget: { serverId, machineId }, directory: { kind: 'managed' },
        sessionPlacement: { kind: 'preset', homeId: serverIdentityId, presetId: 'preset-cloud' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    });
    const { ActionApprovalFieldsCard } = await import('./ActionApprovalFieldsCard');
    for (const props of [{ anatomy: 'page' as const }, { collapsed: true }]) {
        const screen = await renderScreen(<ActionApprovalFieldsCard {...props} serverId={serverId}
            request={{ actionId, actionArgs, preview: null }} presentation={describeApprovalActionFields({ actionId, actionArgs })} />);
        try {
            await vi.waitFor(async () => {
                await flushHookEffects();
                expect(screen.getTextContent()).toContain('Cloud dev');
            });
            const text = screen.getTextContent().replace(/\s/g, ' ');
            for (const said of [label(), t('artifacts.teamReferences.kinds.preset'), ...note()]) expect(text).toContain(said.replace(/\s/g, ' '));
            if (unpaid) expect(text).not.toContain(t('managedMachines.receipt.paidBy'));
            for (const raw of ['Asking laptop', 'preset-cloud', serverIdentityId, 'Kind', 'Managed']) expect(text).not.toContain(raw);
        } finally { await screen.unmount(); }
    }
});

it('reads session creation tags and choices by their display owners', async () => {
    const serverId = await harness.addHome({ name: 'Review Home', serverUrl: 'https://session-review-copy.test', accountId: 'reviewer', currentAccount: true });
    storage.getState().activateProfileScope({ serverId, accountId: 'reviewer' });
    const { buildSessionOrganizationServerKey } = await import('@/sync/domains/session/organization/keys');
    const tagId = 'tag_c141-review';
    storage.setState({ settingsScope: { serverId, accountId: 'reviewer' }, sessionOrganizationTagsByTagKey: {
        [buildSessionOrganizationServerKey(serverId, tagId)]: { tagId, tagKey: 'review', sortKey: 'review',
            display: { t: 'plain', v: { label: 'Needs review' } }, displayState: { status: 'available', value: { label: 'Needs review' } },
            archivedAt: null, createdAt: 1, updatedAt: 1 },
    } });
    storage.getState().applyMachines([createMachineFixture({ id: machineId,
        metadata: createMachineMetadataFixture({ displayName: 'Build runner' }) })], true, { sourceServerId: serverId });
    const actionId = 'session.spawn_new';
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/work/review' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
        organizationPlacement: { sectionId: null, tagIds: [tagId, 'missing-tag'] }, permissionMode: 'default', transcriptStorage: 'persisted',
    });
    const { ActionConfirmationReviewFacts } = await import('./ActionConfirmationReview');
    const screen = await renderScreen(<ActionConfirmationReviewFacts actionId={actionId} actionArgs={actionArgs}
        preview={{}} serverId={serverId} testID="session-review" />);
    try {
        const text = screen.getTextContent();
        expect(text).toContain('Build runner');
        expect(text).toContain('Needs review');
        expect(text).toContain(t('agentInput.permissionMode.default'));
        expect(text).toContain(t('sessionsList.storagePersistedTab'));
        expect(text).not.toContain(tagId);
        expect(text).not.toContain('missing-tag');
        expect(text).not.toContain('persisted');
    } finally { await screen.unmount(); }
});
