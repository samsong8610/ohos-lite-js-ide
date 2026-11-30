/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import type { CancellationToken, IForwardHandle } from '@ohjs/core';
import type { JerryDebugClient } from '@ohjs/jerry-debug-client';
import { JerryDebugClient as DefaultJerryClient } from '@ohjs/jerry-debug-client';
import type { HdcTransport } from '@ohjs/transport-hdc';
import { shellCreateDebugMarker, type LiteDeployService } from '@ohjs/transport-hdc';

export interface DebugLaunchParams {
  target: string;
  bundle: string;
  ability: string;
  /** Host-side tcp port for `hdc fport tcp:<local> tcp:<remote>`. */
  localPort: number;
  /** Device Jerry debugger port (profile `debug.port`, default 5001). */
  remoteDebugPort: number;
  connectHost?: string;
  connectTimeoutMs?: number;
  /** qemu `jsdebug` mode: Jerry already running — skip marker and `aa start`. */
  skipAppStart?: boolean;
}

export interface DebugLaunchResult {
  client: JerryDebugClient;
  forward: IForwardHandle;
}

export type JerryConnectFn = (opts: {
  host: string;
  port: number;
  timeoutMs?: number;
}) => Promise<JerryDebugClient>;

export interface DebugLaunchDeps {
  transport: HdcTransport;
  deploy: LiteDeployService;
  connect?: JerryConnectFn;
}

const AA_START_TIMEOUT_MS = 60_000;

type StartSettle = { ok: true; output: string } | { ok: false; error: unknown };

function settleStart(pending: Promise<string>): Promise<StartSettle> {
  return pending.then(
    (output) => ({ ok: true, output }),
    (error: unknown) => ({ ok: false, error }),
  );
}

function isRetryableConnectError(e: unknown): boolean {
  const code = (e as NodeJS.ErrnoException).code;
  return code === 'ECONNRESET' || code === 'ECONNREFUSED' || code === 'ETIMEDOUT' || code === 'ECONNABORTED';
}

/** Device contract: marker → aa start (blocks in accept) overlapped with fport → Jerry connect → delete marker. */
export async function launchJerryOnDevice(
  deps: DebugLaunchDeps,
  params: DebugLaunchParams,
  token?: CancellationToken,
): Promise<DebugLaunchResult> {
  const connect = deps.connect ?? ((o) => DefaultJerryClient.connect(o));
  const host = params.connectHost ?? '127.0.0.1';
  let forward: IForwardHandle | undefined;

  const cleanup = async (): Promise<void> => {
    try {
      await forward?.remove();
    } catch {
      /* ignore */
    }
    forward = undefined;
    await deps.deploy.clearDebugMarkers(params.target, token);
  };

  const connectOnce = async (timeoutMs: number): Promise<JerryDebugClient> =>
    connect({ host, port: params.localPort, timeoutMs });

  const connectWhenListening = async (): Promise<JerryDebugClient> => {
    const deadline = Date.now() + (params.connectTimeoutMs ?? 15000);
    let last: unknown;
    while (Date.now() < deadline) {
      const timeoutMs = Math.max(250, Math.min(3000, deadline - Date.now()));
      try {
        return await connectOnce(timeoutMs);
      } catch (e) {
        last = e;
        if (!isRetryableConnectError(e) || Date.now() >= deadline) break;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
    throw last;
  };

  try {
    let starting: Promise<StartSettle> | undefined;
    if (!params.skipAppStart) {
      const markerCmd = shellCreateDebugMarker(params.bundle);
      await deps.transport.shell(params.target, markerCmd, { token });
      starting = settleStart(
        deps.deploy.startApp(
          params.target,
          { bundle: params.bundle, ability: params.ability },
          token,
          AA_START_TIMEOUT_MS,
        ),
      );
    }
    forward = await deps.transport.forward(params.target, params.localPort, params.remoteDebugPort, token);
    let client: JerryDebugClient;
    try {
      client = params.skipAppStart ? await connectOnce(params.connectTimeoutMs ?? 15000) : await connectWhenListening();
    } catch (e) {
      const started = starting
        ? await Promise.race([starting, new Promise<void>((resolve) => setTimeout(resolve, 1000))])
        : undefined;
      await cleanup();
      if (started && !started.ok) throw started.error;
      throw e;
    }
    if (starting) {
      const started = await starting;
      if (!started.ok) {
        try {
          client.close();
        } catch {
          /* ignore */
        }
        await cleanup();
        throw started.error;
      }
      await deps.deploy.clearDebugMarkers(params.target, token);
    }
    return { client, forward };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

/** End debug session: close client, remove fport, clear markers. */
export async function teardownJerryOnDevice(
  deps: Pick<DebugLaunchDeps, 'deploy'>,
  target: string,
  client: JerryDebugClient | undefined,
  forward: IForwardHandle | undefined,
  token?: CancellationToken,
): Promise<void> {
  try {
    client?.close();
  } catch {
    /* ignore */
  }
  try {
    await forward?.remove();
  } catch {
    /* ignore */
  }
  await deps.deploy.clearDebugMarkers(target, token);
}

/** Drop the snapshot flag so ACE parses JS. Returns true when the flag was present and must be restored. */
export async function enterJsDebugMode(
  deploy: LiteDeployService,
  target: string,
  token?: CancellationToken,
): Promise<boolean> {
  const present = await deploy.snapshotFlagPresent(target, token);
  if (!present) return false;
  await deploy.setJsMode(target, token);
  return true;
}

/** Stop the app, close Jerry, and put the snapshot flag back when this session removed it. */
export async function leaveJsDebugMode(
  deps: Pick<DebugLaunchDeps, 'deploy'>,
  target: string,
  client: JerryDebugClient | undefined,
  forward: IForwardHandle | undefined,
  opts: { bundle?: string; restoreSnapshot: boolean },
  token?: CancellationToken,
): Promise<void> {
  await teardownJerryOnDevice(deps, target, client, forward, token);
  if (opts.bundle) {
    try {
      await deps.deploy.stopApp(target, opts.bundle, token);
    } catch {
      /* the app may already have exited */
    }
  }
  if (opts.restoreSnapshot) {
    try {
      await deps.deploy.setSnapshotMode(target, token);
    } catch {
      /* ignore */
    }
  }
}
