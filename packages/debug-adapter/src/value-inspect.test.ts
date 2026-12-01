/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import vm from 'node:vm';
import { ValueKind, type JerryVariable } from '@ohjs/jerry-debug-client';
import { describe, expect, it } from 'vitest';
import {
  INSPECT_PROP_LIMIT,
  PAGE_NOT_CREATED,
  VariableInspector,
  canExpandScopeValue,
  inspectSource,
  isUnsafeExpression,
  memberExpr,
  parseInspectResult,
  type EvalLike,
} from './value-inspect.js';

function run(expression: string, pageCheck: boolean, sandbox: vm.Context): ReturnType<typeof parseInspectResult> {
  const raw = vm.runInNewContext(inspectSource(expression, pageCheck), sandbox) as string;
  return parseInspectResult(raw, true);
}

function pageSandbox(): vm.Context {
  return vm.createContext({
    page: {
      title: 'Hello',
      content: 'Hello, world!',
      onExit() {
        return 0;
      },
      nested: { a: 1 },
      flag: false,
      n: 2,
      missing: undefined,
      empty: null,
    },
  });
}

describe('inspectSource on a page object', () => {
  it('keeps data fields and skips functions', () => {
    const inspected = run('page', true, pageSandbox());
    expect(inspected.status).toBe('ok');
    expect(inspected.props.map((p) => p.key)).toEqual(['title', 'content', 'nested', 'flag', 'n', 'missing', 'empty']);
    expect(inspected.props.find((p) => p.key === 'title')).toMatchObject({ type: 'string', value: 'Hello', expandable: false });
    expect(inspected.props.find((p) => p.key === 'nested')).toMatchObject({
      type: 'object',
      value: '[object Object]',
      expandable: true,
    });
    expect(inspected.props.find((p) => p.key === 'flag')?.value).toBe('false');
    expect(inspected.props.find((p) => p.key === 'empty')?.value).toBe('null');
    expect(inspected.props.find((p) => p.key === 'missing')?.value).toBe('undefined');
  });

  it('labels a missing this and the global object as not created', () => {
    expect(run('missing', true, vm.createContext({ missing: undefined })).status).toBe('not-page');
    expect(run('this', true, vm.createContext({})).status).toBe('not-page');
    const globalLike = { JSON: {}, Object: function Object() {}, console: {} };
    expect(run('globalLike', false, vm.createContext({ globalLike })).status).toBe('host');
  });

  it('reads non-enumerable page getters and skips framework keys', () => {
    const page: Record<string, unknown> = { onExit() {} };
    Object.defineProperty(page, 'title', { enumerable: false, get: () => 'Hello' });
    Object.defineProperty(page, 'content', { enumerable: false, get: () => 'Hello, world!' });
    Object.defineProperty(page, '$child', { enumerable: true, get: () => ({ tag: 1 }) });
    const inspected = run('page', true, vm.createContext({ page }));
    expect(inspected.status).toBe('ok');
    expect(inspected.props.map((p) => p.key)).toEqual(['title', 'content']);
    expect(inspected.props.find((p) => p.key === 'title')?.value).toBe('Hello');
  });

  it('caps one level at 50 properties', () => {
    const obj: Record<string, number> = {};
    for (let i = 0; i < INSPECT_PROP_LIMIT + 1; i++) obj[`k${i}`] = i;
    const inspected = run('obj', false, vm.createContext({ obj }));
    expect(inspected.props).toHaveLength(INSPECT_PROP_LIMIT);
    expect(inspected.truncated).toBe(true);
    expect(inspected.props[0]?.value).toBe('0');
  });

  it('records a throwing getter as an error value', () => {
    const obj: Record<string, unknown> = { title: 'Hello' };
    Object.defineProperty(obj, 'bad', {
      enumerable: true,
      get() {
        throw new Error('boom');
      },
    });
    const inspected = run('obj', false, vm.createContext({ obj }));
    expect(inspected.props.find((p) => p.key === 'bad')?.value).toContain('boom');
    expect(inspected.props.find((p) => p.key === 'title')?.value).toBe('Hello');
  });
});

describe('parseInspectResult', () => {
  it('surfaces engine errors and broken json', () => {
    expect(parseInspectResult('ReferenceError: this', false)).toMatchObject({
      status: 'error',
      error: 'ReferenceError: this',
    });
    expect(parseInspectResult('not json', true).status).toBe('error');
  });
});

