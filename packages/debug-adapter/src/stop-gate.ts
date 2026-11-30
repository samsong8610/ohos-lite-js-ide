/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/**
 * Holds a stop reason until breakpoints have been installed.
 * `note` before `open` does not emit; `open` is configurationDone.
 */
export class StopGate {
  private configured = false;
  private pending: string | undefined;

  note(reason: string): string | undefined {
    if (!this.configured) {
      this.pending = reason;
      return undefined;
    }
    return reason;
  }

  open(stopOnEntry: boolean, isStopped: boolean): { continueRun: boolean; emit?: string } {
    this.configured = true;
    if (!stopOnEntry && isStopped) {
      this.pending = undefined;
      return { continueRun: true };
    }
    const emit = this.pending;
    this.pending = undefined;
    return { continueRun: false, ...(emit ? { emit } : {}) };
  }
}
