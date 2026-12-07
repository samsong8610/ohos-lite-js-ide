/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as path from 'path';
import { OhjsError, ToolLocator, type CommandSpec, type IPlatform, type IProcessRunner } from '@ohjs/core';
import {
  resolveAceLoaderInstall,
  type AceLoaderDiscoveryOptions,
  type AceLoaderInstall,
} from './ace-loader-config';
import { findJsSourceRoot, prepareAceModuleRoot } from './fa-prep';
import { devecoHapOutputPath, devecoPackInfoOutputPath } from './hap-paths';
import { signBuiltHap, signingRequested, type HapSignOptions } from './hap-sign';
import { packFaHap, preflightWebpackJerryBytecode } from './hap-packer';
import type { FaModuleInfo } from './project-info';
import type { BuildResult } from './types';

export type AceBuildMode = 'debug' | 'release';
export type AceDeviceType = 'smartVision' | 'liteWearable';

/** Gold HAP / Jerry lite snapshot requires ace-loader `buildMode=release` (SnapshotPlugin). */
export const DEFAULT_ACE_BUILD_MODE: AceBuildMode = 'release';

/**
 * Webpack 4 (OpenHarmony SDK ace-loader) hashes with MD4. OpenSSL 3 / Node 17+ rejects that
 * (`ERR_OSSL_EVP_UNSUPPORTED`) unless the legacy provider is enabled for the child process.
 */
export const OPENSSL_LEGACY_PROVIDER = '--openssl-legacy-provider';

export function withOpenSslLegacyProvider(env: Record<string, string>): Record<string, string> {
  const parts = (env.NODE_OPTIONS ?? '').split(/\s+/).filter(Boolean);
  if (parts.includes(OPENSSL_LEGACY_PROVIDER)) return env;
  return { ...env, NODE_OPTIONS: [...parts, OPENSSL_LEGACY_PROVIDER].join(' ') };
}

export function resolveAceBuildMode(explicit?: AceBuildMode): AceBuildMode {
  if (explicit) return explicit;
  const env = process.env.OHJS_BUILD_MODE?.trim();
  if (env === 'debug' || env === 'release') return env;
  return DEFAULT_ACE_BUILD_MODE;
}

export interface AceLoaderBuildOptions extends AceLoaderDiscoveryOptions {
  outDir: string;
  buildMode?: AceBuildMode;
  deviceType?: AceDeviceType;
  restoolPath?: string;
  /** `ohjs.sdk.path`. With `sdkVersion`, locates `toolchains/restool`. */
  sdkPath?: string;
  /** Resolved `ohjs.sdkVersion` (`5.0.x` → API 12). */
  sdkVersion?: string;
  /** When `sdkPath` is set, sign the packed HAP. Empty path leaves the unsigned `<bundle>.hap`. */
  sign?: HapSignOptions;
}

export function webpackLiteCommand(
  platform: IPlatform,
  install: AceLoaderInstall,
  env: Record<string, string>,
  buildMode: AceBuildMode,
): CommandSpec {
  const node = new ToolLocator(platform).locate('node').path;
  return {
    file: node,
    args: [install.webpackCli, '--config', install.webpackConfig, '--env', `buildMode=${buildMode}`],
    cwd: install.root,
    env: withOpenSslLegacyProvider(env),
  };
}

export function aceLoaderWebpackEnv(
  platform: IPlatform,
  params: {
    aceModuleRoot: string;
    aceModuleBuild: string;
    aceManifestPath: string;
    buildMode: AceBuildMode;
    deviceType: AceDeviceType;
    baseEnv?: Record<string, string | undefined>;
  },
): Record<string, string> {
  return platform.mergeEnv(
    {
      DEVICE_LEVEL: 'lite',
      DEVICE_TYPE: params.deviceType,
      aceModuleRoot: params.aceModuleRoot,
      aceModuleBuild: params.aceModuleBuild,
      buildMode: params.buildMode,
      aceManifestPath: params.aceManifestPath,
    },
    params.baseEnv ?? (process.env as Record<string, string | undefined>),
  );
}

export async function runAceLoaderBuild(
  platform: IPlatform,
  runner: IProcessRunner,
  module: FaModuleInfo,
  opts: AceLoaderBuildOptions,
): Promise<BuildResult> {
  const install = resolveAceLoaderInstall(opts);
  if (!install) {
    throw new OhjsError(
      'BLD-TOOL-MISSING',
      'ace-loader backend requested but ace-loader root (webpack.lite.config.js + webpack CLI) was not found',
    );
  }

  const buildMode = resolveAceBuildMode(opts.buildMode);
  const deviceType = opts.deviceType ?? 'smartVision';
  const jsOutDir = path.join(opts.outDir, 'ace-js');
  fs.rmSync(jsOutDir, { recursive: true, force: true });
  fs.mkdirSync(jsOutDir, { recursive: true });

  const { aceModuleRoot, aceManifestPath, jsSrcPath } = prepareAceModuleRoot(
    module.moduleRoot,
    module.configPath,
    opts.outDir,
  );

  const env = platform.mergeEnv(
    {
      DEVICE_LEVEL: 'lite',
      DEVICE_TYPE: deviceType,
      aceModuleRoot,
      aceModuleBuild: jsOutDir,
      buildMode,
      aceManifestPath,
      aceAbilitySrcPath: jsSrcPath,
    },
    process.env as Record<string, string | undefined>,
  );

  const cmd = webpackLiteCommand(platform, install, env, buildMode);
  const r = await runner.run(cmd, { timeoutMs: 600000 });
  if (r.exitCode !== 0) {
    throw new OhjsError('BLD-FAILED', `ace-loader webpack failed: ${r.stderr || r.stdout}`, {
      exitCode: r.exitCode,
      cmd,
    });
  }

  if (buildMode !== 'debug') preflightWebpackJerryBytecode(jsOutDir, jsSrcPath);

  const hapPath = devecoHapOutputPath(module);
  const packInfoPath = devecoPackInfoOutputPath(module);
  const jsSourceRoot = findJsSourceRoot(module.moduleRoot, module.configPath);
  const debugLinesPath = buildMode === 'debug' ? path.join(opts.outDir, 'debug-lines.json') : undefined;
  await packFaHap({
    module,
    jsBuildDir: jsOutDir,
    jsSourceRoot,
    stagingRoot: opts.outDir,
    hapPath,
    packInfoPath,
    runner,
    restoolPath: opts.restoolPath,
    sdkPath: opts.sdkPath,
    sdkVersion: opts.sdkVersion,
    buildMode,
    debugLinesPath,
  });

  if (!fs.existsSync(hapPath)) {
    throw new OhjsError('BLD-FAILED', 'ace-loader build did not produce a HAP', { hint: hapPath });
  }

  if (signingRequested(opts.sign)) {
    await signBuiltHap(platform, runner, {
      sdkPath: opts.sign.sdkPath,
      sdkVersion: opts.sign.sdkVersion,
      debugUdid: opts.sign.debugUdid,
      buildMode,
      bundleName: module.bundleName,
      hapPath,
    });
  }

  return { hapPath, module, backend: 'ace-loader', ...(debugLinesPath ? { debugLinesPath } : {}) };
}
