import { z } from '../../zodRuntimePolicy.js';

const geometry = {
  left: z.optional(z.number()),
  top: z.optional(z.number()),
  width: z.optional(z.number().check(z.positive())),
  height: z.optional(z.number().check(z.positive())),
  rotate: z.optional(z.number().check(z.int())),
  hFlip: z.optional(z.boolean()),
  vFlip: z.optional(z.boolean()),
};
const icon = z.object({ ...geometry, body: z.string().check(z.minLength(1)) });
const alias = z.object({ ...geometry, parent: z.string() });
const collection = z.object({
  ...geometry,
  prefix: z.string(),
  icons: z.record(z.string(), z.unknown()),
  aliases: z.optional(z.record(z.string(), z.unknown())),
});

type Geometry = Pick<z.infer<typeof icon>, keyof typeof geometry>;

function combineGeometry(parent: Geometry, child: Geometry): Geometry {
  return {
    ...parent,
    ...child,
    rotate: ((parent.rotate ?? 0) + (child.rotate ?? 0)) % 4,
    hFlip: Boolean(parent.hFlip) !== Boolean(child.hFlip),
    vFlip: Boolean(parent.vFlip) !== Boolean(child.vFlip),
  };
}

/** Resolve one Iconify JSON document into inert SVG image data. Consumers admit it at their normal SVG boundary. */
export function readIconifyJsonV1(value: unknown) {
  const parsed = collection.safeParse(value);
  if (!parsed.success) return null;
  const { prefix, icons, aliases = {}, ...defaults } = parsed.data;
  const names = [...new Set([...Object.keys(icons), ...Object.keys(aliases)])];
  return {
    prefix,
    names,
    readSvg(name: string): string | null {
      const chain = new Set<string>();
      const transforms: Geometry[] = [];
      let current = name;
      while (!Object.hasOwn(icons, current)) {
        if (!Object.hasOwn(aliases, current) || chain.has(current)) return null;
        chain.add(current);
        const candidate = alias.safeParse(aliases[current]);
        if (!candidate.success) return null;
        const { parent, ...transform } = candidate.data;
        transforms.push(transform);
        current = parent;
      }
      const parsedIcon = icon.safeParse(icons[current]);
      if (!parsedIcon.success) return null;
      const { body, ...itemGeometry } = parsedIcon.data;
      const resolved = transforms.reduceRight(combineGeometry, combineGeometry(defaults, itemGeometry));
      const { left = 0, top = 0, width = 16, height = 16, rotate = 0, hFlip, vFlip } = resolved;
      const rotation = ((rotate % 4) + 4) % 4;
      if (!rotation && !hFlip && !vFlip) {
        return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${left} ${top} ${width} ${height}">${body}</svg>`;
      }
      const [outputWidth, outputHeight] = rotation % 2 ? [height, width] : [width, height];
      const transform = `translate(${outputWidth / 2} ${outputHeight / 2}) rotate(${rotation * 90}) scale(${hFlip ? -1 : 1} ${vFlip ? -1 : 1}) translate(${-left - width / 2} ${-top - height / 2})`;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${outputWidth} ${outputHeight}"><g transform="${transform}">${body}</g></svg>`;
    },
  };
}
