/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { describe, expect, it } from 'vitest';
import { shellStartLogCapture, shellStopLogCapture, shellTailLogCapture, defaultLogCapturePaths } from './log-capture';

describe('log capture shell snippets', () => {
  it('uses pid file lifecycle', () => {
    const p = defaultLogCapturePaths('/tmp/ohjs');
    expect(shellStartLogCapture(p)).toContain('setsid hilogcat > /tmp/ohjs/hilog.cap 2>&1 < /dev/null &');
    expect(shellStopLogCapture(p)).toContain('hilogcat.pid');
    expect(shellTailLogCapture(p.captureFile)).toBe('tail -f /tmp/ohjs/hilog.cap');
  });
});
