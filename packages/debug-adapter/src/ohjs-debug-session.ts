/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import {
  createHostPlatform,
  NodeProcessRunner,
  type IForwardHandle,
  type IStreamingProcess,
} from '@ohjs/core';
import { sourceNameMatches } from '@ohjs/jerry-debug-client';
import type {
  JerryDebugClient,
  JerryBreakpoint,
  JerryOutputEvent,
  JerryStoppedEvent,
} from '@ohjs/jerry-debug-client';
import { HdcTransport, LiteDeployService, formatHilogEntry, parseHilogLine } from '@ohjs/transport-hdc';
import {
  LoggingDebugSession,
  InitializedEvent,
  StoppedEvent,
  TerminatedEvent,
  OutputEvent,
  Breakpoint,
  BreakpointEvent,
  Thread,
  StackFrame,
  Scope,
  Source,
} from '@vscode/debugadapter';
import type { DebugProtocol } from '@vscode/debugprotocol';
import { launchJerryOnDevice, leaveJsDebugMode, enterJsDebugMode } from './device-lifecycle.js';
import type { OhjsLaunchRequestArguments } from './launch-args.js';
import { breakpointSourceName, resolveLocalSourcePath } from './source-paths.js';
import {
  lookupGeneratedLine,
  lookupOriginalLine,
  loadDebugLineTable,
  type DebugLineTable,
} from './debug-lines.js';
import { StopGate } from './stop-gate.js';
import { VariableInspector } from './value-inspect.js';

function launchGlobalArgs(launch: OhjsLaunchRequestArguments): string[] {
  if (launch.hdcGlobalArgs) return launch.hdcGlobalArgs;
  const server = launch.hdcServer?.trim();
  if (!server) return [];
  return ['-s', server.includes(':') ? server : `127.0.0.1:${server}`];
}

function processEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v != null) out[k] = v;
  }
  return out;
}

function outputCategory(ev: JerryOutputEvent): string {
  return ev.category === 'error' || ev.category === 'warning' ? 'stderr' : 'stdout';
}

export class OhjsDebugSession extends LoggingDebugSession {
  private client?: JerryDebugClient;
  private forward?: IForwardHandle;
  private deploy?: LiteDeployService;
  private transport?: HdcTransport;
  private runner?: NodeProcessRunner;
  private launchArgs?: OhjsLaunchRequestArguments;
  private sourceCache = new Map<string, string | undefined>();
  private pendingBpByFile = new Map<string, DebugProtocol.SourceBreakpoint[]>();
  private stopOnEntry = true;
  private threadId = 1;
  private lineTable?: DebugLineTable;
  private readonly stopGate = new StopGate();
  private readonly inspector = new VariableInspector();
  private restoreSnapshot = false;
  private ending?: Promise<void>;
  private logStream?: IStreamingProcess;
  private logBuf = '';

  public constructor() {
    super('ohjs-debug.log');
    this.setDebuggerLinesStartAt1(true);
    this.setDebuggerColumnsStartAt1(true);
  }

  protected override initializeRequest(
    response: DebugProtocol.InitializeResponse,
    _args: DebugProtocol.InitializeRequestArguments,
  ): void {
    response.body = response.body ?? {};
    response.body.supportsConfigurationDoneRequest = true;
    response.body.supportsEvaluateForHovers = true;
    response.body.supportsConditionalBreakpoints = false;
    response.body.supportsHitConditionalBreakpoints = false;
    response.body.supportsLogPoints = false;
    response.body.supportsSetVariable = false;
    response.body.supportsRestartRequest = false;
    response.body.supportsStepBack = false;
    response.body.supportsCancelRequest = false;
    this.sendResponse(response);
    this.sendEvent(new InitializedEvent());
  }

