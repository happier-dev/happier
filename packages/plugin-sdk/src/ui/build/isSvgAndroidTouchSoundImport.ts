// SVG's web elements share a touchable mixin with native. Its Android-only
// require is unreachable on web, but bundlers still resolve the edge.
export function isSvgAndroidTouchSoundImport(request: string, importer: string | undefined): boolean {
    return /^\.\.\/fabric\/NativeSvgSoundModule(?:\.js)?$/u.test(request)
        && /[/\\]react-native-svg[/\\](?:src[/\\]|lib[/\\](?:module|commonjs)[/\\])lib[/\\]SvgTouchableMixin\.[jt]s$/u.test(importer ?? '');
}