describe('scope value expansion', () => {
  it('expands object and array names only', () => {
    expect(canExpandScopeValue(ValueKind.OBJECT, 'data', '[object Object]', 'local')).toBe(true);
    expect(canExpandScopeValue(ValueKind.ARRAY, 'items', '[object Array]', 'closure')).toBe(true);
    expect(canExpandScopeValue(ValueKind.FUNCTION, 'onExit', 'function(){/* ecmascript */}', 'local')).toBe(false);
    expect(canExpandScopeValue(ValueKind.OBJECT, 'not a name', '[object Object]', 'local')).toBe(false);
    expect(canExpandScopeValue(ValueKind.OBJECT, 'console', '[object Object]', 'closure')).toBe(false);
    expect(canExpandScopeValue(ValueKind.OBJECT, 'JSON', '[object JSON]', 'global')).toBe(false);
    expect(canExpandScopeValue(ValueKind.OBJECT, 'console', '[object Object]', 'global')).toBe(false);
    expect(isUnsafeExpression('console')).toBe(true);
    expect(isUnsafeExpression('this["console"]')).toBe(true);
    expect(isUnsafeExpression('this["title"]')).toBe(false);
    expect(memberExpr('this', 'title')).toBe('this["title"]');
    expect(memberExpr('this["data"]', 'a b')).toBe('this["data"]["a b"]');
  });
});