  protected override async launchRequest(
    response: DebugProtocol.LaunchResponse,
    args: DebugProtocol.LaunchRequestArguments,
  ): Promise<void> {
    const launch = args as OhjsLaunchRequestArguments;
    this.launchArgs = launch;
    this.stopOnEntry = launch.stopOnEntry !== false;
    this.ending = undefined;
    this.restoreSnapshot = false;
    let restore = false;
    try {
      const platform = createHostPlatform();
      this.runner = new NodeProcessRunner(platform);
      this.transport = new HdcTransport({
        hdcPath: launch.hdcPath,
        runner: this.runner,
        globalArgs: launchGlobalArgs(launch),
        env: processEnv(),
      });
      this.deploy = new LiteDeployService({ transport: this.transport, profile: launch.deviceProfile });
      restore = await enterJsDebugMode(this.deploy, launch.target);
      this.restoreSnapshot = restore;
      const pre = await this.deploy.preflightDebugFirmware(launch.target);
      this.console(
        `probe: firmware ${pre.firmware}${pre.warning ? ` (${pre.warning})` : ''}\n` +
          `probe: snapshot ${restore ? 'was on, switched to JS mode' : 'already JS mode'}\n`,
      );
      if (launch.preDeploy && launch.hapPath) {
        const { remotePath } = await this.deploy.deployHap(launch.target, launch.hapPath);
        await this.deploy.install(launch.target, remotePath);
      }
      const localPort = launch.localPort ?? 19001;
      const remoteDebugPort = launch.deviceProfile.debug.port;
      const { client, forward } = await launchJerryOnDevice(
        { transport: this.transport, deploy: this.deploy },
        {
          target: launch.target,
          bundle: launch.bundle,
          ability: launch.ability,
          localPort,
          remoteDebugPort,
        },
      );
      this.client = client;
      this.forward = forward;
      this.lineTable = loadDebugLineTable(launch.debugLinesPath);
      this.wireClient(client);
      this.console(`probe: Jerry protocol ${client.config.version}\n`);
      for (const script of client.parsedScripts) this.console(`probe: script ${script.sourceName}\n`);
      if (client.stopped) {
        const reason = this.stopGate.note(client.location ? 'entry' : 'pause');
        if (reason && !this.stopOnEntry) client.continue();
        else if (reason) this.sendStopped(reason);
      }
      await this.startDeviceLogs(launch.target);
      this.sendResponse(response);
    } catch (e) {
      this.restoreSnapshot = restore;
      await this.endSession();
      this.sendErrorResponse(response, 1001, (e as Error).message);
    }
  }

  private wireClient(client: JerryDebugClient): void {
    client.on('stopped', (ev: JerryStoppedEvent) => {
      const reason = ev.reason === 'breakpoint' ? 'breakpoint' : ev.reason === 'step' ? 'step' : 'pause';
      const emit = this.stopGate.note(reason);
      if (emit) this.sendStopped(emit);
    });
    client.on('output', (ev: JerryOutputEvent) => {
      this.sendEvent(new OutputEvent(ev.text, outputCategory(ev)));
    });
    client.on('breakpointResolved', (bp: JerryBreakpoint) => {
      this.sendBreakpointEvent(bp);
    });
    client.on('scriptParsed', (script) => {
      this.console(`probe: script ${script.sourceName}\n`);
      this.applyPendingBreakpoints();
    });
    client.on('close', () => {
      void this.endSession();
      this.sendEvent(new TerminatedEvent());
    });
    client.on('error', (err: Error) => {
      this.sendEvent(new OutputEvent(`${err.message}\n`, 'stderr'));
    });
  }

  private sendStopped(reason: string): void {
    this.inspector.reset();
    this.sendEvent(new StoppedEvent(reason, this.threadId));
  }

  private sendBreakpointEvent(bp: JerryBreakpoint): void {
    const mapped = this.lineTable ? lookupOriginalLine(this.lineTable, bp.sourceName, bp.line) : undefined;
    const local =
      mapped?.sourcePath ??
      resolveLocalSourcePath(bp.sourceName, this.launchArgs?.workspaceFolder, this.sourceCache);
    if (!local) return;
    this.sendEvent(
      new BreakpointEvent('changed', {
        id: bp.id,
        verified: bp.verified,
        line: mapped?.origLine ?? bp.line,
        source: { path: local },
      }),
    );
  }

  protected override configurationDoneRequest(response: DebugProtocol.ConfigurationDoneResponse): void {
    this.applyPendingBreakpoints();
    const opened = this.stopGate.open(this.stopOnEntry, !!this.client?.stopped);
    if (opened.continueRun) this.client?.continue();
    else if (opened.emit) this.sendStopped(opened.emit);
    this.sendResponse(response);
  }

  protected override setBreakPointsRequest(
    response: DebugProtocol.SetBreakpointsResponse,
    args: DebugProtocol.SetBreakpointsArguments,
  ): void {
    const sourcePath = args.source?.path;
    if (!sourcePath) {
      response.body = { breakpoints: [] };
      this.sendResponse(response);
      return;
    }
    const req = args.breakpoints ?? [];
    this.pendingBpByFile.set(sourcePath, req);
    const bps = this.applyBreakpointsForFile(sourcePath, req);
    response.body = { breakpoints: bps };
    this.sendResponse(response);
  }

  private applyPendingBreakpoints(): void {
    for (const [file, req] of this.pendingBpByFile) {
      this.applyBreakpointsForFile(file, req);
    }
  }

