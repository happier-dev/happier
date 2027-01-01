// Babel plugin for the Metro graph's translation modules (sources/text/translations/*.ts).
//
// Metro evaluates English copy only: web and native load every other locale from the locale
// producer's bundles (scripts/prepareLocaleAssets.mjs), which prune unrelated sibling locales
// using the same locale-map rules while preserving the target locale and English fallback. In a
// locale map — an object literal with a non-text `en` entry and entries for other
// locales — each other-locale entry is stripped here, and any unexported top-level declaration that
// becomes unreferenced as a result (such as `const ca = { ... }`, `const fr = { ... }`) is pruned.
// A map whose `en` entry is plain text (language names, for example) is English copy and stays.
// Guarded by sources/text/i18n.webDelivery.test.ts and sources/boot/webEntryLocaleCut.test.ts.
//
// The locale keys come from the canonical language table (sources/text/_all.ts, which the locale
// producer reads too), in every spelling a locale map uses for a code: `zh-Hans`, `zhHans`, `zh_Hans`.
const { SUPPORTED_LANGUAGE_CODES, DEFAULT_LANGUAGE } = require('../sources/text/_all.ts');

function localeKeySpellings(code) {
  return [
    code,
    code.replace(/-(\w)/g, (_, letter) => letter.toUpperCase()),
    code.replace(/-/g, '_'),
  ];
}

const OTHER_LOCALES = new Set(SUPPORTED_LANGUAGE_CODES.filter((code) => code !== DEFAULT_LANGUAGE).flatMap(localeKeySpellings));

function keyOf(property, t) {
  if (!t.isObjectProperty(property) || property.computed) return null;
  if (t.isIdentifier(property.key)) return property.key.name;
  if (t.isStringLiteral(property.key)) return property.key.value;
  return null;
}

function isText(node, t) {
  return t.isStringLiteral(node) || (t.isTemplateLiteral(node) && node.expressions.length === 0);
}

function collectExportedNames(programPath, t) {
  const exported = new Set();
  for (const stmt of programPath.get('body')) {
    if (stmt.isExportNamedDeclaration()) {
      const decl = stmt.node.declaration;
      if (t.isVariableDeclaration(decl)) {
        for (const declarator of decl.declarations) {
          if (t.isIdentifier(declarator.id)) exported.add(declarator.id.name);
        }
      } else if ((t.isFunctionDeclaration(decl) || t.isClassDeclaration(decl)) && decl.id) {
        exported.add(decl.id.name);
      }
      for (const spec of stmt.node.specifiers) {
        if (t.isExportSpecifier(spec)) exported.add(spec.local.name);
      }
    } else if (stmt.isExportDefaultDeclaration()) {
      const decl = stmt.node.declaration;
      if (t.isIdentifier(decl)) exported.add(decl.name);
      else if ((t.isFunctionDeclaration(decl) || t.isClassDeclaration(decl)) && decl.id) {
        exported.add(decl.id.name);
      }
    }
  }
  return exported;
}

module.exports = function englishBootCopy({ types: t }) {
  return {
    name: 'happier-english-boot-copy',
    visitor: {
      Program: {
        enter(programPath, state) {
          state.strippedOtherLocales = false;
          state.initiallyUnreferenced = new Set();
          for (const [name, binding] of Object.entries(programPath.scope.bindings)) {
            if (!binding.referenced) state.initiallyUnreferenced.add(name);
          }
        },
        exit(programPath, state) {
          if (!state.strippedOtherLocales) return;
          const exported = collectExportedNames(programPath, t);
          for (;;) {
            programPath.scope.crawl();
            let changed = false;
            for (const [name, binding] of Object.entries(programPath.scope.bindings)) {
              if (exported.has(name) || state.initiallyUnreferenced.has(name)) continue;
              if (binding.referenced || binding.kind === 'module') continue;
              const bindingPath = binding.path;
              if (
                bindingPath.isVariableDeclarator()
                && bindingPath.parentPath.isVariableDeclaration()
                && bindingPath.parentPath.parentPath === programPath
              ) {
                bindingPath.remove();
                changed = true;
              } else if (bindingPath.isFunctionDeclaration() && bindingPath.parentPath === programPath) {
                bindingPath.remove();
                changed = true;
              }
            }
            if (!changed) break;
          }
        },
      },
      ObjectExpression(path, state) {
        const properties = path.node.properties;
        const english = properties.find((property) => keyOf(property, t) === 'en');
        if (!english || isText(english.value, t)) return;
        let removed = false;
        const kept = properties.filter((property) => {
          const key = keyOf(property, t);
          if (OTHER_LOCALES.has(key)) {
            removed = true;
            return false;
          }
          return true;
        });
        if (removed) {
          path.node.properties = kept;
          state.strippedOtherLocales = true;
        }
      },
    },
  };
};

/** Every key under which a locale map holds another locale's copy. */
module.exports.otherLocaleKeys = OTHER_LOCALES;
module.exports.localeKeySpellings = localeKeySpellings;

/** The translation modules Metro bundles at the English root (either path separator). */
// The launch failure panel has to work when app and locale chunks cannot load.
// Metro asks for its cache key without a file name; the path test comes first and answers that with no.
module.exports.appliesTo = (filename) => /[\\/]sources[\\/]text[\\/]translations[\\/][^\\/]+\.ts$/.test(filename)
  && !filename.endsWith('/launchShellLoadFailureTranslations.ts')
  && !filename.endsWith('\\launchShellLoadFailureTranslations.ts');
