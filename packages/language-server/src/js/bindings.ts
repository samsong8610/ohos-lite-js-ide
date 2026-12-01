/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import type { Node } from 'acorn';

/**
 * Bindings and a few other static checks for a page script.
 * ace-loader emits the module in strict mode, so an assignment like `i = 1` is legal syntax and
 * becomes a ReferenceError only when that line runs.
 */
export interface JsBindingFinding {
  rule: 'js/undef' | 'js/duplicate-key' | 'js/unreachable' | 'js/unused' | 'js/strict-syntax' | 'js/watch-getter';
  message: string;
  start: number;
  end: number;
}

type AnyNode = Node & Record<string, unknown>;

type BindingKind = 'var' | 'lex' | 'param' | 'import' | 'func';

interface Binding {
  name: string;
  start: number;
  end: number;
  read: boolean;
  exported: boolean;
  kind: BindingKind;
}

interface Scope {
  kind: 'module' | 'function' | 'arrow' | 'block';
  parent?: Scope;
  functionScope: Scope;
  /** `with` object: free names may be properties, so they are not reported. */
  dynamic: boolean;
  names: Map<string, Binding>;
  children: Scope[];
}

const GLOBALS = new Set([
  'undefined',
  'NaN',
  'Infinity',
  'Object',
  'Function',
  'Array',
  'String',
  'Boolean',
  'Number',
  'Date',
  'RegExp',
  'Error',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
  'Math',
  'JSON',
  'parseInt',
  'parseFloat',
  'isNaN',
  'isFinite',
  'decodeURI',
  'decodeURIComponent',
  'encodeURI',
  'encodeURIComponent',
  'escape',
  'unescape',
  'console',
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  // Injected by the lite JS framework and ace-loader. getApp() is the documented way to read app.js.
  'getApp',
  'canIUse',
  'requireNative',
  'require',
  // Names the device capability table already judges (available or not). Missing ones stay on
  // js/unsupported-builtin, so this rule does not also tell the user to declare them with var.
  'eval',
  'Symbol',
  'Promise',
  'Map',
  'Set',
  'WeakMap',
  'WeakSet',
  'Proxy',
  'Reflect',
  'ArrayBuffer',
  'DataView',
  'Uint8Array',
  'Float64Array',
  'BigInt',
  'globalThis',
  'WeakRef',
  'FinalizationRegistry',
  'AggregateError',
  'SharedArrayBuffer',
  'Atomics',
]);

/** Strict mode throws on assignment to these globals. */
const NONWRITABLE = new Set(['undefined', 'NaN', 'Infinity', 'eval', 'arguments']);

function isNode(v: unknown): v is AnyNode {
  return typeof v === 'object' && v !== null && typeof (v as { type?: unknown }).type === 'string';
}

function scope(kind: Scope['kind'], parent?: Scope): Scope {
  const s: Scope = { kind, parent, functionScope: undefined as unknown as Scope, dynamic: false, names: new Map(), children: [] };
  if (parent) parent.children.push(s);
  return s;
}

function blockScope(parent: Scope): Scope {
  const s = scope('block', parent);
  s.functionScope = parent.functionScope;
  return s;
}

export function checkJsBindings(ast: Node): JsBindingFinding[] {
  const findings: JsBindingFinding[] = [];
  const root = scope('module');
  root.functionScope = root;
  walkList((ast as AnyNode).body as AnyNode[], root, findings);
  reportUnused(root, findings);
  return findings;
}

function reportUnused(s: Scope, findings: JsBindingFinding[]): void {
  for (const b of s.names.values()) {
    if (b.read || b.exported || b.kind === 'param' || b.name.startsWith('_')) continue;
    findings.push({
      rule: 'js/unused',
      message: `'${b.name}' is declared but never read`,
      start: b.start,
      end: b.end,
    });
  }
  for (const c of s.children) reportUnused(c, findings);
}

function lookup(from: Scope, name: string): { binding?: Binding; dynamic: boolean } {
  let dynamic = false;
  for (let s: Scope | undefined = from; s; s = s.parent) {
    if (s.dynamic) dynamic = true;
    const b = s.names.get(name);
    if (b) return { binding: b, dynamic };
  }
  return { dynamic };
}

function hasArguments(from: Scope): boolean {
  for (let s: Scope | undefined = from; s; s = s.parent) if (s.kind === 'function') return true;
  return false;
}

