/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OhjsError } from '@ohjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import { stagePageI18n } from './hap-packer';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  tmpDirs.length = 0;
});

function writeLocale(dir: string, name: string, body: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(body));
}

describe('stagePageI18n', () => {
  it('copies en-US.json and zh-CN.json over webpack output', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-i18n-'));
    tmpDirs.push(root);
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    const en = { strings: { app_name: 'My App', hello: 'Hello' } };
    const zh = { strings: { hello: '你好', app_name: '我的应用' } };
    writeLocale(path.join(src, 'i18n'), 'en-US.json', en);
    writeLocale(path.join(src, 'i18n'), 'zh-CN.json', zh);
    fs.mkdirSync(path.join(dest, 'i18n'), { recursive: true });
    fs.writeFileSync(path.join(dest, 'i18n', 'zh_CN.json'), '{"strings":{"app_name":"bad"}}');
    fs.writeFileSync(path.join(dest, 'i18n', 'en-US.json'), '{"replaced":true}');

    stagePageI18n(src, dest);

    expect(fs.readFileSync(path.join(dest, 'i18n', 'en-US.json'), 'utf8')).toBe(
      fs.readFileSync(path.join(src, 'i18n', 'en-US.json'), 'utf8'),
    );
    expect(fs.readFileSync(path.join(dest, 'i18n', 'zh-CN.json'), 'utf8')).toBe(
      fs.readFileSync(path.join(src, 'i18n', 'zh-CN.json'), 'utf8'),
    );
    expect(fs.existsSync(path.join(dest, 'i18n', 'zh_CN.json'))).toBe(false);
    expect(fs.existsSync(path.join(dest, 'i18n', 'zh-Hans-CN.json'))).toBe(false);
  });

  it('rejects a missing default, a bad file name, and unequal keys', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-i18n-'));
    tmpDirs.push(root);
    const src = path.join(root, 'src');
    const dest = path.join(root, 'dest');
    fs.mkdirSync(dest, { recursive: true });

    writeLocale(path.join(src, 'i18n'), 'zh-CN.json', { strings: { hello: '你好' } });
    expect(() => stagePageI18n(src, dest)).toThrow(OhjsError);

    fs.rmSync(path.join(src, 'i18n'), { recursive: true, force: true });
    writeLocale(path.join(src, 'i18n'), 'en-US.json', { strings: { hello: 'Hello' } });
    writeLocale(path.join(src, 'i18n'), 'zh_CN.json', { strings: { hello: '你好' } });
    expect(() => stagePageI18n(src, dest)).toThrow(/zh_CN.json/);

    fs.rmSync(path.join(src, 'i18n', 'zh_CN.json'));
    writeLocale(path.join(src, 'i18n'), 'zh-Hans-CN.json', { strings: { hello: '你好' } });
    expect(() => stagePageI18n(src, dest)).toThrow(/zh-Hans-CN.json/);

    fs.rmSync(path.join(src, 'i18n', 'zh-Hans-CN.json'));
    writeLocale(path.join(src, 'i18n'), 'zh-CN.json', { strings: { hello: '你好', extra: '多' } });
    expect(() => stagePageI18n(src, dest)).toThrow(/keys differ/);
  });
});
