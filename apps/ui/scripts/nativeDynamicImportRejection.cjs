// Babel plugin for @zip.js/zip.js's React Native entry.
//
// That entry loads a codec from a caller-supplied URL with
// `import(/* webpackIgnore: true */ codecURI)`. Expo's Metro leaves such an expression untouched
// (the magic comment opts it out of dependency collection) and Hermes cannot parse `import()`, so
// one unparseable module fails the whole native bundle. Native has no URL module loader, so the call
// becomes the rejection the loader would produce, which `registerCodec` surfaces to its caller.
// Guarded by tools/babelImportMeta.test.ts, which compiles the transformed entry with hermesc.
module.exports = function nativeDynamicImportRejection({ types: t }) {
  return {
    name: 'happier-native-dynamic-import-rejection',
    visitor: {
      CallExpression(path) {
        if (!t.isImport(path.node.callee)) return;
        path.replaceWith(
          t.callExpression(t.memberExpression(t.identifier('Promise'), t.identifier('reject')), [
            t.newExpression(t.identifier('Error'), [t.stringLiteral('Dynamic import by URL is not available in the native runtime')]),
          ]),
        );
      },
    },
  };
};

/** Native bundles only: web resolves the package's `import` entry and keeps real dynamic import. */
module.exports.appliesTo = (filename, context) =>
  context?.caller?.platform !== 'web' && /[\\/]@zip\.js[\\/]zip\.js[\\/]index-native\.cjs$/.test(filename);
