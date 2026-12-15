/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { NodeProcessRunner, OhjsError, createHostPlatform } from '@ohjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  assertLocaleStringsInBase,
  compileEntryResourcesIndex,
  enrichPackagedConfig,
  ensureDefaultLauncherIcon,
  findMediaFile,
} from './lite-resources';

const tmpDirs: string[] = [];

afterEach(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
  tmpDirs.length = 0;
});

function abilityOf(config: Record<string, unknown>, index = 0): Record<string, unknown> {
  const module = config['module'] as Record<string, unknown>;
  return (module['abilities'] as Record<string, unknown>[])[index]!;
}

describe('packaged launcher icon', () => {
  it('keeps $media:icon and records iconId the way DevEco does', () => {
    const packaged = enrichPackagedConfig(
      {
        app: { bundleName: 'com.example.hellolite' },
        module: {
          abilities: [
            {
              name: 'MyMainAbility',
              srcPath: 'MainAbility',
              type: 'page',
              icon: '$media:icon',
              label: '$string:MainAbility_label',
            },
          ],
        },
      },
      {
        mainAbility: 'MyMainAbility',
        deviceType: ['smartVision'],
        resourceTable: [
          { kind: 'string', name: 'MainAbility_label', id: 0x01000001 },
          { kind: 'media', name: 'icon', id: 0x01000003 },
        ],
      },
    );
    expect(abilityOf(packaged)).toMatchObject({
      icon: '$media:icon',
      iconId: 0x01000003,
      labelId: 0x01000001,
      srcPath: 'MainAbility',
    });
    expect(abilityOf(packaged)['visible']).toBeUndefined();
  });

  it('keeps an explicit path and does not invent visible', () => {
    const packaged = enrichPackagedConfig(
      {
        module: {
          abilities: [
            {
              name: 'default',
              type: 'page',
              icon: 'assets/entry/resources/base/media/icon.png',
              visible: false,
            },
          ],
        },
      },
      {
        mainAbility: 'default',
        deviceType: ['smartVision'],
        resourceTable: [],
      },
    );
    expect(abilityOf(packaged)).toMatchObject({
      icon: 'assets/entry/resources/base/media/icon.png',
      visible: false,
    });
    expect(abilityOf(packaged)['iconId']).toBeUndefined();
  });

  it('fills $media:icon when the page ability has none', () => {
    const packaged = enrichPackagedConfig(
      { module: { abilities: [{ name: 'default', type: 'page', label: 'My App' }] } },
      {
        mainAbility: 'default',
        deviceType: ['smartVision'],
        resourceTable: [{ kind: 'media', name: 'icon', id: 0x01000003 }],
      },
    );
    expect(abilityOf(packaged)).toMatchObject({ icon: '$media:icon', iconId: 0x01000003 });
    expect(abilityOf(packaged)['visible']).toBeUndefined();
  });

  it('injects the built-in icon file when the module ships none', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-assets-'));
    tmpDirs.push(root);
    ensureDefaultLauncherIcon(root);
    expect(fs.existsSync(path.join(root, 'resources', 'base', 'media', 'icon.png'))).toBe(true);
  });

  it('does not replace an icon the module already staged', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-assets-'));
    tmpDirs.push(root);
    const mediaDir = path.join(root, 'resources', 'base', 'media');
    fs.mkdirSync(mediaDir, { recursive: true });
    fs.writeFileSync(path.join(mediaDir, 'icon.png'), 'keep');
    ensureDefaultLauncherIcon(root);
    expect(fs.readFileSync(path.join(mediaDir, 'icon.png'), 'utf8')).toBe('keep');
  });

  it('prefers png and falls back to another extension', () => {
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-media-'));
    tmpDirs.push(mediaDir);
    fs.writeFileSync(path.join(mediaDir, 'icon.jpg'), 'jpg');
    fs.writeFileSync(path.join(mediaDir, 'icon.png'), 'png');
    expect(findMediaFile(mediaDir, 'icon')).toBe('icon.png');
    fs.rmSync(path.join(mediaDir, 'icon.png'));
    expect(findMediaFile(mediaDir, 'icon')).toBe('icon.jpg');
    expect(findMediaFile(path.join(mediaDir, 'missing'), 'icon')).toBeUndefined();
  });

  it('fills a blank page icon and leaves service abilities unchanged', () => {
    const packaged = enrichPackagedConfig(
      {
        module: {
          abilities: [
            { name: 'default', icon: '' },
            { name: 'svc', type: 'service', label: 'Service' },
            'not-an-ability',
          ],
        },
      },
      {
        mainAbility: 'default',
        deviceType: ['smartVision'],
        resourceTable: [{ kind: 'media', name: 'icon', id: 0x01000001 }],
      },
    );
    expect(abilityOf(packaged)).toMatchObject({ icon: '$media:icon', iconId: 0x01000001 });
    expect(abilityOf(packaged)['visible']).toBeUndefined();
    expect(abilityOf(packaged, 1)).toEqual({ name: 'svc', type: 'service', label: 'Service' });
    expect((packaged['module'] as { abilities: unknown[] }).abilities[2]).toBe('not-an-ability');
  });

  it('uses the restool id and fails when a $string or $media ref has none', () => {
    const packaged = enrichPackagedConfig(
      {
        module: {
          abilities: [{ name: 'default', type: 'page', label: '$string:app_name', icon: '$media:icon' }],
          reqPermissions: [{ name: 'ohos.permission.X', reason: '$string:app_name' }],
        },
      },
      {
        mainAbility: 'default',
        deviceType: ['smartVision'],
        resourceTable: [
          { kind: 'string', name: 'app_name', id: 0x01000005 },
          { kind: 'media', name: 'icon', id: 0x01000009 },
        ],
      },
    );
    expect(abilityOf(packaged)).toMatchObject({ labelId: 0x01000005, iconId: 0x01000009 });
    const perm = ((packaged['module'] as { reqPermissions: Record<string, unknown>[] }).reqPermissions)[0]!;
    expect(perm['reasonId']).toBeUndefined();
    expect(perm['reason']).toBe('$string:app_name');

    expect(() =>
      enrichPackagedConfig(
        { module: { abilities: [{ name: 'default', label: '$string:missing' }] } },
        { mainAbility: 'default', deviceType: ['smartVision'], resourceTable: [] },
      ),
    ).toThrow(OhjsError);
  });

  it('rejects a locale string that base does not define', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-strings-'));
    tmpDirs.push(root);
    const base = path.join(root, 'src', 'main', 'resources', 'base', 'element');
    const zh = path.join(root, 'src', 'main', 'resources', 'zh_CN', 'element');
    fs.mkdirSync(base, { recursive: true });
    fs.mkdirSync(zh, { recursive: true });
    fs.writeFileSync(path.join(base, 'string.json'), JSON.stringify({ string: [{ name: 'app_name', value: 'My App' }] }));
    fs.writeFileSync(
      path.join(zh, 'string.json'),
      JSON.stringify({ string: [{ name: 'only_zh', value: '仅中文' }] }),
    );
    expect(() => assertLocaleStringsInBase(root)).toThrow(/only_zh/);
  });
});

