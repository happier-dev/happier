import * as React from 'react';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { CrewArtifactV1 } from '@happier-dev/protocol/sessions';
import { applySessionCrewRowEditV1, snapshotSessionRolesAtSpawnV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { buildSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';

import { LaunchProfileEditForm } from '@/components/profiles/edit/LaunchProfileEditForm';
import { StaysBehindNotice } from '@/components/profiles/StaysBehindNotice';
import { useSessionUseAgain } from '@/components/sessions/work/useSessionUseAgain';
import { CrewEditor } from '@/components/settings/crews/CrewEditor';
import { createCrewEditorActions } from '@/components/settings/crews/crewEditorActions';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import { t } from '@/text';

const claude = { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } as const;
const crew: CrewArtifactV1 = {
    name: 'Release 3.0',
    lead: { rowId: 'lead', as: 'session', label: 'Release 3.0', job: 'Run the release and tell me at each merge',
        setup: { kind: 'custom', setup: { ...createEmptyCustomProfile(), preferredAgentTargetKey: buildBackendTargetKeyV2(claude) } } },
    members: [
        { rowId: 'builder', as: 'session', label: 'Builder', job: 'Fix blockers and bump package versions' },
        { rowId: 'writer', as: 'session', label: 'Writer', job: 'Draft the release notes' },
        { rowId: 'scout', as: 'subagent', label: 'Scout', job: 'CI failures and flaky tests' },
    ],
};
const api = createCrewEditorActions(async () => ({ ok: false, errorCode: 'unavailable', error: 'unavailable' }));

function session(started: boolean) {
    const correspondence = buildSessionCreationCorrespondence({
        identity: { callerCreationNamespace: 'fixture', creationKey: 'release' },
        recipe: { agentTarget: claude, execution: { machineId: 'devbox', directory: { kind: 'path', path: '/work/app' } }, organization: { folderId: null, tagIds: [] } },
    });
    const metadata = crew.members.reduce<Record<string, unknown>>((current, row) =>
        applySessionCrewRowEditV1(current, 'release', { kind: 'upsert', row }) ?? current,
    { work: { sessionRolesV1: snapshotSessionRolesAtSpawnV1({ roles: {} }) } });
    return createSessionFixture({ id: 'release', active: false, metadata: { ...metadata, path: '/work/app', host: 'devbox',
        ...(started ? { sessionCreationCorrespondenceV1: correspondence } : {}) } });
}

/** Dev-only: Use again from a finished Session. `menu`, `menu-unrecorded`, `crew`, `crew-left-out`, `preset`. */
export function UseAgainSpecimen({ frame }: Readonly<{ frame: string }>) {
    if (frame === 'preset') return <PresetFrame />;
    if (frame.startsWith('menu')) return <MenuFrame started={frame === 'menu'} />;
    return <CrewEditor initial={{ crew, saved: null }} api={api} depthLimit={3} roleEntries={[]} rolesStatus="ready"
        agentIdForRow={() => 'claude'} onCreated={() => {}} onClose={() => {}}
        fromSession={{ sessionId: 'release', name: 'Release 3.0' }} onOpenSession={() => {}}
        portability={{ removed: ['model', 'accounts'], omittedRoleRows: frame === 'crew-left-out' ? [{ beforeIndex: 2, isLead: false,
            row: { rowId: 'unavailable-1', as: 'session', job: 'Review every pull request' } }] : [] }} />;
}

function MenuFrame({ started }: Readonly<{ started: boolean }>) {
    const [open, setOpen] = React.useState(false);
    const [source] = React.useState(() => session(started));
    const { item } = useSessionUseAgain({ sessionId: 'release', serverId: 'home', session: source, iconColor: 'gray', openWork: () => {}, accountLifetime: null,
        accountScope: { serverId: 'home', accountId: 'account' } });
    return <DropdownMenu open={open} onOpenChange={setOpen} onSelect={() => {}} items={item ? [item] : []}
        trigger={({ toggle }) => <RoundButton testID="use-again-open" size="small" title={t('common.more')} onPress={toggle} />} />;
}

function PresetFrame() {
    const [profile] = React.useState(() => ({ ...createEmptyCustomProfile(), preferredAgentTargetKey: buildBackendTargetKeyV2(claude) }));
    return <LaunchProfileEditForm profile={profile} scope={null} machineId={null} onSave={() => true} onCancel={() => {}}
        renderHeader={identity => <>
            <PageHeader alwaysShowTitle markSpan="title" title={t('profilesPage.newProfileTitle')} meta={[{ key: 'draft', text: t('crews.notSavedYet') },
                { key: 'fromSession', text: t('crews.fromNamedSession', { name: 'Release 3.0' }), onPress: () => {} }]}
                titleEditor={identity ? { testID: 'name', accessibilityLabel: t('common.name'), placeholder: t('profilesPage.namePlaceholder'),
                    value: identity.name, onChangeText: identity.onChangeName } : undefined}
                primaryAction={{ title: t('common.save'), onPress: () => {} }} cancelAction={{ title: t('common.cancel'), onPress: () => {} }} />
            <StaysBehindNotice testID="preset.staysBehind" removed={['placement', 'model']} />
        </>} />;
}
