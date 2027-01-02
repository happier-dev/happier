import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import type { SkillInstallPreviewV1 } from '@happier-dev/protocol/prompts/library/skills/skillActionSchemasV1';
import type { ReachRulesChangeV1 } from '@happier-dev/protocol/reach/reachRulesChangeV1';
import {
  readScmHostingRepositoryIdentityFromWebUrl,
  sameScmHostingRepositoryIdentity,
} from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { projectWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useWhereItsOnNames } from '@/components/capabilities/where/useWhereItsOnNames';
import {
  formatWhereItsOnSentence,
  sayWhereItsOn,
  whereItsOnReach,
} from '@/components/capabilities/where/whereItsOnPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

/** The batch names no Agent and no machine, only everywhere or a Project. */
const NO_AGENTS: readonly string[] = Object.freeze([]);
const NO_MACHINES: readonly Readonly<{ machineId: string; name: string }>[] = Object.freeze([]);

/** The one Project whose repository every found skill comes from; null for an upload, an index or an unknown repository. */
function readFoundProjectKey(
  items: readonly SkillInstallPreviewV1[],
  workspaceRefs: readonly WorkspaceRefV1[],
): string | null {
  const repositories = new Set<string | null>(items.map(({ provenance }) =>
    provenance.kind === 'link' && provenance.ref.kind === 'gitTree' ? provenance.ref.repo : null));
  const [repository] = repositories;
  if (repositories.size !== 1 || !repository) return null;
  const projectKeys = new Set(workspaceRefs.flatMap((ref) => {
    const identity = ref.repositoryIdentity;
    return identity && sameScmHostingRepositoryIdentity(
      readScmHostingRepositoryIdentityFromWebUrl(identity, repository, 'project'), identity)
      ? [projectWorkspaceRefV1(ref).projectKey] : [];
  }));
  return projectKeys.size === 1 ? [...projectKeys][0]! : null;
}

/** Where the ticked skills will be on once added, and the one press to their own Project and back. */
export function SkillBatchWhere(
  props: Readonly<{
    items: readonly SkillInstallPreviewV1[];
    /** Undefined: the add's own default. */
    where: ReachRulesChangeV1 | undefined;
    onChange: (where: ReachRulesChangeV1 | undefined) => void;
    disabled: boolean;
    testID: string;
  }>,
) {
  const { where, onChange } = props;
  const { names, workspaceRefs } = useWhereItsOnNames({ agentIds: NO_AGENTS, machines: NO_MACHINES });
  const projectKey = React.useMemo(
    () => readFoundProjectKey(props.items, workspaceRefs),
    [props.items, workspaceRefs],
  );
  const rules = React.useMemo(() => {
    const created = whereItsOnReach.createDefault('skill');
    return where ? whereItsOnReach.apply(created, where) : created;
  }, [where]);
  const label = where ? t('capabilities.where.everywhere')
    : projectKey !== null ? t('memoryContext.memory.searchOnlyProject') : null;
  return (
    <View style={styles.line}>
      <Text variant="meta" style={styles.place} testID={props.testID} accessibilityLiveRegion="polite">
        {formatWhereItsOnSentence(sayWhereItsOn(rules, names))}
      </Text>
      {label === null ? null : (
        <TextLinkButton
          size="meta"
          label={label}
          disabled={props.disabled}
          onPress={() => onChange(where || projectKey === null ? undefined
            : { kind: 'replace', rules: [{ target: { t: 'project', projectKey }, enabled: true }] })}
          testID={`${props.testID}.switch`}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  line: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    columnGap: theme.space.s12,
    minWidth: 0,
  },
  place: { flexShrink: 1, color: theme.colors.text.primary },
}));