function patternIds(pattern: AnyNode | null | undefined): AnyNode[] {
  if (!pattern) return [];
  switch (pattern.type) {
    case 'Identifier':
      return [pattern];
    case 'RestElement':
      return patternIds(pattern.argument as AnyNode);
    case 'AssignmentPattern':
      return patternIds(pattern.left as AnyNode);
    case 'ArrayPattern':
      return ((pattern.elements as Array<AnyNode | null>) ?? []).flatMap((el) => patternIds(el));
    case 'ObjectPattern':
      return ((pattern.properties as AnyNode[]) ?? []).flatMap((p) =>
        p.type === 'RestElement' ? patternIds(p.argument as AnyNode) : patternIds(p.value as AnyNode),
      );
    default:
      return [];
  }
}

function declare(
  where: Scope,
  id: AnyNode,
  kind: BindingKind,
  findings: JsBindingFinding[],
  exported = false,
  here = false,
): void {
  const name = String(id.name);
  if (name === 'eval' || name === 'arguments') {
    findings.push({
      rule: 'js/strict-syntax',
      message: `Strict mode forbids declaring '${name}'`,
      start: id.start,
      end: id.end,
    });
  }
  const target = here || kind === 'lex' || kind === 'func' || kind === 'import' ? where : where.functionScope;
  if (kind === 'lex' || kind === 'func') {
    if (where.names.has(name)) {
      findings.push(already(name, id));
      return;
    }
    const parent = where.parent;
    if (parent && (parent.kind === 'function' || parent.kind === 'arrow')) {
      const outer = parent.names.get(name);
      if (outer && (outer.kind === 'param' || outer.kind === 'func')) findings.push(already(name, id));
    }
    const fnVar = where.functionScope.names.get(name);
    if (fnVar?.kind === 'var') findings.push(already(name, id));
  }
  const prev = target.names.get(name);
  if (prev) {
    if (kind === 'param' || (kind === 'var' && prev.kind !== 'var' && prev.kind !== 'param')) findings.push(already(name, id));
    if (exported) prev.exported = true;
    return;
  }
  target.names.set(name, { name, start: id.start, end: id.end, read: false, exported, kind });
}

function already(name: string, id: AnyNode): JsBindingFinding {
  return {
    rule: 'js/strict-syntax',
    message: `'${name}' is already declared`,
    start: id.start,
    end: id.end,
  };
}

function ref(id: AnyNode, from: Scope, findings: JsBindingFinding[], write: boolean): void {
  const name = String(id.name);
  const found = lookup(from, name);
  if (found.binding) {
    if (!write) found.binding.read = true;
    return;
  }
  if (found.dynamic) return;
  if (name === 'arguments' && hasArguments(from)) return;
  if (GLOBALS.has(name)) {
    if (write && NONWRITABLE.has(name)) {
      findings.push({
        rule: 'js/strict-syntax',
        message: `Strict mode forbids assigning to '${name}'`,
        start: id.start,
        end: id.end,
      });
    }
    return;
  }
  findings.push({
    rule: 'js/undef',
    message: write
      ? `Undeclared variable '${name}'. The page bundle is strict mode, so this throws ReferenceError when it runs. Declare it with var.`
      : `Undeclared variable '${name}'`,
    start: id.start,
    end: id.end,
  });
}

function markExported(from: Scope, name: string): void {
  const b = lookup(from, name).binding;
  if (b) b.exported = true;
}

function walkList(stmts: readonly AnyNode[], from: Scope, findings: JsBindingFinding[]): void {
  let dead = false;
  for (const stmt of stmts) {
    if (!stmt) continue;
    if (dead) {
      findings.push({
        rule: 'js/unreachable',
        message: 'Unreachable code after return, throw, break, or continue',
        start: stmt.start,
        end: stmt.end,
      });
    }
    walkStmt(stmt, from, findings);
    if (!completes(stmt)) dead = true;
  }
}

function completes(stmt: AnyNode): boolean {
  switch (stmt.type) {
    case 'ReturnStatement':
    case 'ThrowStatement':
    case 'BreakStatement':
    case 'ContinueStatement':
      return false;
    case 'BlockStatement':
      return (stmt.body as AnyNode[]).every(completes);
    case 'IfStatement':
      return !stmt.alternate || completes(stmt.consequent as AnyNode) || completes(stmt.alternate as AnyNode);
    default:
      return true;
  }
}

