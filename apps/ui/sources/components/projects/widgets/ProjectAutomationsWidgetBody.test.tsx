import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PrincipalRefV1 } from '@happier-dev/protocol/teams/principal';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import type { ProjectSurfaceTargetV1 } from '@/sync/domains/widgets/projectWidgetAreaContext';

const capturedProps = vi.hoisted(() => ({
  sourceAudience: undefined as readonly PrincipalRefV1[] | undefined,
  subjectName: undefined as string | undefined,
}));

vi.mock('@/components/workflows/triggers/SubjectTriggersSection', () => ({
  SubjectTriggersSection: (props: Readonly<{
    sourceAudience?: readonly PrincipalRefV1[];
    subjectName?: string;
  }>) => {
    capturedProps.sourceAudience = props.sourceAudience;
    capturedProps.subjectName = props.subjectName;
    return null;
  },
}));

import { ProjectAutomationsWidgetBody } from './ProjectAutomationsWidgetBody';

afterEach(() => {
  capturedProps.sourceAudience = undefined;
  capturedProps.subjectName = undefined;
  standardCleanup();
});

describe('ProjectAutomationsWidgetBody', () => {
  it('forwards the shared Project Source audience to SubjectTriggersSection so D8 share-too triggers', async () => {
    const owner: PrincipalRefV1 = { kind: 'team', teamId: 'team-1' };
    const member: PrincipalRefV1 = { kind: 'account', accountId: 'acct-2' };
    const target = {
      kind: 'project',
      projectKey: 'proj-1',
      source: {
        serverId: 'srv-1',
        source: {
          id: 'src-1',
          name: 'Shared App',
          revision: 1,
          owner,
          audience: [{ principal: member, level: 'view' }],
          createdByAccountId: 'acct-1',
        },
      },
    } as unknown as ProjectSurfaceTargetV1;

    const screen = await renderScreen(
      <ProjectAutomationsWidgetBody target={target} serverId="srv-1" />,
    );

    expect(capturedProps.subjectName).toBe('Shared App');
    expect(capturedProps.sourceAudience).toEqual([owner, member]);
    await screen.unmount();
  });

  it('passes undefined sourceAudience for a local-only Project with no Source', async () => {
    const target = {
      kind: 'project',
      projectKey: 'proj-local',
    } as unknown as ProjectSurfaceTargetV1;

    const screen = await renderScreen(
      <ProjectAutomationsWidgetBody target={target} serverId="srv-1" />,
    );

    expect(capturedProps.sourceAudience).toBeUndefined();
    await screen.unmount();
  });
});
