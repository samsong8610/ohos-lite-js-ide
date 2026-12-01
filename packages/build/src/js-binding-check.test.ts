/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { isOhjsError } from '@ohjs/core';
import { describe, expect, it } from 'vitest';
import { assertPageScripts } from './js-binding-check';

const hellolite = path.join(__dirname, '../test/fixtures/hellolite-lite/entry/src/main/config.json');

describe('assertPageScripts', () => {
  it('accepts the hellolite pages', () => {
    expect(() => assertPageScripts(hellolite)).not.toThrow();
  });

  it('does not fail the build on a warning', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-jscheck-'));
    const main = path.join(root, 'src', 'main');
    fs.mkdirSync(path.join(main, 'js', 'default'), { recursive: true });
    fs.writeFileSync(path.join(main, 'config.json'), '{}');
    fs.writeFileSync(path.join(main, 'js', 'default', 'app.js'), 'var unused = 1;\n');
    try {
      expect(() => assertPageScripts(path.join(main, 'config.json'))).not.toThrow();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails the build on an undeclared assignment', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-jscheck-'));
    const main = path.join(root, 'src', 'main');
    fs.mkdirSync(path.join(main, 'js', 'default', 'pages', 'index'), { recursive: true });
    fs.writeFileSync(path.join(main, 'config.json'), '{}');
    fs.writeFileSync(
      path.join(main, 'js', 'default', 'pages', 'index', 'index.js'),
      'export default { onExit() { i = 1; } };\n',
    );
    try {
      assertPageScripts(path.join(main, 'config.json'));
      expect.unreachable();
    } catch (e) {
      expect(isOhjsError(e, 'BLD-FAILED')).toBe(true);
      expect((e as Error).message).toMatch(/Undeclared variable 'i'/);
      expect((e as Error).message).toMatch(/index\.js:1/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it('fails the build when a page script does not parse', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-jscheck-'));
    const main = path.join(root, 'src', 'main');
    fs.mkdirSync(path.join(main, 'js', 'default', 'pages', 'index'), { recursive: true });
    fs.writeFileSync(path.join(main, 'config.json'), '{}');
    fs.writeFileSync(path.join(main, 'js', 'default', 'pages', 'index', 'index.js'), 'export default {\n');
    try {
      assertPageScripts(path.join(main, 'config.json'));
      expect.unreachable();
    } catch (e) {
      expect(isOhjsError(e, 'BLD-FAILED')).toBe(true);
      expect((e as Error).message).toMatch(/index\.js:1/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
