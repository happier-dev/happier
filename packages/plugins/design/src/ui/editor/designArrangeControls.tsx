/**
 * Arrange controls of the Inspector: the Align & Distribute bar a multi-selection leads with, and the 3×3 alignment pad
 * of an auto-layout (flex or grid) container. The bar hands its choice to the canvas, which measures the selection and
 * writes one `layers/edit` batch (`designArrangeEdits`); the pad writes the container's alignment through `set_styles`.
 */
import type {
  DesignAlignment,
  DesignDistribution,
} from '../../render/designGestureGeometry.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { say } from '../designText.js';

type Styles = Readonly<Record<string, string>>;
export type DesignArrange = DesignAlignment | DesignDistribution;

const ALIGNMENTS: ReadonlyArray<
  readonly [DesignAlignment, DesignIconName, string]
> = [
  ['left', 'alignLeft', say('plugins.design.ui.alignLeft', 'Align left')],
  ['center', 'alignCenter', say('plugins.design.ui.alignHorizontalCentres', 'Align horizontal centres')],
  ['right', 'alignRight', say('plugins.design.ui.alignRight', 'Align right')],
  ['top', 'alignTop', say('plugins.design.ui.alignTop', 'Align top')],
  ['middle', 'alignMiddle', say('plugins.design.ui.alignVerticalCentres', 'Align vertical centres')],
  ['bottom', 'alignBottom', say('plugins.design.ui.alignBottom', 'Align bottom')],
];
const DISTRIBUTIONS: ReadonlyArray<
  readonly [DesignDistribution, DesignIconName, string]
> = [
  ['horizontal', 'distributeH', say('plugins.design.ui.distributeHorizontally', 'Distribute horizontally')],
  ['vertical', 'distributeV', say('plugins.design.ui.distributeVertically', 'Distribute vertically')],
];

/** The multi-selection's align bar and the one line on what it aligns to. Distribute needs three layers. */
export function DesignAlignBar({
  count,
  onArrange,
}: {
  count: number;
  onArrange: ((arrange: DesignArrange) => void) | undefined;
}) {
  const button = (
    [arrange, icon, label]: readonly [DesignArrange, DesignIconName, string],
    disabled: boolean,
  ) => (
    <button
      key={arrange}
      type="button"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onArrange?.(arrange)}
    >
      <DesignIcon name={icon} size={17} />
    </button>
  );
  return (
    <>
      <div
        className="dce-albar"
        role="toolbar"
        aria-label={say('plugins.design.ui.alignAndDistribute', 'Align and distribute')}
      >
        {ALIGNMENTS.map((entry) => button(entry, !onArrange))}
        <i className="dv" aria-hidden="true" />
        {DISTRIBUTIONS.map((entry) => button(entry, !onArrange || count < 3))}
      </div>
      <p className="dce-alnote">
        <DesignIcon name="info" size={14} />
        {say('plugins.design.ui.alignsToTheSelectionDistribute', 'Aligns to the selection. Distribute keeps the first and last in place.')}
      </p>
    </>
  );
}

const START = new Set([
  'start',
  'flex-start',
  'left',
  'top',
  'normal',
  'stretch',
  'baseline',
]);
const END = new Set(['end', 'flex-end', 'right', 'bottom']);
type AxisCell = 0 | 1 | 2;

const alignmentKeyword = (value: string | undefined) => value?.trim().split(/\s+/u).at(-1) || 'normal';
const cellOf = (keyword: string): AxisCell | undefined => {
  return START.has(keyword)
    ? 0
    : keyword === 'center'
      ? 1
      : END.has(keyword)
        ? 2
        : undefined;
};
const FLEX_VALUES = ['flex-start', 'center', 'flex-end'] as const;
const GRID_VALUES = ['start', 'center', 'end'] as const;

const flexAxes = (styles: Styles) => {
  const direction = styles['flex-direction']?.replace(/\s*!important\s*$/iu, '').trim().toLowerCase();
  return {
    column: direction === 'column' || direction === 'column-reverse',
    reverse: direction === 'row-reverse' || direction === 'column-reverse',
  };
};

const reverseCell = (cell: AxisCell): AxisCell => cell === 1 ? 1 : cell === 0 ? 2 : 0;

/**
 * Which cell of the 3×3 pad a container's alignment draws: flex places the main axis with `justify-content` and the
 * cross axis with `align-items`; grid places items with `justify-items` (x) and `align-items` (y). A distribution such
 * as space-between has no cell on its axis.
 */
export function designAutoLayoutCell(styles: Styles): {
  x: 0 | 1 | 2 | undefined;
  y: 0 | 1 | 2 | undefined;
} {
  if (styles.display === 'grid' || styles.display === 'inline-grid') {
    return {
      x: cellOf(alignmentKeyword(styles['justify-items'])),
      y: cellOf(alignmentKeyword(styles['align-items'])),
    };
  }
  const { column, reverse } = flexAxes(styles);
  const justify = alignmentKeyword(styles['justify-content']);
  const main = cellOf(justify);
  const cross = cellOf(alignmentKeyword(styles['align-items']));
  // A flex-relative edge follows the main axis. Logical and physical edges keep their side.
  const followsMain = justify === 'flex-start' || justify === 'flex-end' || justify === 'normal' || justify === 'stretch';
  const physicalMain = reverse && followsMain && main !== undefined ? reverseCell(main) : main;
  return column ? { x: cross, y: physicalMain } : { x: physicalMain, y: cross };
}

function autoLayoutPatch(
  styles: Styles,
  x: 0 | 1 | 2,
  y: 0 | 1 | 2,
): Record<string, string> {
  if (styles.display === 'grid' || styles.display === 'inline-grid') {
    return { 'justify-items': GRID_VALUES[x], 'align-items': GRID_VALUES[y] };
  }
  const { column, reverse } = flexAxes(styles);
  const main = column ? y : x;
  return {
    'justify-content': FLEX_VALUES[reverse ? reverseCell(main) : main],
    'align-items': FLEX_VALUES[column ? x : y],
  };
}

const ROWS = [say('plugins.design.ui.top', 'Top'), say('plugins.design.ui.center', 'Center'), say('plugins.design.ui.bottom', 'Bottom')] as const;
const COLUMNS = ['left', 'center', 'right'] as const;

/** The auto-layout alignment pad: nine cells, the current one marked, each a single `set_styles`. */
export function DesignAutoLayoutPad({
  styles,
  onPatch,
}: {
  styles: Styles;
  onPatch?: ((patch: Record<string, string>) => void) | undefined;
}) {
  const cell = designAutoLayoutCell(styles);
  return (
    <div className="dce-alpad" role="radiogroup" aria-label={say('plugins.design.ui.alignment', 'Alignment')}>
      {([0, 1, 2] as const).flatMap((y) =>
        ([0, 1, 2] as const).map((x) => {
          const on = cell.x === x && cell.y === y;
          return (
            <button
              key={`${x}${y}`}
              type="button"
              role="radio"
              aria-checked={on}
              aria-label={`${ROWS[y]} ${COLUMNS[x]}`}
              className={on ? 'on' : ''}
              disabled={!onPatch}
              onClick={() => {
                if (!on) onPatch?.(autoLayoutPatch(styles, x, y));
              }}
            >
              <i />
            </button>
          );
        }),
      )}
    </div>
  );
}
