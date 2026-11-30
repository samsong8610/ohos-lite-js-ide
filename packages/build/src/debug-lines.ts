/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as path from 'path';

/** One generated line that belongs to a user page script. Same shape as the debug adapter reader. */
export interface DebugLineEntry {
  /** 1-based line in the rewritten bundle sent to the device. */
  genLine: number;
  /** Workspace file the editor breakpoint is set on. */
  sourcePath: string;
  /** 1-based line in {@link sourcePath}. */
  origLine: number;
}

export interface DebugLineFile {
  /** Path suffix Jerry reports, e.g. `pages/index/index.js`. */
  jerrySuffix: string;
  entries: DebugLineEntry[];
}

export interface DebugLineTable {
  files: DebugLineFile[];
}

interface SourceMapJson {
  sources?: string[];
  mappings?: string;
}

interface Segment {
  genLine: number;
  genColumn: number;
  sourceIndex?: number;
  origLine?: number;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** `pages/<name>/<name>.js` or `app.js` inside a webpack source URL. Other sources stay collapsed. */
export function userScriptRelative(source: string): string | undefined {
  let p = source.split('?')[0] ?? source;
  p = p.replace(/\\/g, '/').replace(/^webpack:\/{2,3}/, '');
  const pages = p.match(/(?:^|\/)(pages\/([^/]+)\/\2\.js)$/);
  if (pages?.[1]) return pages[1];
  const app = p.match(/(?:^|\/)(app\.js)$/);
  return app?.[1];
}

function decodeVlq(input: string, cursor: { n: number }): number {
  let value = 0;
  let shift = 0;
  for (;;) {
    if (cursor.n >= input.length) throw new Error('truncated vlq');
    const digit = B64.indexOf(input[cursor.n]!);
    cursor.n += 1;
    if (digit < 0) throw new Error('bad vlq');
    value += (digit & 31) << shift;
    shift += 5;
    if ((digit & 32) === 0) break;
  }
  const neg = value & 1;
  const abs = value >> 1;
  return neg ? -abs : abs;
}

function parseMappings(mappings: string): Segment[] {
  const out: Segment[] = [];
  let genLine = 0;
  let sourceIndex = 0;
  let origLine = 0;
  for (const line of mappings.split(';')) {
    let genColumn = 0;
    if (line.length > 0) {
      for (const raw of line.split(',')) {
        if (!raw) continue;
        const cursor = { n: 0 };
        const fields: number[] = [];
        while (cursor.n < raw.length) fields.push(decodeVlq(raw, cursor));
        const colDelta = fields[0];
        if (colDelta == null) continue;
        genColumn += colDelta;
        const seg: Segment = { genLine, genColumn };
        if (fields.length >= 4 && fields[1] != null && fields[2] != null && fields[3] != null) {
          sourceIndex += fields[1];
          origLine += fields[2];
          seg.sourceIndex = sourceIndex;
          seg.origLine = origLine;
        }
        out.push(seg);
      }
    }
    genLine += 1;
  }
  return out;
}

function sourceMappingSuffix(js: string): { code: string; suffix: string } {
  const m = js.match(/(\r?\n)?\/\/# sourceMappingURL=\S+\s*$/);
  if (!m || m.index == null) return { code: js, suffix: '' };
  return { code: js.slice(0, m.index), suffix: js.slice(m.index) };
}

function rewriteLine(
  line: string,
  segments: Segment[],
  sources: string[],
  opts: { jerrySuffix: string; jsSourceRoot: string },
  baseLine: number,
): { text: string; entries: DebugLineEntry[] } {
  const points: { col: number; rel: string; origLine: number }[] = [];
  let lastKey = '';
  const sorted = [...segments].sort((a, b) => a.genColumn - b.genColumn);
  for (const seg of sorted) {
    if (seg.sourceIndex == null || seg.origLine == null) continue;
    const rel = userScriptRelative(sources[seg.sourceIndex] ?? '');
    if (!rel) continue;
    const key = `${rel}:${seg.origLine}`;
    if (key === lastKey) continue;
    lastKey = key;
    if (seg.genColumn < 0 || seg.genColumn > line.length) continue;
    if (points.some((p) => p.col === seg.genColumn)) continue;
    points.push({ col: seg.genColumn, rel, origLine: seg.origLine + 1 });
  }
  let text = line;
  const splits = points.filter((p) => p.col > 0 && p.col < line.length).sort((a, b) => b.col - a.col);
  for (const p of splits) text = `${text.slice(0, p.col)}\n${text.slice(p.col)}`;
  const entries: DebugLineEntry[] = [];
  for (const p of points) {
    const breaks = points.filter((q) => q.col > 0 && q.col <= p.col && q.col < line.length).length;
    entries.push({
      genLine: baseLine + breaks,
      sourcePath: path.join(opts.jsSourceRoot, p.rel),
      origLine: p.origLine,
    });
  }
  return { text, entries };
}

/** Insert newlines at source-map column boundaries so each user source line gets its own generated line. */
export function splitJsForDebug(
  js: string,
  map: SourceMapJson,
  opts: { jerrySuffix: string; jsSourceRoot: string },
): { js: string; file: DebugLineFile } {
  const empty: DebugLineFile = { jerrySuffix: opts.jerrySuffix, entries: [] };
  if (!map.mappings || !map.sources) return { js, file: empty };
  let segments: Segment[];
  try {
    segments = parseMappings(map.mappings);
  } catch {
    return { js, file: empty };
  }
  const { code, suffix } = sourceMappingSuffix(js);
  const lines = code.split('\n');
  const out: string[] = [];
  const entries: DebugLineEntry[] = [];
  let nextLine = 1;
  for (let i = 0; i < lines.length; i++) {
    const segs = segments.filter((s) => s.genLine === i);
    const rewritten = rewriteLine(lines[i] ?? '', segs, map.sources, opts, nextLine);
    out.push(rewritten.text);
    entries.push(...rewritten.entries);
    nextLine += rewritten.text.split('\n').length;
  }
  return { js: out.join('\n') + suffix, file: { jerrySuffix: opts.jerrySuffix, entries } };
}

function jerrySuffix(abilityDir: string, file: string): string {
  return path.relative(abilityDir, file).split(path.sep).join('/');
}

function loadSourceMap(jsPath: string, js: string): SourceMapJson | undefined {
  const m = js.match(/\/\/# sourceMappingURL=(\S+)/);
  const url = m?.[1];
  if (!url || url.startsWith('data:')) return undefined;
  const mapPath = path.resolve(path.dirname(jsPath), url);
  if (!fs.existsSync(mapPath)) return undefined;
  try {
    return JSON.parse(fs.readFileSync(mapPath, 'utf8')) as SourceMapJson;
  } catch {
    return undefined;
  }
}

function walkJs(dir: string, out: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name === '_releaseMap' || name === '_debugMap' || name === 'node_modules') continue;
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walkJs(full, out);
    else if (name.endsWith('.js')) out.push(full);
  }
}

/** Rewrite staged page bundles in place and return the host-side line table. */
export function applyDebugLines(abilityDir: string, jsSourceRoot: string): DebugLineTable {
  const files: DebugLineFile[] = [];
  const jsFiles: string[] = [];
  walkJs(abilityDir, jsFiles);
  for (const jsPath of jsFiles) {
    const original = fs.readFileSync(jsPath, 'utf8');
    const map = loadSourceMap(jsPath, original);
    if (!map) continue;
    const suffix = jerrySuffix(abilityDir, jsPath);
    const split = splitJsForDebug(original, map, { jerrySuffix: suffix, jsSourceRoot });
    if (split.js !== original) fs.writeFileSync(jsPath, split.js);
    if (split.file.entries.length > 0) files.push(split.file);
  }
  return { files };
}

export function writeDebugLineTable(filePath: string, table: DebugLineTable): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(table, null, 2));
}
