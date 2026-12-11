import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderScreen, standardCleanup } from "@/dev/testkit";

const skiaProbes = vi.hoisted(() => ({
  surfaces: [] as Array<{ width: number; height: number }>,
  fromUriCalls: 0,
  encodes: 0,
  decodesFromEncoded: 0,
  picturesCreated: 0,
  picturesDisposed: 0,
  imagesCreated: 0,
  imagesDisposed: 0,
  paintsCreated: 0,
  paintsDisposed: 0,
  typefaceLoads: 0,
  virtualizedListMounts: 0,
  virtualizedListDataLength: 0,
}));

vi.mock("react-native-reanimated", async () => {
  const RN = await import("react-native");
  return {
    __esModule: true,
    default: { View: RN.View },
    useDerivedValue: (fn: () => unknown) => {
      const value = fn();
      return { value, get: () => value };
    },
    useSharedValue: (init: unknown) => ({ value: init, get: () => init, set: () => {} }),
    Easing: { ease: (t: number) => t, bezier: () => Object.assign((t: number) => t, { factory: () => (t: number) => t }), bezierFn: () => (t: number) => t, out: (fn: unknown) => fn, inOut: (fn: unknown) => fn, cubic: (t: number) => t, linear: (t: number) => t },
  };
});

vi.mock("@shopify/react-native-skia", () => {
  const makeImage = (width: number, height: number) => {
    skiaProbes.imagesCreated += 1;
    return {
      width: () => width,
      height: () => height,
      readPixels: (_x: number, _y: number, info: { width: number; height: number }) =>
        Uint8Array.from({ length: info.width * info.height * 4 }, (_, i) => (i * 37) % 255),
      encodeToBytes: () => {
        skiaProbes.encodes += 1;
        return new Uint8Array([137, 80, 78, 71]);
      },
      dispose: () => {
        skiaProbes.imagesDisposed += 1;
      },
    };
  };
  return {
    AlphaType: { Unpremul: 2 },
    BlendMode: { Multiply: 1, SrcOver: 0 },
    ColorType: { RGBA_8888: 4 },
    ImageFormat: { PNG: 4 },
    PaintStyle: { Fill: 0, Stroke: 1 },
    StrokeCap: { Round: 1 },
    StrokeJoin: { Round: 1 },
    Canvas: ({ children }: { children?: React.ReactNode }) => React.createElement("Canvas", null, children),
    Group: ({ children }: { children?: React.ReactNode }) => React.createElement("Group", null, children),
    Picture: () => React.createElement("Picture", null),
    createPicture: (draw: (canvas: unknown) => void) => {
      skiaProbes.picturesCreated += 1;
      draw({
        drawImageRect: () => {},
        drawImage: () => {},
        drawPath: () => {},
        drawText: () => {},
        drawCircle: () => {},
        translate: () => {},
      });
      return {
        dispose: () => {
          skiaProbes.picturesDisposed += 1;
        },
      };
    },
    Skia: {
      Color: (value: string) => value,
      XYWHRect: (x: number, y: number, width: number, height: number) => ({ x, y, width, height }),
      Paint: () => {
        skiaProbes.paintsCreated += 1;
        return {
          setAntiAlias: () => {},
          setStrokeCap: () => {},
          setStrokeJoin: () => {},
          setBlendMode: () => {},
          setStyle: () => {},
          setColor: () => {},
          setAlphaf: () => {},
          setStrokeWidth: () => {},
          dispose: () => {
            skiaProbes.paintsDisposed += 1;
          },
        };
      },
      Path: {
        MakeFromSVGString: () => ({ dispose: () => {} }),
      },
      PathBuilder: {
        MakeFromPath: () => ({
          setFillType: () => {},
          setIsVolatile: () => {},
          detach: () => ({ dispose: () => {} }),
          dispose: () => {},
        }),
      },
      Data: {
        fromURI: async (uri: string) => {
          skiaProbes.fromUriCalls += 1;
          return { uri, dispose: () => {} };
        },
        fromBytes: (bytes: Uint8Array) => ({ bytes, dispose: () => {} }),
      },
      Image: {
        MakeImageFromEncoded: () => {
          skiaProbes.decodesFromEncoded += 1;
          return makeImage(3840, 2160);
        },
        MakeImage: (info: { width: number; height: number }) => makeImage(info.width, info.height),
      },
      Surface: {
        Make: (width: number, height: number) => {
          skiaProbes.surfaces.push({ width, height });
          return {
            getCanvas: () => ({
              drawImageRect: () => {},
              drawImage: () => {},
              translate: () => {},
            }),
            makeImageSnapshot: () => makeImage(width, height),
            flush: () => {},
            dispose: () => {},
          };
        },
      },
    },
  };
});

