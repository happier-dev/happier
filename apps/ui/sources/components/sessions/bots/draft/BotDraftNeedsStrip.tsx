import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { SetupNeedMark } from '@/components/sessions/bots/templates/SetupNeedMark';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { focusRingStyle } from '@/components/ui/interactions/interactionFeedback';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import type { BotDraftNeed, BotDraftStartModel, BotTemplateDraftModel } from './botTemplateDraftModel';

const isMissing = (need: BotDraftNeed) => need.state === 'missing' || need.state === 'needsInput' || need.state === 'working' || need.state === 'failed';

const machineCheckSpeaks = (template: BotTemplateDraftModel) => template.computer.state !== 'ready'
  && template.computer.name !== undefined && template.needs.some((need) => need.kind === 'software');

const canOffer = (need: BotDraftNeed) => isMissing(need) && (need.requirement === 'required' || need.canRepair);

/** Given, with something the person typed: it can be looked at again until Send. */
const canChange = (need: BotDraftNeed) => need.state === 'ready' && need.inputs !== undefined;

/** Given, and still the person's to change or take back. */
const canRevise = (need: BotDraftNeed) => canChange(need) || (need.state === 'ready' && need.onRemove !== undefined);

/** Whether the strip has anything to say; a Bot that needs nothing leaves its card as every other new session's. */
export const botDraftNeedsSpeak = (template: BotTemplateDraftModel) => template.status !== 'ready' || template.changed
  || template.askedAtSend !== null
  || machineCheckSpeaks(template) || template.needs.some((need) => canOffer(need) || canRevise(need));

/** The line on top of a Bot draft's card, if there is one: where it starts comes before what it needs there. */
export function botDraftCardNotice(bot: Readonly<{ template?: BotTemplateDraftModel; start?: BotDraftStartModel }>): React.ReactNode {
  const { template, start } = bot;
  if (start?.resendRequired || start?.waiting || (start && (start.offline || start.refusal) && !template?.askedAtSend)) return <BotDraftStartNotice start={start} />;
  return template && botDraftNeedsSpeak(template) ? <BotDraftNeedsStrip template={template} /> : undefined;
}

/**
 * What a Bot made from a template still needs, along the top of its first message (lab agents-at-work story 5). It is
 * quiet while the person writes; Send with something required missing turns the same strip into the question. A Bot that
 * needs nothing has no strip.
 */
export const BotDraftNeedsStrip = React.memo(function BotDraftNeedsStrip(props: Readonly<{ template: BotTemplateDraftModel }>) {
  const { template } = props;
  if (template.status === 'loading') return <StatusLine busy>{t('common.loading')}</StatusLine>;
  if (template.status === 'unavailable') {
    return (
      <StatusLine icon="warning" alert action={template.refusal?.retry
        ? <TextLinkButton testID="bot-draft-template-retry" size="meta" tone="strong" label={t('common.retry')} onPress={template.refusal.retry} />
        : undefined}>
        {template.refusal?.reason ?? t('botTemplates.unavailable')}
      </StatusLine>
    );
  }
  const changed = template.changed ? (
    <StatusLine icon="info" action={
      <TextLinkButton testID="bot-draft-template-changed-ok" size="meta" tone="strong" label={t('common.ok')} onPress={template.acknowledgeChange} />
    }>
      {t('botTemplates.templateChanged', { version: template.version })}
    </StatusLine>
  ) : null;
  const needs = <Needs template={template} />;
  return changed ? <>{changed}{needs}</> : needs;
});

type NeedValue = Readonly<Record<string, unknown>>;

