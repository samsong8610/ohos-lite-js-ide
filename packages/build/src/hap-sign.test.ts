/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  createHostPlatform,
  isOhjsError,
  type CommandSpec,
  type IProcessRunner,
  type ProcessResult,
} from '@ohjs/core';
import { afterEach, describe, expect, it } from 'vitest';
import {
  apiLevelForSdkVersion,
  buildAppCertChain,
  certificateBlocks,
  renderAppProfile,
  signBuiltHap,
  unsignedHapPath,
} from './hap-sign';

const ROOT = `-----BEGIN CERTIFICATE-----
MIIBczCCARmgAwIBAgIUd5O1ozJVHijesbqVCdzMcdJ348swCgYIKoZIzj0EAwIw
DzENMAsGA1UEAwwEcm9vdDAeFw0yNjEyMDcwMzA0NTFaFw0zNjEyMDQwMzA0NTFa
MA8xDTALBgNVBAMMBHJvb3QwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAQuJiRu
FJUwDfwZcbk+t52K6lz1GJZzQsagA7KDIeHIhMgXkNe2DJKLGAicZwG0h9K6L51L
6NSlYCp99AbnTVQwo1MwUTAdBgNVHQ4EFgQU621ehRI8+ezw4WLWVVEPkILn+cQw
HwYDVR0jBBgwFoAU621ehRI8+ezw4WLWVVEPkILn+cQwDwYDVR0TAQH/BAUwAwEB
/zAKBggqhkjOPQQDAgNIADBFAiBYuUEgplftWLoHxti9IIynwlQebgao5gDnuBef
nISofAIhANC1K8D0++YW041OLRNn2K2ArGnSL7vZZ/N7ezHoTTLI
-----END CERTIFICATE-----
`;

const CA = `-----BEGIN CERTIFICATE-----
MIIBcDCCARWgAwIBAgIUaI4kAUC1SIfpKTEKvv/a/zvbZ1AwCgYIKoZIzj0EAwIw
DTELMAkGA1UEAwwCY2EwHhcNMjYxMjA3MDMwNDUxWhcNMzYxMjA0MDMwNDUxWjAN
MQswCQYDVQQDDAJjYTBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABJYDNhsu7vPP
L6R2rhr4vS4PJOrSSZcsboAVNmIv0g1xZ7ITiUgaEB2HuBRmZw4v5Qv/Mrp+xS+D
8OMvWh6byB2jUzBRMB0GA1UdDgQWBBRo1Yr2pDlP38tFWFEpbMD0l51PLDAfBgNV
HSMEGDAWgBRo1Yr2pDlP38tFWFEpbMD0l51PLDAPBgNVHRMBAf8EBTADAQH/MAoG
CCqGSM49BAMCA0kAMEYCIQDKReSrylcPKhjzjcwrgq1wbp5EF5p3LX5B+9WAldno
oAIhAMSHstqq+8w+Kp2PkNQ6ivH4TClDdaaZkGcb7ig9M0OG
-----END CERTIFICATE-----
`;

/** Self-signed cert for the application key. Same public key as LEAF, different body. */
const SELF = `-----BEGIN CERTIFICATE-----
MIIBcjCCARmgAwIBAgIUcq0kMqnwKHTMqXzCcb9bm8KZtJMwCgYIKoZIzj0EAwIw
DzENMAsGA1UEAwwEc2VsZjAeFw0yNjEyMDcwMzA0NTFaFw0zNjEyMDQwMzA0NTFa
MA8xDTALBgNVBAMMBHNlbGYwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAR9o6rb
qx9wK3ZXvbHTf45CwY3NDnrdJ2FztrDl8P09MEz1cOD068ExhU11EXXuf3rnHIYv
1t7ncWDiPrs6a1nYo1MwUTAdBgNVHQ4EFgQUQYKEBlaJ0r806CJKXO57RaG1Vysw
HwYDVR0jBBgwFoAUQYKEBlaJ0r806CJKXO57RaG1VyswDwYDVR0TAQH/BAUwAwEB
/zAKBggqhkjOPQQDAgNHADBEAiBDtFlPICeVs8hl+wmK5xk0y8+rQCdmR4c8P5c3
A8JDBwIgDIpJZ2H0EpiPUu0RFaxtERkxIMdzRW1Ms2+TN/xLDsU=
-----END CERTIFICATE-----
`;

