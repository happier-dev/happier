import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { ServiceStatusDot } from '@/components/sessions/localServices/ServiceStatusDot';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { FieldValueItem } from '@/components/ui/forms/FieldValueItem';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { readBrowserLoopbackAddressPort, resolveExternalUrlTargetFromInput } from '@/sync/domains/browser/shell/address';
import { t } from '@/text';

import { formatReviewTryItAddress } from './reviewTryItDraft';

/** An app that runs on the Machine now; without a name its address says it. */
export type ReviewTryItService = Readonly<{ url: string; name: string | null }>;
export type ReviewTryItSignIn = Readonly<{ profileId: string; name: string }>;

export type ReviewTryItAppProps = Readonly<{
  testID: string;
  /** The address the testers get: the person's own choice, else the first app that runs. */
  appUrl: string | null;
  services: readonly ReviewTryItService[];
  signInId: string | null;
  /** The browser's saved sign-ins on the Machine; `null` until they are read. */
  signIns: readonly ReviewTryItSignIn[] | null;
  /** Why the saved sign-ins could not be read. */
  signInError?: string | null;
  /** The choices are about to be shown: the place to read the saved sign-ins. */
  onOpen?: () => void;
  onAppChange: (url: string) => void;
  onSignInChange: (profileId: string | null) => void;
  disabled?: boolean;
}>;

const OTHER_ADDRESS = 'other-address';
const NO_SIGN_IN = 'none';

/** The sentence keeps each language's own order; the names in it stand in full ink. */
function emphasize(sentence: string, names: readonly (string | null)[]): React.ReactNode {
  const parts: React.ReactNode[] = [];
  let from = 0;
  const found = names.flatMap(name => name ? [{ name, at: sentence.indexOf(name) }] : [])
    .filter(({ at }) => at >= 0).sort((a, b) => a.at - b.at);
  for (const { name, at } of found) {
    if (at < from) continue;
    parts.push(sentence.slice(from, at), <Text key={at} style={styles.name}>{name}</Text>);
    from = at + name.length;
  }
  return <>{parts}{sentence.slice(from)}</>;
}

/** A bare local address is served over http; the address owner reads every other one. */
export function readAppAddress(value: string): string | null {
  const typed = value.trim();
  const bareLocal = !typed.includes('://') && readBrowserLoopbackAddressPort(typed) !== null;
  const target = resolveExternalUrlTargetFromInput(bareLocal ? `http://${typed}` : typed);
  return target?.kind === 'externalUrl' ? target.url : null;
}

/** What every tester of the step shares, in one line; Change opens the app and the sign-in (lab qa-1216 `start:ctx`). */
export function ReviewTryItApp(props: ReviewTryItAppProps) {
  const [open, setOpen] = React.useState(false);
  const anchor = React.useRef<View | null>(null);
  const service = props.services.find(entry => entry.url === props.appUrl) ?? null;
  const address = props.appUrl ? formatReviewTryItAddress(props.appUrl) : null;
  const signIn = props.signInId === null ? null
    : props.signIns?.find(entry => entry.profileId === props.signInId)?.name
      ?? (props.signIns ? t('reviewWalkthrough.start.tryIt.savedSignInGone') : t('common.loading'));
  const line = address
    ? emphasize(t('reviewWalkthrough.start.tryIt.line', { app: service?.name ?? null, address, signIn }), [service?.name ?? null, address, signIn])
    : t('reviewWalkthrough.start.tryIt.chooseApp');
  const change = t(address ? 'common.change' : 'common.choose');
  const toggle = () => {
    if (!open) props.onOpen?.();
    setOpen(value => !value);
  };
  return (
    <View ref={anchor} collapsable={false} testID={props.testID} style={styles.line}>
      {service ? <ServiceStatusDot status="running" testID={`${props.testID}:running`} /> : null}
      <Text testID={`${props.testID}:line`} style={styles.words}>{line}</Text>
      <View style={styles.change}>
        <TextLinkButton testID={`${props.testID}:change`} presentation="inline" size="meta" tone="strong" label={change}
          accessibilityLabel={`${change}. ${t('reviewWalkthrough.start.tryIt.everyTesterTitle')}`}
          expanded={open} disabled={props.disabled} onPress={toggle} />
      </View>
      <AgentInputContentPopover open={open} anchorRef={anchor} anchor="field" testID={`${props.testID}:popover`}
        header={{ title: t('reviewWalkthrough.start.tryIt.everyTesterTitle'), description: t('reviewWalkthrough.start.tryIt.everyTesterLine') }}
        keyboardShouldPersistTaps="handled" onRequestClose={() => setOpen(false)}
        content={() => <ReviewTryItAppFields {...props} service={service} />} />
    </View>
  );
}