function Needs({ template }: Readonly<{ template: BotTemplateDraftModel }>) {
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  // What is typed stays when Send asks for the same need, and after a sign-in that was closed. Cancel lets it go.
  const [typed, setTyped] = React.useState<Readonly<Record<string, NeedValue>>>({});
  const type = (key: string, value: NeedValue) => setTyped((all) => ({ ...all, [key]: value }));
  const asked = template.askedAtSend === null ? undefined
    : template.needs.find((need) => need.key === template.askedAtSend && need.state !== 'ready');
  if (asked) return <NeedQuestion template={template} need={asked} value={typed[asked.key]} onValue={type} />;
  const opened = template.needs.find((need) => need.key === openKey && need.inputs);
  if (opened) {
    return <NeedQuestion template={template} need={opened} value={typed[opened.key]} onValue={type} onClose={() => setOpenKey(null)}
      onCancel={() => { setOpenKey(null); setTyped(({ [opened.key]: _dropped, ...rest }) => rest); }} />;
  }
  const press = (key: string) => {
    if (template.needs.some((need) => need.key === key && need.inputs)) setOpenKey(key);
    else template.repair(key);
  };
  const machine = template.computer.name;
  const machineSpeaks = machineCheckSpeaks(template);
  if (machine && machineSpeaks && template.computer.state === 'checking') return <StatusLine busy>{t('botTemplates.needsChecking', { machine })}</StatusLine>;
  const required = template.needs.filter((need) => need.requirement === 'required' && canOffer(need)
    && !(need.kind === 'software' && template.computer.state === 'offline'));
  const optional = template.needs.filter((need) => need.requirement === 'optional' && canOffer(need));
  const ready = template.needs.filter((need) => need.state === 'ready');
  const offline = machine && machineSpeaks
    ? <StatusLine icon="info">{t('botTemplates.needsOffline', { machine })}</StatusLine> : null;
  // Everything it needs is already there: there is nothing to say.
  if (required.length === 0 && optional.length === 0 && !ready.some(canRevise)) return offline;
  return (
    <>
      {offline}
      <View testID="bot-draft-needs" style={styles.strip}>
        {required.length ? <Text variant="body" style={styles.label}>{t('botTemplates.needsStill')}</Text> : null}
        {required.map((need) => <NeedChip key={need.key} need={need} onPress={press} />)}
        {ready.map((need) => <NeedChip key={need.key} need={need} onPress={canChange(need) ? press : undefined} />)}
        {optional.map((need, index) => index > 0 ? <NeedChip key={need.key} need={need} onPress={press} /> : (
          // The label breaks to the next line with the first thing it names.
          <View key={need.key} style={[styles.labelled, required.length || ready.length ? styles.labelAfter : null]}>
            <Text variant="body" style={styles.label}>{t(required.length ? 'botTemplates.needsWait' : 'botTemplates.needsOptional')}</Text>
            <NeedChip need={need} onPress={press} />
          </View>
        ))}
      </View>
    </>
  );
}

/**
 * One need, in words: what is missing and the one step that gives it, with what the person has to type for it. Send asks
 * it with a way on without it (no `onClose`); a press on the need's chip opens the same with the way back.
 */
