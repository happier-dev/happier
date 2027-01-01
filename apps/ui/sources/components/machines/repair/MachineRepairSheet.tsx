import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierField, HappierFieldRow, HappierTextField } from '@happier-dev/plugin-ui/presentation';
import { computeSshHostKeyFingerprint } from '@happier-dev/protocol/ssh/hostTrust';
import { ManagedRepairHostKeyV1Schema, type MachineRepairStateV1Schema } from '@happier-dev/protocol/machines/managed/repairCredentialV1';
import type { BrokerMachineRepairTargetV1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';
import { parseSshTarget, splitSshHostPort } from '@happier-dev/protocol/ssh/sshTarget';

import { ActionOperationSudoQuestion } from '@/components/inbox/actionOperations/ActionOperationSudoQuestion';
import { openMachineAdminAccess } from '@/components/machines/security/MachineAdminAccessDialog';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CodeBlockView } from '@/components/ui/code/blocks/CodeBlockView';
import { Text } from '@/components/ui/text/Text';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import { readActionOperationSudoPrompt } from '@/sync/domains/actionOperations/actionOperationSelectors';
import { repairAccessCommand } from '@/sync/api/machines/brokerMachineRepairSetup';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { useMachineField } from '@/sync/store/hooks';
import { useRemoteHostCatalogSnapshot } from '@/sync/store/settings/remoteHostCatalogSnapshot';
import { t } from '@/text';

import { MACHINE_ADMINISTRATOR_ACCESS_OFF, machineRepairRefusalLine, machineRepairResult } from './machineRepairPresentation';
import { useMachineRepairSetup, type MachineRepairSetupPhase } from './useMachineRepairSetup';

export type MachineRepairSheetMode = 'install' | 'remove';

type SheetFacts = Readonly<{
    mode: MachineRepairSheetMode;
    machineName: string;
    homeName: string;
    online: boolean;
    /** Repair works now, and starting this ends that. */
    replacesAccess: boolean;
    broker?: ReturnType<typeof MachineRepairStateV1Schema.parse>['broker'];
}>;
type Props = SheetFacts & Readonly<{ serverId: string; machineId: string; onChanged: () => void }>;

const TEST_ID = 'machine-repair';
const REMOVE_COMMAND = repairAccessCommand('remove');