  private applyBreakpointsForFile(sourcePath: string, req: DebugProtocol.SourceBreakpoint[]): Breakpoint[] {
    const client = this.client;
    if (!client) {
      return req.map((r) => new Breakpoint(false, r.line));
    }
    const source = new Source(pathBasename(sourcePath), sourcePath);
    const planned = req.map((r) => ({ r, target: this.breakpointTarget(sourcePath, r.line) }));
    const jerryNames = new Set(planned.flatMap((p) => (p.target ? [p.target.jerryName] : [])));
    for (const name of jerryNames) {
      const existing = client.breakpointList.filter((b) => sourceNameMatches(name, b.sourceName));
      for (const b of existing) client.clearBreakpoint(b.id);
    }

    const out: Breakpoint[] = [];
    for (const { r, target } of planned) {
      if (!target) {
        out.push(new Breakpoint(false, r.line, undefined, source));
        continue;
      }
      const lines = client.breakableLines(target.jerryName);
      const breakable = lines.includes(target.line);
      const bp = breakable ? client.setBreakpoint(target.jerryName, target.line) : undefined;
      out.push(new Breakpoint(!!bp?.verified, r.line, undefined, source));
    }
    return out;
  }

  private breakpointTarget(
    sourcePath: string,
    editorLine: number,
  ): { jerryName: string; line: number } | undefined {
    if (this.lineTable && this.lineTable.files.length > 0) {
      const hit = lookupGeneratedLine(this.lineTable, sourcePath, editorLine);
      if (!hit) return undefined;
      return { jerryName: hit.jerrySuffix, line: hit.genLine };
    }
    return {
      jerryName: breakpointSourceName(sourcePath, this.launchArgs?.workspaceFolder),
      line: editorLine,
    };
  }

  protected override threadsRequest(response: DebugProtocol.ThreadsResponse): void {
    response.body = { threads: [new Thread(this.threadId, 'main')] };
    this.sendResponse(response);
  }

  protected override async stackTraceRequest(
    response: DebugProtocol.StackTraceResponse,
    args: DebugProtocol.StackTraceArguments,
  ): Promise<void> {
    const client = this.client;
    if (!client?.stopped) {
      this.sendErrorResponse(response, 2001, 'Not stopped');
      return;
    }
    const start = args.startFrame ?? 0;
    const levels = args.levels ?? 20;
    const bt = await client.backtrace({ total: true, minDepth: start, maxDepth: start + levels });
    const frames: StackFrame[] = bt.frames.map((f) => {
      const loc = f.location;
      const mapped =
        loc && this.lineTable ? lookupOriginalLine(this.lineTable, loc.sourceName, loc.line) : undefined;
      const srcPath =
        mapped?.sourcePath ??
        (loc && resolveLocalSourcePath(loc.sourceName, this.launchArgs?.workspaceFolder, this.sourceCache));
      const source = srcPath ? new Source(pathBasename(srcPath), srcPath) : undefined;
      const name = loc?.functionName ? loc.functionName : '(program)';
      return new StackFrame(f.index, name, source, mapped?.origLine ?? loc?.line ?? 0);
    });
    response.body = { stackFrames: frames, totalFrames: bt.total ?? frames.length };
    this.sendResponse(response);
  }

  protected override async scopesRequest(
    response: DebugProtocol.ScopesResponse,
    _args: DebugProtocol.ScopesArguments,
  ): Promise<void> {
    const client = this.client;
    if (!client?.stopped) {
      this.sendErrorResponse(response, 2002, 'Not stopped');
      return;
    }
    const chain = await client.scopeChain();
    const built = await this.inspector.buildScopes(chain, (expression) => client.evaluate(expression, 0));
    response.body = { scopes: built.map((s) => new Scope(s.name, s.variablesReference, s.expensive)) };
    this.sendResponse(response);
  }

  protected override async variablesRequest(
    response: DebugProtocol.VariablesResponse,
    args: DebugProtocol.VariablesArguments,
  ): Promise<void> {
    const client = this.client;
    if (!client?.stopped || args.variablesReference < 0) {
      response.body = { variables: [] };
      this.sendResponse(response);
      return;
    }
    response.body = {
      variables: await this.inspector.buildVariables(
        args.variablesReference,
        (expression) => client.evaluate(expression, 0),
        (level) => client.scopeVariables(level),
      ),
    };
    this.sendResponse(response);
  }

