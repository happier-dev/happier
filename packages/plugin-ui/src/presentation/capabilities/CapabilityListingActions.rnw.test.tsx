import { Text, View } from 'react-native';
import { expect, it } from 'vitest';

import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierCapabilityAddDetailAction, HappierCapabilityListingDetail, type HappierCapabilityAddHost } from './CapabilityAddBody.js';

const host: Omit<HappierCapabilityAddHost, 'ModeTabs'> = {
  Collection: () => <View />,
  Button: ({ title, testID }) => <Text testID={testID}>{title}</Text>,
  SourceFailure: ({ title }) => <Text>{title}</Text>,
  ErrorText: ({ children }) => <Text>{children}</Text>,
};

const listing = (phone: boolean) => <HappierCapabilityListingDetail item="release" itemKey="release"
  renderDetail={() => <View><Text accessibilityRole="header">Release checklist</Text><HappierCapabilityAddDetailAction /></View>}
  detailFooter={() => ({
    provenance: <Text testID="note">Saves your own copy.</Text>,
    primary: { label: 'Use', onPress: async () => null },
    secondary: <Text testID="like">0 likes</Text>,
  })}
  onClose={() => {}} pushed={phone} phone={phone} host={host} hairlineColor="transparent" testID="listing"
  labels={{ modesLabel: 'Ways to add', searchLabel: 'Search', retry: 'Retry', closeDetails: 'Close', added: 'Added', done: 'Done', addFailed: 'Failed' }} />;

it('keeps a listing primary and its second way in on one row on a phone, with the note beneath', () => {
  const page = mountThroughReactNativeWeb(listing(true));
  try {
    const row = page.container.querySelector('[data-testid="listing:detail-action-row"]');
    expect(row).not.toBeNull();
    expect(row!.querySelector('[data-testid="listing:primary"]')).not.toBeNull();
    expect(row!.querySelector('[data-testid="like"]')).not.toBeNull();
    expect(row!.querySelector('[data-testid="note"]')).toBeNull();
    expect(page.container.querySelector('[data-testid="note"]')).not.toBeNull();
  } finally {
    page.unmount();
  }
});