function NeedQuestion({ template, need, value, onValue, onClose, onCancel }: Readonly<{
  template: BotTemplateDraftModel;
  need: BotDraftNeed;
  value?: NeedValue;
  onValue: (key: string, value: NeedValue) => void;
  onClose?: () => void;
  onCancel?: () => void;
}>) {
  const machine = template.computer.name ?? '';
  const last = template.needs.filter((entry) => entry.requirement === 'required' && entry.state !== 'ready').length === 1;
  const software = need.kind === 'software';
  const input = need.inputs ? value ?? need.inputs.value : undefined;
  const fields = need.inputs && input ? resolveEffectiveInputFields({ inputHints: need.inputs.hints }, input) : [];
  const incomplete = need.inputs !== undefined && input !== undefined && !need.inputs.isComplete(input);
  const working = need.state === 'working';
  const fact = need.state === 'ready' ? `${need.name}.`
    : need.state === 'needsInput' ? t('botTemplates.needDetails', { name: need.name })
    : need.state === 'failed' ? t('botTemplates.needFailed', { name: need.name })
    // Nobody could look, so the question says that instead of calling it missing.
    : software && need.state === 'unknown' ? t('botTemplates.needSoftwareUnknown', { name: need.name, machine })
    : software ? t('botTemplates.needSoftwareMissing', { name: need.name, machine })
      : t(need.alreadyConnected ? 'botTemplates.needNotGiven' : 'botTemplates.needAccountMissing', { name: need.name });
  const sends = onClose === undefined;
  const verb = need.state === 'ready' ? t('common.save')
    : need.state === 'needsInput' ? t(sends && last ? 'botTemplates.saveAndSend' : 'common.save')
    : software
    ? t(sends && last ? 'botTemplates.installAndSend' : 'botTemplates.installNamed', { name: need.name })
    : need.alreadyConnected ? t(sends && last ? 'botTemplates.giveAndSend' : 'botTemplates.giveNamed', { name: need.name })
    : t(sends && last ? 'botTemplates.connectAndSend' : 'botTemplates.connectNamed', { name: need.name });
  return (
    <View testID="bot-draft-needs-ask" accessibilityRole={sends ? 'alert' : undefined} style={[styles.strip, styles.ask, fields.length ? styles.askOpen : null]}>
      <View style={styles.askWords}>
        <View style={styles.askMark}>
          {/* Something waits for the person; a need they opened themselves keeps its own mark. */}
          {sends ? <View style={styles.askDot} /> : <SetupNeedMark kind={need.kind} serviceId={need.serviceId} size="inline" />}
        </View>
        <Text variant="body" style={styles.askText}>
          <Text variant="body" emphasis="semiBold">{fact}</Text>
          {need.purpose ? ` ${need.purpose}` : ''}
        </Text>
      </View>
      {fields.length && input ? (
        <View testID="bot-draft-need-inputs" style={styles.askFields}>
          <ActionInputFields fields={fields} input={input} editable={!working} busy={working} frame="field"
            resolveFieldOptions={(field) => field.options ?? []} resolveFieldTestID={(field) => `bot-draft-need-${need.key}-${field.path}`}
            onPatch={(patch) => onValue(need.key, { ...input, ...patch })} />
        </View>
      ) : null}
      <View style={styles.askActions}>
        {sends ? (
          <RoundButton testID="bot-draft-send-anyway" size="small" display="inverted" title={t('botTemplates.sendAnyway')}
            disabled={working} onPress={template.sendAnyway} />
        ) : (
          <RoundButton testID="bot-draft-need-close" size="small" display="inverted" title={t('common.cancel')}
            disabled={working} onPress={onCancel} />
        )}
        {need.canRepair ? (
          <RoundButton testID="bot-draft-repair-and-send" size="small" loading={working} busyKeepsTitle disabled={incomplete}
            title={working ? t(software ? 'botTemplates.needInstalling' : 'botTemplates.needWaiting') : verb}
            onPress={() => {
              if (sends) {
                template.repairAndSend(input);
                return;
              }
              template.repair(need.key, input);
              onClose();
            }} />
        ) : null}
      </View>
    </View>
  );
}

