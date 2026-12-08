const verbs = new Map([
  ['get', 1], ['head', 1], ['options', 1], ['delete', 1],
  ['post', 2], ['put', 2], ['patch', 2], ['postForm', 2], ['putForm', 2], ['patchForm', 2],
]);

function property(node, name) {
  return node?.type === 'ObjectExpression' && node.properties.find(entry =>
    entry.type === 'Property' && (entry.key.name ?? entry.key.value) === name);
}

function hasOriginHeaders(config) {
  return property(config, 'headers')?.value?.properties?.some(entry =>
    entry.type === 'SpreadElement' && entry.argument.type === 'CallExpression'
    && entry.argument.callee.type === 'Identifier' && entry.argument.callee.name === 'requestOriginHeaders');
}

export default {
  meta: { name: 'request-origin' },
  rules: {
    'declared-purpose': {
      meta: {
        type: 'suggestion',
        schema: [],
        messages: { declaration: 'Declare the request owner, purpose and call site at the HTTP call helper.' },
      },
      create(context) {
        const path = context.filename.replace(/\\/gu, '/');
        if (!/\/apps\/(?:ui\/sources|cli\/src)\//u.test(path)
          || /\.(?:test|spec|fixture)\.[jt]sx?$|\/testkit\//u.test(path)) return {};
        const axiosNames = new Set();
        const fetchNames = new Set();
        return {
          ImportDeclaration(node) {
            const source = node.source.value;
            if (source.endsWith('/credentialAxios') || source === './credentialAxios') {
              for (const specifier of node.specifiers) {
                if (specifier.type === 'ImportDefaultSpecifier') axiosNames.add(specifier.local.name);
              }
            }
            if (source.endsWith('/sync/http/client') || source === './client') {
              for (const specifier of node.specifiers) {
                if (specifier.type === 'ImportSpecifier' && specifier.imported.name === 'serverFetch') fetchNames.add(specifier.local.name);
              }
            }
          },
          CallExpression(node) {
            const callee = node.callee;
            if (callee.type === 'Identifier' && fetchNames.has(callee.name)) {
              if (!property(node.arguments[2], 'requestOrigin')) context.report({ node, messageId: 'declaration' });
              return;
            }
            if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier'
              || !axiosNames.has(callee.object.name)) return;
            const verb = callee.property.name ?? callee.property.value;
            const index = verbs.get(verb);
            if (index !== undefined && !hasOriginHeaders(node.arguments[index])) context.report({ node, messageId: 'declaration' });
            if (verb === 'request') {
              const config = node.arguments[0]?.type === 'ObjectExpression' ? node.arguments[0] : node.arguments[1];
              if (!hasOriginHeaders(config)) context.report({ node, messageId: 'declaration' });
            }
          },
        };
      },
    },
  },
};
