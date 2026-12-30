import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { AlwaysOnPlacementChoice } from '@happier-dev/plugin-ui/components';
import { HomeHealthCheckFields } from '@happier-dev/plugins-machine-services/happier-plugin-ui/health-setup';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '@happier-dev/protocol/account/settings/notificationChannels';
import { buildHealthCheckMonitorPlacementInputV1, type HealthCheckMonitorPlacementInputV1 } from '@happier-dev/protocol/automations/automationApiV3';
import type { WorkflowRunsOnTargetV1 } from '@happier-dev/protocol/workflows';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { alwaysOnOutcomeLine, useActiveHomeAlwaysOnOffer } from '@/components/plans/alwaysOn/useAlwaysOnLookAfter';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { useAccountEncryptionMode } from '@/components/settings/account/useAccountEncryptionMode';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { FieldCardRowsContext, ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { Text } from '@/components/ui/text/Text';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { buildTriggerExecutionTarget, buildTriggerTarget, createDefaultThen, type TriggerThenValue } from '@/components/workflows/triggers/sessionTriggerForm';
import { FieldSelect, SendToSelect, ThenRows } from '@/components/workflows/triggers/TriggerPopover';
import { TriggerRunsOnRow } from '@/components/workflows/triggers/TriggerRunsOnRow';
import { useNotifyMeChannelOptions } from '@/components/workflows/triggers/useTriggerThenOptions';
import { Modal } from '@/modal';
import { ModalCardFooterActions } from '@/modal/components/card/ModalCardFooterActions';
import { useFlowSheetGutterPx } from '@/modal/components/card/ModalCardFrame';
import type { CustomModalInjectedProps } from '@/modal/types';
import { fetchPushTokenRegistrationProjection } from '@/sync/api/session/apiPush';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { serverFetch } from '@/sync/http/client';
import { addHomeHealthCheck } from '@/sync/ops/plans/addHomeHealthCheck';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { buildServiceCheckHref } from './deploymentNavigation';
import { describeHomeCheckRoom } from './homeCheckRoom';

const h = 'projects.deployments.monitoring.homeCheck' as const;
const TEST_ID = 'home-check';
const WHEN_FAILS = ['notifyMe', 'sendPrompt'] as const;
type WhenFails = (typeof WHEN_FAILS)[number];
export type FieldCheck = Parameters<React.ComponentProps<typeof HomeHealthCheckFields>['onChange']>[0];
type Check = HealthCheckMonitorPlacementInputV1['check'];
const PHONE = Object.freeze([{ channelId: BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID }]);
/** Telling the phone comes first: it needs nothing chosen and starts nothing. */
function defaultWhenFails(kind: WhenFails): TriggerThenValue {
  const then = createDefaultThen(kind);
  return then.kind === 'notifyMe' ? { ...then, channels: PHONE } : then;
}
const NO_WORKFLOWS = Object.freeze([]);
const NO_INPUT_TEXT = Object.freeze({});
const NOTHING = () => {};

type HomeCheckSheetProps = Readonly<{
  lifetime: ServerAccountScopeLifetime;
  /** The Environment whose page asked for the check. */
  subject?: HealthCheckMonitorPlacementInputV1['subject'];
  /** What the person typed before they chose the Home. */
  initialDraft?: unknown;
  /** Back to a check one of the person's machines runs, where the page that opened this has one. */
  onUseMachine?: () => void;
  /** The sheet is gone: dismissed, or the check was added. */
  onClosed?: () => void;
}>;

/** Add a check the Home runs by itself, so it keeps running while every computer is off. */
export function showHomeCheckSheet(props: HomeCheckSheetProps): string {
  return Modal.show({
    component: HomeCheckSheet,
    props,
    webPlacement: 'top',
    closeOnBackdrop: false,
    chrome: { kind: 'card', header: 'question', phonePresentation: 'sheet', scrollHost: 'bounded', bodyScroll: 'auto',
      dimensions: { size: 'md' }, testID: `${TEST_ID}-sheet`, title: t('projects.deployments.settingsSections.addCheck') },
  });
}

/** The check the Home would run, or null while a field is missing or not usable there: the placement owner decides. */
export function readHomeCheck(check: FieldCheck): Check | null {
  if (!check) return null;
  const candidate = check as Check;
  return buildHealthCheckMonitorPlacementInputV1({ automationId: 'new',
    triggerId: '00000000-0000-4000-8000-000000000000', expectedRevision: null, check: candidate }) ? candidate : null;
}

/** Where the Home checks from, and on an encrypted Account what of the check it can read. */
export function homeCheckAddressHint(encrypted: boolean, named: boolean): string {
  return t(!encrypted ? `${h}.addressHint` : named ? `${h}.addressAndNameHintEncrypted` : `${h}.addressHintEncrypted`);
}

/** What a check watches, in words; a heartbeat has no address of its own to name. */
function describeTarget(check: Check): string {
  if (check.kind.localId === 'heartbeat') return check.name ?? t(`${h}.heartbeatName`);
  const config = check.config as Readonly<Record<string, unknown>>;
  if (typeof config.endpoint === 'string') return config.endpoint;
  if (typeof config.hostname === 'string') return config.hostname;
  return `${String(config.host)}:${String(config.port)}`;
}

/** The Home itself tells the person's phone; it starts no computer for that. Any other place needs one that sends. */
function homeTells(then: TriggerThenValue): boolean {
  return then.kind === 'notifyMe' && then.channels.length === 1 && then.channels[0]!.channelId === PHONE[0]!.channelId;
}

/** Whether the Home says it knows no phone to notify. A read that fails claims nothing. */
function useNoPhoneRegistered(enabled: boolean, lifetime: ServerAccountScopeLifetime): boolean {
  const [none, setNone] = React.useState(false);
  React.useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    void runWithServerRequestAuthorityForServerAccountScope({ scope: lifetime.scope, activeRequest: serverFetch }, authority =>
      fetchPushTokenRegistrationProjection({ token: authority.context.token }, authority.request, {
        accountId: authority.scope.accountId,
        readTransport: authority.readTransport,
        signal: controller.signal,
        fresh: !authority.readTransport,
      }))
      .then(({ tokens }) => tokens.length === 0, () => false)
      .then(value => { if (!controller.signal.aborted && lifetime.isCurrent()) setNone(value); });
    return () => controller.abort();
  }, [enabled, lifetime]);
  return enabled && none;
}

