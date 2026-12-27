import { describe, expect, it } from 'vitest';

describe('Simulator device protocol V1', () => {
  it('validates simulator resources with platform, device id, app id, and capture capabilities', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('SimulatorDeviceResourceV1Schema');
    if (!('SimulatorDeviceResourceV1Schema' in mod)) return;

    const parsed = mod.SimulatorDeviceResourceV1Schema.parse({
      v: 1,
      simulatorId: 'sim_1',
      platform: 'ios',
      deviceId: 'E4B5B8D6-0000-0000-0000-000000000001',
      displayName: 'iPhone 16 Pro',
      appId: 'dev.happier.app',
      capture: {
        sourceId: 'sim_1:screen',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
      },
    });

    expect(parsed.platform).toBe('ios');
    expect(parsed.capture.supportedCodecs).toEqual(['image.mjpeg']);
  });

  it('preserves per-resource supported input kinds in capture capabilities', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('SimulatorDeviceResourceV1Schema');
    if (!('SimulatorDeviceResourceV1Schema' in mod)) return;

    const parsed = mod.SimulatorDeviceResourceV1Schema.parse({
      v: 1,
      simulatorId: 'sim_1',
      platform: 'ios',
      deviceId: 'E4B5B8D6-0000-0000-0000-000000000001',
      displayName: 'iPhone 16 Pro',
      capture: {
        sourceId: 'sim_1:screen',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        supportedInputKinds: ['tap', 'swipe', 'keyboard_text'],
      },
    });

    expect(parsed.capture.supportedInputKinds).toEqual(['tap', 'swipe', 'keyboard_text']);
  });

  it('keeps a backed stream control advertised while still stripping the unbacked absolute-orientation input kind', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('normalizeSimulatorDeviceResourceVisibleCapabilitiesV1');
    if (!('normalizeSimulatorDeviceResourceVisibleCapabilitiesV1' in mod)) return;

    const resource = mod.SimulatorDeviceResourceV1Schema.parse({
      v: 1,
      simulatorId: 'sim_1',
      platform: 'android',
      deviceId: 'emulator-5554',
      displayName: 'Pixel 9',
      capture: {
        sourceId: 'sim_1:screen',
        supportedCodecs: ['h264.avcc'],
        inputMode: 'exclusive',
        supportedInputKinds: ['tap', 'orientation', 'pinch', 'rotate'],
        streamControls: {
          requestKeyframe: true,
          snapshot: true,
          setQuality: true,
          setFps: true,
          setScale: true,
        },
      },
    });
    const normalized = mod.normalizeSimulatorDeviceResourceVisibleCapabilitiesV1(resource);

    // The server-restart producer backs every stream control, so an advertised bit survives. The
    // absolute-orientation input kind has no producer path and is still stripped.
    expect(normalized.capture).toMatchObject({
      status: 'available',
      supportedInputKinds: ['tap', 'pinch', 'rotate'],
      streamControls: {
        requestKeyframe: true,
        snapshot: true,
        setQuality: true,
        setFps: true,
        setScale: true,
      },
    });
  });

  it('forces an unadvertised stream control false even though the control is backable (platform without the producer)', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('normalizeSimulatorDeviceResourceVisibleCapabilitiesV1');
    if (!('normalizeSimulatorDeviceResourceVisibleCapabilitiesV1' in mod)) return;

    const resource = mod.SimulatorDeviceResourceV1Schema.parse({
      v: 1,
      simulatorId: 'sim_ios',
      platform: 'ios',
      deviceId: 'ios-sim',
      displayName: 'iPhone',
      capture: {
        sourceId: 'sim_ios:screen',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
        streamControls: {
          requestKeyframe: false,
          snapshot: false,
          setQuality: false,
          setFps: false,
          setScale: false,
        },
      },
    });
    const normalized = mod.normalizeSimulatorDeviceResourceVisibleCapabilitiesV1(resource);

    expect(normalized.capture).toMatchObject({
      status: 'available',
      streamControls: {
        requestKeyframe: false,
        snapshot: false,
        setQuality: false,
        setFps: false,
        setScale: false,
      },
    });
  });

  it('preserves every parsed per-resource control combination and supplies disabled controls only when omitted', async () => {
    const { SimulatorDeviceResourceV1Schema, normalizeSimulatorDeviceResourceVisibleCapabilitiesV1 } = await import('./v1');
    const capture = { sourceId: 'sim_1:screen', supportedCodecs: ['h264.avcc'], inputMode: 'exclusive' };
    const device = { v: 1, simulatorId: 'sim_1', platform: 'android', deviceId: 'emulator-5554', displayName: 'Pixel 9' };
    for (let bits = 0; bits < 32; bits++) {
      const streamControls = {
        requestKeyframe: Boolean(bits & 1),
        snapshot: Boolean(bits & 2),
        setQuality: Boolean(bits & 4),
        setFps: Boolean(bits & 8),
        setScale: Boolean(bits & 16),
      };
      const resource = SimulatorDeviceResourceV1Schema.parse({ ...device, capture: { ...capture, streamControls } });
      expect(normalizeSimulatorDeviceResourceVisibleCapabilitiesV1(resource)).toBe(resource);
      expect(resource.capture).toMatchObject({ streamControls });
    }
    const omitted = SimulatorDeviceResourceV1Schema.parse({ ...device, capture });
    expect(normalizeSimulatorDeviceResourceVisibleCapabilitiesV1(omitted).capture).toMatchObject({
      streamControls: { requestKeyframe: false, snapshot: false, setQuality: false, setFps: false, setScale: false },
    });
    const unavailable = SimulatorDeviceResourceV1Schema.parse({ ...device, capture: { status: 'unavailable', reasonCode: 'not_running' } });
    expect(normalizeSimulatorDeviceResourceVisibleCapabilitiesV1(unavailable)).toBe(unavailable);
  });

  it('rejects ad hoc simulator sideband fields outside typed schemas', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('SimulatorDeviceResourceV1Schema');
    if (!('SimulatorDeviceResourceV1Schema' in mod)) return;

    const resource = {
      v: 1,
      simulatorId: 'sim_1',
      platform: 'ios',
      deviceId: 'E4B5B8D6-0000-0000-0000-000000000001',
      displayName: 'iPhone 16 Pro',
      capture: {
        status: 'available',
        sourceId: 'sim_1:screen',
        supportedCodecs: ['image.mjpeg'],
        inputMode: 'exclusive',
      },
    };

    expect(mod.SimulatorDeviceResourceV1Schema.safeParse(resource).success).toBe(true);
    expect(mod.SimulatorDeviceResourceV1Schema.safeParse({
      ...resource,
      rawSideband: { logs: true },
    }).success).toBe(false);
    expect(mod.SimulatorDeviceResourceV1Schema.safeParse({
      ...resource,
      capture: { ...resource.capture, rawSideband: { logs: true } },
    }).success).toBe(false);
  });

  it('represents capture-unavailable simulator resources without fake codec capabilities', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('SimulatorDeviceResourceV1Schema');
    if (!('SimulatorDeviceResourceV1Schema' in mod)) return;

    const parsed = mod.SimulatorDeviceResourceV1Schema.parse({
      v: 1,
      simulatorId: 'sim_1',
      platform: 'ios',
      deviceId: 'E4B5B8D6-0000-0000-0000-000000000001',
      displayName: 'iPhone 16 Pro',
      capture: {
        status: 'unavailable',
        sourceId: 'sim_1:screen',
        reasonCode: 'ios_private_helper_unavailable',
      },
    });

    expect(parsed.capture).toEqual({
      status: 'unavailable',
      sourceId: 'sim_1:screen',
      reasonCode: 'ios_private_helper_unavailable',
    });
  });

  it('derives the canonical PMS stream family from a simulator capture source id', async () => {
    const mod = await import('./v1').catch((error: unknown) => ({ importError: error }));

    expect(mod).toHaveProperty('simulatorCaptureStreamFamilyV1');
    if (!('simulatorCaptureStreamFamilyV1' in mod)) return;

    expect(mod.simulatorCaptureStreamFamilyV1('ios-simulator:A1B2-C3D4:screen')).toBe(
      'ios-simulator:A1B2-C3D4:screen',
    );
    expect(mod.simulatorCaptureStreamFamilyV1('  ')).toBeNull();
  });
});
