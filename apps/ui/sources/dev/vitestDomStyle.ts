import { afterAll } from 'vitest';

// Suites render named mock hosts ('Icon', 'Animated.View', 'Svg') with a React Native style array through react-dom,
// which writes an array by index. Those hosts draw nothing, so the write means nothing; jsdom 31 throws on it
// ("'set' on proxy") and the suite dies before its first assertion. Ignore an indexed write and keep every other one.
const restores: (() => void)[] = [];
for (const prototype of [globalThis.HTMLElement?.prototype, globalThis.SVGElement?.prototype]) {
    const descriptor = prototype ? Object.getOwnPropertyDescriptor(prototype, 'style') : undefined;
    const read = descriptor?.get;
    if (!prototype || !descriptor || !read) continue;
    const tolerant = new WeakMap<CSSStyleDeclaration, CSSStyleDeclaration>();
    Object.defineProperty(prototype, 'style', { ...descriptor, get(this: Element) {
        const style = read.call(this) as CSSStyleDeclaration;
        let wrapped = tolerant.get(style);
        if (!wrapped) {
            wrapped = new Proxy(style, {
                get(target, key) {
                    const value: unknown = Reflect.get(target, key, target);
                    // jsdom's methods check their receiver; a method a test replaced stays itself.
                    return typeof value === 'function' && key !== 'constructor' && !Object.hasOwn(target, key)
                        ? value.bind(target) : value;
                },
                set: (target, key, value) => typeof key === 'string' && /^\d+$/.test(key)
                    ? true : Reflect.set(target, key, value, target),
            });
            tolerant.set(style, wrapped);
        }
        return wrapped;
    } });
    restores.push(() => Object.defineProperty(prototype, 'style', descriptor));
}
afterAll(() => { for (const restore of restores) restore(); });
