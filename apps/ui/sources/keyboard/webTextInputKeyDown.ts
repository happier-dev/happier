/**
 * RN Web's TextInput stops keydown at the field (react-native-web #612), so the shortcut
 * dispatcher's window listener never hears a key pressed in a Happier text field. The field hands
 * each keydown it left unhandled to the mounted shortcut providers, as if it had bubbled.
 */
const receivers = new Set<(event: KeyboardEvent) => void>();

export function receiveStoppedWebTextInputKeyDown(receiver: (event: KeyboardEvent) => void): () => void {
    receivers.add(receiver);
    return () => { receivers.delete(receiver); };
}

export function forwardStoppedWebTextInputKeyDown(event: KeyboardEvent): void {
    for (const receiver of receivers) receiver(event);
}
