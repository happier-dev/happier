// The thirteen obstacles of the minigolf course (journey.js), and the way the ball takes through each. x runs to the right from the middle of
// the obstacle, y is the height over the lane. A way is [when, x, y, how high it flies between, hidden inside]; the loop turns by itself.
const WOOD = '#8a5a34', RED = '#d8483c', CREAM = '#fff3dc', INK = '#2b2622', BLUE = '#4a7fd6', TEAL = '#2f9aa8', SUN = '#f2b632';
const brick = (x, y, w, h, fill) => `<path d="M${x} ${y}h${w}v${h}h${-w}z" fill="${fill}"/>`;

export const HOLES = [
  { // The coffee pot: in at the bottom, out of the spout. This is where ideas come from.
    way: [[0.34, -58, 0], [0.52, 104, 112, 0, 1], [0.74, 160, 0, 26], [0.86, 190, 0, 12], [1, 215, 0]],
    art: `<path d="M-64 0c-14-60-6-104 14-128h84c20 24 28 68 14 128z" fill="${RED}"/><path d="M44-56c34 0 26-48 62-62l8 12c-26 12-20 74-66 82z" fill="${RED}"/><path d="M-60-104c-46-4-46 70 4 66" fill="none" stroke="${RED}" stroke-width="13"/><path d="M-54-128h92l-8-16h-76z" fill="${CREAM}"/><circle cx="-8" cy="-150" r="9" fill="${CREAM}"/><path d="M-60 0v-14a18 18 0 0 1 36 0V0z" fill="${INK}"/><path d="M-46-86h60M-46-72h40" stroke="${CREAM}" stroke-width="5" stroke-linecap="round" opacity=".8"/>`,
  },
  { // Steps, one after the other, and a slide down.
    way: [[0.22, -104, 0], [0.32, -74, 32, 16], [0.42, -38, 64, 16], [0.52, -2, 96, 16], [0.62, 34, 128, 16], [0.7, 62, 128], [0.86, 150, 0], [1, 215, 0]],
    art: `${[0, 1, 2, 3].map((i) => `${brick(-92 + i * 36, -32 * (i + 1), 36, 32 * (i + 1), i % 2 ? SUN : '#e8a13a')}<text x="${-74 + i * 36}" y="${-32 * (i + 1) + 23}" text-anchor="middle" font-size="19" font-weight="600" fill="${INK}">${i + 1}</text>`).join('')}${brick(52, -128, 16, 128, WOOD)}<path d="M66-128L148 0" stroke="${CREAM}" stroke-width="9" stroke-linecap="round"/><path d="M68-128L110 0" stroke="${WOOD}" stroke-width="6"/>`,
  },
  { // A rainbow somebody has just painted: the pot still drips.
    way: [[1, 215, 0]],
    art: `${[['#d8483c', 96], [SUN, 80], ['#5fae7b', 64], [BLUE, 48]].map(([c, r]) => `<path d="M${-r} 0V-34a${r} ${r} 0 0 1 ${2 * r} 0V0" fill="none" stroke="${c}" stroke-width="16"/>`).join('')}<g transform="translate(62 -152) rotate(24)"><path d="M-20-22h40l-5 40h-30z" fill="#d7dbe4"/><path d="M-20-22h40l-1 9h-38z" fill="#8d6bd1"/><path d="M-20-22c4-26 36-26 40 0" fill="none" stroke="#8e95a3" stroke-width="3"/></g><path class="en-go__drip" d="M44-140c-5 8-5 14 0 14s5-6 0-14z" fill="#8d6bd1"/>`,
  },
  { // The windmill. It turns, whoever is at lunch.
    way: [[0.36, -46, 0], [0.6, 46, 0, 0, 1], [1, 215, 0]],
    art: `<path d="M-52 0l14-150h76L52 0z" fill="${CREAM}"/><path d="M-46-150c6-36 86-36 92 0z" fill="${RED}"/><path d="M-20 0v-22a20 20 0 0 1 40 0V0z" fill="${INK}"/><rect x="-13" y="-92" width="26" height="28" rx="3" fill="#8fa9c4"/><g class="en-go__sails"><circle cx="0" cy="-138" r="96" fill="none"/>${[0, 90, 180, 270].map((a) => `<g transform="rotate(${a} 0 -138)"><path d="M0-138v-92" stroke="${WOOD}" stroke-width="6"/><path d="M4-226h26v66H4z" fill="${BLUE}"/><path d="M4-204h26M4-182h26" stroke="${CREAM}" stroke-width="3"/></g>`).join('')}<circle cx="0" cy="-138" r="9" fill="${INK}"/></g>`,
  },
  { // The loop. Round again, until everybody is content.
    way: [[0.26, 0, 0], [0.74, 0, 0], [1, 215, 0]], loop: 68,
    art: `<circle cx="0" cy="-74" r="80" fill="none" stroke="${TEAL}" stroke-width="13"/><circle cx="0" cy="-74" r="80" fill="none" stroke="${CREAM}" stroke-width="3" stroke-dasharray="10 12"/><path d="M-96 0h192" stroke="${TEAL}" stroke-width="7"/>`,
  },
  { // Over the pond. Somebody has tried it before you.
    way: [[0.36, -118, 0], [0.48, -54, 48], [0.74, 100, 0, 62], [0.84, 138, 0, 12], [1, 215, 0]],
    art: `<path d="M-122 0l70-50V0z" fill="${SUN}"/><path d="M-122 0l70-50" stroke="${WOOD}" stroke-width="7" stroke-linecap="round"/><path d="M-44 2h128l-10 18h-108z" fill="#5fc0e0"/><g class="en-go__duck"><path d="M4-2c-20 0-22-20-6-20 4 0 8 4 14 4 0-12 6-18 14-18s13 6 11 13c10 0 10 21-12 21z" fill="#ffd94d"/><circle cx="28" cy="-27" r="2.2" fill="${INK}"/><path d="M37-26l11 3-10 4z" fill="#ef7f2f"/></g>`,
  },
  { // The gate opens when somebody says yes.
    way: [[0.34, -66, 0], [0.56, -66, 0], [1, 215, 0]],
    art: `<path d="M-46-190h20v190h-20zM40-190h20v190H40z" fill="#d9dce6"/><path d="M-62-196H76v-30h-20v14H38v-14H18v14H-4v-14h-20v14h-18v-14h-20z" fill="#aeb4c6"/><clipPath id="en-gate"><path d="M-30-196h72V0h-72z"/></clipPath><g clip-path="url(#en-gate)"><g class="en-go__gate"><path d="M-26-178h66v176h-66z" fill="${WOOD}"/><path d="M-9-178v176M8-178v176M25-178v176" stroke="#6d4425" stroke-width="3"/><path d="M-26-140h66M-26-60h66" stroke="#3c4356" stroke-width="8"/></g></g><path d="M-46-190h20v190h-20z" fill="#d9dce6"/>`,
  },
  { // An owl that never looks away.
    way: [[1, 215, 0]],
    art: `<path d="M-60 0v-44M60 0v-44" stroke="${WOOD}" stroke-width="13"/><path d="M-84-46H84" stroke="${WOOD}" stroke-width="15" stroke-linecap="round"/><path d="M-58-54c-8-94 6-134 58-134s66 40 58 134z" fill="#7a5c86"/><path d="M-56-166l-4-34 34 18zM56-166l4-34-34 18z" fill="#7a5c86"/><path d="M-30-56c-4-40 8-58 30-58s34 18 30 58z" fill="#cbb6d6"/><path d="M-16-96l8 7 8-7M0-80l8 7 8-7M-24-74l8 7 8-7" stroke="#7a5c86" stroke-width="3" fill="none"/><circle cx="-24" cy="-144" r="23" fill="#fff"/><circle cx="24" cy="-144" r="23" fill="#fff"/><g class="en-go__eyes"><circle cx="-24" cy="-144" r="10" fill="${INK}"/><circle cx="24" cy="-144" r="10" fill="${INK}"/></g><path d="M-7-128h14l-7 13z" fill="${SUN}"/><path d="M-26-52v-7M-14-52v-7M14-52v-7M26-52v-7" stroke="${SUN}" stroke-width="6" stroke-linecap="round"/>`,
  },
  { // A pipe that broke at night, a lamp, and tape.
    way: [[0.28, -112, 0], [0.42, -8, 0, 0, 1], [0.56, 8, 0], [0.74, 112, 0, 0, 1], [1, 215, 0]],
    art: `<path d="M-112 0v-46h84l9 12-9 11 8 11-8 12zM112 0v-46H30l-9 12 9 11-8 11 8 12z" fill="#9aa3b5"/><path d="M-120-52h16V0h-16zM104-52h16V0h-16z" fill="#7b8498"/><g class="en-go__tape"><path d="M-30-49h62v18h-62z" fill="${SUN}"/><path d="M-30-40h62" stroke="#d99a1c" stroke-width="2"/></g><path d="M74-46v-92" stroke="${INK}" stroke-width="5"/><path d="M58-138h32l-6-24H64z" fill="${INK}"/><circle class="en-go__lamp" cx="74" cy="-132" r="9" fill="#fff0b0"/>`,
  },
  { // Sand. Here it stands still.
    way: [[0.32, -4, -10], [0.66, -4, -10], [0.84, 128, 0, 70], [1, 215, 0]], shakes: true,
    art: `<path d="M-108 2c10-16 40-10 56-14 26-8 40 8 62 2 24-6 40-10 56 2 14 6 30 0 38 10-10 24-198 26-212 0z" fill="#eccb8c"/><path d="M-70 6c16-6 28-4 40 0M36 4c14-6 26-4 40 2" stroke="#c9a05c" stroke-width="3" fill="none" stroke-linecap="round"/><path d="M-92-2v-92" stroke="${WOOD}" stroke-width="5" stroke-linecap="round"/><path d="M-106-94h28M-103-94v20M-94-94v20M-85-94v20" stroke="${WOOD}" stroke-width="4" stroke-linecap="round"/>`,
  },
  { // In at the slot, out at the bottom: an answer on its way.
    way: [[0.3, -84, 0], [0.5, -4, 138, 34], [0.66, 6, 10, 0, 1], [0.8, 84, 0], [1, 215, 0]],
    art: `<path d="M-44 0v-150c0-52 88-52 88 0V0z" fill="${RED}"/><path d="M-52-150h104v13H-52zM-52-14H52V0H-52z" fill="#a83228"/><rect x="-28" y="-132" width="56" height="11" rx="4" fill="${INK}"/><rect x="-26" y="-108" width="52" height="44" rx="3" fill="${CREAM}"/><path d="M-26-106L0-84l26-22" fill="none" stroke="${RED}" stroke-width="4"/><path d="M44-34c-18 0-26 8-26 34h26z" fill="${INK}"/>`,
  },
  { // The gramophone tells everybody.
    way: [[0.32, -72, 0], [0.5, 66, 104, 0, 1], [0.8, 176, 0, 44], [1, 215, 0]], cheers: true,
    art: `<path d="M-74 0v-46H40V0z" fill="${WOOD}"/><path d="M-74-46H40v8H-74z" fill="#6d4425"/><path d="M-72 0v-14a16 16 0 0 1 32 0V0z" fill="${INK}"/><ellipse cx="-20" cy="-52" rx="46" ry="8" fill="${INK}"/><path d="M-50-54c-24-60 24-70 60-78" fill="none" stroke="${SUN}" stroke-width="12"/><path d="M4-142C40-152 66-184 78-196c28 24 28 118 0 144C66-70 40-116 8-122z" fill="${SUN}"/><ellipse cx="80" cy="-124" rx="20" ry="73" fill="#c9861c"/>`,
  },
  { // The last hole keeps the ball. Not here.
    way: [[0.36, -104, 8], [0.52, 20, 90, 0, 1], [0.68, 26, 214, 0], [0.9, 176, 0, 22], [1, 215, 0]], spouts: true,
    art: `<path d="M122-30c0-8 6-60 40-76-4 30-16 50-30 60z" fill="#4d7fae"/><path d="M152-104c-20 0-40-6-44-26 26-4 44 6 44 26zM152-104c20 2 38-6 42-26-24-2-40 8-42 26z" fill="#4d7fae" transform="translate(4 4)"/><path d="M-118-20c-10-70 40-122 130-122 78 0 126 50 126 98 0 30-16 44-34 44H-78c-22 0-36-6-40-20z" fill="#5b93c6"/><path d="M-118-20c30 10 74 10 98-14 8 20 40 34 84 34H-78c-22 0-36-6-40-20z" fill="#dbe9f5"/><path d="M-118-22c28-2 62-2 92-20" fill="none" stroke="${INK}" stroke-width="5" stroke-linecap="round"/><circle cx="-46" cy="-78" r="7" fill="${INK}"/><path d="M-58-94q12-8 22 0" fill="none" stroke="${INK}" stroke-width="3" stroke-linecap="round"/><ellipse cx="26" cy="-141" rx="12" ry="4" fill="#3d6d99"/>`,
  },
];

/** Where the ball is at `u` (0 to 1) on its way through hole `i`: [x, y, hidden]. It comes in from the hole before. */
export function ballAt(i, u, from) {
  const { way, loop } = HOLES[i]; let [t0, x0, y0] = [0, from, 0];
  for (const [t, x, y, arc = 0, hidden = 0] of way) {
    if (u <= t) {
      const k = (u - t0) / (t - t0);
      if (loop && x === x0 && x === 0) { const a = k * k * (3 - 2 * k) * Math.PI * 4; return [Math.sin(a) * loop, loop - Math.cos(a) * loop, 0]; }
      return [x0 + (x - x0) * k, y0 + (y - y0) * k + arc * 4 * k * (1 - k), hidden];
    }
    [t0, x0, y0] = [t, x, y];
  }
  return [way.at(-1)[1], 0, 0];
}
