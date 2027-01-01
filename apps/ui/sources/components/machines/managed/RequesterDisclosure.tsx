import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierRequesterDisclosureContent, type HappierRequesterDisclosureHost } from '@happier-dev/plugin-ui/components';
import { happierPageTextMetrics } from '@happier-dev/plugin-ui/presentation';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { formatRequesterDisclosureCopy, formatSplitRequesterDisclosureCopy, holdRequesterMachineNotice, openSharedMachinesHelp, type RequesterDisclosureModel } from './requesterDisclosureNotice';

export type { RequesterDisclosureModel };

/** App-only localization and scaled-text binding. The public presenter owns all layout. */
export function RequesterDisclosureContent({ model }: Readonly<{ model: RequesterDisclosureModel }>) {
  const { theme } = useUnistyles();
  useHoldRequesterMachineNotice(model);
  const copy = formatRequesterDisclosureCopy(model);
  return <HappierRequesterDisclosureContent host={host}
    icon={<Icon name="hard-drives" size={16} color={theme.colors.text.secondary} />}
    model={{ title: copy.title, description: copy.description,
      learnMore: { label: t('machineRequester.howShared'), onPress: openSharedMachinesHelp } }} />;
}

function useHoldRequesterMachineNotice(model: RequesterDisclosureModel) {
  // Only what the person can see counts: a page kept in a hidden tab doesn't replace the notice.
  const visible = useLayoutPresentationActive();
  const { serverIdentityId, machineId } = model.machineKey ?? {};
  React.useEffect(() => visible && serverIdentityId && machineId
    ? holdRequesterMachineNotice({ serverIdentityId, machineId }) : undefined, [visible, serverIdentityId, machineId]);
}

/** Beside a fixed primary: whose Machine it is and how the sign-in lands there. `RequesterDisclosureExplanation` says the rest. */
export function RequesterDisclosureFoot({ model, testID }: Readonly<{ model: RequesterDisclosureModel; testID?: string }>) {
  const { theme } = useUnistyles();
  const copy = formatSplitRequesterDisclosureCopy(model);
  return <View testID={testID} style={styles.foot}>
    <View style={styles.footTitle}>
      <Icon name="hard-drives" size={16} color={theme.colors.text.secondary} />
      <host.Title>{copy.title}</host.Title>
    </View>
    <host.Description>{copy.signIn}</host.Description>
  </View>;
}

/** What `RequesterDisclosureFoot` leaves to the scrolling review: who can see and use what lands there. */
export function RequesterDisclosureExplanation({ model }: Readonly<{ model: RequesterDisclosureModel }>) {
  useHoldRequesterMachineNotice(model);
  return <View style={styles.explanation}>
    <host.Description>{formatSplitRequesterDisclosureCopy(model).explanation}</host.Description>
    <host.Link accessibilityRole="link" onPress={openSharedMachinesHelp}>{t('machineRequester.howShared')}</host.Link>
  </View>;
}

export function RequesterDisclosureLine({ machine }: Readonly<{ machine: string }>) {
  return <DisclosureLine>{t('machines.sharing.recipientTrustLead', { machine })}</DisclosureLine>;
}

/** One quiet sentence under the choice it is about: who else can read or reach something. */
export function DisclosureLine(props: Readonly<{ children: string; testID?: string }>) {
  return <Text testID={props.testID} style={styles.body}>{props.children}</Text>;
}

const host: HappierRequesterDisclosureHost = {
  Title: props => <Text {...props} style={styles.title} />,
  Description: props => <Text {...props} style={styles.body} />,
  Link: props => <Text {...props} style={styles.link} />,
};
const styles = StyleSheet.create(theme => ({
  foot: { gap: theme.space.s4 },
  footTitle: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
  explanation: { gap: theme.space.s8, paddingTop: theme.space.s12 },
  title: { ...Typography.default('semiBold'), ...happierPageTextMetrics('rowTitle'), color: theme.colors.text.primary, flex: 1 },
  body: { ...Typography.default(), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.secondary },
  link: { ...Typography.default('medium'), ...happierPageTextMetrics('rowDescription'), color: theme.colors.text.link },
}));