vi.mock("@/components/ui/media/annotation/markTextFont.native", () => ({
  loadMarkTypeface: async () => {
    skiaProbes.typefaceLoads += 1;
  },
  measureMarkText: () => ({ width: 20, height: 12 }),
  getCachedMarkFont: () => ({ getTextWidth: () => 20 }),
}));

vi.mock("@/components/ui/lists/virtualized", () => ({
  VirtualizedList: (props: {
    data: readonly unknown[];
    renderItem: (info: { item: unknown; index: number }) => React.ReactNode;
    keyExtractor?: (item: unknown, index: number) => string;
    ListHeaderComponent?: React.ReactNode;
    testID?: string;
  }) => {
    skiaProbes.virtualizedListMounts += 1;
    skiaProbes.virtualizedListDataLength = props.data.length;
    const windowItems = props.data.slice(0, 12);
    return React.createElement(
      "VirtualizedList",
      { testID: props.testID },
      props.ListHeaderComponent ?? null,
      windowItems.map((item, index) =>
        React.createElement(
          React.Fragment,
          { key: props.keyExtractor ? props.keyExtractor(item, index) : String(index) },
          props.renderItem({ item, index }),
        ),
      ),
    );
  },
}));

vi.mock("@/components/ui/icons/Icon", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/components/ui/icons/Icon")>();
  return {
    ...actual,
    Icon: () => React.createElement("Icon"),
  };
});
vi.mock("@/components/ui/media/FileIcon", () => ({
  FileIcon: () => React.createElement("FileIcon"),
}));
vi.mock("@/components/ui/buttons/RoundButton", () => ({
  RoundButton: ({ title }: { title: string }) => React.createElement("RoundButton", { title }),
}));
vi.mock("@/components/ui/navigation/SegmentedTabBar", () => ({
  SegmentedTabBar: () => React.createElement("SegmentedTabBar"),
}));

function resetProbes() {
  skiaProbes.surfaces.length = 0;
  skiaProbes.fromUriCalls = 0;
  skiaProbes.encodes = 0;
  skiaProbes.decodesFromEncoded = 0;
  skiaProbes.picturesCreated = 0;
  skiaProbes.picturesDisposed = 0;
  skiaProbes.imagesCreated = 0;
  skiaProbes.imagesDisposed = 0;
  skiaProbes.paintsCreated = 0;
  skiaProbes.paintsDisposed = 0;
  skiaProbes.typefaceLoads = 0;
  skiaProbes.virtualizedListMounts = 0;
  skiaProbes.virtualizedListDataLength = 0;
}

