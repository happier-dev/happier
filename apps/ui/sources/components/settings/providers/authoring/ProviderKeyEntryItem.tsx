import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { ProviderExternalLink } from '../ProviderExternalLinkItem';
import { ProviderSavedSecretControl } from '../ProviderPageParts';

/**
 * The API key of a provider being added, asked for where it is needed (PA1): one row, "Add key" opening
 * the Connect sheet at the button (a new key or a saved one), then the chosen key's name and Replace.
 * Projected Provider links sit beside the key control.
 */
export function ProviderKeyEntryItem(
  props: Readonly<{
    /** What the key is for, said while the Account can save one. */
    description: string;
    keyUrl?: string | null;
    websiteUrl?: string | null;
    secretSelected: boolean;
    selectedSecretName?: string | null;
    savedSecretSelectionEnabled: boolean;
    /** Receives the press, so the sheet hangs from the button that opened it. */
    onPickSecret: (event?: unknown) => void;
    /** Save was refused for want of a key: said here, where one is added. */
    error?: string;
    controlRef?: React.ComponentProps<typeof ProviderSavedSecretControl>['controlRef'];
  }>,
): React.ReactElement {
  const getKey = !props.secretSelected && props.savedSecretSelectionEnabled && props.keyUrl ? props.keyUrl : null;
  return (
    <Item
      testID="settings-provider-authoring-api-key"
      title={t('settingsProviders.authoring.apiKey')}
      subtitle={
        props.savedSecretSelectionEnabled
          ? props.description
          : t('settingsProviders.local.accountScopeMismatchDescription')
      }
      subtitleLines={0}
      showChevron={false}
      rightElement={
        <View style={styles.control}>
          <View style={styles.trailing}>
            {props.websiteUrl ? <ProviderExternalLink kind="providerWebsite" url={props.websiteUrl} /> : null}
            {getKey ? <ProviderExternalLink kind="getApiKey" url={getKey} /> : null}
            <ProviderSavedSecretControl
              testID="settings-provider-authoring-api-key"
              saved={props.secretSelected}
              selectedName={props.selectedSecretName}
              disabled={!props.savedSecretSelectionEnabled}
              onChoose={props.onPickSecret}
              controlRef={props.controlRef}
              error={props.error}
            />
          </View>
          {props.error ? <FieldErrorText testID="settings-provider-authoring-api-key.error">{props.error}</FieldErrorText> : null}
        </View>
      }
      rightElementOutsidePressable
    />
  );
}

const styles = StyleSheet.create((theme) => ({
    control: {
        alignItems: 'flex-end',
        gap: theme.space.s4,
    },
    trailing: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: theme.space.s16,
    },
}));
