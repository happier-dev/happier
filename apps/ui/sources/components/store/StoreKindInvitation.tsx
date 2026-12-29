import * as React from 'react';
import { DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design/action-ids';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { BOARDS_ROUTE } from '@/components/boards/boardsRoutes';
import { buildPluginAppPageRoutePath } from '@/components/plugins/pages/pluginAppPageRoutePath';
import { useNewSessionEntryRouter } from '@/components/sessions/new/navigation/newSessionEntry';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { SETTINGS_ROUTES } from '@/components/settings/catalog/routes';
import { newProfileRoute } from '@/components/settings/profiles/profileCollectionRoutes';
import { promptCollectionDraftHref } from '@/components/settings/prompts/collection/promptCollectionRoutes';
import { newRoleRoute } from '@/components/settings/roles/roleCollectionRoutes';
import { SKILLS_NEW_ROUTE } from '@/components/settings/skills/skillsCollectionModel';
import { EmptyState } from '@/components/ui/empty/EmptyState';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { t, type TranslationKeyNoParams } from '@/text';

const DESIGN_HOME = buildPluginAppPageRoutePath({ pluginId: DESIGN_PLUGIN_ID, localId: 'design-home' });
const OPEN_DESIGN = { label: 'capabilities.store.startHere.open.design', href: DESIGN_HOME } as const;

/** Kinds people make themselves: what one is good for, and where one is made. `ask` has an Agent make it. */
const INVITATIONS = {
  designSystem: { title: 'capabilities.store.startHere.invite.designSystem', ...OPEN_DESIGN },
  designTemplate: { title: 'capabilities.store.startHere.invite.designTemplate', ...OPEN_DESIGN },
  asset: { title: 'capabilities.store.startHere.invite.asset', ...OPEN_DESIGN },
  board: { title: 'capabilities.store.startHere.invite.board', label: 'capabilities.store.startHere.open.boards', href: BOARDS_ROUTE },
  widget: { title: 'capabilities.store.startHere.invite.widget', label: 'widgetAdd.askTitle', href: null },
  projectSetup: { title: 'capabilities.store.startHere.invite.projectSetup', label: 'capabilities.store.startHere.open.projects', href: '/projects' },
  prompt: { title: 'capabilities.store.startHere.invite.prompt', label: 'promptLibrary.newPrompt', href: promptCollectionDraftHref('doc') },
  promptBundle: { title: 'capabilities.store.startHere.invite.promptBundle', label: 'capabilities.store.startHere.open.skill', href: SKILLS_NEW_ROUTE },
  role: { title: 'capabilities.store.startHere.invite.role', label: 'roles.settings.newRole', href: newRoleRoute() },
  launchProfile: { title: 'capabilities.store.startHere.invite.launchProfile', label: 'capabilities.store.startHere.open.preset', href: newProfileRoute() },
  approvalProfile: { title: 'capabilities.store.startHere.invite.approvalProfile', label: 'capabilities.store.startHere.open.approvals', href: SETTINGS_ROUTES.actions },
} as const satisfies Record<string, Readonly<{ title: TranslationKeyNoParams; label: TranslationKeyNoParams; href: string | null }>>;

type InvitedStoreKind = keyof typeof INVITATIONS;

export function isInvitedStoreKind(kind: string): kind is InvitedStoreKind {
  return Object.hasOwn(INVITATIONS, kind);
}

/** A kind page nobody has shared anything on yet: what the kind is good for and the way to a first one of your own. */
export function StoreKindInvitation({ kind }: Readonly<{ kind: InvitedStoreKind }>): React.ReactElement {
  const router = useRouter();
  const newSessionRouter = useNewSessionEntryRouter();
  const invitation = INVITATIONS[kind];
  const askForWidget = async () => {
    const lifetime = captureActiveServerAccountScopeLifetime();
    if (!lifetime) return;
    // Home's own Add surface, read only when somebody asks.
    const { buildHomeWidgetAddAsk } = await import('@/components/widgets/add/HomeWidgetAddPopover');
    buildHomeWidgetAddAsk({ scope: lifetime.scope, isCurrent: lifetime.isCurrent, navigateToNewSession: ({ draftId }) => {
      newSessionRouter.push({ pathname: '/new', params: buildNewSessionLaunchRouteParams({ draftId }) } as never);
    } }).onPick();
  };
  return <EmptyState testID={`store.kind.${kind}.empty`} layout="page" scene="noPlugins" title={t(invitation.title)}
    primaryAction={{ testID: `store.kind.${kind}.start`, label: t(invitation.label),
      onPress: () => invitation.href === null ? askForWidget() : router.push(invitation.href as never) }} />;
}
