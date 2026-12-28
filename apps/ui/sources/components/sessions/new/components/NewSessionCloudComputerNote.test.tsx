import * as React from 'react';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createManagedPresetRecipientCensusFixture, createPlainManagedMachinePresetFixture, sealManagedPresetForFixtureAccount } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createServedHomeAccountToken, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { createMountedCurrentUiContextWrapper } from '@/dev/testkit/harness/mountedCurrentUiContext';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import { resolveHomeDisplayLabel } from '@/components/settings/server/homeDisplayName';
import { publishAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { t } from '@/text';
import { createNewSessionPromptStore } from '../hooks/screenModel/newSessionPromptStore';
import { buildNewSessionScreenVariantModel } from '../hooks/screenModel/buildNewSessionScreenVariantModel';
import { installNewSessionComponentsCommonModuleMocks } from './newSessionComponentsTestHelpers';
import { createNewSessionWizardTestProps } from './newSessionWizardTestFixtures';
import type { NewSessionSimplePanelProps } from './NewSessionSimplePanel';

installNewSessionComponentsCommonModuleMocks({ text: async () => vi.importActual<typeof import('@/text')>('@/text') });
// The cold composer graph and the lazily imported Action executor load before the first test's deadline.
const { NewSessionComposerCard } = await import('./NewSessionComposerCard');
const { NewSessionSimplePanel } = await import('./NewSessionSimplePanel');
const { NewSessionWizard } = await import('./NewSessionWizard');
await import('@/sync/ops/actions/defaultActionExecutor');

afterEach(() => standardCleanup());

const homeId = 'srv_cloud_note';
const accountId = 'owner';
const presetId = 'saved-cloud';
const HOSTS = ['Home composer', 'New Session page', 'New Session wizard'] as const;

async function openComposer(input: Readonly<{ host: typeof HOSTS[number]; mode: 'e2ee' | 'plain'; computer: 'cloud' | 'local' }>) {
    const credentials = { token: createServedHomeAccountToken(accountId, true), secret: encodeBase64(new Uint8Array(32).fill(41), 'base64url') };
    const currentness = await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret: new Uint8Array(32).fill(41), homeId, accountId });
    const content = { v: 1, name: 'Saved cloud', funding: { kind: 'home', size: 'small' } } as const;
    let preset: object = createPlainManagedMachinePresetFixture({ id: presetId, homeId, revision: 1, name: content.name,
        owner: { kind: 'account', accountId }, funding: content.funding });
    if (input.mode === 'e2ee') {
        const encryption = await createEncryptionFromAuthCredentials(credentials);
        const sealed = await sealManagedPresetForFixtureAccount({ homeId, accountId, encryption, preset: { presetId, content,
            recipientCensus: [createManagedPresetRecipientCensusFixture({ accountId, contentPublicKey: encryption.contentDataKey, currentness })],
            randomBytes: length => new Uint8Array(length).fill(7) } });
        preset = { ...preset, contentEncryptionMode: 'e2ee', content: sealed.content, recipients: sealed.recipients };
    }
    const homes = await serveActionHomes({
        homes: [{ key: 'home', serverUrl: 'https://cloud-note.test', serverIdentityId: homeId, accountId, accountMode: input.mode,
            currentAccount: true, ...(input.mode === 'e2ee' ? { credentials, encryptionCurrentness: () => currentness } : {}) }],
        route: request => request.path === '/v1/machines/presets/get' ? Response.json({ kind: 'found', preset })
            : request.path === '/v1/kv/bulk' ? Response.json({ values: [] }) : undefined,
    });
    onTestFinished(async () => { await standardCleanup(); await homes.dispose(); });
    const serverId = homes.homes.home!.id;
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    const wizard = createNewSessionWizardTestProps();
    const simplePanelProps = {
        // Native refs begin unmounted; this fixture does not measure the popover boundary.
        popoverBoundaryRef: React.createRef() as NewSessionSimplePanelProps['popoverBoundaryRef'],
        headerHeight: 0, safeAreaTop: 0, safeAreaBottom: 0, newSessionTopPadding: 0, newSessionSidePadding: 0, newSessionBottomPadding: 0,
        containerStyle: {}, promptStore: createNewSessionPromptStore('Fix the build'), setSessionPrompt: () => {}, handleCreateSession: () => {},
        canCreate: true, isCreating: false, emptyAutocompleteKinds: [], emptyAutocompleteSuggestions: async () => [],
        agentType: 'codex', handleAgentClick: undefined, permissionMode: 'default', handlePermissionModeChange: undefined,
        modelMode: 'default', setModelMode: undefined, modelOptions: [], connectionStatus: undefined, machineName: 'devbox', selectedPath: '/repo',
        selectedProfileId: null, showResumePicker: false, resumeSessionId: null, isResumeSupportChecking: false, targetServerId: serverId,
    } satisfies NewSessionSimplePanelProps;
    // The screen's own projection hands each composer the placement the draft already holds.
    const model = buildNewSessionScreenVariantModel({
        useEnhancedSessionWizard: input.host === 'New Session wizard', popoverBoundaryRef: simplePanelProps.popoverBoundaryRef,
        sessionIsolation: { serverId, machineName: 'devbox', override: undefined, snapshot: { status: 'loading' },
            placementPreset: input.computer === 'cloud' ? { presetId, name: content.name } : null },
        simplePanelProps, checkoutCreationDraft: null, setCheckoutCreationDraft: () => {},
        wizardLayoutProps: wizard.layout, wizardProfilesProps: wizard.profiles, wizardAgentProps: wizard.agent,
        wizardMachineProps: { ...wizard.machine, serverId }, wizardFooterProps: wizard.footer,
    });
    const Wrapper = await createMountedCurrentUiContextWrapper();
    const screen = await renderScreen(<Wrapper>{model.variant === 'wizard'
        ? <NewSessionWizard {...model.wizardProps} popoverBoundaryRef={model.popoverBoundaryRef} />
        : input.host === 'Home composer' ? <NewSessionComposerCard panelProps={model.simpleProps} layout="embedded" />
            : <NewSessionSimplePanel {...model.simpleProps} />}</Wrapper>);
    return { screen, homes, home: resolveHomeDisplayLabel(getServerProfileById(serverId), serverId) };
}

describe('what a composer says before it starts a cloud computer', () => {
    it.each(HOSTS)('%s: an encrypted Account reads who can get in and to keep the device open, without opening the picker', async host => {
        const { screen, home } = await openComposer({ host, mode: 'e2ee', computer: 'cloud' });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('cloudComputers.operatorNote', { home })), { timeout: 5_000 });
        expect(screen.getTextContent()).toContain(t('cloudComputers.keepDeviceOpen'));
    });

    it('tells a plain Account who can get in, and nothing about keeping the device open', async () => {
        const { screen, home } = await openComposer({ host: 'Home composer', mode: 'plain', computer: 'cloud' });
        await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('cloudComputers.operatorNote', { home })), { timeout: 5_000 });
        expect(screen.getTextContent()).not.toContain(t('cloudComputers.keepDeviceOpen'));
    });

    it.each(HOSTS)('%s: says nothing for a computer of one’s own', async host => {
        const { screen, homes, home } = await openComposer({ host, mode: 'e2ee', computer: 'local' });
        expect(screen.getTextContent()).not.toContain(t('cloudComputers.operatorNote', { home }));
        expect(screen.getTextContent()).not.toContain(t('cloudComputers.keepDeviceOpen'));
        expect(homes.requests.filter(request => request.path === '/v1/machines/presets/get')).toEqual([]);
    });
});
