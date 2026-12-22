import * as React from 'react';
import type { DatabaseCellV1 } from '@happier-dev/plugin-sdk/database';
import { Text, type PluginTranslate } from '@happier-dev/plugin-ui';
import { countLabel } from './sizes.js';

type CellPresentation = Readonly<{
  text: string;
  tone: 'neutral' | 'muted';
  code: boolean;
  incomplete: boolean;
}>;

function byteCount(base64: string): number {
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

type CellPresentationOptions = Readonly<{
  /** A key or a reference names a row: its digits are an identity, never a grouped quantity (48212, not 48,212). */
  identifier?: boolean;
  /** One value among others on a list row's second line: JSON is named by its type, never spelled out. */
  brief?: boolean;
}>;

/**
 * One reading of a cell: NULL, an empty string, binary and a cut value never look alike.
 * The text is a display projection only; the cell itself stays the staged/compared value.
 */
export function presentCell(
  cell: DatabaseCellV1 | undefined,
  translate: PluginTranslate,
  options?: CellPresentationOptions,
): CellPresentation {
  if (!cell) return { text: '', tone: 'muted', code: false, incomplete: false };
  switch (cell.type) {
    case 'null':
      return { text: 'NULL', tone: 'muted', code: true, incomplete: false };
    case 'text':
      return cell.value.length === 0
        ? {
            text: translate('plugins.database.cell.empty', 'empty'),
            tone: 'muted',
            code: false,
            incomplete: false,
          }
        : { text: cell.value, tone: 'neutral', code: false, incomplete: false };
    case 'boolean':
      return {
        text: cell.value ? 'true' : 'false',
        tone: 'neutral',
        code: false,
        incomplete: false,
      };
    case 'integer': {
      // Grouping only where the value is a safe integer; larger values keep the engine's digits.
      const text = options?.identifier === true ? cell.value : countLabel(cell.value);
      return { text, tone: 'neutral', code: false, incomplete: false };
    }
    case 'decimal':
      return {
        text: cell.value,
        tone: 'neutral',
        code: false,
        incomplete: false,
      };
    case 'float':
      return {
        text: String(cell.value),
        tone: 'neutral',
        code: false,
        incomplete: false,
      };
    case 'json':
      return {
        text: options?.brief === true ? 'JSON' : cell.value,
        tone: 'neutral',
        code: true,
        incomplete: false,
      };
    case 'temporal':
      return {
        text: cell.value,
        tone: 'neutral',
        code: false,
        incomplete: false,
      };
    case 'binary':
      return {
        text: translate('plugins.database.cell.bytes', '{count} bytes', {
          count: countLabel(byteCount(cell.value)),
        }),
        tone: 'muted',
        code: false,
        incomplete: false,
      };
    case 'partial': {
      const total = cell.range.total;
      if (cell.valueType === 'binary')
        return {
          text: translate('plugins.database.cell.bytes', '{count} bytes', {
            count: countLabel(total ?? byteCount(cell.value)),
          }),
          tone: 'muted',
          code: false,
          incomplete: true,
        };
      return {
        text: cell.value,
        tone: 'neutral',
        code: cell.valueType === 'json',
        incomplete: true,
      };
    }
  }
}

// The Chromium control laid out six previews at this size in 3 ms. Grid cells can also be resized far beyond
// their default width. Keep a useful preview while leaving the complete value in the underlying cell.
export const RESTING_CELL_PREVIEW_CHARACTERS = 1024;

/** Slice only the resting display. Keep the underlying value, including any continuation, available on intent. */
export function previewCellText(text: string): string {
  if (text.length <= RESTING_CELL_PREVIEW_CHARACTERS) return text;
  const last = text.charCodeAt(RESTING_CELL_PREVIEW_CHARACTERS - 1);
  const end = last >= 0xd800 && last <= 0xdbff ? RESTING_CELL_PREVIEW_CHARACTERS - 1 : RESTING_CELL_PREVIEW_CHARACTERS;
  return text.slice(0, end) + '…';
}

/** The same bounded cell text for visible values, narrow titles and accessible row names. */
export function presentGridCell(
  cell: DatabaseCellV1 | undefined,
  translate: PluginTranslate,
  options?: CellPresentationOptions,
): CellPresentation {
  const shown = presentCell(cell, translate, options);
  const preview = previewCellText(shown.text);
  if (preview !== shown.text) return { ...shown, text: preview };
  if (shown.incomplete) return { ...shown, text: `${preview}…` };
  return shown;
}

export function CellText(
  props: Readonly<{
    cell: DatabaseCellV1 | undefined;
    translate: PluginTranslate;
    numberOfLines?: number;
    identifier?: boolean;
  }>,
) {
  const shown = presentGridCell(props.cell, props.translate, { identifier: props.identifier === true });
  return (
    <Text
      value={shown.text}
      tone={shown.tone}
      variant={shown.code ? 'code' : 'body'}
      numberOfLines={props.numberOfLines ?? 1}
    />
  );
}