function ReviewTryItAppFields(props: ReviewTryItAppProps & Readonly<{ service: ReviewTryItService | null }>) {
  const { service, services, signIns } = props;
  const [appOpen, setAppOpen] = React.useState(false);
  const [signInOpen, setSignInOpen] = React.useState(false);
  const [typing, setTyping] = React.useState(service === null);
  const [invalid, setInvalid] = React.useState(false);
  const typesAddress = typing || services.length === 0;
  const items = React.useMemo<readonly DropdownMenuItem[]>(() => [
    ...services.map(entry => ({ id: entry.url, title: formatReviewTryItAddress(entry.url), subtitle: entry.name ?? undefined,
      icon: <ServiceStatusDot status="running" testID={`${props.testID}:service-dot`} /> })),
    { id: OTHER_ADDRESS, title: t('reviewWalkthrough.start.tryIt.anotherAddress') },
  ], [props.testID, services]);
  const signInItems = React.useMemo<readonly DropdownMenuItem[]>(() => [
    { id: NO_SIGN_IN, title: t('reviewWalkthrough.start.tryIt.noSignIn') },
    ...(signIns ?? []).map(entry => ({ id: entry.profileId, title: entry.name })),
  ], [signIns]);
  return (
    <View testID={`${props.testID}:fields`}>
      {services.length > 0 ? <DropdownMenu open={appOpen} onOpenChange={setAppOpen}
        items={items} selectedId={typesAddress ? OTHER_ADDRESS : service?.url ?? OTHER_ADDRESS}
        itemTrigger={{ title: t('reviewWalkthrough.start.tryIt.app'), itemProps: { testID: `${props.testID}:app` } }}
        onSelect={id => {
          setTyping(id === OTHER_ADDRESS);
          if (id !== OTHER_ADDRESS) props.onAppChange(id);
        }} /> : null}
      {typesAddress ? <FieldValueItem testID={`${props.testID}:address`} fieldTestID={`${props.testID}:address-field`}
        title={t(services.length > 0 ? 'reviewWalkthrough.start.tryIt.address' : 'reviewWalkthrough.start.tryIt.app')}
        value={props.appUrl && !service ? formatReviewTryItAddress(props.appUrl) : ''} placeholder="localhost:5173"
        error={invalid ? t('reviewWalkthrough.start.tryIt.addressInvalid') : undefined}
        onDraftChange={() => setInvalid(false)}
        onCommit={value => {
          const url = readAppAddress(value);
          setInvalid(url === null);
          if (url) props.onAppChange(url);
        }} /> : null}
      <DropdownMenu open={signInOpen} onOpenChange={setSignInOpen}
        items={signInItems} selectedId={props.signInId ?? NO_SIGN_IN}
        itemTrigger={{ title: t('reviewWalkthrough.start.tryIt.signInAs'),
          subtitle: props.signInError ?? undefined, itemProps: { testID: `${props.testID}:sign-in` } }}
        onSelect={id => props.onSignInChange(id === NO_SIGN_IN ? null : id)} />
    </View>
  );
}

const styles = StyleSheet.create(theme => ({
  // Lab `.q-ctx`: one tinted line on the step's edge, its words wrapping beside Change.
  line: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 40,
    paddingVertical: theme.space.s8, paddingHorizontal: theme.space.s12,
    borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
  words: { ...Typography.variant('body'), color: theme.colors.text.secondary, flex: 1, minWidth: 0 },
  name: { ...Typography.default('medium'), color: theme.colors.text.primary },
  change: { flexShrink: 0 },
}));