const SHEET_CHROME = { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
    dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet` } as const;

/** Setting repair over SSH up for one server, or turning it off, each with what the administrator there is asked. */
export function showMachineRepairSheet(props: Props): string {
    return Modal.show({ component: MachineRepairSheet, props, webPlacement: 'top', closeOnBackdrop: false,
        chrome: { ...SHEET_CHROME, title: sheetTitle(props, { kind: 'form', refusal: null }) } });
}

/** The address Happier already uses for this computer: its saved SSH host, else a full name it reports itself. */
function useKnownSshAddress(serverId: string, machineId: string): Readonly<{ address: string; port: string }> {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const saved = useRemoteHostCatalogSnapshot(binding?.scope)?.data?.find(host => host.linkedMachineId === machineId)?.ssh;
    const reported = useMachineField(machineId, 'metadata', 'host', { serverId });
    return React.useMemo(() => {
        // A Home resolves full names and addresses; a bare name is only known on the person's own computer.
        const reachable = (name: string) => /[.:]/u.test(name) ? name : '';
        const written = splitSshHostPort(saved ? parseSshTarget(saved.target).host : '');
        return { address: reachable(written.host) || reachable(reported ?? ''), port: String(saved?.port ?? (written.port || 22)) };
    }, [reported, saved]);
}

function MachineRepairSheet(props: Props & CustomModalInjectedProps) {
    const { serverId, machineId, onClose, onChanged } = props;
    const known = useKnownSshAddress(serverId, machineId);
    const [address, setAddress] = React.useState<string | null>(null);
    const [port, setPort] = React.useState<string | null>(null);
    const { phase, install, activate, remove } = useMachineRepairSetup({
        serverId, machineId, online: props.online, brokerInstallationId: props.broker?.installationId, onChanged, onDone: onClose,
    });
    return (
        <MachineRepairSheetView {...props} phase={phase} address={address ?? known.address} port={port ?? known.port}
            onAddress={setAddress} onPort={setPort} onInstall={install} onActivate={activate} onRemove={remove}
            onAdminAccess={() => openMachineAdminAccess({ serverId, machineId, machineName: props.machineName, onClosed: () => undefined })} />
    );
}

function sheetTitle({ mode }: SheetFacts, phase: MachineRepairSetupPhase): string {
    if (phase.kind === 'leftover') return t('alwaysOnLookAfter.repair.leftoverTitle');
    return mode === 'remove' ? t('alwaysOnLookAfter.repair.turnOffTitle') : t('alwaysOnLookAfter.repair.setupTitle');
}

function readPort(value: string): number | null {
    const port = /^\d{1,5}$/u.test(value.trim()) ? Number(value) : 0;
    return port >= 1 && port <= 65535 ? port : null;
}

/** The sheet for each phase. The dev specimen draws it with fixture phases. */
export function MachineRepairSheetView(props: SheetFacts & Pick<CustomModalInjectedProps, 'onClose' | 'setChrome'> & Readonly<{
    phase: MachineRepairSetupPhase;
    address: string;
    port: string;
    onAddress: (address: string) => void;
    onPort: (port: string) => void;
    onInstall: (address: string, port: number) => void;
    onActivate?: (target: BrokerMachineRepairTargetV1) => void;
    onRemove: () => void;
    /** Opens the server's administrator access, for a setup that was refused because it is off. */
    onAdminAccess: () => void;
}>) {
    const { mode, phase, homeName, machineName, online, address, onClose, setChrome } = props;
    const { theme } = useUnistyles();
    const fieldTheme = usePluginUiTheme(theme);
    const gutter = useFlowSheetGutterPx();
    const running = phase.kind === 'running';
    const brokerCommand = phase.kind === 'broker-command' ? phase : null;
    const pending = running || brokerCommand?.pending === true;
    const [hostKeyInput, setHostKeyInput] = React.useState('');
    const hostKey = ManagedRepairHostKeyV1Schema.safeParse(hostKeyInput.trim());
    const fingerprint = hostKey.success ? computeSshHostKeyFingerprint(hostKey.data.split(' ')[1]!) : null;
    const wrongHostKey = hostKeyInput.trim() !== '' && !fingerprint;
    const leftover = phase.kind === 'leftover';
    const operation = running ? phase.operation : null;
    const question = operation ? readActionOperationSudoPrompt(operation.snapshot) : null;
    // The password question's own Send is then the one thing to press.
    const asking = question !== null;
    const port = readPort(props.port);
    const names = { home: homeName, machine: machineName };
    const refusal = running || phase.refusal === null ? null : machineRepairRefusalLine(phase.refusal, names);
    const effect = brokerCommand?.effect;
    const result = effect ? machineRepairResult({ press: { kind: 'settled', command: 'restart', effect }, online: false, canReboot: false }, names) : null;
    // Happier runs again: the steps are done, and only what was found remains.
    const finished = effect?.outcome === 'service_active';
    const title = sheetTitle(props, phase);
    const subtitle = leftover ? t('alwaysOnLookAfter.repair.leftoverBody', names)
        : props.broker && mode === 'install' ? undefined
        : mode === 'install' ? t('alwaysOnLookAfter.repair.setupBody', names)
        : t(online ? 'alwaysOnLookAfter.repair.turnOffBody' : 'alwaysOnLookAfter.repair.turnOffBodyOffline', names);
    const primary = mode === 'remove' ? t('alwaysOnLookAfter.repair.turnOff')
        : brokerCommand ? t('alwaysOnLookAfter.repair.restart')
        : props.broker ? t('alwaysOnLookAfter.repair.brokerFetch')
        : t(props.replacesAccess ? 'alwaysOnLookAfter.repair.setUpAgain' : 'alwaysOnLookAfter.repair.setUp');
    const canSubmit = mode === 'remove' || (address.trim() !== '' && port !== null && (!brokerCommand || !!fingerprint));
    const submit = () => {
        if (mode === 'remove') props.onRemove();
        else if (brokerCommand && canSubmit && port !== null && hostKey.success && fingerprint) {
            props.onActivate?.({ address: address.trim().toLowerCase(), port, hostKey: hostKey.data,
                fingerprint, publicKey: brokerCommand.publicKey });
        } else if (!brokerCommand && canSubmit && port !== null) props.onInstall(address.trim(), port);
    };
    const submitRef = React.useRef(submit);
    submitRef.current = submit;
    React.useEffect(() => {
        setChrome?.({ ...SHEET_CHROME, title, subtitle, footer: leftover || finished ? (
            <ModalCardFooterActions>
                <RoundButton testID={`${TEST_ID}.done`} title={t('common.done')} onPress={onClose} />
            </ModalCardFooterActions>
        ) : (
            <ModalCardFooterActions cancel={{ onPress: onClose, testID: `${TEST_ID}.cancel`, ...(running || effect ? { title: t('common.close') } : {}) }}>
                {asking ? null : <RoundButton testID={`${TEST_ID}.submit`} title={primary} disabled={!canSubmit || pending} loading={pending}
                    onPress={() => submitRef.current()} />}
            </ModalCardFooterActions>
        ) });
    }, [asking, canSubmit, effect, finished, leftover, onClose, pending, primary, running, setChrome, subtitle, title]);
    return (
        <CorePluginUiPresentationScope>
            <View style={[styles.body, { paddingHorizontal: gutter }]}>
                {leftover ? (
                    <View style={styles.command}>
                        {refusal ? <Text testID={`${TEST_ID}.refusal`} variant="body" style={styles.error} accessibilityRole="alert">{refusal}</Text> : null}
                        <Text variant="meta" style={styles.quiet}>{t('alwaysOnLookAfter.repair.leftoverCommand', names)}</Text>
                        <CodeBlockView code={REMOVE_COMMAND} language="bash" wrap showHeaderRow={false} showCopyButton scrollTestID={`${TEST_ID}.command`} />
                    </View>
                ) : null}
                {mode === 'install' && !finished ? (
                    <>
                        <HappierFieldRow testID={`${TEST_ID}.target`}>
                            <HappierField label={t('alwaysOnLookAfter.repair.address')} theme={fieldTheme}>
                                <HappierTextField testID={`${TEST_ID}.address`} label={t('alwaysOnLookAfter.repair.address')} value={address}
                                    placeholder="server.example.com" keyboardType="url" autoCapitalize="none" disabled={pending || !!brokerCommand} theme={fieldTheme}
                                    onChangeText={props.onAddress} />
                            </HappierField>
                            <HappierField label={t('alwaysOnLookAfter.repair.port')} theme={fieldTheme}
                                issue={props.port.trim() !== '' && port === null ? t('alwaysOnLookAfter.repair.portInvalid') : undefined}>
                                <HappierTextField testID={`${TEST_ID}.port`} label={t('alwaysOnLookAfter.repair.port')} value={props.port}
                                    keyboardType="numeric" disabled={pending || !!brokerCommand} theme={fieldTheme} onChangeText={props.onPort} />
                            </HappierField>
                        </HappierFieldRow>
                        {props.replacesAccess && !running && !props.broker ? <Text variant="body">{t('alwaysOnLookAfter.repair.replacesAccess')}</Text> : null}
                        {running || props.broker ? null : <Text variant="meta" style={styles.quiet}>
                            {`${t('alwaysOnLookAfter.repair.addressHint', names)} ${t('alwaysOnLookAfter.repair.approvalNote', names)}`}</Text>}
                    </>
                ) : null}
                {brokerCommand && !finished ? (
                    <View style={styles.command}>
                        <Text variant="body">{t('alwaysOnLookAfter.repair.brokerInstall', names)}</Text>
                        <CodeBlockView code={brokerCommand.command} language="bash" wrap showHeaderRow={false} showCopyButton
                            scrollTestID={`${TEST_ID}.command`} />
                        <HappierField label={t('alwaysOnLookAfter.repair.brokerHostKey')} theme={fieldTheme}
                            hint={wrongHostKey ? undefined : t('alwaysOnLookAfter.repair.brokerHostKeyHint')}
                            issue={wrongHostKey ? t('alwaysOnLookAfter.repair.brokerHostKeyHint') : undefined}>
                            <HappierTextField testID={`${TEST_ID}.hostKey`} label={t('alwaysOnLookAfter.repair.brokerHostKey')}
                                value={hostKeyInput} placeholder="ssh-ed25519 AAAA…" autoCapitalize="none" disabled={pending} theme={fieldTheme} onChangeText={setHostKeyInput} />
                        </HappierField>
                        {fingerprint ? <Text variant="body">{t('alwaysOnLookAfter.repair.brokerConfirm', {
                            address: address.trim().toLowerCase(), port: String(port), fingerprint,
                        })}</Text> : null}
                    </View>
                ) : null}
                {running && !question ? (
                    <Text testID={`${TEST_ID}.running`} variant="meta" style={styles.quiet} accessibilityLiveRegion="polite">
                        {phase.approvalPending ? t('alwaysOnLookAfter.repair.approvalPending')
                            : t(mode === 'remove' ? 'alwaysOnLookAfter.repair.removing' : 'alwaysOnLookAfter.repair.running', names)}
                    </Text>
                ) : null}
                {operation && question ? (
                    <View style={styles.question}>
                        <ActionOperationSudoQuestion key={question.id} operation={operation} presentation="rows" machineName={machineName} />
                    </View>
                ) : null}
                {result ? (
                    <View style={styles.command} accessibilityLiveRegion="polite">
                        <Text variant="body" style={finished ? undefined : styles.error}>{result.line}</Text>
                        {result.after ? <Text variant="meta" style={styles.quiet}>{result.after}</Text> : null}
                    </View>
                ) : null}
                {refusal && !leftover ? (
                    <Text testID={`${TEST_ID}.refusal`} variant="body" style={styles.error} accessibilityRole="alert">{refusal}</Text>
                ) : null}
                {phase.kind === 'form' && phase.refusal === MACHINE_ADMINISTRATOR_ACCESS_OFF ? (
                    <View style={styles.actions}>
                        <RoundButton testID={`${TEST_ID}.adminAccess`} size="small" display="secondary" onPress={props.onAdminAccess}
                            title={t('machineDetailPage.security.grade.recoverAdminAccess')} />
                    </View>
                ) : null}
            </View>
        </CorePluginUiPresentationScope>
    );
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s16, paddingBottom: theme.space.s16 },
    command: { gap: theme.space.s10 },
    actions: { flexDirection: 'row' },
    question: { borderRadius: theme.borderRadius.lg, borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.surface, overflow: 'hidden' },
    quiet: { color: theme.colors.text.secondary },
    error: { color: theme.colors.state.danger.textForeground },
}));
