import * as React from 'react';
import { getThemeSurfaceReference, type SurfaceId } from '@happier-dev/plugin-sdk/ui';

import type { CodeEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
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
  const onInsertSelector = React.useCallback(async (surface: SurfaceId) => {
    if (readonly) return;
    const editor = editorRef.current;
    await editor?.flushPendingChange();
    const current = editor?.getValue() ?? source;
    const separated = current.endsWith('\n') || current.length === 0;
    onChange(`${current}${separated ? '' : '\n'}[data-surface="${surface}"][data-part="root"] {\n  \n}\n`);
    reveal(current.split('\n').length + (separated ? 0 : 1));
  }, [editorRef, onChange, readonly, reveal, source]);
  return { surfaces, onInsertSelector: readonly ? undefined : onInsertSelector };
}

/** One row per surface: its name, then the stable id and parts CSS addresses. */
export function ThemeSurfaceRows(props: Readonly<{
  surfaces: readonly ThemeSurfaceReferenceEntry[];
  onInsertSelector?: (surface: SurfaceId) => void;
}>) {
  const { onInsertSelector } = props;
  return (
    <>
      {props.surfaces.map((surface) => (
        <Item
          key={surface.id}
          testID={`settings-theme-surface-${surface.id}`}
          title={themeSurfaceLabel(surface.id)}
          subtitle={surface.parts.length > 0 ? `${surface.id} · ${surface.parts.join(', ')}` : surface.id}
          mode={onInsertSelector ? undefined : 'info'}
          onPress={onInsertSelector ? () => onInsertSelector(surface.id) : undefined}
          showChevron={false}
        />
      ))}
    </>
  );
}
