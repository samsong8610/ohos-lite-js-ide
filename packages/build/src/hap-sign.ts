/*
 * Copyright (c) 2026 ohos-lite-js-ide contributors
 * SPDX-License-Identifier: Apache-2.0
 */
import { X509Certificate } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { OhjsError, type CommandSpec, type IPlatform, type IProcessRunner } from '@ohjs/core';

/** Upstream `hap_pack.py` default. Not logged. */
const KEYSTORE_PASSWORD = '123456';

const APP_KEY_ALIAS = 'openharmony application release';

const PROFILE_MATERIAL = {
  release: {
    template: 'UnsgnedReleasedProfileTemplate.json',
    profileCert: 'OpenHarmonyProfileRelease.pem',
    alias: 'openharmony application profile release',
    certField: 'distribution-certificate',
  },
  debug: {
    template: 'UnsgnedDebugProfileTemplate.json',
    profileCert: 'OpenHarmonyProfileDebug.pem',
    alias: 'openharmony application profile debug',
    certField: 'development-certificate',
  },
} as const;

export type HapBuildMode = 'debug' | 'release';

export interface HapSignOptions {
  /** OpenHarmony SDK root. API directories (`12`, `18`, …) sit directly under it. */
  sdkPath: string;
  /** Resolved `ohjs.sdkVersion` (project.json wins over the setting). */
  sdkVersion: string;
  debugUdid?: string;
}

export interface JavaTools {
  javaPath: string;
  keytoolPath: string;
}

export function signingRequested(sign: HapSignOptions | undefined): sign is HapSignOptions {
  return !!sign?.sdkPath.trim();
}

/**
 * OpenHarmony SDK directory for a release name.
 * 4.1.x → 11, 5.0.x (including 5.0.2 and 5.0.3) → 12, 5.1.x → 18.
 * 6.1-lts has no local SDK directory and is unmapped.
 */
export function apiLevelForSdkVersion(version: string): string | undefined {
  const s = version.trim().toLowerCase().replace(/^v/, '');
  if (!s || s === '6.1-lts' || s.startsWith('6.1')) return undefined;
  if (/^4\.1(\.|$)/.test(s)) return '11';
  if (/^5\.0(\.|$)/.test(s)) return '12';
  if (/^5\.1(\.|$)/.test(s)) return '18';
  return undefined;
}

export function unsignedHapPath(hapPath: string): string {
  const ext = path.extname(hapPath);
  const base = path.basename(hapPath, ext);
  return path.join(path.dirname(hapPath), `${base}-unsigned.hap`);
}

export function hapSignOutputDir(hapPath: string): string {
  return path.resolve(path.dirname(hapPath), '..', 'sign');
}

