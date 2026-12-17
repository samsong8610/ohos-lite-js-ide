/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { stageJsAbilityTree } from './hap-packer';

describe('stageJsAbilityTree preview_css.json', () => {
  let tmp: string | undefined;

  afterEach(() => {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    tmp = undefined;
  });

  function layout(): { jsBuild: string; src: string; dest: string } {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-preview-css-'));
    const jsBuild = path.join(tmp, 'ace');
    const src = path.join(tmp, 'src');
    const dest = path.join(tmp, 'out');
    fs.mkdirSync(jsBuild, { recursive: true });
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(jsBuild, 'app.js'), 'exports.default={};');
    fs.writeFileSync(path.join(src, 'manifest.json'), '{}');
    return { jsBuild, src, dest };
  }

  it('packs when ace-loader omits preview_css.json', () => {
    const { jsBuild, src, dest } = layout();
    stageJsAbilityTree(jsBuild, src, 'default', dest, { requireBytecode: false });
    expect(fs.existsSync(path.join(dest, 'app.js'))).toBe(true);
    expect(fs.existsSync(path.join(dest, 'preview_css.json'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'image_convert_result.txt'))).toBe(true);
  });

  it('keeps preview_css.json when ace-loader wrote it into the build output', () => {
    const { jsBuild, src, dest } = layout();
    const body = '{"entry":{"/proj/pages/index/index.css":true}}';
    fs.writeFileSync(path.join(jsBuild, 'preview_css.json'), body);
    stageJsAbilityTree(jsBuild, src, 'default', dest, { requireBytecode: false });
    expect(fs.readFileSync(path.join(dest, 'preview_css.json'), 'utf8')).toBe(body);
  });
});