  protected override async evaluateRequest(
    response: DebugProtocol.EvaluateResponse,
    args: DebugProtocol.EvaluateArguments,
  ): Promise<void> {
    const client = this.client;
    if (!client?.stopped) {
      this.sendErrorResponse(response, 2003, 'Not stopped');
      return;
    }
    const frame = args.frameId ?? 0;
    const r = await client.evaluate(args.expression, frame);
    response.body = {
      result: r.ok ? r.value : r.value,
      variablesReference: 0,
      ...(r.ok ? {} : { presentationHint: { attributes: ['invalid'] } }),
    };
    this.sendResponse(response);
  }

  protected override continueRequest(response: DebugProtocol.ContinueResponse): void {
    try {
      this.client?.continue();
      response.body = { allThreadsContinued: true };
      this.sendResponse(response);
    } catch (e) {
      this.sendErrorResponse(response, 2004, (e as Error).message);
    }
  }

  protected override nextRequest(response: DebugProtocol.NextResponse): void {
    try {
      this.client?.stepOver();
      this.sendResponse(response);
    } catch (e) {
      this.sendErrorResponse(response, 2005, (e as Error).message);
    }
  }

  protected override stepInRequest(response: DebugProtocol.StepInResponse): void {
    try {
      this.client?.stepIn();
      this.sendResponse(response);
    } catch (e) {
      this.sendErrorResponse(response, 2006, (e as Error).message);
    }
  }

  protected override stepOutRequest(response: DebugProtocol.StepOutResponse): void {
    try {
      this.client?.stepOut();
      this.sendResponse(response);
    } catch (e) {
      this.sendErrorResponse(response, 2007, (e as Error).message);
    }
  }

  protected override pauseRequest(response: DebugProtocol.PauseResponse): void {
    try {
      this.client?.pause();
      this.sendResponse(response);
    } catch (e) {
      this.sendErrorResponse(response, 2008, (e as Error).message);
    }
  }

  protected override async disconnectRequest(
    response: DebugProtocol.DisconnectResponse,
    _args: DebugProtocol.DisconnectArguments,
  ): Promise<void> {
    await this.endSession();
    this.sendResponse(response);
  }

  protected override async terminateRequest(
    response: DebugProtocol.TerminateResponse,
    _args: DebugProtocol.TerminateArguments,
  ): Promise<void> {
    await this.endSession();
    this.sendResponse(response);
    this.sendEvent(new TerminatedEvent());
  }

  private endSession(): Promise<void> {
    if (!this.ending) this.ending = this.finishSession();
    return this.ending;
  }

  private async finishSession(): Promise<void> {
    const launch = this.launchArgs;
    if (launch && this.deploy) {
      await this.stopDeviceLogs(launch.target);
      await leaveJsDebugMode({ deploy: this.deploy }, launch.target, this.client, this.forward, {
        bundle: launch.bundle,
        restoreSnapshot: this.restoreSnapshot,
      });
    } else {
      try {
        this.client?.close();
      } catch {
        /* ignore */
      }
      try {
        await this.forward?.remove();
      } catch {
        /* ignore */
      }
    }
    this.restoreSnapshot = false;
    this.client = undefined;
    this.forward = undefined;
    this.runner?.disposeAll();
    this.runner = undefined;
  }

  private console(text: string): void {
    this.sendEvent(new OutputEvent(text, 'console'));
  }

  private async startDeviceLogs(target: string): Promise<void> {
    if (!this.deploy) return;
    try {
      await this.deploy.stopLogCapture(target);
      await this.deploy.startLogCapture(target);
      const stream = this.deploy.tailLogStream(target);
      this.logStream = stream;
      stream.onStdout((chunk) => this.onLogChunk(chunk));
      stream.onStderr((chunk) => {
        if (chunk.trim()) this.sendEvent(new OutputEvent(chunk, 'stderr'));
      });
    } catch (e) {
      this.console(`hilog: ${(e as Error).message}\n`);
    }
  }

  private onLogChunk(chunk: string): void {
    this.logBuf += chunk;
    const parts = this.logBuf.split(/\r?\n/);
    this.logBuf = parts.pop() ?? '';
    for (const line of parts) {
      if (!line.trim()) continue;
      this.console(`${formatHilogEntry(parseHilogLine(line))}\n`);
    }
  }

  private async stopDeviceLogs(target: string): Promise<void> {
    const stream = this.logStream;
    this.logStream = undefined;
    this.logBuf = '';
    if (stream) {
      try {
        await stream.kill();
      } catch {
        /* ignore */
      }
    }
    try {
      await this.deploy?.stopLogCapture(target);
    } catch {
      /* ignore */
    }
  }
}

function pathBasename(p: string): string {
  const i = Math.max(p.lastIndexOf('/'), p.lastIndexOf('\\'));
  return i >= 0 ? p.slice(i + 1) : p;
}
