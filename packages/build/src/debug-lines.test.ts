/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { splitJsForDebug, userScriptRelative } from './debug-lines';
import { stageJsAbilityTree } from './hap-packer';

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function encodeVlq(value: number): string {
  let vlq = value < 0 ? (-value << 1) | 1 : value << 1;
  let out = '';
  do {
    let digit = vlq & 31;
    vlq >>>= 5;
    if (vlq > 0) digit |= 32;
    out += B64[digit]!;
  } while (vlq > 0);
  return out;
}

function segment(genCol: number, source: number, origLine: number, origCol: number): string {
  return encodeVlq(genCol) + encodeVlq(source) + encodeVlq(origLine) + encodeVlq(origCol);
}

describe('userScriptRelative', () => {
  it('keeps page scripts and app.js', () => {
    expect(userScriptRelative('webpack:///d:/app/.ohjs/build/ace-module-root/pages/index/index.js')).toBe(
      'pages/index/index.js',
    );
    expect(userScriptRelative('webpack:///proj/app.js')).toBe('app.js');
    expect(userScriptRelative('webpack:///proj/pages/index/index.css')).toBeUndefined();
    expect(userScriptRelative('webpack:///proj/pages/index/index.hml')).toBeUndefined();
  });
});

describe('splitJsForDebug', () => {
  const prefix = '!function(){';
  const title = 'title:"Hello";';
  const onExit = 'onExit(){app.terminate();}';
  const code = `${prefix}${title}${onExit}}();`;
  const source = 'webpack:///proj/.ohjs/build/ace-module-root/pages/index/index.js';
  const jsSourceRoot = path.join('/ws', 'entry', 'src', 'main', 'js', 'default');

  it('gives the user onExit line its own generated line', () => {
    const colTitle = prefix.length;
    const colExit = prefix.length + title.length;
    const mappings = [segment(colTitle, 0, 3, 0), segment(colExit - colTitle, 0, 4, 0)].join(',');
    const js = `${code}\n//# sourceMappingURL=index.js.map`;
    const split = splitJsForDebug(
      js,
      { sources: [source], mappings },
      { jerrySuffix: 'pages/index/index.js', jsSourceRoot },
    );
    const lines = split.js.split('\n');
    const exit = split.file.entries.find((e) => e.origLine === 8);
    expect(exit).toBeTruthy();
    expect(exit!.sourcePath.replace(/\\/g, '/')).toMatch(/pages\/index\/index\.js$/);
    expect(lines[exit!.genLine - 1]).toMatch(/^onExit\(\)/);
    expect(lines.some((l) => l.includes('title:"Hello"') && l.includes('onExit'))).toBe(false);
    const titleEntry = split.file.entries.find((e) => e.origLine === 4);
    expect(titleEntry).toBeTruthy();
    expect(titleEntry!.genLine).not.toBe(exit!.genLine);
  });
});

describe('stageJsAbilityTree debug pack', () => {
  let tmp: string | undefined;

  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  it('packs JS without bytecode and keeps onExit on its mapped line', () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-debug-lines-'));
    const jsBuild = path.join(tmp, 'ace');
    const src = path.join(tmp, 'src');
    const dest = path.join(tmp, 'out');
    fs.mkdirSync(path.join(jsBuild, 'pages', 'index'), { recursive: true });
    fs.mkdirSync(src, { recursive: true });
    const prefix = '!function(){';
    const title = 'title:"Hello";';
    const onExit = 'onExit(){app.terminate();}';
    const code = `${prefix}${title}${onExit}}();`;
    const mappings = [segment(prefix.length, 0, 3, 0), segment(title.length, 0, 4, 0)].join(',');
    fs.writeFileSync(
      path.join(jsBuild, 'pages', 'index', 'index.js'),
      `${code}\n//# sourceMappingURL=index.js.map`,
    );
    fs.writeFileSync(
      path.join(jsBuild, 'pages', 'index', 'index.js.map'),
      JSON.stringify({
        version: 3,
        sources: ['webpack:///proj/.ohjs/build/ace-module-root/pages/index/index.js'],
        mappings,
      }),
    );
    fs.writeFileSync(path.join(jsBuild, 'preview_css.json'), '{}');
    fs.writeFileSync(path.join(src, 'manifest.json'), '{}');

    const table = stageJsAbilityTree(jsBuild, src, 'default', dest, {
      requireBytecode: false,
      debugLines: true,
    });
    const staged = fs.readFileSync(path.join(dest, 'pages', 'index', 'index.js'), 'utf8');
    const exit = table?.files[0]?.entries.find((e) => e.origLine === 8);
    expect(exit).toBeTruthy();
    expect(staged.split('\n')[exit!.genLine - 1]).toMatch(/^onExit\(\)/);
    expect(() => stageJsAbilityTree(jsBuild, src, 'default', path.join(tmp!, 'release'))).toThrow(
      /missing Jerry lite snapshot bytecode/,
    );
  });
});
