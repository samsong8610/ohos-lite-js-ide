/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { ValueKind, type JerryVariable } from '@ohjs/jerry-debug-client';

/** How many non-function properties one expand shows. */
export const INSPECT_PROP_LIMIT = 50;

/** Object fields under `this` or a scope variable expand once, then stop. */
export const INSPECT_MAX_DEPTH = 1;

export const PAGE_NOT_CREATED = '页面尚未创建';

export interface EvalLike {
  ok: boolean;
  value: string;
}

export interface InspectedProp {
  key: string;
  type: string;
  value: string;
  expandable: boolean;
}

export interface InspectedObject {
  status: 'ok' | 'not-page' | 'host' | 'error';
  props: InspectedProp[];
  truncated: boolean;
  error?: string;
}

export interface DapScope {
  name: string;
  variablesReference: number;
  expensive: boolean;
}

export interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
  evaluateName?: string;
}

interface RawProp {
  k?: unknown;
  t?: unknown;
  v?: unknown;
  s?: unknown;
}

type InspectRef =
  | { kind: 'scope'; level: number; scopeKind: string }
  | { kind: 'expr'; expression: string; depth: number }
  | { kind: 'note'; text: string }
  | { kind: 'cached'; expression: string; inspected: InspectedObject; depth: number };

const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
const HOST_NAME = /^(?:console|JSON|Math|Object|Function|Array|global|globalThis)$/;

/**
 * Jerry only stringifies values. Page fields are non-enumerable getters, so this
 * reads own property names and skips framework keys and host objects.
 * `pageCheck` marks a missing page or the global object as not created.
 */
export function inspectSource(expression: string, pageCheck: boolean): string {
  const limit = INSPECT_PROP_LIMIT;
  return (
    '(function(o,pageCheck){' +
    'if(o==null||typeof o!=="object")return pageCheck?\'{"kind":"not-page"}\':\'{"kind":"ok","truncated":false,"props":[]}\';' +
    'var hop=Object.prototype.hasOwnProperty;' +
    'if(hop.call(o,"console")||hop.call(o,"JSON")||(hop.call(o,"Object")&&hop.call(o,"Math")))' +
    'return pageCheck?\'{"kind":"not-page"}\':\'{"kind":"host"}\';' +
    'var names=Object.getOwnPropertyNames(o),props=[],shown=0,truncated=false;' +
    'for(var i=0;i<names.length;i++){' +
    `if(shown>=${limit}){truncated=true;break;}` +
    'var k=names[i];' +
    'if(!k||k.charAt(0)==="$"||k.charAt(0)==="_"||k==="__proto__"||k==="constructor"||k==="console"||k==="JSON"||k==="Math"||k==="Object"||k==="Function"||k==="Array"||k==="global"||k==="globalThis")continue;' +
    'var d;try{d=Object.getOwnPropertyDescriptor(o,k);}catch(e){continue;}' +
    'if(!d)continue;' +
    'var v;if(hop.call(d,"value"))v=d.value;' +
    'else if(typeof d.get==="function"){try{v=d.get.call(o);}catch(e){props.push({k:k,t:"error",v:String(e)});shown++;continue;}}' +
    'else continue;' +
    'if(typeof v==="function")continue;' +
    'if(v===null)props.push({k:k,t:"null"});' +
    'else if(typeof v==="object")props.push(hop.call(v,"console")||hop.call(v,"JSON")?{k:k,t:"host"}:{k:k,t:"object"});' +
    'else if(typeof v==="undefined")props.push({k:k,t:"undefined"});' +
    'else props.push({k:k,t:typeof v,v:String(v)});' +
    'shown++;}' +
    'return JSON.stringify({kind:"ok",truncated:truncated,props:props});' +
    `})(${expression},${pageCheck ? 'true' : 'false'})`
  );
}

/** Built-in objects. Evaluating them in Jerry can overflow the stack. */
export function isUnsafeExpression(expression: string): boolean {
  if (HOST_NAME.test(expression)) return true;
  return /\["(?:console|JSON|Math|Object|Function|Array|global|globalThis)"\]/.test(expression);
}

export function memberExpr(parent: string, key: string): string {
  return `${parent}[${JSON.stringify(key)}]`;
}

export function parseInspectResult(raw: string, evalOk: boolean): InspectedObject {
  if (!evalOk) return { status: 'error', props: [], truncated: false, error: raw || '求值失败' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { status: 'error', props: [], truncated: false, error: raw };
  }
  if (!parsed || typeof parsed !== 'object') {
    return { status: 'error', props: [], truncated: false, error: raw };
  }
  const kind = (parsed as { kind?: unknown }).kind;
  if (kind === 'not-page') return { status: 'not-page', props: [], truncated: false };
  if (kind === 'host') return { status: 'host', props: [], truncated: false };
  if (kind !== 'ok') return { status: 'error', props: [], truncated: false, error: raw };
  const body = parsed as { truncated?: unknown; props?: unknown };
  const props = Array.isArray(body.props)
    ? body.props.slice(0, INSPECT_PROP_LIMIT).map((item) => mapProp(item as RawProp))
    : [];
  return { status: 'ok', props, truncated: Boolean(body.truncated) };
}

export function canExpandScopeValue(kind: number, name: string, value: string, scopeKind: string): boolean {
  if (scopeKind === 'global') return false;
  if (kind !== ValueKind.OBJECT && kind !== ValueKind.ARRAY) return false;
  if (!IDENT.test(name) || HOST_NAME.test(name)) return false;
  if (value.startsWith('function(')) return false;
  return value === '[object Object]' || value === '[object Array]';
}