export function locateJavaTools(
  platform: IPlatform,
  exists: (file: string) => boolean = fs.existsSync,
): JavaTools {
  const javaName = platform.exeName('java');
  let javaPath: string | undefined;
  for (const dir of platform.pathEntries()) {
    const candidate = platform.join(dir, javaName);
    if (exists(candidate)) {
      javaPath = candidate;
      break;
    }
  }
  if (!javaPath) {
    throw new OhjsError('BLD-TOOL-MISSING', 'java was not found on PATH', {
      hint: 'Install a JDK. hap-sign-tool and keytool both come from that JDK.',
    });
  }
  const keytoolPath = platform.join(platform.dirname(javaPath), platform.exeName('keytool'));
  if (!exists(keytoolPath)) {
    throw new OhjsError('BLD-TOOL-MISSING', 'keytool was not found next to java', { hint: keytoolPath });
  }
  return { javaPath, keytoolPath };
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function renderAppProfile(
  template: unknown,
  input: { bundleName: string; buildMode: HapBuildMode; debugUdid?: string },
): Record<string, unknown> {
  if (!isObject(template)) {
    throw new OhjsError('BLD-SIGN-FAILED', 'profile template is not a JSON object');
  }
  const profile = structuredClone(template);
  if (!isObject(profile['bundle-info'])) {
    throw new OhjsError('BLD-SIGN-FAILED', 'profile template is missing bundle-info');
  }
  profile['bundle-info']['bundle-name'] = input.bundleName;
  if (input.buildMode === 'debug') {
    const udid = input.debugUdid?.trim() ?? '';
    if (!udid) {
      throw new OhjsError('BLD-SIGN-FAILED', 'debug signing requires a device UDID', {
        hint: 'Set ohjs.sign.debugUdid to this device UDID.',
      });
    }
    const debugInfo = isObject(profile['debug-info']) ? profile['debug-info'] : {};
    debugInfo['device-ids'] = [udid];
    debugInfo['device-id-type'] = 'udid';
    profile['debug-info'] = debugInfo;
  }
  return profile;
}

export function certificateBlocks(text: string): string[] {
  return text.match(/-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g) ?? [];
}

function firstCertificate(text: string, label: string): string {
  const block = certificateBlocks(text)[0];
  if (!block) throw new OhjsError('BLD-SIGN-FAILED', `${label} does not contain a certificate`);
  return `${block.trim()}\n`;
}

function spkiDer(pem: string): Buffer {
  try {
    const exported = new X509Certificate(pem).publicKey.export({ type: 'spki', format: 'der' });
    return Buffer.isBuffer(exported) ? exported : Buffer.from(exported);
  } catch (e) {
    throw new OhjsError('BLD-SIGN-FAILED', `cannot read certificate public key: ${(e as Error).message}`);
  }
}

/**
 * Root and intermediate come from the keystore. The leaf is the profile template
 * certificate, which must be the CA-issued cert for the same key. The self-signed
 * cert stored under the release alias is not written into the chain.
 */
export function buildAppCertChain(
  rootPem: string,
  caPem: string,
  releasePem: string,
  leafPem: string,
): string {
  const root = firstCertificate(rootPem, 'rootcacert');
  const ca = firstCertificate(caPem, 'cacert');
  const release = firstCertificate(releasePem, 'openharmony application release');
  const leaf = firstCertificate(leafPem, 'profile certificate');
  if (!spkiDer(release).equals(spkiDer(leaf))) {
    throw new OhjsError(
      'BLD-SIGN-FAILED',
      'profile certificate public key does not match the OpenHarmony.p12 application key',
      {
        hint: 'This API directory profile template was not issued for the openharmony application release key.',
      },
    );
  }
  return `${root}${ca}${leaf}`;
}

function requireMaterial(file: string): void {
  if (!fs.existsSync(file)) {
    throw new OhjsError('BLD-TOOL-MISSING', `HAP signing material is missing: ${path.basename(file)}`, {
      hint: file,
    });
  }
}

function keytoolExportCommand(keytoolPath: string, keystore: string, alias: string): CommandSpec {
  return {
    file: keytoolPath,
    args: [
      '-exportcert',
      '-rfc',
      '-alias',
      alias,
      '-keystore',
      keystore,
      '-storepass',
      KEYSTORE_PASSWORD,
      '-storetype',
      'PKCS12',
    ],
    cwd: path.dirname(keystore),
  };
}

export function signProfileCommand(
  javaPath: string,
  libDir: string,
  spec: { alias: string; profileCert: string; profileJson: string; keystore: string; outFile: string },
): CommandSpec {
  return {
    file: javaPath,
    args: [
      '-jar',
      path.join(libDir, 'hap-sign-tool.jar'),
      'sign-profile',
      '-mode',
      'localSign',
      '-keyAlias',
      spec.alias,
      '-signAlg',
      'SHA256withECDSA',
      '-profileCertFile',
      spec.profileCert,
      '-inFile',
      spec.profileJson,
      '-keystoreFile',
      spec.keystore,
      '-outFile',
      spec.outFile,
      '-keyPwd',
      KEYSTORE_PASSWORD,
      '-keystorePwd',
      KEYSTORE_PASSWORD,
    ],
    cwd: libDir,
  };
}

export function signAppCommand(
  javaPath: string,
  libDir: string,
  spec: { appCert: string; profileFile: string; inFile: string; outFile: string; keystore: string },
): CommandSpec {
  return {
    file: javaPath,
    args: [
      '-jar',
      path.join(libDir, 'hap-sign-tool.jar'),
      'sign-app',
      '-mode',
      'localSign',
      '-keyAlias',
      APP_KEY_ALIAS,
      '-signAlg',
      'SHA256withECDSA',
      '-appCertFile',
      spec.appCert,
      '-profileFile',
      spec.profileFile,
      '-inFile',
      spec.inFile,
      '-outFile',
      spec.outFile,
      '-keystoreFile',
      spec.keystore,
      '-keyPwd',
      KEYSTORE_PASSWORD,
      '-keystorePwd',
      KEYSTORE_PASSWORD,
      '-signCode',
      '0',
    ],
    cwd: libDir,
  };
}

async function runTool(
  runner: IProcessRunner,
  cmd: CommandSpec,
  timeoutMs: number,
  failLabel: string,
): Promise<string> {
  const r = await runner.run(cmd, { timeoutMs });
  if (r.exitCode !== 0) {
    throw new OhjsError('BLD-SIGN-FAILED', `${failLabel}: ${r.stderr || r.stdout}`, { exitCode: r.exitCode });
  }
  return r.stdout;
}

export async function signBuiltHap(
  platform: IPlatform,
  runner: IProcessRunner,
  input: HapSignOptions & {
    buildMode: HapBuildMode;
    bundleName: string;
    hapPath: string;
    tools?: JavaTools;
  },
): Promise<void> {
  if (!signingRequested(input)) return;

  const apiLevel = apiLevelForSdkVersion(input.sdkVersion);
  if (!apiLevel) {
    throw new OhjsError('BLD-SIGN-FAILED', `No SDK API directory for ohjs.sdkVersion ${input.sdkVersion}`, {
      hint: '5.0.x maps to API 12, 5.1.x to API 18, and 4.1.x to API 11. 6.1-lts has no mapped directory.',
    });
  }

  const libDir = path.join(input.sdkPath, apiLevel, 'toolchains', 'lib');
  const material = PROFILE_MATERIAL[input.buildMode];
  const keystore = path.join(libDir, 'OpenHarmony.p12');
  const jar = path.join(libDir, 'hap-sign-tool.jar');
  const templatePath = path.join(libDir, material.template);
  const profileCert = path.join(libDir, material.profileCert);
  for (const file of [jar, keystore, templatePath, profileCert]) requireMaterial(file);

  let template: unknown;
  try {
    template = JSON.parse(fs.readFileSync(templatePath, 'utf8')) as unknown;
  } catch (e) {
    throw new OhjsError('BLD-SIGN-FAILED', `profile template is not valid JSON: ${(e as Error).message}`, {
      hint: templatePath,
    });
  }
  const profile = renderAppProfile(template, input);
  const bundleInfo = profile['bundle-info'];
  const leafPem = isObject(bundleInfo) ? bundleInfo[material.certField] : undefined;
  if (typeof leafPem !== 'string') {
    throw new OhjsError('BLD-SIGN-FAILED', `profile template is missing ${material.certField}`, {
      hint: templatePath,
    });
  }

  const signDir = hapSignOutputDir(input.hapPath);
  fs.mkdirSync(signDir, { recursive: true });
  const profileJson = path.join(signDir, `${input.bundleName}-profile.json`);
  const p7b = path.join(signDir, `${input.bundleName}.p7b`);
  const appCert = path.join(signDir, 'OpenHarmonyApplication.pem');
  fs.writeFileSync(profileJson, `${JSON.stringify(profile, null, 2)}\n`);

  const tools = input.tools ?? locateJavaTools(platform);
  const exported: Record<string, string> = {};
  for (const alias of ['rootcacert', 'cacert', APP_KEY_ALIAS]) {
    exported[alias] = await runTool(
      runner,
      keytoolExportCommand(tools.keytoolPath, keystore, alias),
      60_000,
      `keytool failed to export ${alias}`,
    );
  }
  const chain = buildAppCertChain(
    exported['rootcacert'] ?? '',
    exported['cacert'] ?? '',
    exported[APP_KEY_ALIAS] ?? '',
    leafPem,
  );
  fs.writeFileSync(appCert, chain);

  await runTool(
    runner,
    signProfileCommand(tools.javaPath, libDir, {
      alias: material.alias,
      profileCert,
      profileJson,
      keystore,
      outFile: p7b,
    }),
    120_000,
    'hap-sign-tool sign-profile failed',
  );

  if (!fs.existsSync(input.hapPath)) {
    throw new OhjsError('BLD-SIGN-FAILED', 'unsigned HAP is missing', { hint: input.hapPath });
  }
  const unsigned = unsignedHapPath(input.hapPath);
  fs.rmSync(unsigned, { force: true });
  fs.renameSync(input.hapPath, unsigned);

  await runTool(
    runner,
    signAppCommand(tools.javaPath, libDir, {
      appCert,
      profileFile: p7b,
      inFile: unsigned,
      outFile: input.hapPath,
      keystore,
    }),
    120_000,
    'hap-sign-tool sign-app failed',
  );
}