function walkStmt(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  switch (node.type) {
    case 'FunctionDeclaration':
      if (node.id) declare(from, node.id as AnyNode, 'func', findings);
      walkFunction(node, from, findings, false);
      return;
    case 'ClassDeclaration':
      if (node.id) declare(from, node.id as AnyNode, 'lex', findings);
      walkClass(node, from, findings);
      return;
    case 'VariableDeclaration':
      walkVar(node, from, findings);
      return;
    case 'BlockStatement':
      walkList(node.body as AnyNode[], blockScope(from), findings);
      return;
    case 'IfStatement':
      walkExpr(node.test as AnyNode, from, findings);
      walkStmt(node.consequent as AnyNode, from, findings);
      if (node.alternate) walkStmt(node.alternate as AnyNode, from, findings);
      return;
    case 'WhileStatement':
    case 'DoWhileStatement':
      walkExpr(node.test as AnyNode, from, findings);
      walkStmt(node.body as AnyNode, from, findings);
      return;
    case 'ForStatement':
      walkFor(node, from, findings);
      return;
    case 'ForInStatement':
    case 'ForOfStatement':
      walkForIn(node, from, findings);
      return;
    case 'SwitchStatement':
      walkExpr(node.discriminant as AnyNode, from, findings);
      for (const c of node.cases as AnyNode[]) {
        if (c.test) walkExpr(c.test as AnyNode, from, findings);
        walkList(c.consequent as AnyNode[], blockScope(from), findings);
      }
      return;
    case 'TryStatement':
      walkStmt(node.block as AnyNode, from, findings);
      if (node.handler) walkCatch(node.handler as AnyNode, from, findings);
      if (node.finalizer) walkStmt(node.finalizer as AnyNode, from, findings);
      return;
    case 'WithStatement':
      findings.push({
        rule: 'js/strict-syntax',
        message: 'Strict mode forbids with',
        start: node.start,
        end: node.start + 4,
      });
      {
        const dyn = blockScope(from);
        dyn.dynamic = true;
        walkExpr(node.object as AnyNode, from, findings);
        walkStmt(node.body as AnyNode, dyn, findings);
      }
      return;
    case 'ReturnStatement':
    case 'ThrowStatement':
      if (node.argument) walkExpr(node.argument as AnyNode, from, findings);
      return;
    case 'ExpressionStatement':
      walkExpr(node.expression as AnyNode, from, findings);
      return;
    case 'LabeledStatement':
      walkStmt(node.body as AnyNode, from, findings);
      return;
    case 'ExportNamedDeclaration':
      if (node.declaration) walkStmt(node.declaration as AnyNode, from, findings);
      for (const id of declaredIds(node.declaration as AnyNode | undefined)) markExported(from, String(id.name));
      for (const spec of (node.specifiers as AnyNode[]) ?? []) {
        ref(spec.local as AnyNode, from, findings, false);
        markExported(from, String((spec.local as AnyNode).name));
      }
      return;
    case 'ExportDefaultDeclaration':
      if (node.declaration && (node.declaration as AnyNode).type === 'FunctionDeclaration') {
        walkStmt(node.declaration as AnyNode, from, findings);
        const id = (node.declaration as AnyNode).id as AnyNode | null;
        if (id) markExported(from, String(id.name));
      } else if (node.declaration && (node.declaration as AnyNode).type === 'ClassDeclaration') {
        walkStmt(node.declaration as AnyNode, from, findings);
        const id = (node.declaration as AnyNode).id as AnyNode | null;
        if (id) markExported(from, String(id.name));
      } else walkExpr(node.declaration as AnyNode, from, findings);
      return;
    case 'ImportDeclaration':
      for (const spec of node.specifiers as AnyNode[]) {
        const local = (spec.local ?? spec.id) as AnyNode;
        declare(from, local, 'import', findings);
      }
      return;
    case 'BreakStatement':
    case 'ContinueStatement':
    case 'EmptyStatement':
    case 'DebuggerStatement':
      return;
    default:
      walkExpr(node, from, findings);
  }
}

function declaredIds(node: AnyNode | undefined): AnyNode[] {
  if (!node) return [];
  if (node.type === 'FunctionDeclaration' || node.type === 'ClassDeclaration') return node.id ? [node.id as AnyNode] : [];
  if (node.type === 'VariableDeclaration')
    return (node.declarations as AnyNode[]).flatMap((d) => patternIds(d.id as AnyNode));
  return [];
}

function walkVar(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  const kind: BindingKind = node.kind === 'var' ? 'var' : 'lex';
  for (const d of node.declarations as AnyNode[]) {
    for (const id of patternIds(d.id as AnyNode)) declare(from, id, kind, findings);
    walkPatternDefaults(d.id as AnyNode, from, findings);
    if (d.init) walkExpr(d.init as AnyNode, from, findings);
  }
}

