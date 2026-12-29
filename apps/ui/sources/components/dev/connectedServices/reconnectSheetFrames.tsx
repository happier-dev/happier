import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

import { ConnectedAccountManualForm } from '@/components/settings/connectedServices/account/ConnectedAccountManualForm';
import { ConnectedServiceMark } from '@/components/settings/connectedServices/ConnectedServiceMark';
import {
    resolveConnectedAccountSetupMethodDescription,
    resolveConnectedAccountSetupMethodIcon,
    resolveConnectedAccountSetupMethodSwitchLabels,
    resolveConnectedAccountSetupMethodTitle,
} from '@/components/settings/connectedServices/model/resolveConnectedAccountModeTitle';
import { createConnectSheetChrome } from '@/components/settings/connectedServices/setup/connectSheetChrome';
import {
    ConnectedServiceBrowserHandoff,
    ConnectedServiceSetupFlowActions,
    ConnectedServiceSetupFlowBody,
    ConnectedServiceSetupFooterSlot,
    type ConnectedServiceSetupFooter,
} from '@/components/settings/connectedServices/setup/ConnectedServiceSetupFlowBody';
import {
    ConnectedServiceSetupPanel,
    type ConnectedServiceSetupCatalogEntry,
} from '@/components/settings/connectedServices/setup/ConnectedServiceSetupPanel';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal, ModalProvider } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ConnectedServiceRegistrySnapshot } from '@/sync/domains/connectedServices/connectedServiceRegistry';
import type { MachineAdministrationTargetSelectionV1 } from '@/sync/domains/machines/administration/useTargetSelection';
import { t } from '@/text';

import { entry as registryEntry, type Svc } from './connectedServicesFixtures';

/**
 * RC / RCt: Vercel's "Sign in to Vercel again" Connect sheet (lab credentials crConnect expired, triageWait), opened on its
 * browser sign-in (RC) or its access token (RCt). The real sheet chrome, panel, method body and forms at Vercel's declared
 * modes; the controller's hooks need a Machine's description, so the frame hands the panel its flow as the controller
 * composes it for a reconnect (one method and its fallback).
 */
const noop = () => {};
const SERVICE = 'Vercel';
const VERCEL: Svc = { pluginId: 'happier.machine.vercel', localId: 'vercel-account' };
const fixtureTarget = { serverIdentityId: 'fixture-home', machineId: 'fixture-macbook' };
const fixtureMachine = { target: fixtureTarget, displayName: 'MacBook Pro', serverLabel: 'Personal Home', availability: 'online' as const,
    observation: 'live' as const, observedAt: Date.now() };
const SELECTION: MachineAdministrationTargetSelectionV1 = {
    candidates: [fixtureMachine], pickerRows: [], selectedTarget: fixtureTarget,
    state: { kind: 'online', target: fixtureTarget, machine: fixtureMachine },
    selectedTargetServerMatchesActiveAccount: false, canExecute: false,
    selectTarget: noop, clearTarget: noop, resolveExecutionTarget: () => null,
};
export const VERCEL_FIXTURE_REGISTRY: ConnectedServiceRegistrySnapshot = {
    scopeKey: 'fixture', status: 'ready', errorReason: null,
    entries: [registryEntry(VERCEL, null, SERVICE, [{ id: 'oauth', kind: 'oauthAuthorizationCode' }, { id: 'token', kind: 'manual' }])],
};
const CATALOG_ENTRY: ConnectedServiceSetupCatalogEntry = {
    serviceKey: `${VERCEL.pluginId}/${VERCEL.localId}`, service: VERCEL, entry: VERCEL_FIXTURE_REGISTRY.entries[0]!, legacyServiceId: null,
    label: SERVICE, usedBy: [], usedByAgentIds: [], connectedCount: 1, section: 'tools', canAdd: true,
};
// Vercel's declared modes (machine-vercel manifest): browser sign-in first, the access token its fallback. Only the facts
// the method body reads are given (fixture harness): the OAuth endpoints and field schemas are the daemon's, never read here.
const MODES = [
    { id: 'oauth', kind: 'oauthAuthorizationCode', title: 'Sign in with Vercel' },
    { id: 'token', kind: 'manual', title: 'Access token', credentialOrigin: 'authentication' },
] as unknown as readonly PluginConnectedAccountAuthenticationModeV2[];
const TOKEN_FIELDS = [{ id: 'token', title: 'Access token', secret: true, schema: { type: 'string', minLength: 1 },
    description: 'Use a personal access token for the selected team or project. Sandboxes also require team plan access.' }] as const;
const GUIDE = {
    consoleUrl: 'https://vercel.com/account/settings/tokens', service: SERVICE,
    steps: ['Create an access token in [Vercel account settings] and give it a name.',
        'Choose the team you will deploy to. Select All Projects to create projects, or select an existing project to limit the token to that project. Choose an expiration and create the token.',
        'Copy the token and paste it here, then connect the account.'],
};

