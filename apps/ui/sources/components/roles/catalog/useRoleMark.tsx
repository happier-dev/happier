import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import type { RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { HappierSkeletonBlock } from '@happier-dev/plugin-ui/presentation';

import { START_AS_ICONS } from '@/components/sessions/new/startAs/startAsPickerTypes';
import { Icon } from '@/components/ui/icons/Icon';

import { useRoleEnginePresentation } from './useRoleEnginePresentation';

/**
 * A role's mark wherever a role is listed or opened: the agent it pins, in the Agent catalog's own
 * identity; a role that pins no engine runs on whichever agent starts it, so it carries the Role glyph
 * (lab settings:a). With `namesDefault`, an unpinned role shows the default agent.
 */
export function useRoleMark(serverId?: string | null, options?: Parameters<typeof useRoleEnginePresentation>[1]): (
  role: Pick<RoleArtifactV1, 'engine' | 'runsAs'>,
  size: number,
  roleId?: string,
) => React.ReactNode {
  const presentEngine = useRoleEnginePresentation(serverId, options);
  const { theme } = useUnistyles();
  return React.useCallback(
    (role, size, roleId) => {
      const engine = presentEngine(role.engine, size);
      // Until the Agent catalog names the agent an unpinned role follows, its mark is a quiet block of the same size.
      const agentMark = engine.pending
        ? <HappierSkeletonBlock width={size} height={size} radius={size / 2} color={theme.colors.surface.skeleton} />
        : engine.icon;
      return agentMark ?? <Icon name={START_AS_ICONS.role} size={size} color={theme.colors.text.secondary} />;
    },
    [presentEngine, theme.colors.surface.pressedOverlay, theme.colors.text.secondary],
  );
}
