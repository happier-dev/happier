import ts from 'typescript';
import { createParitySourceIndex, type UiParitySource } from './uiActionParity.ts';

export type KeyboardReachabilityViolation = Readonly<{ code: string; operation: string }>;
type Command = Readonly<{ id: string; settingsTitleKey?: string; settingsTitle?: string;
  defaultBinding?: unknown; defaultBindings?: readonly unknown[] }>;

/** Compare actual palette output with the catalogs, without assigning more default keys. */
export function collectKeyboardPaletteParity(
  actions: readonly Readonly<{ id: string; surfaces: Readonly<{ ui?: boolean }>; placements: readonly string[] }>[],
  commands: readonly Command[], palette: readonly Readonly<{ id: string; actionSpecId?: string }>[],
): KeyboardReachabilityViolation[] {
  const findings: KeyboardReachabilityViolation[] = [];
  const actionIds = new Set(palette.map(command => command.actionSpecId));
  const commandIds = new Set(palette.map(command => command.id));
  for (const action of actions) if (action.surfaces.ui && action.placements.includes('command_palette') && !actionIds.has(action.id)) {
    findings.push({ code: 'action_palette_missing', operation: action.id });
  }
  for (const command of commands) {
    if (!(command.settingsTitleKey?.trim() || command.settingsTitle?.trim())) {
      findings.push({ code: 'command_title_missing', operation: command.id });
    }
    if (!commandIds.has(command.id)) findings.push({ code: 'command_palette_missing', operation: command.id });
  }
  return findings;
}