describe("w86-mobile-p18 Skia blur preview, VoiceMarkCanvas disposal, and CodeProblemsList virtualization", () => {
  beforeEach(() => {
    resetProbes();
  });

  afterEach(async () => {
    await standardCleanup();
  });

  it("rasterizeBlurPreview avoids allocating a 4K full-image surface or loading mark typeface, and NativeAnnotationScene blurs directly from the decoded SkImage with 0 disk I/O or PNG round-trip", async () => {
    const flattenMod = await import("@/components/ui/media/annotation/flattenImage.native");
    const source = { uri: "file:///shot-4k.png", width: 3840, height: 2160, scale: 2 };
    const rect = { x: 400, y: 300, width: 120, height: 80 };

    const preview = await flattenMod.rasterizeBlurPreview(source, rect, "m");
    expect(preview).toMatchObject({ ok: true, width: 120, height: 80 });
    expect(skiaProbes.typefaceLoads).toBe(0);
    expect(skiaProbes.surfaces.some((s) => s.width > 120 || s.height > 80)).toBe(false);

    resetProbes();
    const { NativeAnnotationScene } = await import("@/components/ui/media/annotation/NativeAnnotationScene");
    const decodedImage = {
      width: () => 3840,
      height: () => 2160,
      readPixels: (_x: number, _y: number, info: { width: number; height: number }) =>
        Uint8Array.from({ length: info.width * info.height * 4 }, (_, i) => (i * 37) % 255),
      dispose: () => {},
    } as any;
    const screen = await renderScreen(
      <NativeAnnotationScene
        image={decodedImage}
        source={source}
        marks={[{ id: "b1", kind: "blur", rect, size: "m" } as any]}
        fit={0.5}
        fontReady={true}
        numbers={{}}
        movingId={null}
        movingTransform={[]}
        crop={null}
        backgroundColor="#000"
      />,
    );

    expect(skiaProbes.fromUriCalls).toBe(0);
    expect(skiaProbes.encodes).toBe(0);
    expect(skiaProbes.decodesFromEncoded).toBe(0);
    expect(skiaProbes.surfaces.some((s) => s.width > 120 || s.height > 80)).toBe(false);
    expect(skiaProbes.imagesCreated).toBeGreaterThanOrEqual(1);

    const createdPics = skiaProbes.picturesCreated;
    const createdImgs = skiaProbes.imagesCreated;
    await screen.unmount();
    expect(skiaProbes.picturesDisposed).toBe(createdPics);
    expect(skiaProbes.imagesDisposed).toBe(createdImgs);
  });

  it("VoiceMarkCanvas disposes its retained SkPicture on unmount", async () => {
    const { VoiceMarkCanvas } = await import("@/components/voice/presence/VoiceMarkCanvas");
    const { createPlanetMarkGeometry } = await import("@happier-dev/brand/planet");
    const geom = createPlanetMarkGeometry({ size: 32, theme: "dark" });
    const sv = (v: number) => ({ value: v, get: () => v, set: () => {} }) as any;

    const screen = await renderScreen(
      <VoiceMarkCanvas
        to={geom}
        from={geom}
        morph={sv(1)}
        pose={sv(0)}
        energy={sv(0.4)}
        flow={sv(0)}
        gather={sv(0)}
        leave={sv(0)}
      />,
    );
    expect(skiaProbes.picturesCreated).toBeGreaterThanOrEqual(1);
    await screen.unmount();
    expect(skiaProbes.picturesDisposed).toBe(skiaProbes.picturesCreated);
  });

  it("CodeProblemsList virtualizes 600 project diagnostics through VirtualizedList instead of mounting all 600 rows in a ScrollView", async () => {
    const { CodeProblemsList } = await import("@/components/workspaces/files/intelligence/CodeProblemsList");
    const groups = [
      {
        serverId: "ts",
        serverLabel: "TypeScript",
        files: Array.from({ length: 100 }, (_, f) => ({
          path: `src/module-${f}.ts`,
          items: Array.from({ length: 6 }, (_, i) => ({
            path: `src/module-${f}.ts`,
            severity: "error" as const,
            message: `Error ${f}:${i}`,
            range: { start: { line: i, character: 0 }, end: { line: i, character: 5 } },
          })),
        })),
      },
    ];

    const screen = await renderScreen(
      <CodeProblemsList
        groups={groups as any}
        state="ready"
        count={600}
        progress={null}
        selected={null}
        onOpen={() => {}}
        onCheck={() => {}}
        scope="project"
        ask={null}
      />,
    );

    expect(skiaProbes.virtualizedListMounts).toBeGreaterThanOrEqual(1);
    expect(skiaProbes.virtualizedListDataLength).toBe(700);
    const mountedProblemRowIds = new Set(
      screen
        .findAll((node) => typeof node.props?.testID === "string" && node.props.testID.startsWith("code-problem-"))
        .map((node) => String(node.props.testID)),
    );
    expect(mountedProblemRowIds.size).toBeGreaterThan(0);
    expect(mountedProblemRowIds.size).toBeLessThanOrEqual(12);
    await screen.unmount();
  });
});