export function VercelFixtureSetupFlow(props: Readonly<{
    initial: 'oauth' | 'token';
    onClose: () => void;
    onComplete?: () => void;
}>) {
    const complete = props.onComplete ?? noop;
    const [active, setActive] = React.useState<string>(props.initial);
    const labels = resolveConnectedAccountSetupMethodSwitchLabels(MODES, SERVICE);
    const oauth = MODES[0]!;
    return (
        <ConnectedServiceSetupFlowBody
            state="ready"
            methods={MODES.map((mode, index) => {
                const description = resolveConnectedAccountSetupMethodDescription(mode, SERVICE);
                return { id: mode.id, title: resolveConnectedAccountSetupMethodTitle(mode), icon: resolveConnectedAccountSetupMethodIcon(mode),
                    ...(description ? { description: description.text, descriptionNeeded: description.needed } : {}),
                    ...(labels[index] ? { switchLabel: labels[index] } : {}) };
            })}
            activeMethodId={active}
            onSelectMethod={setActive}
            flowIsStartAction={active === 'oauth'}
            flow={active === 'oauth' ? (
                <>
                    <ConnectedServiceBrowserHandoff description={resolveConnectedAccountSetupMethodDescription(oauth, SERVICE)?.text ?? ''} />
                    <ConnectedServiceSetupFlowActions onCancel={props.onClose}
                        primary={{ testID: 'connected-account-oauth:start', label: 'Sign in with Vercel', opensOutside: true, onPress: complete }} />
                </>
            ) : (
                <ConnectedAccountManualForm embedded key="manual:token" title="Access token" fields={TOKEN_FIELDS as never}
                    guided={GUIDE} submitting={false} onCancel={props.onClose} onSubmit={complete} />
            )}
        />
    );
}

function ReconnectSheet(props: CustomModalInjectedProps & Readonly<{ initial: 'oauth' | 'token' }>) {
    const { theme } = useUnistyles();
    const { setChrome, onClose } = props;
    const [footer, setFooter] = React.useState<ConnectedServiceSetupFooter | null>(null);
    React.useLayoutEffect(() => {
        setChrome?.({
            ...createConnectSheetChrome({ title: t('connectedServicesSettings.setupReconnectTitle', { service: SERVICE }), subtitle: 'happier-qa-deploy', testID: 'connect-sheet' }),
            headerTop: <ConnectedServiceMark legacyServiceId={null} service={VERCEL} size="title" />,
            footer: (
                <ModalCardFooterActions cancel={{ onPress: onClose, testID: 'connect-sheet:cancel' }} lead={(
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
                        <Icon name="lock" size={14} color={theme.colors.text.secondary} />
                        <Text variant="meta" style={{ color: theme.colors.text.secondary, flexShrink: 1 }}>{t('connectedServicesSettings.setupTrust')}</Text>
                    </View>
                )}>
                    {footer?.primary ? (
                        <RoundButton testID={footer.primary.testID} title={footer.primary.label} disabled={footer.primary.disabled}
                            leading={footer.primary.opensOutside ? <Icon name="arrow-up-right" size={14} color={theme.colors.button.primary.tint} /> : undefined}
                            onPress={footer.primary.onPress} />
                    ) : null}
                </ModalCardFooterActions>
            ),
        });
    }, [footer, onClose, setChrome, theme]);
    return (
        // The sheet's own content edge, as the Connect sheet draws it around its setup panel.
        <ConnectedServiceSetupFooterSlot.Provider value={setFooter}>
            <View style={{ paddingHorizontal: theme.space.s24, paddingBottom: theme.space.s8 }}>
            <ConnectedServiceSetupPanel chrome="sheet" target={{ kind: 'reconnect', serviceKey: CATALOG_ENTRY.serviceKey, accountId: 'lab-qa' }}
                catalog={[CATALOG_ENTRY]} registry={VERCEL_FIXTURE_REGISTRY} targetSelection={SELECTION} targetLocked
                onTargetChange={noop} onClose={onClose}
                renderServiceFlow={() => <VercelFixtureSetupFlow initial={props.initial} onClose={onClose} />} />
            </View>
        </ConnectedServiceSetupFooterSlot.Provider>
    );
}

function ReconnectSheetFrame(props: Readonly<{ initial: 'oauth' | 'token' }>) {
    const open = React.useCallback(() => {
        Modal.show({ component: ReconnectSheet, props: { initial: props.initial },
            chrome: createConnectSheetChrome({ title: t('connectedServicesSettings.setupReconnectTitle', { service: SERVICE }), testID: 'connect-sheet' }),
            closeOnBackdrop: true, webPlacement: 'top' });
    }, [props.initial]);
    React.useEffect(() => { open(); }, [open]);
    return (
        <View style={{ padding: 24, alignItems: 'flex-start' }}>
            <RoundButton title={t('connectedServicesSettings.signInAgain')} onPress={open} />
        </View>
    );
}

/** RC (browser sign-in) and RCt (access token): the Vercel reconnect sheet. Null for a frame this slice does not own. */
export function renderReconnectSheetFrame(frame: string): React.ReactNode | null {
    if (frame !== 'RC' && frame !== 'RCt') return null;
    return <ModalProvider><ReconnectSheetFrame initial={frame === 'RC' ? 'oauth' : 'token'} /></ModalProvider>;
}