function NeedChip(props: Readonly<{ need: BotDraftNeed; onPress?: (key: string) => void }>) {
  const { theme } = useUnistyles();
  const { need, onPress } = props;
  const required = need.requirement === 'required';
  const verb = t(need.kind === 'software' ? 'botTemplates.needInstall' : need.alreadyConnected ? 'botTemplates.needGive' : 'botTemplates.needConnect');
  const working = need.state === 'working';
  const given = need.state === 'ready';
  const pressable = onPress !== undefined && need.canRepair && !working;
  const body = (
    <>
      <SetupNeedMark kind={need.kind} serviceId={need.serviceId} size="inline" />
      <Text variant="body" emphasis="medium" numberOfLines={1} style={required || given ? styles.chipName : styles.chipNameQuiet}>{need.name}</Text>
      {given ? (
        <>
          <Icon name="check" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
          {pressable ? <Text variant="body" style={styles.chipNameQuiet}>{t('common.change')}</Text> : null}
        </>
      )
        : working ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
          : !need.canRepair ? null
            : required ? <View style={styles.chipVerb}><Text variant="body" emphasis="medium" style={styles.chipName}>{verb}</Text></View>
              : <Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
    </>
  );
  const chip = !pressable
    ? <View testID={`bot-draft-need-${need.key}`} style={[styles.chip, given ? styles.chipReady : required ? styles.chipRequired : null]}>{body}</View>
    : (
    <HappierPressable
      testID={`bot-draft-need-${need.key}`}
      accessibilityRole="button"
      accessibilityLabel={given ? `${t('common.change')} ${need.name}` : need.kind === 'software' ? t('botTemplates.installNamed', { name: need.name }) : t(need.alreadyConnected ? 'botTemplates.giveNamed' : 'botTemplates.connectNamed', { name: need.name })}
      accessibilityHint={need.purpose}
      onPress={() => onPress(need.key)}
      style={(state) => [
        styles.chip,
        given ? styles.chipGiven : required ? styles.chipRequired : null,
        state.hovered || state.pressed ? styles.chipHover : null,
        focusRingStyle({ focused: state.focused, color: theme.colors.border.focus }),
      ]}
    >
      {body}
    </HappierPressable>
  );
  if (!given || !need.onRemove) return chip;
  return (
    <View style={styles.given}>
      {chip}
      <IconButton testID={`bot-draft-need-${need.key}-remove`} iconName="x" variant="plain" size={24}
        accessibilityLabel={t('botTemplates.needRemove', { name: need.name })} tooltip={need.connectedAs ? `${need.connectedAs} · ${t('common.remove')}` : t('common.remove')} onPress={need.onRemove} />
    </View>
  );
}

/** The draft's computer chip holds every other choice; here stand the nearest ones. */
const OFFERED_COMPUTERS = 3;

/**
 * Where the Bot starts, when that needs saying (lab agents-at-work story 5): its computer is off, the sent message waits
 * for it, or it refused the start. The words and files stay in the field below; another computer is one press away.
 */
export function BotDraftStartNotice({ start }: Readonly<{ start: BotDraftStartModel }>) {
  const { theme } = useUnistyles();
  const { waiting, resendRequired } = start;
  const refused = waiting || resendRequired ? undefined : start.refusal;
  const withdraw = resendRequired?.withdraw ?? waiting?.withdraw;
  const lead = resendRequired ? t('session.pendingMessages.deliveryBlockedReasons.sessionNotStarted')
    : waiting ? t(start.offline ? 'botTemplates.waitingOff' : 'botTemplates.waitingFor', { machine: start.computerName })
    : refused ? t('botTemplates.startRefused', { machine: start.computerName }) : null;
  const needsAttention = resendRequired || refused;
  return (
    <View testID="bot-draft-start" accessibilityRole={needsAttention ? 'alert' : undefined} accessibilityLiveRegion="polite" style={[styles.strip, styles.ask]}>
      <View style={[styles.askWords, !lead && start.computers.length === 1 ? styles.askWordsBeside : null]}>
        <View style={styles.askMark}>
          {needsAttention ? <View style={styles.askDot} /> : <Icon name="cloud-slash" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />}
        </View>
        {lead ? (
          <View style={styles.askReason}>
            <Text variant="body" style={styles.askText}>
              <Text variant="body" emphasis="semiBold">{lead}</Text>
              {resendRequired ? null : ` ${refused ? refused.reason : t('botTemplates.waitingHere')}`}
            </Text>
            {refused?.showDetails ? <TextLinkButton testID="bot-draft-start-details" size="body" label={t('approvals.technicalDetails')} onPress={refused.showDetails} /> : null}
          </View>
        ) : <Text variant="body" style={styles.statusText}>{t(start.startsWhenOn ? 'botTemplates.computerOffStarts' : 'botTemplates.computerOff', { machine: start.computerName })}</Text>}
      </View>
      {withdraw || start.computers.length > 0 ? (
        <View style={styles.askActions}>
          {withdraw ? <RoundButton testID="bot-draft-start-withdraw" size="small" display="inverted" title={t('botTemplates.takeBack')} onPress={withdraw} /> : null}
          {start.computers.slice(0, OFFERED_COMPUTERS).map((computer) => (
            <RoundButton key={computer.key} testID={`bot-draft-start-use-${computer.key}`} size="small" display="inverted"
              title={t(waiting ? 'botTemplates.useInstead' : 'botTemplates.useComputer', { name: computer.name })} onPress={computer.use} />
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** The Bot was made and its first message didn't reach it: the words and files are still in the field below. */
export function UndeliveredFirstMessageNotice() {
  return <StatusLine icon="warning" alert>{t('botTemplates.firstMessageUndelivered')}</StatusLine>;
}

function StatusLine(props: Readonly<{
  children: string;
  icon?: 'info' | 'warning';
  busy?: boolean;
  alert?: boolean;
  action?: React.ReactNode;
}>) {
  const { theme } = useUnistyles();
  return (
    <View testID="bot-draft-needs-status" style={[styles.strip, styles.status]} accessibilityRole={props.alert ? 'alert' : undefined} accessibilityLiveRegion="polite">
      {props.busy ? <ActivitySpinner size="small" color={theme.colors.text.secondary} />
        : <Icon name={props.icon ?? 'info'} size={ICON_SIZE.sm} color={props.alert ? theme.colors.state.warning.textForeground : theme.colors.text.secondary} />}
      <Text variant="body" style={styles.statusText}>{props.children}</Text>
      {props.action ? <View>{props.action}</View> : null}
    </View>
  );
}

const CHIP_HEIGHT_PX = 30;

const styles = StyleSheet.create((theme) => ({
  strip: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    alignContent: 'center',
    gap: theme.space.s6,
    minHeight: 42,
    paddingVertical: theme.space.s6,
    paddingHorizontal: theme.space.s16,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.colors.border.subtle,
  },
  // One sentence: its words wrap between the mark and the action.
  status: { flexWrap: 'nowrap' },
  labelled: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, maxWidth: '100%' },
  label: { color: theme.colors.text.secondary, marginRight: theme.space.s2 },
  labelAfter: { marginLeft: theme.space.s8 },
  statusText: { flexShrink: 1, flexGrow: 1, color: theme.colors.text.secondary },
  ask: { columnGap: theme.space.s12, paddingVertical: theme.space.s8 },
  // The question keeps the line; its buttons move under it when the card is too narrow for both.
  askWords: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, flexGrow: 1, flexShrink: 1, flexBasis: 280, minWidth: 0 },
  // One short action keeps its place beside the words on a phone too.
  askWordsBeside: { flexBasis: 160 },
  askMark: { flexShrink: 0 },
  askDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
  given: { flexDirection: 'row', alignItems: 'center', maxWidth: '100%' },
  // The details link ends the sentence, and goes below it where the line is full.
  askReason: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: theme.space.s8, flexShrink: 1, minWidth: 0 },
  askText: { flexShrink: 1, color: theme.colors.text.primary },
  // With something to type it is a small form: its parts stand apart like any form's.
  askOpen: { rowGap: theme.space.s16, paddingVertical: theme.space.s12 },
  askFields: { flexBasis: '100%', gap: theme.space.s8 },
  askActions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s12, marginLeft: 'auto' },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: theme.space.s6,
    height: CHIP_HEIGHT_PX,
    maxWidth: '100%',
    paddingHorizontal: theme.space.s8,
    borderRadius: theme.borderRadius.md,
  },
  chipRequired: { borderWidth: StyleSheet.hairlineWidth, borderColor: theme.colors.border.default },
  // What is already there isn't a button: it stands on the line like its label.
  chipReady: { paddingHorizontal: 0, marginRight: theme.space.s4 },
  // Pressable, so its hover needs the room; its mark still starts where the message does.
  chipGiven: { marginLeft: -theme.space.s8 },
  chipHover: { backgroundColor: theme.colors.surface.hover },
  chipName: { flexShrink: 1, color: theme.colors.text.primary },
  chipNameQuiet: { flexShrink: 1, color: theme.colors.text.secondary },
  chipVerb: {
    paddingLeft: theme.space.s8,
    borderLeftWidth: StyleSheet.hairlineWidth,
    borderLeftColor: theme.colors.border.default,
  },
}));
