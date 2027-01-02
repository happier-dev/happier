import { vi } from 'vitest';

class NativeNode {
    readonly isConnected = true;
    readonly parentElement = null;
    contains(node: unknown): boolean { return this === node; }
}

const nativeDocument = new NativeNode();

class NativeElement extends NativeNode {
    readonly ownerDocument = nativeDocument;
    readonly children = [];
}

class NativeHostElement extends NativeElement {
    scrollTop = 0;
    focus(): void {}
    blur(): void {}
}

/** React Native exposes the constructors and native host refs, without a browser document. */
export function installNativeHostDom() {
    vi.stubGlobal('Node', NativeNode);
    vi.stubGlobal('Element', NativeElement);
    vi.stubGlobal('HTMLElement', NativeHostElement);
    vi.stubGlobal('document', undefined);
    vi.stubGlobal('getComputedStyle', undefined);
    return () => new NativeHostElement();
}