const LEAF = `-----BEGIN CERTIFICATE-----
MIIBXzCCAQWgAwIBAgIUU2aKGVBjGBnuvcmN623GUNWyQzYwCgYIKoZIzj0EAwIw
DTELMAkGA1UEAwwCY2EwHhcNMjYxMjA3MDMwNDUxWhcNMzYxMjA0MDMwNDUxWjAO
MQwwCgYDVQQDDANhcHAwWTATBgcqhkjOPQIBBggqhkjOPQMBBwNCAAR9o6rbqx9w
K3ZXvbHTf45CwY3NDnrdJ2FztrDl8P09MEz1cOD068ExhU11EXXuf3rnHIYv1t7n
cWDiPrs6a1nYo0IwQDAdBgNVHQ4EFgQUQYKEBlaJ0r806CJKXO57RaG1VyswHwYD
VR0jBBgwFoAUaNWK9qQ5T9/LRVhRKWzA9JedTywwCgYIKoZIzj0EAwIDSAAwRQIh
AMbzbhFHVluT0Wk7SI5jLris/cNORsnvjqNSYSdjjk3XAiBRdOPi/4cdEro/HGQL
y675bHStxQ4ie3SX1sT/M1r7jg==
-----END CERTIFICATE-----
`;

const OTHER = `-----BEGIN CERTIFICATE-----
MIIBdDCCARugAwIBAgIUEqQP4KFu53HL7kGMcSxToVqYvk8wCgYIKoZIzj0EAwIw
EDEOMAwGA1UEAwwFb3RoZXIwHhcNMjYxMjA3MDMwNDUxWhcNMzYxMjA0MDMwNDUx
WjAQMQ4wDAYDVQQDDAVvdGhlcjBZMBMGByqGSM49AgEGCCqGSM49AwEHA0IABJ3B
VaCeLbNP0hllIvRSshdwMMlPg/LRHM7JOlL+u6DCPA30jW6rvMPPNNFXFwBeBs1O
DACvtx4mWpv9No//hXqjUzBRMB0GA1UdDgQWBBT5Xa8ouxKymynpe18LDj864SDT
HjAfBgNVHSMEGDAWgBT5Xa8ouxKymynpe18LDj864SDTHjAPBgNVHRMBAf8EBTAD
AQH/MAoGCCqGSM49BAMCA0cAMEQCIC9+jaxzRVcJnaKX5n81KINdDmvQrt143TWQ
R4k8HDgvAiBr1cOhLI/t8oMdUUZ7+py4QpWn6d0Z54tnJj2gAFz4eA==
-----END CERTIFICATE-----
`;

function norm(pem: string): string {
  return pem.replace(/\s+/g, '');
}

function processResult(stdout: string, exitCode = 0, stderr = ''): ProcessResult {
  return {
    exitCode,
    signal: null,
    stdout,
    stderr,
    stdoutRaw: Buffer.from(stdout),
    stderrRaw: Buffer.from(stderr),
    durationMs: 0,
  };
}

describe('apiLevelForSdkVersion', () => {
  it('maps OpenHarmony releases onto SDK API directories', () => {
    expect(apiLevelForSdkVersion('5.0.2')).toBe('12');
    expect(apiLevelForSdkVersion('5.0.3')).toBe('12');
    expect(apiLevelForSdkVersion(' v5.0.0 ')).toBe('12');
    expect(apiLevelForSdkVersion('5.1.0')).toBe('18');
    expect(apiLevelForSdkVersion('4.1.7')).toBe('11');
    expect(apiLevelForSdkVersion('6.1-lts')).toBeUndefined();
    expect(apiLevelForSdkVersion('6.1')).toBeUndefined();
  });
});