function hostSkip(): DapVariable {
  return { name: '(跳过)', value: '内建对象，已停止展开', variablesReference: 0 };
}

function mapProp(p: RawProp): InspectedProp {
  const type = typeof p.t === 'string' ? p.t : 'unknown';
  const key = typeof p.k === 'string' ? p.k : String(p.k);
  if (type === 'host') return { key, type, value: '内建对象', expandable: false };
  if (type === 'object') {
    const shown = typeof p.s === 'string' && p.s ? p.s : '[object Object]';
    return { key, type, value: shown, expandable: true };
  }
  if (type === 'null') return { key, type, value: 'null', expandable: false };
  if (type === 'undefined') return { key, type, value: 'undefined', expandable: false };
  return { key, type, value: typeof p.v === 'string' ? p.v : '', expandable: false };
}

/**
 * Turns Jerry scope variables and `this` into DAP scopes and expandable variables.
 * Object fields come from {@link inspectSource}; the protocol itself has no object ids.
 */
export class VariableInspector {
  private nextRef = 1;
  private readonly refs = new Map<number, InspectRef>();

  reset(): void {
    this.nextRef = 1;
    this.refs.clear();
  }

  async buildScopes(
    chain: { kindName: string; level: number }[],
    evaluate: (expression: string) => Promise<EvalLike>,
  ): Promise<DapScope[]> {
    this.reset();
    const probed = await this.evalExpr('this', true, evaluate);
    const scopes: DapScope[] = [];
    if (probed.status === 'not-page') {
      scopes.push({
        name: `this（${PAGE_NOT_CREATED}）`,
        variablesReference: this.alloc({ kind: 'note', text: PAGE_NOT_CREATED }),
        expensive: false,
      });
    } else if (probed.status === 'error') {
      scopes.push({
        name: 'this',
        variablesReference: this.alloc({ kind: 'note', text: probed.error || '求值失败' }),
        expensive: false,
      });
    } else {
      scopes.push({
        name: 'this',
        variablesReference: this.alloc({ kind: 'cached', expression: 'this', inspected: probed, depth: 0 }),
        expensive: false,
      });
    }
    for (const s of chain) {
      scopes.push({
        name: s.kindName,
        variablesReference: this.alloc({ kind: 'scope', level: s.level, scopeKind: s.kindName }),
        expensive: false,
      });
    }
    return scopes;
  }

  async buildVariables(
    variablesReference: number,
    evaluate: (expression: string) => Promise<EvalLike>,
    readScope: (level: number) => Promise<JerryVariable[]>,
  ): Promise<DapVariable[]> {
    const target = this.refs.get(variablesReference);
    if (!target) return [];
    if (target.kind === 'note') {
      const failed = target.text !== PAGE_NOT_CREATED;
      return [{ name: failed ? '(error)' : '(状态)', value: target.text, variablesReference: 0 }];
    }
    if (target.kind === 'scope') {
      const vars = await readScope(target.level);
      return vars.map((v) => this.scopeVariable(v, target.scopeKind));
    }
    const expression = target.expression;
    if (target.kind === 'expr' && isUnsafeExpression(expression)) return [hostSkip()];
    const inspected = target.kind === 'cached' ? target.inspected : await this.evalExpr(expression, false, evaluate);
    if (inspected.status === 'error') {
      return [{ name: '(error)', value: inspected.error || '求值失败', variablesReference: 0 }];
    }
    if (inspected.status === 'not-page') {
      return [{ name: '(状态)', value: PAGE_NOT_CREATED, variablesReference: 0 }];
    }
    if (inspected.status === 'host') return [hostSkip()];
    return this.propsToVariables(expression, inspected, target.depth);
  }

  private async evalExpr(
    expression: string,
    pageCheck: boolean,
    evaluate: (expression: string) => Promise<EvalLike>,
  ): Promise<InspectedObject> {
    try {
      const r = await evaluate(inspectSource(expression, pageCheck));
      return parseInspectResult(r.value, r.ok);
    } catch (e) {
      return { status: 'error', props: [], truncated: false, error: (e as Error).message };
    }
  }

  private scopeVariable(v: JerryVariable, scopeKind: string): DapVariable {
    const expand = canExpandScopeValue(v.kind, v.name, v.value, scopeKind);
    return {
      name: v.name,
      value: v.value,
      type: v.typeName,
      variablesReference: expand ? this.alloc({ kind: 'expr', expression: v.name, depth: 0 }) : 0,
      evaluateName: v.name,
    };
  }

  private propsToVariables(expression: string, inspected: InspectedObject, depth: number): DapVariable[] {
    const out: DapVariable[] = inspected.props.map((p) => {
      const evaluateName = memberExpr(expression, p.key);
      const expand = p.expandable && depth < INSPECT_MAX_DEPTH && !isUnsafeExpression(evaluateName);
      return {
        name: p.key,
        value: p.value,
        type: p.type,
        variablesReference: expand ? this.alloc({ kind: 'expr', expression: evaluateName, depth: depth + 1 }) : 0,
        evaluateName,
      };
    });
    if (inspected.truncated) {
      out.push({ name: '…', value: `仅显示前 ${INSPECT_PROP_LIMIT} 个属性`, variablesReference: 0 });
    }
    return out;
  }

  private alloc(target: InspectRef): number {
    const id = this.nextRef++;
    this.refs.set(id, target);
    return id;
  }
}
