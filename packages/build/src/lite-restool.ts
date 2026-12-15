/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as path from 'path';
import { OhjsError, createHostPlatform, type IPlatform, type IProcessRunner } from '@ohjs/core';
import { assertRestoolIndex } from './hap-content';
import { apiLevelForSdkVersion } from './hap-sign';
import type { FaResourceEntry, FaResourceKind } from './lite-resources';

function findResourcesIndex(outDir: string): string | undefined {
  const direct = path.join(outDir, 'resources.index');
  if (fs.existsSync(direct)) return direct;
  const nested = path.join(outDir, 'default', 'resources.index');
  if (fs.existsSync(nested)) return nested;
  const walk = (dir: string, depth: number): string | undefined => {
    if (depth > 4) return undefined;
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isFile() && name === 'resources.index') return full;
      if (fs.statSync(full).isDirectory()) {
        const hit = walk(full, depth + 1);
        if (hit) return hit;
      }
    }
    return undefined;
  };
  return walk(outDir, 0);
}

export interface RestoolPathOptions {
  /** Explicit binary (tests). Wins when that file exists. */
  restoolPath?: string;
  /** `ohjs.sdk.path`. When set, restool is `{path}/{api}/toolchains/restool` or `restool.exe`. */
  sdkPath?: string;
  /** Resolved `ohjs.sdkVersion`. `5.0.x` selects API directory `12`. */
  sdkVersion?: string;
}

/** `{sdk}/{api}/toolchains/restool` and `restool.exe`. Empty when the version has no API directory. */
export function sdkRestoolCandidates(sdkPath: string, sdkVersion: string): string[] {
  const api = apiLevelForSdkVersion(sdkVersion);
  const root = sdkPath.trim();
  if (!api || !root) return [];
  const dir = path.join(root, api, 'toolchains');
  return [path.join(dir, 'restool'), path.join(dir, 'restool.exe')];
}

/** Resolve a configured restool path when the file exists (Windows: try `.exe` / strip `.exe`). */
export function resolveExistingRestoolCandidate(
  configured: string,
  platform: IPlatform = createHostPlatform(),
): string | undefined {
  const trimmed = configured.trim();
  if (!trimmed) return undefined;
  if (fs.existsSync(trimmed)) return trimmed;
  if (platform.kind !== 'win32') return undefined;
  const lower = trimmed.toLowerCase();
  if (!lower.endsWith('.exe')) {
    const withExe = `${trimmed}.exe`;
    if (fs.existsSync(withExe)) return withExe;
    return undefined;
  }
  const withoutExe = trimmed.slice(0, -4);
  if (withoutExe && fs.existsSync(withoutExe)) return withoutExe;
  return undefined;
}

export function resolveRestoolPath(opts?: RestoolPathOptions): string | undefined {
  const explicit = opts?.restoolPath?.trim();
  if (explicit) {
    const hit = resolveExistingRestoolCandidate(explicit);
    if (hit) return hit;
  }
  const sdkPath = opts?.sdkPath?.trim();
  if (sdkPath) {
    for (const candidate of sdkRestoolCandidates(sdkPath, opts?.sdkVersion ?? '')) {
      if (fs.existsSync(candidate)) return candidate;
    }
    return undefined;
  }
  const env = process.env.OHJS_RESTOOL?.trim();
  if (env) {
    const hit = resolveExistingRestoolCandidate(env);
    if (hit) return hit;
  }
  return undefined;
}

export const RESTOOL_MISSING_HINT =
  'Set ohjs.sdk.path to the OpenHarmony SDK root. restool is {sdk}/{api}/toolchains/restool or restool.exe ' +
  '(5.0.x uses API 12). Env OHJS_RESTOOL is used only when ohjs.sdk.path is empty. restool is not downloaded.';

export interface RestoolCompileInput {
  moduleRoot: string;
  configPath: string;
  bundleName: string;
  /** Directory that will contain `resources.index` (e.g. HAP `assets/entry/`). */
  entryAssetsDir: string;
  runner: IProcessRunner;
  restoolPath?: string;
  sdkPath?: string;
  sdkVersion?: string;
  /** FA `src/main` passed to restool `-i`. Defaults to `moduleRoot/src/main`. */
  inputDir?: string;
}