describe('profile and certificate chain', () => {
  const template = {
    type: 'release',
    'bundle-info': {
      'bundle-name': 'com.template',
      'distribution-certificate': LEAF,
      'development-certificate': LEAF,
      apl: 'normal',
    },
    'debug-info': { 'device-ids': ['old'], 'device-id-type': 'udid', extra: true },
  };

  it('release profile changes only the bundle name', () => {
    const profile = renderAppProfile(template, { bundleName: 'com.example.app', buildMode: 'release' });
    const info = profile['bundle-info'] as Record<string, unknown>;
    expect(info['bundle-name']).toBe('com.example.app');
    expect(info['apl']).toBe('normal');
    expect(info['distribution-certificate']).toBe(LEAF);
    expect(profile['debug-info']).toEqual(template['debug-info']);
  });

  it('debug profile writes the UDID and rejects a blank one', () => {
    const profile = renderAppProfile(template, {
      bundleName: 'com.example.app',
      buildMode: 'debug',
      debugUdid: ' ABC ',
    });
    expect(profile['debug-info']).toEqual({ 'device-ids': ['ABC'], 'device-id-type': 'udid', extra: true });
    expect(() =>
      renderAppProfile(template, { bundleName: 'com.example.app', buildMode: 'debug', debugUdid: '  ' }),
    ).toThrow(expect.objectContaining({ code: 'BLD-SIGN-FAILED' }));
  });

  it('builds a root, intermediate, template-leaf chain and rejects a different key', () => {
    const chain = buildAppCertChain(ROOT, CA, SELF, LEAF);
    expect(certificateBlocks(chain).map(norm)).toEqual([norm(ROOT), norm(CA), norm(LEAF)]);
    expect(norm(chain).includes(norm(SELF))).toBe(false);
    expect(() => buildAppCertChain(ROOT, CA, SELF, OTHER)).toThrow(
      expect.objectContaining({ code: 'BLD-SIGN-FAILED' }),
    );
  });
});

