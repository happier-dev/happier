// One logo from the sprite outside the page (public/r11/marks/tree.svg, scripts/generate-tree-marks.mjs): inline, the logos
// of Home would add tens of kilobytes to its HTML. The sprite's contents belong to home-tree-html.js.
export const TREE_MARKS_URL = '/r11/marks/tree.svg';
export const MORE_MARKS_URL = '/r11/marks/more.svg';
export const treeMark = (id) => `<svg aria-hidden="true"><use href="${TREE_MARKS_URL}#${id}"/></svg>`;
