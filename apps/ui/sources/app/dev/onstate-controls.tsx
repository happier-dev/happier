import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { ScopedTheme, useUnistyles } from 'react-native-unistyles';
import { useLocalSearchParams } from 'expo-router';
import { HappierRadioChoiceList } from '@happier-dev/plugin-ui/presentation';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { isDevRouteEnabled } from '@/auth/routing/devRoutePolicy';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { SelectionCheckGlyph } from '@/components/ui/selection/SelectionCheckGlyph';

const noop = () => {};

/** Static QA of the real on/off control owners in each canonical base theme. */
export default function OnStateControlsScreen() {
    const { theme } = useLocalSearchParams<{ theme?: string }>();
    if (!isDevRouteEnabled()) return null;
    return <ScopedTheme name={theme === 'dark' ? 'dark' : 'light'}><Controls /></ScopedTheme>;
}

function Controls() {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    return (
      <ScrollView style={{ flex: 1, backgroundColor: theme.colors.surface.base }} contentContainerStyle={{ padding: theme.space.s24 }}>
        <View testID="onstate-controls-specimen">
          <PageHeader title="Control appearance" description="On, off and disabled controls in the shared theme." />
          <ItemGroup title="Switches">
            <Item title="Enabled" rightElement={<Switch value onValueChange={noop} />} />
            <Item title="Off" rightElement={<Switch value={false} onValueChange={noop} />} />
            <Item title="Disabled on" rightElement={<Switch value disabled onValueChange={noop} />} />
            <Item title="Disabled off" rightElement={<Switch value={false} disabled onValueChange={noop} />} />
          </ItemGroup>
          <ItemGroup title="Choice">
            <HappierRadioChoiceList theme={pluginTheme} accessibilityLabel="Review depth" value="thorough" onChange={noop}
              options={[{ id: 'thorough', title: 'Thorough review' }, { id: 'quick', title: 'Quick review' }]} />
          </ItemGroup>
          <ItemGroup title="Checkboxes">
            <Item title="Included" rightElement={<SelectionCheckGlyph state="checked" />} />
            <Item title="Not included" rightElement={<SelectionCheckGlyph state="unchecked" />} />
            <Item title="Partly included" rightElement={<SelectionCheckGlyph state="mixed" />} />
          </ItemGroup>
        </View>
      </ScrollView>
    );
}