const RESOURCE_TABLE_LINE = /^(string|media)\s+(\S+)\s+(0x[0-9a-fA-F]+)$/;

/** Parse restool `-r` output. Ids are used as packaged `labelId` / `iconId`. */
export function parseResourceTable(text: string): FaResourceEntry[] {
  const entries: FaResourceEntry[] = [];
  const seen = new Set<string>();
  let any = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    any = true;
    const match = RESOURCE_TABLE_LINE.exec(line);
    if (!match) {
      throw new OhjsError('BLD-FAILED', `Cannot parse ResourceTable.txt line: ${line}`);
    }
    const kind = match[1] as FaResourceKind;
    const name = match[2]!;
    const key = `${kind}:${name}`;
    if (seen.has(key)) {
      throw new OhjsError('BLD-FAILED', `ResourceTable.txt repeats ${key}`);
    }
    seen.add(key);
    entries.push({ kind, name, id: Number.parseInt(match[3]!, 16) });
  }
  if (!any) {
    throw new OhjsError('BLD-FAILED', 'ResourceTable.txt is empty');
  }
  return entries;
}

function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const from = path.join(src, name);
    const to = path.join(dst, name);
    if (fs.statSync(from).isDirectory()) copyDir(from, to);
    else fs.copyFileSync(from, to);
  }
}

/**
 * Run SDK `restool` to emit a real `resources.index` (Restool 2.x header).
 * Resolved from `sdkPath` + `sdkVersion` (`{api}/toolchains/restool[.exe]`), else `OHJS_RESTOOL`.
 * Installs `resources/` (every qualifier) beside `resources.index` and returns restool's id table.
 */
export async function runRestoolCompile(input: RestoolCompileInput): Promise<FaResourceEntry[]> {
  const restool = resolveRestoolPath({
    restoolPath: input.restoolPath,
    sdkPath: input.sdkPath,
    sdkVersion: input.sdkVersion,
  });
  if (!restool) {
    const expected = sdkRestoolCandidates(input.sdkPath ?? '', input.sdkVersion ?? '');
    throw new OhjsError(
      'BLD-TOOL-MISSING',
      'Gold HAP pack requires OpenHarmony SDK restool (resources.index)',
      { hint: expected.length > 0 ? expected.join(' or ') : RESTOOL_MISSING_HINT },
    );
  }

  const mainSrc = input.inputDir ?? path.join(input.moduleRoot, 'src', 'main');
  const workDir = path.join(input.entryAssetsDir, '.restool-work');
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  const tablePath = path.join(workDir, 'ResourceTable.txt');

  const args = [
    '-i',
    mainSrc,
    '-j',
    input.configPath,
    '-p',
    input.bundleName,
    '-o',
    workDir,
    '-r',
    tablePath,
    '-f',
  ];
  const cmd = restool.endsWith('.cjs')
    ? { file: process.execPath, args: [restool, ...args] }
    : { file: restool, args };

  try {
    const result = await input.runner.run(cmd, { timeoutMs: 120000 });
    if (result.exitCode !== 0) {
      throw new OhjsError('BLD-FAILED', `restool failed: ${result.stderr || result.stdout}`, {
        hint: restool,
        exitCode: result.exitCode,
      });
    }

    const produced = findResourcesIndex(workDir);
    if (!produced) {
      throw new OhjsError('BLD-FAILED', 'restool did not produce resources.index', { hint: workDir });
    }
    const buf = fs.readFileSync(produced);
    assertRestoolIndex(buf, produced);
    if (!fs.existsSync(tablePath)) {
      throw new OhjsError('BLD-FAILED', 'restool did not write ResourceTable.txt', { hint: tablePath });
    }
    const table = parseResourceTable(fs.readFileSync(tablePath, 'utf8'));
    fs.copyFileSync(produced, path.join(input.entryAssetsDir, 'resources.index'));
    const resourcesSrc = path.join(workDir, 'resources');
    if (fs.existsSync(resourcesSrc) && fs.statSync(resourcesSrc).isDirectory()) {
      copyDir(resourcesSrc, path.join(input.entryAssetsDir, 'resources'));
    }
    return table;
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
