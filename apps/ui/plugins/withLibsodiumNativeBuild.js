const { withDangerousMod } = require('@expo/config-plugins');

module.exports = function withLibsodiumNativeBuild(config) {
    for (const platform of ['ios', 'android']) {
        config = withDangerousMod(config, [platform, async (mod) => {
            if (mod.modRequest.introspect) return mod;
            const { ensureReactNativeLibsodiumNativeBuild } = await import('../../stack/scripts/utils/expo/libsodiumNativeBuild.mjs');
            const { packageDir } = await ensureReactNativeLibsodiumNativeBuild({
                projectDir: mod.modRequest.projectRoot,
                platform,
            });
            if (!packageDir) throw new Error('[native] react-native-libsodium is missing from the installed UI dependencies');
            return mod;
        }]);
    }
    return config;
};
