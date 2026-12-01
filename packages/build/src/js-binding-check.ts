/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as path from 'path';
import { OhjsError } from '@ohjs/core';
// Deep paths on purpose: the package entry re-exports the language server, and bundling that into
// dist/extension.js makes jsonc-parser's UMD require('./impl/format') throw before activate() can
// set ohjs.isProject. These two modules only depend on acorn.
import { checkEs5 } from '@ohjs/language-server/out/js/es5';
import { checkJsBindings } from '@ohjs/language-server/out/js/bindings';

const BUILD_ERRORS = new Set(['js/undef', 'js/duplicate-key', 'js/strict-syntax', 'js/watch-getter']);

/** Fail the HAP build on page-script errors before ace-loader runs. Warnings stay in the editor. */
export function assertPageScripts(configPath: string): void {
  const jsRoot = path.join(path.dirname(configPath), 'js');
  if (!fs.existsSync(jsRoot)) return;
  const errors: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.js')) checkFile(full);
    }
  };
  const checkFile = (file: string): void => {
    const code = fs.readFileSync(file, 'utf8');
    const parsed = checkEs5(code);
    const rel = path.relative(path.dirname(configPath), file);
    if (parsed.syntaxError || !parsed.ast) {
      if (parsed.syntaxError) errors.push(`${rel}:1 ${parsed.syntaxError}`);
      return;
    }
    for (const f of checkJsBindings(parsed.ast)) {
      if (!BUILD_ERRORS.has(f.rule)) continue;
      const line = code.slice(0, f.start).split('\n').length;
      errors.push(`${rel}:${line} ${f.message}`);
    }
  };
  walk(jsRoot);
  if (errors.length > 0) {
    throw new OhjsError('BLD-FAILED', `Page script check failed:\n${errors.join('\n')}`);
  }
}