/** Until the person writes their own words, they name the check as it is typed. */
function withDefaultWords(then: TriggerThenValue, name: string, address: string, heartbeat: boolean): TriggerThenValue {
  if (then.kind === 'sendPrompt') return { ...then, prompt: heartbeat ? t(`${h}.heartbeatPrompt`, { name }) : t(`${h}.prompt`, { address }) };
  return then.kind === 'notifyMe' ? { ...then, title: name,
    message: heartbeat ? t(`${h}.heartbeatMessage`, { name }) : t(`${h}.message`, { address }) } : then;
}

function HomeCheckSheet(props: HomeCheckSheetProps & CustomModalInjectedProps) {
  const { lifetime, setChrome, onClose, onUseMachine, onClosed } = props;
  const router = useRouter();
  const gutter = useFlowSheetGutterPx();
  const offer = useActiveHomeAlwaysOnOffer(lifetime.scope.serverId);
  const plain = useAccountEncryptionMode() === 'plain';
  const [fields, setFields] = React.useState<FieldCheck>(null);
  const [then, setThen] = React.useState<TriggerThenValue>(() => defaultWhenFails('notifyMe'));
  const [ownWords, setOwnWords] = React.useState(false);
  const [project, setProject] = React.useState<WorkflowRunsOnTargetV1 | null>(null);
  const [status, setStatus] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    const retirement = lifetime.onRetire(onClose);
    return () => retirement.dispose();
  }, [lifetime, onClose]);
  const onClosedRef = React.useRef(onClosed);
  onClosedRef.current = onClosed;
  React.useEffect(() => () => onClosedRef.current?.(), []);

  const check = React.useMemo(() => readHomeCheck(fields), [fields]);
  const address = check ? describeTarget(check) : null;
  const title = check?.name ?? address;
  const heartbeat = check?.kind.localId === 'heartbeat';
  const onFailure = React.useMemo(() => ownWords || address === null || title === null ? then
    : withDefaultWords(then, title, address, heartbeat), [address, heartbeat, ownWords, then, title]);
  const channels = useNotifyMeChannelOptions(then.kind === 'notifyMe', lifetime);
  const target = React.useMemo(() => buildTriggerTarget(onFailure, 'account'), [onFailure]);
  const room = offer.kind === 'unavailable' ? null : describeHomeCheckRoom(offer, props.subject);

  const changeFields = React.useCallback((next: FieldCheck) => {
    setStatus(null);
    setFields(next);
  }, []);
  const changeThen = (next: TriggerThenValue) => {
    setStatus(null);
    const words = (value: TriggerThenValue) => value.kind === 'sendPrompt' ? value.prompt
      : value.kind === 'notifyMe' ? `${value.title}\n${value.message}` : '';
    if (next.kind === onFailure.kind && words(next) !== words(onFailure)) setOwnWords(true);
    setThen(next);
  };

  const byHome = homeTells(onFailure);
  const noPhone = useNoPhoneRegistered(byHome, lifetime);
  const missing = !check ? t(`${h}.needsCheck`) : byHome ? null
    : (onFailure.kind === 'sendPrompt' && !onFailure.prompt.trim()) || (onFailure.kind === 'notifyMe' && !onFailure.message.trim())
      ? t(`${h}.needsWords`)
      : !project ? t(`${h}.needsPlace`)
        : target?.kind !== 'inline' ? t(`${h}.needsAgent`) : null;
  const canAdd = missing === null && room !== null && !room.blocked && !saving;

  const add = async () => {
    if (!canAdd || !check || title === null) return;
    const starts = byHome ? null : project && target?.kind === 'inline'
      ? { definition: target.definition, project, executionTarget: buildTriggerExecutionTarget(onFailure) } : undefined;
    if (starts === undefined) return;
    setSaving(true);
    setStatus(null);
    const result = await addHomeHealthCheck({ lifetime, offer, check, subject: props.subject,
      title: t(onFailure.kind === 'notifyMe' ? `${h}.notifyName` : `${h}.investigateName`, { name: title }),
      onFailure: starts });
    setSaving(false);
    if (!lifetime.isCurrent()) return;
    if (result.kind === 'added') {
      fireAndForget(sync.refreshAutomations());
      onClose();
      router.push(buildServiceCheckHref({ serverId: lifetime.scope.serverId, automationId: result.automationId, triggerId: result.triggerId,
        checkId: result.triggerId }));
      return;
    }
    const line = result.kind === 'failed' ? resolveWorkflowProblemPresentation(result.error).message
      : offer.kind === 'unavailable' ? null : alwaysOnOutcomeLine(result.outcome, offer.homeName);
    setStatus([line, result.leftBehind ? t(`${h}.leftBehind`) : null].filter(Boolean).join(' ') || null);
  };
  const addRef = React.useRef(add);
  addRef.current = add;

  const note = status ?? room?.notice ?? missing;
  const primary = room?.chargeTitle ?? t('projects.deployments.settingsSections.addCheck');
  React.useEffect(() => {
    setChrome?.({ kind: 'card', header: 'question', screenKey: 'form', title: t('projects.deployments.settingsSections.addCheck'),
      subtitle: t(`${h}.subtitle`),
      footer: <ModalCardFooterActions status={note} statusTestID={`${TEST_ID}.status`}
        cancel={{ onPress: onClose, disabled: saving, testID: `${TEST_ID}.cancel` }}>
        <RoundButton testID={`${TEST_ID}.add`} title={primary} disabled={!canAdd} loading={saving}
          {...(note ? { accessibilityHint: note } : {})} onPress={() => void addRef.current()} />
      </ModalCardFooterActions> });
  }, [setChrome, onClose, note, primary, canAdd, saving]);

  if (offer.kind === 'unavailable' || !room) return <SurfaceStateCard size="line" kind="loading" title={t('common.loading')} />;
  const fromLabel = t('projects.deployments.services.checkFrom');
  return <ListPresentationProvider value="page" pageInsets="contained" sectionRhythm="column">
    <View style={[styles.body, { paddingHorizontal: gutter }]}>
      <CorePluginUiPresentationScope translationNamespace="machineServices.healthSetup">
        <View style={styles.fields}>
          {onUseMachine ? <Text variant="label" style={styles.label}>{fromLabel}</Text> : null}
          {onUseMachine ? <AlwaysOnPlacementChoice offer={offer} value="alwaysOn" focus="monitoring"
            onChange={placement => { if (placement === 'machine') { onUseMachine(); onClose(); } }}
            machineDescription={t('alwaysOnLookAfter.monitorOnMachine')}
            alwaysOnDescription={t('alwaysOnLookAfter.monitorOnHome', { home: offer.homeName })}
            alwaysOnDetail={room.packDetail} showPlanOffer={room.startsPlan} accessibilityLabel={fromLabel} disabled={saving} testIDPrefix={`${TEST_ID}.from`} />
            : <FieldCardRowsContext.Provider value>
              <Item testID={`${TEST_ID}.from`} title={fromLabel} detail={offer.homeName} showChevron={false} />
              {room.packDetail}
            </FieldCardRowsContext.Provider>}
          <HomeHealthCheckFields initialDraft={props.initialDraft} onChange={changeFields}
            hostHint={homeCheckAddressHint(!plain, check?.name !== undefined)}
            {...(plain ? {} : { heartbeatHint: t(`${h}.heartbeatHintEncrypted`) })} />
        </View>
      </CorePluginUiPresentationScope>
      <ItemGroup title={t(`${h}.whenFails`)}>
        <FieldSelect testID={`${TEST_ID}.then`} title={t('workflows.triggers.then.label')} selectedId={onFailure.kind}
          items={WHEN_FAILS.map(kind => ({ id: kind, testID: `${TEST_ID}.then:${kind}`,
            title: t(kind === 'sendPrompt' ? `${h}.investigate` : 'workflows.triggers.then.notifyMe') }))}
          onSelect={kind => {
            if (kind === onFailure.kind || !WHEN_FAILS.some(entry => entry === kind)) return;
            setOwnWords(false);
            setStatus(null);
            setThen(defaultWhenFails(kind as WhenFails));
          }} />
        {onFailure.kind === 'notifyMe' ? <SendToSelect testID={`${TEST_ID}.send-to`} selected={onFailure.channels}
          options={[{ value: PHONE[0]!.channelId, label: t(`${h}.phoneAndDevices`) },
            ...(channels.result?.kind === 'ready' ? channels.result.options : []).filter(option => option.value !== PHONE[0]!.channelId)]}
          failure={channels.result?.kind === 'failed'
            ? { message: resolveWorkflowProblemPresentation(channels.result.error).message, retry: channels.retry } : null}
          {...(byHome ? { description: t(noPhone ? `${h}.noPhoneYet` : `${h}.nothingStarts`) } : {})}
          machineId={project?.machineId ?? null} onChange={next => changeThen({ ...onFailure, channels: next })} /> : null}
        {byHome ? null : <><TriggerRunsOnRow testID={`${TEST_ID}.runs-on`} accountLifetime={lifetime} target={project}
          onChange={next => { setStatus(null); setProject(next); }} description={t(`${h}.runsOnDescription`)} />
        <ThenRows testID={`${TEST_ID}.then`} then={onFailure} onChange={changeThen} scope="account"
          machineId={project?.machineId ?? null} serverId={lifetime.scope.serverId} directory={project?.directory ?? null}
          sendToOptions={null} sendToFailure={null}
          workflowOptions={NO_WORKFLOWS} workflowFields={NO_WORKFLOWS} rawInputText={NO_INPUT_TEXT}
          onChangeInputText={NOTHING} onChangeInputValue={NOTHING} pending={saving} /></>}
      </ItemGroup>
    </View>
  </ListPresentationProvider>;
}

const styles = StyleSheet.create(theme => ({
  body: { gap: theme.space.s24 },
  fields: { gap: theme.space.s16 },
  label: { color: theme.colors.text.primary },
}));