function walkPatternDefaults(pattern: AnyNode | null | undefined, from: Scope, findings: JsBindingFinding[]): void {
  if (!pattern) return;
  if (pattern.type === 'AssignmentPattern') {
    walkExpr(pattern.right as AnyNode, from, findings);
    walkPatternDefaults(pattern.left as AnyNode, from, findings);
  } else if (pattern.type === 'ArrayPattern') {
    for (const el of (pattern.elements as Array<AnyNode | null>) ?? []) walkPatternDefaults(el, from, findings);
  } else if (pattern.type === 'ObjectPattern') {
    for (const p of pattern.properties as AnyNode[])
      walkPatternDefaults((p.type === 'RestElement' ? p.argument : p.value) as AnyNode, from, findings);
  } else if (pattern.type === 'RestElement') walkPatternDefaults(pattern.argument as AnyNode, from, findings);
}

function walkFor(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  const init = node.init as AnyNode | null;
  let bodyScope = from;
  if (init?.type === 'VariableDeclaration' && init.kind !== 'var') {
    bodyScope = blockScope(from);
    walkVar(init, bodyScope, findings);
  } else if (init?.type === 'VariableDeclaration') walkVar(init, from, findings);
  else if (init) walkExpr(init, from, findings);
  if (node.test) walkExpr(node.test as AnyNode, bodyScope, findings);
  if (node.update) walkExpr(node.update as AnyNode, bodyScope, findings);
  walkStmt(node.body as AnyNode, bodyScope, findings);
}

function walkForIn(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  const left = node.left as AnyNode;
  if (left.type === 'VariableDeclaration' && left.kind !== 'var') {
    const s = blockScope(from);
    walkVar(left, s, findings);
    walkExpr(node.right as AnyNode, s, findings);
    walkStmt(node.body as AnyNode, s, findings);
    return;
  }
  if (left.type === 'VariableDeclaration') walkVar(left, from, findings);
  else walkAssignTarget(left, from, findings);
  walkExpr(node.right as AnyNode, from, findings);
  walkStmt(node.body as AnyNode, from, findings);
}

function walkCatch(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  const s = blockScope(from);
  if (node.param) for (const id of patternIds(node.param as AnyNode)) declare(s, id, 'param', findings, false, true);
  walkStmt(node.body as AnyNode, s, findings);
}

function walkFunction(node: AnyNode, outer: Scope, findings: JsBindingFinding[], bindName: boolean): void {
  const arrow = node.type === 'ArrowFunctionExpression';
  const fn = scope(arrow ? 'arrow' : 'function', outer);
  fn.functionScope = arrow ? outer.functionScope : fn;
  if (bindName && node.id) declare(fn, node.id as AnyNode, 'func', findings);
  const seen = new Set<string>();
  for (const p of (node.params as AnyNode[]) ?? []) {
    for (const id of patternIds(p)) {
      const name = String(id.name);
      if (seen.has(name)) {
        findings.push({
          rule: 'js/strict-syntax',
          message: `Strict mode forbids repeating parameter '${name}'`,
          start: id.start,
          end: id.end,
        });
      }
      seen.add(name);
      declare(fn, id, 'param', findings, false, true);
    }
    walkPatternDefaults(p, fn, findings);
  }
  if ((node.body as AnyNode).type === 'BlockStatement') walkList((node.body as AnyNode).body as AnyNode[], blockScope(fn), findings);
  else walkExpr(node.body as AnyNode, fn, findings);
}

function walkClass(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  if (node.superClass) walkExpr(node.superClass as AnyNode, from, findings);
  for (const m of ((node.body as AnyNode).body as AnyNode[]) ?? []) {
    if (m.computed && m.key) walkExpr(m.key as AnyNode, from, findings);
    if (m.value) walkFunction(m.value as AnyNode, from, findings, false);
  }
}

function walkAssignTarget(node: AnyNode, from: Scope, findings: JsBindingFinding[]): void {
  if (node.type === 'Identifier') {
    ref(node, from, findings, true);
    return;
  }
  for (const id of patternIds(node)) ref(id, from, findings, true);
  walkPatternDefaults(node, from, findings);
}

