/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { OhjsError, type IProcessRunner } from '@ohjs/core';
import { runRestoolCompile } from './lite-restool';

export type FaResourceKind = 'string' | 'media';

export interface FaResourceEntry {
  kind: FaResourceKind;
  name: string;
  /** DevEco-style id (e.g. 0x01000000). */
  id: number;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function readStringJson(filePath: string): { name: string }[] {
  if (!fs.existsSync(filePath)) return [];
  const json = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
  if (!isObject(json) || !Array.isArray(json['string'])) return [];
  const out: { name: string }[] = [];
  for (const item of json['string']) {
    if (isObject(item) && typeof item['name'] === 'string') out.push({ name: item['name'] });
  }
  return out;
}

function listMediaNames(mediaDir: string): string[] {
  if (!fs.existsSync(mediaDir)) return [];
  return fs
    .readdirSync(mediaDir, { withFileTypes: true })
    .filter((e) => e.isFile())
    .map((e) => path.parse(e.name).name)
    .sort();
}

/**
 * List base strings and media for scaffold checks.
 * Packaged `labelId` / `iconId` come from restool's ResourceTable, not from these ids.
 */
export function collectFaResourceTable(moduleRoot: string): FaResourceEntry[] {
  const base = path.join(moduleRoot, 'src', 'main', 'resources', 'base');
  const strings = readStringJson(path.join(base, 'element', 'string.json'));
  strings.sort((a, b) => a.name.localeCompare(b.name));
  const media = listMediaNames(path.join(base, 'media'));
  const entries: FaResourceEntry[] = [];
  let nextId = 0x0100_0000;
  for (const s of strings) {
    entries.push({ kind: 'string', name: s.name, id: nextId++ });
  }
  for (const name of media) {
    entries.push({ kind: 'media', name, id: nextId++ });
  }
  return entries;
}

export function resourceTableFingerprint(entries: FaResourceEntry[]): string {
  return entries.map((e) => `${e.kind}:${e.name}`).join('|');
}

export function lookupResourceId(
  entries: FaResourceEntry[],
  kind: FaResourceKind,
  name: string,
): number | undefined {
  return entries.find((e) => e.kind === kind && e.name === name)?.id;
}

function refName(ref: string, prefix: string): string | undefined {
  if (!ref.startsWith(prefix)) return undefined;
  return ref.slice(prefix.length);
}

function requireResourceId(
  entries: FaResourceEntry[],
  kind: FaResourceKind,
  name: string,
  field: string,
): number {
  const id = lookupResourceId(entries, kind, name);
  if (id === undefined) {
    const prefix = kind === 'media' ? '$media:' : '$string:';
    throw new OhjsError('BLD-FAILED', `config.json ${field} ${prefix}${name} has no id in the restool resource table`);
  }
  return id;
}

/** Locale `string.json` names must already exist in `base`. Language dirs only override values. */
export function assertLocaleStringsInBase(moduleRoot: string): void {
  const resources = path.join(moduleRoot, 'src', 'main', 'resources');
  if (!fs.existsSync(resources)) return;
  const baseNames = new Set(
    readStringJson(path.join(resources, 'base', 'element', 'string.json')).map((s) => s.name),
  );
  for (const qual of fs.readdirSync(resources)) {
    if (qual === 'base') continue;
    const file = path.join(resources, qual, 'element', 'string.json');
    for (const item of readStringJson(file)) {
      if (!baseNames.has(item.name)) {
        throw new OhjsError(
          'BLD-FAILED',
          `Locale string "${item.name}" in ${qual} is missing from base/element/string.json`,
          { hint: file },
        );
      }
    }
  }
}

export function findMediaFile(mediaDir: string, resourceName: string): string | undefined {
  if (!fs.existsSync(mediaDir)) return undefined;
  const hits = fs
    .readdirSync(mediaDir, { withFileTypes: true })
    .filter((e) => e.isFile() && path.parse(e.name).name === resourceName)
    .map((e) => e.name)
    .sort();
  return hits.find((n) => n.toLowerCase().endsWith('.png')) ?? hits[0];
}

const DEFAULT_LAUNCHER_ICON = path.join(__dirname, '../resources/default-icon.png');

/** Copy the built-in launcher icon when the staged module has no `icon` media file. */
export function ensureDefaultLauncherIcon(entryAssetsRoot: string): void {
  const mediaDir = path.join(entryAssetsRoot, 'resources', 'base', 'media');
  if (findMediaFile(mediaDir, 'icon')) return;
  if (!fs.existsSync(DEFAULT_LAUNCHER_ICON)) {
    throw new OhjsError('BLD-FAILED', 'Built-in launcher icon is missing', { hint: DEFAULT_LAUNCHER_ICON });
  }
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.copyFileSync(DEFAULT_LAUNCHER_ICON, path.join(mediaDir, 'icon.png'));
}

/** Patch packaged `config.json` with apiVersion, mainAbility, virtualMachine, resource ids, and launcher icon. */
export function enrichPackagedConfig(
  source: Record<string, unknown>,
  ctx: {
    mainAbility: string;
    deviceType: string[];
    resourceTable: FaResourceEntry[];
  },
): Record<string, unknown> {
  const app = isObject(source['app']) ? { ...source['app'] } : {};
  if (!isObject(app['apiVersion'])) {
    app['apiVersion'] = { compatible: 8, releaseType: 'Release', target: 8 };
  }
  const module = isObject(source['module']) ? { ...source['module'] } : {};
  const distro = isObject(module['distro']) ? { ...module['distro'] } : {};
  if (typeof distro['virtualMachine'] !== 'string') {
    distro['virtualMachine'] = 'ark0.0.0.2';
  }
  module['distro'] = distro;
  module['mainAbility'] = ctx.mainAbility;
  module['package'] = null;

  const abilities = Array.isArray(module['abilities']) ? [...module['abilities']] : [];
  module['abilities'] = abilities.map((raw) => {
    if (!isObject(raw)) return raw;
    const a = { ...raw };
    const desc = typeof a['description'] === 'string' ? refName(a['description'], '$string:') : undefined;
    const label = typeof a['label'] === 'string' ? refName(a['label'], '$string:') : undefined;
    const isPage = a['type'] === undefined || a['type'] === 'page';
    if (desc) a['descriptionId'] = requireResourceId(ctx.resourceTable, 'string', desc, 'description');
    if (label) a['labelId'] = requireResourceId(ctx.resourceTable, 'string', label, 'label');
    if (isPage && (typeof a['icon'] !== 'string' || a['icon'].length === 0)) {
      a['icon'] = '$media:icon';
    }
    const iconRef = typeof a['icon'] === 'string' ? refName(a['icon'], '$media:') : undefined;
    if (iconRef) a['iconId'] = requireResourceId(ctx.resourceTable, 'media', iconRef, 'icon');
    return a;
  });

  const perms = Array.isArray(module['reqPermissions']) ? module['reqPermissions'] : [];
  for (const raw of perms) {
    if (!isObject(raw) || typeof raw['reason'] !== 'string') continue;
    const reason = refName(raw['reason'], '$string:');
    if (reason) requireResourceId(ctx.resourceTable, 'string', reason, 'reqPermissions.reason');
  }

  if (!Array.isArray(module['deviceType']) || module['deviceType'].length === 0) {
    module['deviceType'] = ctx.deviceType;
  }

  return { ...source, app, module, deviceConfig: source['deviceConfig'] ?? {} };
}

/**
 * When `base/media` has no `icon`, copy `src/main` and add the built-in icon so restool
 * assigns `iconId` for the same file that lands in the HAP. The project tree is left unchanged.
 */
function prepareRestoolInput(moduleRoot: string): { inputDir: string; cleanup?: string } {
  const mainSrc = path.join(moduleRoot, 'src', 'main');
  const mediaDir = path.join(mainSrc, 'resources', 'base', 'media');
  const strings = readStringJson(path.join(mainSrc, 'resources', 'base', 'element', 'string.json'));
  const media = listMediaNames(mediaDir);
  if (strings.length === 0 && media.length === 0) {
    throw new OhjsError('BLD-FAILED', 'Cannot compile resources.index: module has no lite resources', {
      hint: moduleRoot,
    });
  }
  if (findMediaFile(mediaDir, 'icon')) return { inputDir: mainSrc };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-restool-input-'));
  const copy = path.join(tmp, 'main');
  copyDir(mainSrc, copy);
  ensureDefaultLauncherIcon(copy);
  return { inputDir: copy, cleanup: tmp };
}

export async function compileEntryResourcesIndex(input: {
  moduleRoot: string;
  configPath: string;
  bundleName: string;
  entryAssetsDir: string;
  runner: IProcessRunner;
  restoolPath?: string;
  sdkPath?: string;
  sdkVersion?: string;
}): Promise<FaResourceEntry[]> {
  assertLocaleStringsInBase(input.moduleRoot);
  const prepared = prepareRestoolInput(input.moduleRoot);
  try {
    return await runRestoolCompile({
      moduleRoot: input.moduleRoot,
      configPath: input.configPath,
      bundleName: input.bundleName,
      entryAssetsDir: input.entryAssetsDir,
      runner: input.runner,
      restoolPath: input.restoolPath,
      sdkPath: input.sdkPath,
      sdkVersion: input.sdkVersion,
      inputDir: prepared.inputDir,
    });
  } finally {
    if (prepared.cleanup) fs.rmSync(prepared.cleanup, { recursive: true, force: true });
  }
}

function copyDir(src: string, dst: string): void {
  fs.mkdirSync(dst, { recursive: true });
  for (const name of fs.readdirSync(src)) {
    const s = path.join(src, name);
    const d = path.join(dst, name);
    if (fs.statSync(s).isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}