describe('VariableInspector', () => {
  const chain = [
    { kindName: 'local', level: 0 },
    { kindName: 'closure', level: 1 },
  ];

  function jerryVar(name: string, kind: ValueKind, value: string): JerryVariable {
    const typeName = ValueKind[kind]?.toLowerCase() ?? 'unknown';
    return { name, kind, typeName, value };
  }

  it('shows page fields on this and keeps a positive ref for scope level 0', async () => {
    const inspector = new VariableInspector();
    const evaluate = async (): Promise<EvalLike> => ({
      ok: true,
      value: JSON.stringify({
        kind: 'ok',
        truncated: false,
        props: [
          { k: 'title', t: 'string', v: 'Hello' },
          { k: 'nested', t: 'object', s: '[object Object]' },
        ],
      }),
    });
    const scopes = await inspector.buildScopes(chain, evaluate);
    expect(scopes[0]).toMatchObject({ name: 'this' });
    expect(scopes[1]).toMatchObject({ name: 'local' });
    expect(scopes[1]!.variablesReference).toBeGreaterThan(0);
    const vars = await inspector.buildVariables(scopes[0]!.variablesReference, evaluate, async () => []);
    expect(vars.map((v) => [v.name, v.value])).toEqual([
      ['title', 'Hello'],
      ['nested', '[object Object]'],
    ]);
    expect(vars[1]!.variablesReference).toBeGreaterThan(0);
    expect(vars[1]!.evaluateName).toBe('this["nested"]');
  });

  it('names the this scope when the page does not exist yet', async () => {
    const inspector = new VariableInspector();
    const scopes = await inspector.buildScopes(chain, async () => ({ ok: true, value: '{"kind":"not-page"}' }));
    expect(scopes[0]?.name).toBe(`this（${PAGE_NOT_CREATED}）`);
    const vars = await inspector.buildVariables(scopes[0]!.variablesReference, async () => ({ ok: true, value: '' }), async () => []);
    expect(vars).toEqual([{ name: '(状态)', value: PAGE_NOT_CREATED, variablesReference: 0 }]);
  });

  it('shows an error string when evaluating this fails', async () => {
    const inspector = new VariableInspector();
    const scopes = await inspector.buildScopes([], async () => {
      throw new Error('connection closed');
    });
    expect(scopes[0]?.name).toBe('this');
    const vars = await inspector.buildVariables(scopes[0]!.variablesReference, async () => ({ ok: true, value: '' }), async () => []);
    expect(vars[0]).toMatchObject({ name: '(error)', value: 'connection closed' });
  });

  it('expands a named object from the lexical scope and skips functions', async () => {
    const sandbox = pageSandbox();
    sandbox.data = sandbox.page;
    const inspector = new VariableInspector();
    const evaluate = async (expression: string): Promise<EvalLike> => {
      try {
        return { ok: true, value: vm.runInNewContext(expression, sandbox) as string };
      } catch (e) {
        return { ok: false, value: (e as Error).message };
      }
    };
    const withLocal = await inspector.buildScopes(chain, async () => ({ ok: true, value: '{"kind":"not-page"}' }));
    const locals = await inspector.buildVariables(
      withLocal[1]!.variablesReference,
      evaluate,
      async () => [
        jerryVar('data', ValueKind.OBJECT, '[object Object]'),
        jerryVar('onExit', ValueKind.FUNCTION, 'function(){/* ecmascript */}'),
        jerryVar('title', ValueKind.STRING, 'Hello'),
      ],
    );
    expect(locals.find((v) => v.name === 'onExit')?.variablesReference).toBe(0);
    expect(locals.find((v) => v.name === 'title')?.variablesReference).toBe(0);
    const data = locals.find((v) => v.name === 'data');
    expect(data?.variablesReference).toBeGreaterThan(0);
    const fields = await inspector.buildVariables(data!.variablesReference, evaluate, async () => []);
    expect(fields.map((v) => v.name)).toEqual(['title', 'content', 'nested', 'flag', 'n', 'missing', 'empty']);
    expect(fields.find((v) => v.name === 'title')?.value).toBe('Hello');
    const nested = fields.find((v) => v.name === 'nested');
    const inner = await inspector.buildVariables(nested!.variablesReference, evaluate, async () => []);
    expect(inner).toEqual([
      expect.objectContaining({ name: 'a', value: '1', evaluateName: 'data["nested"]["a"]' }),
    ]);
  });

  it('appends a truncation marker and an error row for a failed expand', async () => {
    const inspector = new VariableInspector();
    const props = Array.from({ length: INSPECT_PROP_LIMIT }, (_, i) => ({ k: `k${i}`, t: 'number', v: String(i) }));
    const scopes = await inspector.buildScopes([], async () => ({
      ok: true,
      value: JSON.stringify({ kind: 'ok', truncated: true, props }),
    }));
    const vars = await inspector.buildVariables(scopes[0]!.variablesReference, async () => ({ ok: true, value: '' }), async () => []);
    expect(vars).toHaveLength(INSPECT_PROP_LIMIT + 1);
    expect(vars.at(-1)).toMatchObject({ name: '…', value: `仅显示前 ${INSPECT_PROP_LIMIT} 个属性`, variablesReference: 0 });

    const again = await inspector.buildScopes(chain, async () => ({ ok: true, value: '{"kind":"not-page"}' }));
    const failed = await inspector.buildVariables(
      (await (async () => {
        const locals = await inspector.buildVariables(
          again[1]!.variablesReference,
          async () => ({ ok: false, value: 'TypeError: data' }),
          async () => [jerryVar('data', ValueKind.OBJECT, '[object Object]')],
        );
        return locals[0]!.variablesReference;
      })()),
      async () => ({ ok: false, value: 'TypeError: data' }),
      async () => [],
    );
    expect(failed).toEqual([{ name: '(error)', value: 'TypeError: data', variablesReference: 0 }]);
  });

  it('does not expand global builtins or walk a self-reference forever', async () => {
    const inspector = new VariableInspector();
    const scopes = await inspector.buildScopes(
      [{ kindName: 'global', level: 0 }],
      async () => ({ ok: true, value: '{"kind":"not-page"}' }),
    );
    const globals = await inspector.buildVariables(
      scopes[1]!.variablesReference,
      async () => {
        throw new Error('must not eval console');
      },
      async () => [jerryVar('console', ValueKind.OBJECT, '[object Object]'), jerryVar('JSON', ValueKind.OBJECT, '[object JSON]')],
    );
    expect(globals.map((v) => v.variablesReference)).toEqual([0, 0]);

    const box: { self?: unknown; title?: string } = { title: 'Hello' };
    box.self = box;
    const evaluate = async (expression: string): Promise<EvalLike> => {
      if (isUnsafeExpression(expression)) throw new Error('must not eval host');
      return { ok: true, value: vm.runInNewContext(expression, vm.createContext({ box })) as string };
    };
    const localScopes = await inspector.buildScopes(
      [{ kindName: 'local', level: 0 }],
      async () => ({ ok: true, value: '{"kind":"not-page"}' }),
    );
    const locals = await inspector.buildVariables(
      localScopes[1]!.variablesReference,
      evaluate,
      async () => [jerryVar('box', ValueKind.OBJECT, '[object Object]')],
    );
    const fields = await inspector.buildVariables(locals[0]!.variablesReference, evaluate, async () => []);
    expect(fields.find((v) => v.name === 'title')?.value).toBe('Hello');
    const self = fields.find((v) => v.name === 'self');
    expect(self?.variablesReference).toBeGreaterThan(0);
    const again = await inspector.buildVariables(self!.variablesReference, evaluate, async () => []);
    expect(again.find((v) => v.name === 'title')?.value).toBe('Hello');
    expect(again.find((v) => v.name === 'self')?.variablesReference).toBe(0);
  });

  it('returns nothing for an unknown reference', async () => {
    const inspector = new VariableInspector();
    await inspector.buildScopes([], async () => ({ ok: true, value: '{"kind":"not-page"}' }));
    expect(await inspector.buildVariables(999, async () => ({ ok: true, value: '' }), async () => [])).toEqual([]);
  });
});
