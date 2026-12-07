/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NodeProcessRunner, createHostPlatform, isOhjsError } from '@ohjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import { execFileSync } from 'child_process';
import { buildProject, findConfigJson, isFixtureSourceTreeHapLayout, parseFaConfigJson } from './index';

const fixtureRoot = path.join(__dirname, '../../extension/test/fixtures/oh-project');
const fakeAceRoot = path.join(__dirname, '../test/fixtures/fake-ace-loader');

describe('buildProject (fixture backend)', () => {
  const outDirs: string[] = [];

  afterEach(() => {
    for (const d of outDirs) fs.rmSync(d, { recursive: true, force: true });
    outDirs.length = 0;
  });

  it('finds config and produces .hap', async () => {
    const cfg = findConfigJson(fixtureRoot);
    expect(cfg).toMatch(/config\.json$/);
    const info = parseFaConfigJson(fs.readFileSync(cfg!, 'utf8'), cfg!);
    expect(info.bundleName).toBe('com.example.ohjs.smoke');

    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    const r = await buildProject(createHostPlatform(), runner, {
      workspaceRoot: fixtureRoot,
      outDir,
      backend: 'fixture',
    });
    expect(r.backend).toBe('fixture');
    expect(fs.existsSync(r.hapPath)).toBe(true);
    expect(path.basename(r.hapPath)).toBe('com.example.ohjs.smoke.hap');
    runner.disposeAll();
  });

  it('throws BLD-TOOL-MISSING when ace-loader backend has no install', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    await expect(
      buildProject(createHostPlatform(), runner, {
        workspaceRoot: fixtureRoot,
        outDir,
        backend: 'ace-loader',
        aceLoaderPath: '/nonexistent/ace-loader',
      }),
    ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-TOOL-MISSING'));
    runner.disposeAll();
  });

  it('does not fall back to fixture when aceLoaderPath is set but install is invalid', async () => {
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    await expect(
      buildProject(createHostPlatform(), runner, {
        workspaceRoot: fixtureRoot,
        outDir,
        backend: 'auto',
        aceLoaderPath: '/nonexistent/ohos-sdk/ace-loader',
      }),
    ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-TOOL-MISSING'));
    runner.disposeAll();
  });

  it('does not fall back to fixture when ace pack fails with explicit restoolPath', async () => {
    const helloliteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-hellolite-'));
    fs.cpSync(path.join(__dirname, '../test/fixtures/hellolite-lite'), helloliteRoot, { recursive: true });
    outDirs.push(helloliteRoot);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    await expect(
      buildProject(createHostPlatform(), runner, {
        workspaceRoot: helloliteRoot,
        outDir,
        backend: 'auto',
        aceLoaderPath: fakeAceRoot,
        restoolPath: '/nonexistent/restool',
      }),
    ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-TOOL-MISSING') || isOhjsError(e, 'BLD-FAILED'));
    runner.disposeAll();
  });

  it('auto uses fake ace-loader when path is set', async () => {
    const prevRestool = process.env.OHJS_RESTOOL;
    process.env.OHJS_RESTOOL = path.join(__dirname, '../test/fixtures/restool-shim/restool.cjs');
    const helloliteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-hellolite-'));
    fs.cpSync(path.join(__dirname, '../test/fixtures/hellolite-lite'), helloliteRoot, { recursive: true });
    outDirs.push(helloliteRoot);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    try {
      const r = await buildProject(createHostPlatform(), runner, {
        workspaceRoot: helloliteRoot,
        outDir,
        backend: 'auto',
        aceLoaderPath: fakeAceRoot,
      });
      expect(r.backend).toBe('ace-loader');
      const zipPaths = execFileSync('unzip', ['-Z1', r.hapPath], { encoding: 'utf8' })
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      expect(isFixtureSourceTreeHapLayout(zipPaths)).toBe(false);
    } finally {
      if (prevRestool === undefined) delete process.env.OHJS_RESTOOL;
      else process.env.OHJS_RESTOOL = prevRestool;
      runner.disposeAll();
    }
  });

  it('does not fall back to fixture when HAP signing fails', async () => {
    const prevRestool = process.env.OHJS_RESTOOL;
    process.env.OHJS_RESTOOL = path.join(__dirname, '../test/fixtures/restool-shim/restool.cjs');
    const helloliteRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-hellolite-'));
    fs.cpSync(path.join(__dirname, '../test/fixtures/hellolite-lite'), helloliteRoot, { recursive: true });
    outDirs.push(helloliteRoot);
    const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-bld-'));
    outDirs.push(outDir);
    const runner = new NodeProcessRunner(createHostPlatform());
    try {
      await expect(
        buildProject(createHostPlatform(), runner, {
          workspaceRoot: helloliteRoot,
          outDir,
          backend: 'auto',
          aceLoaderPath: fakeAceRoot,
          sign: { sdkPath: outDir, sdkVersion: '6.1-lts' },
        }),
      ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-SIGN-FAILED'));
    } finally {
      if (prevRestool === undefined) delete process.env.OHJS_RESTOOL;
      else process.env.OHJS_RESTOOL = prevRestool;
      runner.disposeAll();
    }
  });
});