describe('compileEntryResourcesIndex', () => {
  const runner = new NodeProcessRunner(createHostPlatform());

  function writeModule(root: string, withIcon: boolean): void {
    const base = path.join(root, 'src', 'main', 'resources', 'base', 'element');
    fs.mkdirSync(base, { recursive: true });
    fs.writeFileSync(path.join(base, 'string.json'), JSON.stringify({ string: [{ name: 'app_name', value: 'My App' }] }));
    fs.writeFileSync(path.join(root, 'src', 'main', 'config.json'), '{"app":{"bundleName":"com.example.myapp"}}\n');
    if (withIcon) {
      const media = path.join(root, 'src', 'main', 'resources', 'base', 'media');
      fs.mkdirSync(media, { recursive: true });
      fs.writeFileSync(path.join(media, 'icon.png'), 'src-icon');
    }
  }

  function writeRestool(root: string): string {
    const script = path.join(root, 'restool.cjs');
    fs.writeFileSync(
      script,
      [
        "const fs = require('fs');",
        "const path = require('path');",
        'const argv = process.argv.slice(2);',
        'function opt(flag) { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : undefined; }',
        "const out = opt('-o');",
        "const table = opt('-r');",
        "const input = opt('-i');",
        'fs.mkdirSync(out, { recursive: true });',
        'const index = Buffer.alloc(128, 0);',
        "Buffer.from('Restool ').copy(index);",
        "fs.writeFileSync(path.join(out, 'resources.index'), index);",
        'fs.mkdirSync(path.dirname(table), { recursive: true });',
        "fs.writeFileSync(table, 'string app_name 0x01000005\\nmedia icon 0x01000009\\n');",
        "if (process.env.OHJS_TEST_WRITE_MEDIA === '1') {",
        "  for (const qual of ['base', 'en_US', 'zh_CN']) {",
        "    const dir = path.join(out, 'resources', qual, 'media');",
        '    fs.mkdirSync(dir, { recursive: true });',
        "    fs.writeFileSync(path.join(dir, 'icon.png'), qual);",
        '  }',
        '}',
        "if (process.env.OHJS_TEST_RECORD_INPUT) fs.writeFileSync(process.env.OHJS_TEST_RECORD_INPUT, input);",
        "if (process.env.OHJS_TEST_REQUIRE_ICON === '1' && !fs.existsSync(path.join(input, 'resources', 'base', 'media', 'icon.png'))) {",
        "  console.error('icon missing');",
        '  process.exit(4);',
        '}',
        'process.exit(0);',
        '',
      ].join('\n'),
    );
    return script;
  }

  it('keeps qualifier media from restool and uses ResourceTable ids', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-compile-'));
    tmpDirs.push(root);
    writeModule(root, true);
    const entry = path.join(root, 'entry-assets');
    fs.mkdirSync(entry, { recursive: true });
    process.env.OHJS_TEST_WRITE_MEDIA = '1';
    try {
      const table = await compileEntryResourcesIndex({
        moduleRoot: root,
        configPath: path.join(root, 'src', 'main', 'config.json'),
        bundleName: 'com.example.myapp',
        entryAssetsDir: entry,
        runner,
        restoolPath: writeRestool(root),
      });
      expect(table).toEqual([
        { kind: 'string', name: 'app_name', id: 0x01000005 },
        { kind: 'media', name: 'icon', id: 0x01000009 },
      ]);
      expect(fs.readFileSync(path.join(entry, 'resources', 'zh_CN', 'media', 'icon.png'), 'utf8')).toBe('zh_CN');
      expect(fs.readFileSync(path.join(entry, 'resources', 'en_US', 'media', 'icon.png'), 'utf8')).toBe('en_US');
      expect(fs.existsSync(path.join(entry, '.restool-work'))).toBe(false);
    } finally {
      delete process.env.OHJS_TEST_WRITE_MEDIA;
    }
  });

  it('feeds the built-in icon to restool without writing it into the project', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-compile-'));
    tmpDirs.push(root);
    writeModule(root, false);
    const entry = path.join(root, 'entry-assets');
    fs.mkdirSync(entry, { recursive: true });
    const record = path.join(root, 'input.txt');
    process.env.OHJS_TEST_RECORD_INPUT = record;
    process.env.OHJS_TEST_REQUIRE_ICON = '1';
    try {
      await compileEntryResourcesIndex({
        moduleRoot: root,
        configPath: path.join(root, 'src', 'main', 'config.json'),
        bundleName: 'com.example.myapp',
        entryAssetsDir: entry,
        runner,
        restoolPath: writeRestool(root),
      });
      const seen = fs.readFileSync(record, 'utf8');
      expect(path.resolve(seen)).not.toBe(path.resolve(path.join(root, 'src', 'main')));
      expect(fs.existsSync(path.join(root, 'src', 'main', 'resources', 'base', 'media', 'icon.png'))).toBe(false);
    } finally {
      delete process.env.OHJS_TEST_RECORD_INPUT;
      delete process.env.OHJS_TEST_REQUIRE_ICON;
    }
  });

  it('does not create resources/ when restool emits only the index', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-compile-'));
    tmpDirs.push(root);
    writeModule(root, true);
    const entry = path.join(root, 'entry-assets');
    fs.mkdirSync(entry, { recursive: true });
    await compileEntryResourcesIndex({
      moduleRoot: root,
      configPath: path.join(root, 'src', 'main', 'config.json'),
      bundleName: 'com.example.myapp',
      entryAssetsDir: entry,
      runner,
      restoolPath: writeRestool(root),
    });
    expect(fs.existsSync(path.join(entry, 'resources.index'))).toBe(true);
    expect(fs.existsSync(path.join(entry, 'resources'))).toBe(false);
  });
});
