/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { lookupGeneratedLine, lookupOriginalLine, type DebugLineTable } from './debug-lines.js';
import { StopGate } from './stop-gate.js';

const table: DebugLineTable = {
  files: [
    {
      jerrySuffix: 'pages/index/index.js',
      entries: [
        { genLine: 2, sourcePath: '/ws/entry/src/main/js/default/pages/index/index.js', origLine: 4 },
        { genLine: 3, sourcePath: '/ws/entry/src/main/js/default/pages/index/index.js', origLine: 8 },
        { genLine: 9, sourcePath: '/ws/entry/src/main/js/default/pages/index/index.js', origLine: 8 },
      ],
    },
  ],
};

describe('debug line table', () => {
  it('maps an editor line to the earliest generated line', () => {
    expect(lookupGeneratedLine(table, '/ws/entry/src/main/js/default/pages/index/index.js', 8)).toEqual({
      jerrySuffix: 'pages/index/index.js',
      genLine: 3,
    });
    expect(
      lookupGeneratedLine(table, '/ws/entry/src/main/js/default/pages/index/index.js', 99),
    ).toBeUndefined();
  });

  it('maps a device script line back to the editor', () => {
    expect(lookupOriginalLine(table, '/data/app/pages/index/index.js', 3)).toEqual({
      sourcePath: '/ws/entry/src/main/js/default/pages/index/index.js',
      origLine: 8,
    });
  });
});

describe('StopGate', () => {
  it('does not emit a stop until configuration is done', () => {
    const gate = new StopGate();
    expect(gate.note('entry')).toBeUndefined();
    expect(gate.open(true, true)).toEqual({ continueRun: false, emit: 'entry' });
    expect(gate.note('breakpoint')).toBe('breakpoint');
  });

  it('continues without emitting when stop-on-entry is off', () => {
    const gate = new StopGate();
    gate.note('entry');
    expect(gate.open(false, true)).toEqual({ continueRun: true });
  });
});
