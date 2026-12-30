import * as React from 'react';
import { getThemeSurfacePaintMap, getThemeSurfaceReference, type SurfaceId } from '@happier-dev/plugin-sdk/ui';

import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Item } from '@/components/ui/lists/Item';
import { themeSurfaceLabel } from '@/theme/css/themeSurfaceLabels';
import type { ThemeSurfaceReferenceEntry } from './themeProfileEditorViewTypes';

/**
 * The surfaces CSS can address, read only while a CSS editor is shown, and the press that appends a
 * selector for one to the field. The theme editor's CSS view and personal Custom CSS both use it.
 */
export function useThemeSurfaceReference(input: Readonly<{
  active: boolean;
  readonly?: boolean;
  source: string;
  editorRef: React.RefObject<CodeEditorHandle | null>;
  onChange: (css: string) => void;
  reveal: (line: number) => void;
}>) {
  const { active, readonly, source, editorRef, onChange, reveal } = input;
  const surfaces = React.useMemo(() => (active ? getThemeSurfaceReference() : undefined), [active]);
  const onInsertSelector = React.useCallback(async (surface: SurfaceId, selector = `[data-surface="${surface}"][data-part="root"]`) => {
    if (readonly) return;
    const editor = editorRef.current;
    await editor?.flushPendingChange();
    const current = editor?.getValue() ?? source;
    const separated = current.endsWith('\n') || current.length === 0;
    onChange(`${current}${separated ? '' : '\n'}${selector} {\n  \n}\n`);
    reveal(current.split('\n').length + (separated ? 0 : 1));
  }, [editorRef, onChange, readonly, reveal, source]);
  return { surfaces, onInsertSelector: readonly ? undefined : onInsertSelector };
}

/** One row per surface: its name, then the stable id and parts CSS addresses. */
export function ThemeSurfaceRows(props: Readonly<{
  surfaces: readonly ThemeSurfaceReferenceEntry[];
  onInsertSelector?: (surface: SurfaceId, selector?: string) => void;
}>) {
  const { onInsertSelector } = props;
  const [openSurface, setOpenSurface] = React.useState<SurfaceId | null>(null);
  const items = React.useMemo(() => {
    if (openSurface === null) return [];
    const addresses = getThemeSurfacePaintMap(() => ({ label: '', paintRoles: [] }))
      .filter(({ address }) => address.surface === openSurface);
    const statefulParts = new Set(addresses.filter(({ address }) => address.state !== undefined).map(({ address }) => address.part));
    return addresses.flatMap(({ address, selector }) => {
      const option = (selector: string, state?: string) => ({
        id: selector,
        testID: `settings-theme-surface-${openSurface}-${address.part}-${state ?? 'base'}`,
        title: state ? `${address.part} · ${state}` : address.part,
      });
      return address.state === undefined && statefulParts.has(address.part)
        ? [option(selector), option(`${selector}[data-state="default"]`, 'default')]
        : [option(selector, address.state)];
    });
  }, [openSurface]);
  return (
    <>
      {props.surfaces.map((surface) => {
        const open = openSurface === surface.id;
        const row = (onPress?: () => void) => (
          <Item
            testID={`settings-theme-surface-${surface.id}`}
            title={themeSurfaceLabel(surface.id)}
            subtitle={surface.parts.length > 0 ? `${surface.id} · ${surface.parts.join(', ')}` : surface.id}
            mode={onPress ? undefined : 'info'}
            onPress={onPress}
            accessibilityExpanded={onPress ? open : undefined}
            showChevron={false}
          />
        );
        if (!onInsertSelector) return <React.Fragment key={surface.id}>{row()}</React.Fragment>;
        return (
          <DropdownMenu
            key={surface.id}
            open={open}
            onOpenChange={(next) => setOpenSurface(next ? surface.id : null)}
            items={open ? items : []}
            onSelect={(selector) => onInsertSelector(surface.id, selector)}
            trigger={({ toggle }) => row(toggle)}
          />
        );
      })}
    </>
  );
}
