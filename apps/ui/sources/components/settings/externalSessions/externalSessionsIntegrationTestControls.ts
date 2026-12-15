
type TestNode = Readonly<{ props: Record<string, any> }>;
type TestScreen = Readonly<{
  findByTestId: (testID: string) => TestNode | null;
  tree: Readonly<{ findAll: (predicate: (node: TestNode) => boolean) => readonly TestNode[] }>;
}>;

export type IntegrationActionControl = Readonly<{
  disabled: boolean;
  press: () => unknown;
}>;

/**
 * An integration row's action as a person reaches it: Review and Install, Enable and Disable are the row's switch;
 * Uninstall and Check again are entries in its "…" menu.
 */
export function findIntegrationAction(
  screen: TestScreen,
  key: string,
  action: string,
): IntegrationActionControl | null {
  const toggle = screen.findByTestId(
    `settings-external-sessions-action-${key}-${action}`,
  );
  if (toggle)
    return {
      disabled: toggle.props.disabled === true,
      press: () => toggle.props.onValueChange(!toggle.props.value),
    };
  const menu = screen.tree.findAll((node) =>
        node.props.overflowTriggerTestID ===
        `settings-external-sessions-integration-${key}-more` && Array.isArray(node.props.actions),
    )[0];
  const entry = (
    menu?.props.actions as
      | readonly Readonly<{
          id: string;
          disabled?: boolean;
          onPress: () => unknown;
        }>[]
      | undefined
  )?.find((candidate) => candidate.id === action);
  return entry
    ? { disabled: entry.disabled === true, press: () => entry.onPress() }
    : null;
}

/** Every action a row offers, switch first, then its menu entries. */
export function listIntegrationActions(
  screen: TestScreen,
  key: string,
): string[] {
  const toggle = ['review_install', 'enable', 'disable'].filter((action) =>
    screen.findByTestId(`settings-external-sessions-action-${key}-${action}`),
  );
  const menu = screen.tree.findAll((node) =>
        node.props.overflowTriggerTestID ===
        `settings-external-sessions-integration-${key}-more` && Array.isArray(node.props.actions),
    )[0];
  return [
    ...toggle,
    ...((
      menu?.props.actions as readonly Readonly<{ id: string }>[] | undefined
    )?.map((entry) => entry.id) ?? []),
  ];
}
