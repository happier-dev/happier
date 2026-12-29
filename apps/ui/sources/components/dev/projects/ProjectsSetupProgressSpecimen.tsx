import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ProjectsTreeSetupStatus } from '@/components/projects/ProjectsTreeRowAttention';
import { projectsTreeGlyphIcon } from '@/components/projects/projectsTreeRows';
import { Icon } from '@/components/ui/icons/Icon';
import { CollectionNavigationRow, CollectionRowOrder } from '@/components/ui/lists/collection/CollectionList';

const projects = [
  { key: 'acme-web', title: 'acme/web', team: 'Acme', settingUp: true },
  { key: 'acme-api', title: 'acme/api', team: 'Acme' },
  { key: 'acme-design', title: 'acme/design-system', team: 'Acme' },
  { key: 'happier', title: 'happier', selected: true },
  { key: 'website', title: 'website' },
  { key: 'dotfiles', title: 'dotfiles' },
];

const testID = 'projects-setup-progress-specimen';

/** Dev-only: the Projects column's ambient setup status, with local fixture rows. */
export function ProjectsSetupProgressSpecimen() {
  const { theme } = useUnistyles();
  return (
    <View testID={testID} style={styles.column}>
      {projects.map(({ key, title, team, settingUp, selected }, index) => (
        <CollectionRowOrder key={key} followed={index + 1 < projects.length} precedesSelected={projects[index + 1]?.selected === true}>
          <CollectionNavigationRow
            testID={`${testID}-row-${key}`}
            title={title}
            titleQualifier={team}
            icon={<Icon name={projectsTreeGlyphIcon('project')} size={16} color={theme.colors.text.secondary} />}
            disclosure={{ expanded: false, onToggle: () => undefined }}
            onPress={() => undefined}
            selected={selected === true}
            accessibilityLabel={team ? `${title}, ${team}` : title}
            status={settingUp ? <ProjectsTreeSetupStatus attention="working" testID={`${testID}-${key}`} /> : undefined}
          />
        </CollectionRowOrder>
      ))}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  // The Projects column's width in the lab's desk.
  column: {
    width: 340,
    height: 560,
    backgroundColor: theme.colors.surface.base,
  },
}));
