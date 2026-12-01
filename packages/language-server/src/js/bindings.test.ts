/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { checkJsBindings } from './bindings';
import { checkEs5 } from './es5';

function findings(src: string): Array<[string, string]> {
  const ast = checkEs5(src).ast;
  expect(ast).toBeDefined();
  return checkJsBindings(ast!).map((f) => [f.rule, f.message]);
}

const page = `import app from '@system.app';
export default {
  data: { title: 'Hello', content: 'Hello, world!' },
  onExit() {
    console.debug('onExit');
    app.terminate();
  }
};
`;

describe('checkJsBindings', () => {
  it('reports an assignment to an undeclared name', () => {
    expect(findings(page.replace("console.debug('onExit');", 'i = 1;'))).toEqual([
      [
        'js/undef',
        "Undeclared variable 'i'. The page bundle is strict mode, so this throws ReferenceError when it runs. Declare it with var.",
      ],
    ]);
  });

  it('accepts a declared local, members, and console', () => {
    expect(findings(page.replace("console.debug('onExit');", 'var i = 1; i = 2; this.title = i;'))).toEqual([]);
    expect(findings('function f(a) { return a; } f(1);')).toEqual([]);
    expect(findings('function f() { return arguments[0]; } f();')).toEqual([]);
    expect(findings('new Map(); new Set(); new Promise(function (r) { r(); });')).toEqual([]);
    expect(findings('export default { onInit() { console.info(getApp().data.msg); } };')).toEqual([]);
    expect(findings("canIUse('SystemCapability.X'); requireNative('system.app'); require('@system.app');")).toEqual([]);
    expect(findings('new WeakMap();')).toEqual([]);
  });

  it('warns when a binding is never read', () => {
    expect(findings('var i = 1;')).toEqual([['js/unused', "'i' is declared but never read"]]);
    expect(findings('import app from "@system.app";')).toEqual([['js/unused', "'app' is declared but never read"]]);
  });

  it('reports a repeated data key, unreachable code, and strict-mode syntax', () => {
    expect(findings('export default { data: { title: 1, title: 2 } };').map((f) => f[0])).toEqual(['js/duplicate-key']);
    expect(findings('export default { get a() { return 1; }, set a(v) { v; } };')).toEqual([]);
    expect(findings('function f() { return; var x = 1; } f();').map((f) => f[0])).toEqual(['js/unreachable', 'js/unused']);
    expect(findings('function f() { with (o) { x = 1; } } f();').map((f) => f[0])).toEqual(['js/strict-syntax', 'js/undef']);
    expect(findings('function f() { var i = 1; delete i; } f();').map((f) => f[0])).toEqual(['js/strict-syntax']);
    expect(findings('function f(a, a) { return a; }').map((f) => f[0])).toContain('js/strict-syntax');
    expect(findings('undefined = 1;').map((f) => f[0])).toEqual(['js/strict-syntax']);
  });

  it('keeps block bindings inside the block and sees outer functions', () => {
    expect(findings('function f() { { var i = 1; } return i; } f();')).toEqual([]);
    expect(findings('{ let i = 1; } i = 2;').map((f) => f[0])).toEqual(['js/undef', 'js/unused']);
    expect(findings('function outer() { var n = 1; function inner() { return n; } return inner(); } outer();')).toEqual([]);
    expect(findings('arguments;').map((f) => f[0])).toEqual(['js/undef']);
  });

  it('requires this.$watch to take a function getter', () => {
    expect(
      findings("export default { onInit() { this.$watch('count', function (value) { value; }); } };").map((f) => f[0]),
    ).toEqual(['js/watch-getter']);
    expect(
      findings(
        'export default { onInit() { this.$watch(function () { return this.count; }, function (value, old) { value; old; }); } };',
      ),
    ).toEqual([]);
  });
});
