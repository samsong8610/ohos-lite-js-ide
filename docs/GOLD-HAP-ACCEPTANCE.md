# DevEco Studio 3.1 Lite JS HAP 金样（Sam 2026-10-23）

## 优先级

**首要**：HAP **zip 内成员路径 + 文件体**（与 DevEco 安装包一致）。  
**次要**：主机侧输出目录（`entry/build/default/outputs/default/app/*.hap` 等）便于对齐 DevEco，但不替代内容验收。

金样文件：`packages/build/test/fixtures/gold-hap/entry-default.gold.hap`  
DevEco 工程参考：`hellolite-deveco31-ref.zip`（`loader_out_lite` / `restool` 产物）

## 金样 HAP 内布局（路径集合）

```
config.json
pack.info
assets/entry/resources.index
assets/entry/resources/base/media/icon.png
assets/entry/resources/base/media/icon_small.png
assets/js/MainAbility/app.js
assets/js/MainAbility/app.bc
assets/js/MainAbility/manifest.json
assets/js/MainAbility/i18n/en-US.json
assets/js/MainAbility/i18n/zh-CN.json
assets/js/MainAbility/pages/index/index.js
assets/js/MainAbility/pages/index/index.bc
assets/js/MainAbility/preview_css.json
assets/js/MainAbility/image_convert_result.txt
```

## 内容级魔数与约束

| 成员                           | 要求                                                                                                                                                |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `*.bc`                         | 以 Jerry lite 快照 magic **`JRRY1`** 开头（hex `4a52525931000000`），非占位 stub                                                                    |
| `assets/entry/resources.index` | 以 **`Restool `** 开头（hex `526573746f6f6c20`），由 SDK `restool` 编译；IDE 通过 `OHJS_RESTOOL` 调用                                               |
| `*.png`                        | 标准 PNG magic `89504e47…`                                                                                                                          |
| `config.json` / `pack.info`    | `pack.info`、apiVersion、mainAbility、资源 id 与金样一致。page ability 的 `icon` 保持 `$media:icon` 并写 `iconId`，不改成文件路径，也不补 `visible` |
| `app.js` / `index.js`          | 与 DevEco ace-loader 产物一致（CI 用 `hellolite-deveco-loader-out` 快照对照金样）                                                                   |
| `preview_css.json`             | ace-loader 的 CSS 监听缓存。API 8/9 默认写在构建产物里，随 HAP 打包；金样（DevEco 3.1 重放）在文件存在时比对 `entry` 键的文件名（路径/host 差异可忽略）。API 12 默认写到 loader 的 `.lite_cache`，HAP 不含该文件，打包不因此失败 |

## IDE 构建链

1. **ace-loader**（upstream webpack **`buildMode=release`** + SnapshotPlugin / `bin/jerry-snapshot`）→ 真实 `.bc` + 编译 JS；**debug** 仅产出 `.js`，不能金样打包；打包阶段**不再**注入 stub bytecode。
2. **restool**（`OHJS_RESTOOL` → SDK `toolchains/restool`）→ 真实 `resources.index`。
3. CI：`restool-shim` 仅用于 hellolite 金样表；fake ace-loader **重放** DevEco `loader_out_lite` 目录（真实 JRRY1）。

### Sam 构建日志应看到的标记

| 输出                                       | 含义                                                                                                                     |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `build (ace-loader): …/<bundleName>.hap`   | 走了 webpack + gold pack（正确路径），文件名是 `config.json` 的 `app.bundleName`                                         |
| `build (fixture): …/<bundleName>.hap`      | **仅** smoke/CI 源码树 HAP（含 `src/main/…`）；配置了 `aceLoaderPath` 或 `ohjs.sdk.path` 时不应再静默出现               |
| `BLD-TOOL-MISSING` + ace-loader 提示       | 路径未指到含 `webpack.lite.config.js` 且已 `npm install` 的 ace-loader 根目录                                            |
| `BLD-FAILED` + webpack/restool 详情        | ace 或 restool 执行失败（API12 SDK 需在同一 ace-loader 目录安装依赖）                                                    |
| `BLD-FAILED` + missing Jerry lite snapshot | 多为 `buildMode=debug`（无 `.bc`）或 release 下缺少 `bin/jerry-snapshot`；IDE 默认 **release**（`ohjs.build.buildMode`） |

金样对照来自 **DevEco 3.1 / API 8**。API 12 SDK 的 ace-loader 在 webpack 成功跑通后仍应产出同一套 **zip 布局**（`assets/js/<srcPath>/…`），字节级可能与 API 8 金样不同。API 12 的 HAP 可以不含 `preview_css.json`，该文件留在 loader 的 `.lite_cache`。配置了 ace-loader 时产物是编译后的 `assets/js/…`。

## 自动化验收

`packages/build/src/hap-gold.test.ts`：路径集合、魔数、尺寸区间、hellolite 与金样逐字节对比（JS/bc/index/图标等），以及 config/pack 结构对比。

## 人工验收

Sam 装板 / 试用确认。
