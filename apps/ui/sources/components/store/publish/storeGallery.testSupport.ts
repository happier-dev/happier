import { act, type ReactTestInstance } from 'react-test-renderer';

type GalleryScreen = Readonly<{
  findAll: (predicate: (node: ReactTestInstance) => boolean) => ReactTestInstance[];
  findByTestId: (testID: string) => ReactTestInstance | null;
}>;

type GalleryMenuAction = Readonly<{ id: string; onSelect: () => void | Promise<void> }>;

/** An image's "…" operation as its menu offers it, or null when the menu does not offer it. */
export function galleryImageAction(screen: GalleryScreen, key: string, id: 'move-earlier' | 'remove'): GalleryMenuAction | null {
  // The image's PageHeaderMenu: the node that carries the menu's test id and its actions.
  const [menu] = screen.findAll(node => node.props?.testID === `store.gallery.menu.${key}` && Array.isArray(node.props?.actions));
  return (menu?.props.actions as readonly GalleryMenuAction[] | undefined)?.find(action => action.id === id) ?? null;
}

/** Chooses an image's "…" operation the way its menu does. */
export async function chooseGalleryImageAction(screen: GalleryScreen, key: string, id: 'move-earlier' | 'remove'): Promise<void> {
  const action = galleryImageAction(screen, key, id);
  if (!action) throw new Error(`The gallery image ${key} offers no ${id}`);
  await act(async () => { await action.onSelect(); });
}

/** Whether this image's tile is the chosen cover, and names it so on its picture. */
export function galleryCoverState(screen: GalleryScreen, key: string): Readonly<{ chosen: boolean; label: string }> {
  const tile = screen.findByTestId(`store.gallery.tile.${key}`);
  return { chosen: tile?.props.accessibilityState?.checked === true, label: String(tile?.props.accessibilityLabel ?? '') };
}

/** The gallery's images in the order it draws them. */
export function galleryOrder(screen: GalleryScreen): string[] {
  const prefix = 'store.gallery.image.';
  const keys = screen.findAll(node => typeof node.type === 'string' && typeof node.props?.testID === 'string' && node.props.testID.startsWith(prefix))
    .map(node => String(node.props.testID).slice(prefix.length));
  return [...new Set(keys)];
}
