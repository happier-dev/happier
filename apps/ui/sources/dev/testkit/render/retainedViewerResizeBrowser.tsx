import '@/unistyles';
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import {
    FloatingFrame,
    HappierLiveStreamInputLayer,
    resolveFloatingFrameBodyRect,
} from '@happier-dev/plugin-ui/presentation';
import { COMPANION_WEB_POINTER_BINDING } from '@/components/companion/interaction/useCompanionPointerDragSession';
import * as slots from '@/components/ui/presentation/retainedPresentationSlots';

const availableRect = { x: 0, y: 0, width: 900, height: 700 };
const initialRect = { x: 300, y: 100, width: 320, height: 200 };

const gestures: string[] = [];

function Viewer(props: Readonly<{ watching: boolean }>) {
    const [rect, setRect] = React.useState(initialRect);
    const floatingBody = slots.useRetainedPresentationFloatingBody();
    const layer = React.useContext(slots.RetainedPresentationFloatingLayerContext);
    const picture = resolveFloatingFrameBodyRect(rect);
    if (!layer) return null;
    return (
        <>
            {layer.present(floatingBody.frame(
                <FloatingFrame
                    gripHost={slots.RetainedPresentationGrip}
                    testID="viewer-frame"
                    mode="floating"
                    rect={rect}
                    availableRect={availableRect}
                    minWidth={160}
                    aspectRatio={2}
                    accessibilityLabel="Viewer"
                    resizeLabel="Resize viewer"
                    controls={null}
                    moveInput={props.watching ? 'surface' : 'chrome'}
                    controlsAlwaysVisible={!props.watching}
                    onModeChange={() => {}}
                    onRectChange={setRect}
                    pointer={COMPANION_WEB_POINTER_BINDING}
                    reducedMotion
                >{null}</FloatingFrame>,
            ))}
            {floatingBody.body(
                <slots.RetainedPresentationSlotBinder slotId="viewer-picture" windowGeometry={picture} inputPassthrough={props.watching}>
                    <HappierLiveStreamInputLayer
                        testID="viewer-input"
                        inputAccepted
                        supports={(kind) => kind === 'tap' || kind === 'drag'}
                        viewport={{ width: picture.width, height: picture.height }}
                        content={{ x: 0, y: 0, width: picture.width, height: picture.height }}
                        onGesture={({ action }) => gestures.push(action.kind)}
                        style={{ flex: 1 }}
                    />
                </slots.RetainedPresentationSlotBinder>,
            )}
        </>
    );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing fixture root');
const watching = new URLSearchParams(location.search).has('watching');
Reflect.set(globalThis, 'retainedViewerGestures', gestures);
createRoot(root).render(
    <View style={{ width: availableRect.width, height: availableRect.height }}>
        <slots.RetainedPresentationSlotsProvider>
            <Viewer watching={watching} />
        </slots.RetainedPresentationSlotsProvider>
    </View>,
);