describe('signBuiltHap', () => {
  const dirs: string[] = [];
  const bundle = 'com.example.app';

  afterEach(() => {
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
    dirs.length = 0;
  });

  function sdkWith(leaf: string, mode: 'release' | 'debug' = 'release'): { sdk: string; hapPath: string } {
    const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-sign-sdk-'));
    dirs.push(sdk);
    const lib = path.join(sdk, '12', 'toolchains', 'lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, 'hap-sign-tool.jar'), '');
    fs.writeFileSync(path.join(lib, 'OpenHarmony.p12'), '');
    fs.writeFileSync(path.join(lib, 'OpenHarmonyProfileRelease.pem'), 'profile-release');
    fs.writeFileSync(path.join(lib, 'OpenHarmonyProfileDebug.pem'), 'profile-debug');
    const body = {
      type: mode,
      'bundle-info': {
        'bundle-name': 'com.template',
        'distribution-certificate': leaf,
        'development-certificate': leaf,
        apl: 'system_basic',
      },
    };
    fs.writeFileSync(
      path.join(
        lib,
        mode === 'debug' ? 'UnsgnedDebugProfileTemplate.json' : 'UnsgnedReleasedProfileTemplate.json',
      ),
      JSON.stringify(body),
    );
    const appDir = path.join(sdk, 'entry', 'build', 'default', 'outputs', 'default', 'app');
    fs.mkdirSync(appDir, { recursive: true });
    const hapPath = path.join(appDir, `${bundle}.hap`);
    fs.writeFileSync(hapPath, 'unsigned-bytes');
    return { sdk, hapPath };
  }

  function recordingRunner(): { runner: IProcessRunner; calls: CommandSpec[] } {
    const calls: CommandSpec[] = [];
    const runner: IProcessRunner = {
      async run(cmd) {
        calls.push(cmd);
        const aliasAt = cmd.args.indexOf('-alias');
        if (aliasAt >= 0) {
          const alias = cmd.args[aliasAt + 1];
          const stdout = alias === 'rootcacert' ? ROOT : alias === 'cacert' ? CA : SELF;
          return processResult(stdout);
        }
        const outAt = cmd.args.indexOf('-outFile');
        if (outAt >= 0)
          fs.writeFileSync(cmd.args[outAt + 1]!, cmd.args.includes('sign-app') ? 'signed-bytes' : 'p7b');
        return processResult('');
      },
      spawnStream() {
        throw new Error('spawnStream is not used by signing');
      },
      async disposeAll() {},
    };
    return { runner, calls };
  }

  it('names a missing jar in the error hint', async () => {
    const sdk = fs.mkdtempSync(path.join(os.tmpdir(), 'ohjs-sign-missing-'));
    dirs.push(sdk);
    fs.mkdirSync(path.join(sdk, '12', 'toolchains', 'lib'), { recursive: true });
    const expected = path.join(sdk, '12', 'toolchains', 'lib', 'hap-sign-tool.jar');
    await expect(
      signBuiltHap(createHostPlatform(), recordingRunner().runner, {
        sdkPath: sdk,
        sdkVersion: '5.0.3',
        buildMode: 'release',
        bundleName: bundle,
        hapPath: path.join(sdk, `${bundle}.hap`),
      }),
    ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-TOOL-MISSING') && e.detail.hint === expected);
  });

  it('signs a release HAP and keeps the unsigned package', async () => {
    const { sdk, hapPath } = sdkWith(LEAF);
    const { runner, calls } = recordingRunner();
    await signBuiltHap(createHostPlatform(), runner, {
      sdkPath: sdk,
      sdkVersion: '5.0.2',
      buildMode: 'release',
      bundleName: bundle,
      hapPath,
      tools: { javaPath: 'java', keytoolPath: 'keytool' },
    });

    const profile = JSON.parse(
      fs.readFileSync(
        path.join(sdk, 'entry', 'build', 'default', 'outputs', 'default', 'sign', `${bundle}-profile.json`),
        'utf8',
      ),
    ) as { 'bundle-info': Record<string, string> };
    expect(profile['bundle-info']['bundle-name']).toBe(bundle);
    expect(profile['bundle-info']['apl']).toBe('system_basic');
    expect(profile['bundle-info']['distribution-certificate']).toBe(LEAF);

    const pem = fs.readFileSync(
      path.join(sdk, 'entry', 'build', 'default', 'outputs', 'default', 'sign', 'OpenHarmonyApplication.pem'),
      'utf8',
    );
    expect(certificateBlocks(pem).map(norm)).toEqual([norm(ROOT), norm(CA), norm(LEAF)]);

    const signApp = calls.find((c) => c.args.includes('sign-app'));
    expect(signApp).toBeDefined();
    const args = signApp!.args;
    expect(args).toContain('SHA256withECDSA');
    expect(args).toContain('localSign');
    expect(args[args.indexOf('-keyAlias') + 1]).toBe('openharmony application release');
    expect(args[args.indexOf('-signCode') + 1]).toBe('0');
    expect(args.filter((a) => a === '-signCode')).toHaveLength(1);
    expect(args).not.toContain('1');
    expect(args[args.indexOf('-inFile') + 1]).toBe(unsignedHapPath(hapPath));
    expect(args[args.indexOf('-outFile') + 1]).toBe(hapPath);
    expect(path.basename(unsignedHapPath(hapPath))).toBe(`${bundle}-unsigned.hap`);

    const signProfile = calls.find((c) => c.args.includes('sign-profile'));
    expect(signProfile?.args[signProfile.args.indexOf('-keyAlias') + 1]).toBe(
      'openharmony application profile release',
    );
    expect(signProfile?.args.includes('-signCode')).toBe(false);

    expect(fs.readFileSync(unsignedHapPath(hapPath), 'utf8')).toBe('unsigned-bytes');
    expect(fs.readFileSync(hapPath, 'utf8')).toBe('signed-bytes');
  });

  it('fails before renaming the HAP when the template key does not match', async () => {
    const { sdk, hapPath } = sdkWith(OTHER);
    await expect(
      signBuiltHap(createHostPlatform(), recordingRunner().runner, {
        sdkPath: sdk,
        sdkVersion: '5.0.3',
        buildMode: 'release',
        bundleName: bundle,
        hapPath,
        tools: { javaPath: 'java', keytoolPath: 'keytool' },
      }),
    ).rejects.toSatisfy((e) => isOhjsError(e, 'BLD-SIGN-FAILED'));
    expect(fs.readFileSync(hapPath, 'utf8')).toBe('unsigned-bytes');
    expect(fs.existsSync(unsignedHapPath(hapPath))).toBe(false);
  });

  it('uses the debug profile alias', async () => {
    const { sdk, hapPath } = sdkWith(LEAF, 'debug');
    const { runner, calls } = recordingRunner();
    await signBuiltHap(createHostPlatform(), runner, {
      sdkPath: sdk,
      sdkVersion: '5.0.3',
      buildMode: 'debug',
      bundleName: bundle,
      hapPath,
      debugUdid: 'DEADBEEF',
      tools: { javaPath: 'java', keytoolPath: 'keytool' },
    });
    const profile = JSON.parse(
      fs.readFileSync(
        path.join(sdk, 'entry', 'build', 'default', 'outputs', 'default', 'sign', `${bundle}-profile.json`),
        'utf8',
      ),
    ) as { 'debug-info': { 'device-ids': string[] } };
    expect(profile['debug-info']['device-ids']).toEqual(['DEADBEEF']);
    const signProfile = calls.find((c) => c.args.includes('sign-profile'));
    expect(signProfile?.args[signProfile.args.indexOf('-keyAlias') + 1]).toBe(
      'openharmony application profile debug',
    );
  });
});