/** AST checks extend the parity walker's finite source index; they never load the UI framework. */
export function collectUiKeyboardReachability(files: readonly UiParitySource[], options: Readonly<{
  boundCommandIds: readonly string[]; destinationFiles: readonly string[];
}>) {
  const index = createParitySourceIndex(files);
  const bound = new Set(options.boundCommandIds);
  const findings: (KeyboardReachabilityViolation & { filePath: string; line: number })[] = [];
  function resolve(node: ts.Node, filePath: string, seen = new Set<ts.Node>()): ts.Node {
    if (seen.has(node)) return node;
    seen.add(node);
    if (ts.isIdentifier(node)) {
      const value = index.symbol(filePath, node.text, 'values');
      if (value) return resolve(value, filePath, seen);
      const declaration = index.declaration(filePath, node.text);
      if (declaration && ts.isFunctionDeclaration(declaration)) return declaration;
    }
    if (ts.isCallExpression(node) && /(?:useCallback|useMemo)$/.test(node.expression.getText()) && node.arguments[0]) {
      return resolve(node.arguments[0], filePath, seen);
    }
    return node;
  }
  function isEmptyCallback(node: ts.Node, filePath: string): boolean {
    const callback = resolve(node, filePath);
    return (ts.isArrowFunction(callback) || ts.isFunctionExpression(callback) || ts.isFunctionDeclaration(callback))
      && !!callback.body && ts.isBlock(callback.body) && callback.body.statements.length === 0;
  }
  for (const file of files) {
    const module = index.module(file.filePath)!;
    const source = module.source;
    const registered = new Map<string, Set<string>>();
    function registrations(node: ts.Node): void {
      if (ts.isCallExpression(node) && /(?:^|\.)useKeyboardShortcutHandlers$/.test(node.expression.getText())) {
        function rows(node: ts.Node): void {
          if (ts.isPropertyAssignment(node)) {
            const id = ts.isStringLiteral(node.name) ? node.name.text : node.name.getText(source);
            if (bound.has(id)) {
              const handler = node.initializer.getText(source);
              const ids = registered.get(handler) ?? new Set<string>();
              ids.add(id); registered.set(handler, ids);
            }
          }
          ts.forEachChild(node, rows);
        }
        for (const argument of node.arguments) rows(argument);
      }
      ts.forEachChild(node, registrations);
    }
    registrations(source);
    function finding(node: ts.Node, code: string, operation: string) {
      findings.push({ filePath: file.filePath, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, code, operation });
    }
    function visit(node: ts.Node): void {
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName.getText(source);
        const imported = module.imports.get(tag);
        const name = imported?.name ?? tag;
        const attrs = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map(attribute => [attribute.name.getText(source), attribute]));
        const expression = (key: string) => {
          const value = attrs.get(key)?.initializer;
          return value && ts.isJsxExpression(value) ? value.expression : value;
        };
        const literal = (key: string) => {
          const value = expression(key);
          if (!attrs.has(key)) return undefined;
          if (!value) return true;
          if (value.kind === ts.SyntaxKind.TrueKeyword) return true;
          if (value.kind === ts.SyntaxKind.FalseKeyword) return false;
          return ts.isStringLiteral(value) ? value.text : undefined;
        };
        const press = expression('onPress');
        const inert = press && isEmptyCallback(press, file.filePath);
        const decorative = literal('aria-hidden') === true || literal('aria-hidden') === 'true'
          || literal('accessibilityElementsHidden') === true
          || literal('importantForAccessibility') === 'no-hide-descendants'
          || literal('accessible') === false && literal('focusable') === false;
        if (inert || decorative) { ts.forEachChild(node, visit); return; }
        const children = ts.isJsxElement(node.parent) ? node.parent.children : [];
        const childText = children.map(child => child.getText(source)).join('');
        const iconOnly = name === 'IconButton' || name === 'RoundButton' && !attrs.has('title')
          || /^(Pressable|TactilePressable)$/.test(name) && attrs.has('onPress') && /<(?:\w*Icon|Ionicons|Octicons|Feather)\b/.test(childText) && !/<(?:Text|\w*Text)\b/.test(childText);
        if (!iconOnly && !/^(RoundButton|Pressable|TactilePressable)$/.test(name)) { ts.forEachChild(node, visit); return; }
        const spread = node.attributes.properties.some(ts.isJsxSpreadAttribute);
        const label = expression('accessibilityLabel') ?? expression('aria-label');
        if (iconOnly && !spread && (!label || ts.isStringLiteral(label) && !label.text.trim())) finding(node, 'control_label_missing', name);
        if (press && !attrs.has('shortcutCommandId')) {
          const commands = new Set<string>();
          function handler(node: ts.Node, seen = new Set<ts.Node>()): void {
            if (seen.has(node)) return;
            seen.add(node);
            if (isEmptyCallback(node, file.filePath)) return;
            for (const id of registered.get(node.getText()) ?? []) commands.add(id);
            const resolved = resolve(node, file.filePath);
            if (resolved !== node) { handler(resolved, seen); return; }
            if (ts.isCallExpression(node) && /(?:execute|executeCommand|runCommand|dispatchCommand)$/.test(node.expression.getText())) {
              const id = node.arguments[0];
              if (id && ts.isStringLiteral(id) && bound.has(id.text)) commands.add(id.text);
            }
            ts.forEachChild(node, child => handler(child, seen));
          }
          handler(press);
          for (const id of commands) finding(node, 'control_shortcut_missing', id);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
    // Keep only string edges across files, as in the Action walker's streaming pass.
    index.modules.clear();
  }
  function hasMain(path: string, component?: string, seen = new Set<string>()): boolean {
    const key = `${path}:${component ?? 'route'}`;
    if (seen.has(key)) return false;
    seen.add(key);
    const module = index.module(path);
    if (!module) return false;
    let target: ts.Node | undefined = component ? module.declarations.get(component) : undefined;
    if (!component) {
      // Workspace mounts the exported body; Expo mounts the default entry.
      for (const statement of module.source.statements) {
        if (ts.isExportDeclaration(statement) && statement.exportClause && ts.isNamedExports(statement.exportClause)) {
          const body = statement.exportClause.elements.find(entry => entry.name.text === 'WorkspaceRouteBody');
          if (body) { target = module.declarations.get(body.propertyName?.text ?? body.name.text); break; }
        }
        if (ts.isFunctionDeclaration(statement) && statement.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.DefaultKeyword)) target = statement;
        if (ts.isExportAssignment(statement)) target = statement.expression;
      }
    }
    if (!target) return false;
    let found = false;
    function follow(name: string): void {
      const imported = module!.imports.get(name);
      if (imported) found ||= hasMain(imported.path, imported.name, seen);
      else if (module!.declarations.has(name)) found ||= hasMain(path, name, seen);
    }
    function visit(node: ts.Node): void {
      if (found) return;
      if (ts.isCallExpression(node)) {
        if (/(?:usePaneRegionFocusBoundary|useRegisterPaneRegion)$/.test(node.expression.getText())
          && node.arguments.some(argument => ts.isStringLiteral(argument) && argument.text === 'main')) found = true;
        if (ts.isIdentifier(node.expression) && node.expression.text.startsWith('use')) follow(node.expression.text);
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const name = node.tagName.getText();
        follow(name);
        for (const attr of node.attributes.properties) if (ts.isJsxAttribute(attr) && attr.name.getText() === 'paneRegion') {
          const value = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : attr.initializer;
          if (value && ts.isStringLiteral(value) && value.text === 'main') found = true;
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(target);
    return found;
  }
  // Workspace owns the mounting boundary, so route bodies inherit its registration.
  const sharedMain = hasMain('apps/ui/sources/components/appShell/workspace/DestinationInstanceHost.tsx', 'DestinationInstanceHost');
  for (const filePath of options.destinationFiles) if (!sharedMain && !hasMain(filePath)) {
    findings.push({ filePath, line: 1, code: 'destination_region_missing', operation: 'main' });
  }
  return findings;
}

/** Main routes come from the destination owner, not a second hand-maintained route roster. */
export function readMainDestinationFiles(files: readonly UiParitySource[]): string[] {
  const catalog = files.find(file => file.filePath.endsWith('/destinations/compactAppDestinationCatalog.ts'));
  if (!catalog) throw new Error('Destination catalog source missing');
  const catalogPath = catalog.filePath;
  const paths = new Set(files.map(file => file.filePath));
  const result = new Set<string>();
  const index = createParitySourceIndex(files);
  const source = ts.createSourceFile(catalog.filePath, catalog.content, ts.ScriptTarget.Latest, true);
  function visit(node: ts.Node): void {
    if (ts.isObjectLiteralExpression(node)) {
      const property = (key: string) => node.properties.find((member): member is ts.PropertyAssignment =>
        ts.isPropertyAssignment(member) && member.name.getText(source) === key)?.initializer;
      let route = property('routePath');
      if (route && ts.isIdentifier(route)) {
        const value = index.symbol(catalogPath, route.text, 'values');
        route = value && ts.isExpression(value) ? value : undefined;
      }
      const activation = property('activation');
      if (route && ts.isStringLiteral(route) && activation && ts.isStringLiteral(activation) && activation.text === 'navigate') {
        const stem = `apps/ui/sources/app/(app)${route.text === '/' ? '' : route.text}`;
        result.add(paths.has(`${stem}.tsx`) ? `${stem}.tsx` : `${stem}/index.tsx`);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  return [...result];
}