function walkExpr(node: AnyNode | null | undefined, from: Scope, findings: JsBindingFinding[]): void {
  if (!node) return;
  reportWatchGetter(node, findings);
  switch (node.type) {
    case 'Identifier':
      ref(node, from, findings, false);
      return;
    case 'AssignmentExpression':
      walkAssignTarget(node.left as AnyNode, from, findings);
      walkExpr(node.right as AnyNode, from, findings);
      return;
    case 'UpdateExpression':
      if ((node.argument as AnyNode).type === 'Identifier') ref(node.argument as AnyNode, from, findings, true);
      else walkExpr(node.argument as AnyNode, from, findings);
      return;
    case 'UnaryExpression':
      if (node.operator === 'delete' && (node.argument as AnyNode).type === 'Identifier') {
        const id = node.argument as AnyNode;
        const b = lookup(from, String(id.name)).binding;
        if (b) b.read = true;
        findings.push({
          rule: 'js/strict-syntax',
          message: `Strict mode forbids delete of variable '${String(id.name)}'`,
          start: id.start,
          end: id.end,
        });
        return;
      }
      walkExpr(node.argument as AnyNode, from, findings);
      return;
    case 'MemberExpression':
      walkExpr(node.object as AnyNode, from, findings);
      if (node.computed) walkExpr(node.property as AnyNode, from, findings);
      return;
    case 'FunctionExpression':
      walkFunction(node, from, findings, true);
      return;
    case 'ArrowFunctionExpression':
      walkFunction(node, from, findings, false);
      return;
    case 'ClassExpression':
      walkClass(node, from, findings);
      return;
    case 'ObjectExpression':
      duplicateKeys(node, findings);
      for (const p of node.properties as AnyNode[]) {
        if (p.type === 'SpreadElement') {
          walkExpr(p.argument as AnyNode, from, findings);
          continue;
        }
        if (p.computed) walkExpr(p.key as AnyNode, from, findings);
        if (p.shorthand && !p.method) ref((p.value ?? p.key) as AnyNode, from, findings, false);
        else walkExpr(p.value as AnyNode, from, findings);
      }
      return;
    case 'SequenceExpression':
      for (const e of node.expressions as AnyNode[]) walkExpr(e, from, findings);
      return;
    case 'ConditionalExpression':
      walkExpr(node.test as AnyNode, from, findings);
      walkExpr(node.consequent as AnyNode, from, findings);
      walkExpr(node.alternate as AnyNode, from, findings);
      return;
    case 'TemplateLiteral':
      for (const e of node.expressions as AnyNode[]) walkExpr(e, from, findings);
      return;
    case 'TaggedTemplateExpression':
      walkExpr(node.tag as AnyNode, from, findings);
      walkExpr(node.quasi as AnyNode, from, findings);
      return;
    case 'MetaProperty':
    case 'Literal':
    case 'ThisExpression':
    case 'Super':
      return;
    default: {
      for (const key of Object.keys(node)) {
        if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
        const v = node[key];
        if (Array.isArray(v)) {
          for (const c of v) if (isNode(c)) walkExpr(c, from, findings);
        } else if (isNode(v)) walkExpr(v, from, findings);
      }
    }
  }
}

/** `ViewModel.prototype.$watch` calls `getter.call(page)` immediately. A string path has no `call`. */
function reportWatchGetter(node: AnyNode, findings: JsBindingFinding[]): void {
  if (node.type !== 'CallExpression') return;
  const callee = node.callee as AnyNode;
  if (callee.type !== 'MemberExpression' || callee.computed) return;
  const prop = callee.property as AnyNode;
  const obj = callee.object as AnyNode;
  if (prop.type !== 'Identifier' || prop.name !== '$watch') return;
  if (obj.type !== 'ThisExpression') return;
  const args = (node.arguments as AnyNode[]) ?? [];
  const getter = args[0];
  if (getter && (getter.type === 'FunctionExpression' || getter.type === 'ArrowFunctionExpression')) return;
  const target = getter ?? prop;
  findings.push({
    rule: 'js/watch-getter',
    message:
      "$watch() getter must be a function. The runtime calls getter.call(page) immediately, so a string path throws and the watcher is not registered. Read the field with this inside the function.",
    start: target.start,
    end: target.end,
  });
}

function duplicateKeys(node: AnyNode, findings: JsBindingFinding[]): void {
  const seen = new Map<string, string>();
  for (const p of node.properties as AnyNode[]) {
    if (p.type === 'SpreadElement' || p.computed) continue;
    const key = p.key as AnyNode;
    const name = key.type === 'Identifier' ? String(key.name) : key.type === 'Literal' ? String(key.value) : undefined;
    if (name === undefined) continue;
    const slot = p.kind === 'get' || p.kind === 'set' ? String(p.kind) : 'init';
    const prev = seen.get(name);
    if (prev && !(prev === 'get' && slot === 'set') && !(prev === 'set' && slot === 'get')) {
      findings.push({
        rule: 'js/duplicate-key',
        message: `Duplicate object key '${name}'. The later value replaces the earlier one`,
        start: key.start,
        end: key.end,
      });
    } else if (!prev) seen.set(name, slot);
    else seen.set(name, 'both');
  }
}
