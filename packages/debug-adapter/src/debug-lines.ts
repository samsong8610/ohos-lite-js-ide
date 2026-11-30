/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'node:fs';

/** Host line table written by `@ohjs/build` for a debug HAP. */
export interface DebugLineEntry {
  genLine: number;
  sourcePath: string;
  origLine: number;
}

export interface DebugLineFile {
  jerrySuffix: string;
  entries: DebugLineEntry[];
}

export interface DebugLineTable {
  files: DebugLineFile[];
}

export function loadDebugLineTable(filePath: string | undefined): DebugLineTable | undefined {
  if (!filePath) return undefined;
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as DebugLineTable;
    if (!raw || !Array.isArray(raw.files)) return undefined;
    return raw;
  } catch {
    return undefined;
  }
}

function slash(p: string): string {
  return p.replace(/\\/g, '/');
}

function pageTail(p: string): string | undefined {
  const m = slash(p).match(/(?:^|\/)(pages\/[^/]+\/[^/]+\.js|app\.js)$/);
  return m?.[1];
}

function sameSource(tablePath: string, editorPath: string): boolean {
  const a = slash(tablePath);
  const b = slash(editorPath);
  if (a === b) return true;
  const ta = pageTail(a);
  const tb = pageTail(b);
  return !!ta && ta === tb;
}

/** Editor file + line → generated bundle line. Uses the earliest generated line when several match. */
export function lookupGeneratedLine(
  table: DebugLineTable,
  sourcePath: string,
  origLine: number,
): { jerrySuffix: string; genLine: number } | undefined {
  let best: { jerrySuffix: string; genLine: number } | undefined;
  for (const file of table.files) {
    for (const entry of file.entries) {
      if (entry.origLine !== origLine || !sameSource(entry.sourcePath, sourcePath)) continue;
      if (!best || entry.genLine < best.genLine)
        best = { jerrySuffix: file.jerrySuffix, genLine: entry.genLine };
    }
  }
  return best;
}

/** Jerry script name + generated line → editor file and line. */
export function lookupOriginalLine(
  table: DebugLineTable,
  jerrySource: string,
  genLine: number,
): { sourcePath: string; origLine: number } | undefined {
  const wanted = slash(jerrySource);
  for (const file of table.files) {
    const suffix = slash(file.jerrySuffix);
    const matches = wanted === suffix || wanted.endsWith('/' + suffix) || suffix.endsWith('/' + wanted);
    if (!matches) continue;
    const hit = file.entries.find((e) => e.genLine === genLine);
    if (hit) return { sourcePath: hit.sourcePath, origLine: hit.origLine };
  }
  return undefined;
}
