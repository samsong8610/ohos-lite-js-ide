# HAP 双套 i18n 打包对齐

## 1. 需求背景与目标

小型系统安装期资源（`$string` / `$media` → restool）和页面文案（`$t` → `i18n/<语言>-<地区>.json`）互不替代。打包后的 HAP 必须同时带上两套产物。

以重新编译后的 `myapp`（`com.example.myapp.hap`）为验收样本，HAP 内至少满足：

| 路径 | 要求 |
| --- | --- |
| `config.json` | ability 的 `label` 仍是 `$string:app_name`，并有 `labelId`；`icon` 仍是 `$media:icon`，并有 `iconId` |
| `assets/entry/resources.index` | 含 `app_name` 的 `base`、`zh_CN`、`en_US`；`zh_CN` 的值是「我的应用」 |
| `assets/entry/resources/base/media/icon.png` | 在 |
| `assets/entry/resources/en_US/media/icon.png` | 在 |
| `assets/entry/resources/zh_CN/media/icon.png` | 在 |
| `assets/js/default/i18n/en-US.json` | 源码原样，给 `$t` 用 |
| `assets/js/default/i18n/zh-CN.json` | 同上 |

不把页面 `i18n` 编进 `resources.index`，也不把 `string.json` 抄去填 `$t`。

## 2. 现状与影响面分析

重新编译后的 HAP 已经对上的部分：

- `config.json` 的 `label` 是 `$string:app_name`，`labelId` 为 `16777216`（`0x01000000`）；`icon` 是 `$media:icon`，`iconId` 为 `16777217`（`0x01000001`）。用同一份源码单独跑 API 12 `restool 5.009`，`ResourceTable.txt` 就是这两个 id。
- `assets/entry/resources.index`（551 字节，`Restool 5.009`）里已有 `base` / `en`+`US` / `zh`+`CN` 三段。`base` 与 `en_US` 的 `app_name` 是 `My App`，`zh_CN` 是「我的应用」。index 里的媒体路径是 `entry/resources/base/media/icon.png`、`entry/resources/en_US/media/icon.png`、`entry/resources/zh_CN/media/icon.png`。
- `assets/js/default/i18n/en-US.json` 与 `zh-CN.json` 是源码原文。ace-loader 的 lite webpack 用 CopyPlugin 整目录拷贝，不交给 restool，也不编成 abc。`module.js[].name` 是 `default`，目录名一致。
- 这次调用已经是 `-i src/main -j config.json -p <bundleName> -o … -r ResourceTable.txt -f`。限定词字符串能进 index，说明 restool 看得到 `resources/zh_CN` 和 `resources/en_US`。

还没对上的部分：

1. **语言目录下的媒体没有进 HAP。** `stageEntryResources` 只拷 `src/main/resources/base/media`。`runRestoolCompile` 只把 `resources.index` 拷进 `assets/entry/`，然后删掉 `.restool-work`。restool 实际会在工作目录写出 `resources/base|en_US|zh_CN/media/icon.png`，这些文件被删掉。index 仍引用 `en_US`、`zh_CN` 的图标路径，包里只有 `assets/entry/resources/base/media/icon.png`。
2. **`labelId` / `iconId` 不是从 restool 的表来的。** `collectFaResourceTable` 只读 `base`，按名字排序后从 `0x01000000` 自行编号，再写入打包后的 `config.json`。这次 myapp 碰巧和 `ResourceTable.txt` 一致。字符串变多、或 restool 的顺序和排序不一致时，包管理会按错误 id 取文案。`$string` / `$media` 在表里找不到时，现在是悄悄不写 id；没有 `labelId` 时 Linux 包管理把安装判为 label 解析失败。
3. **页面 `i18n` 没有打包期校验。** 文件名、缺省语言、各语言 key 集合都只靠工程自己写对。CopyPlugin 会原样带上 `zh_CN.json`、`zh-Hans-CN.json` 这种运行时不会读的文件。`en-US.json` 缺失也不会让打包失败。
4. **缺省图标只注入到已暂存的 HAP，不进入 restool 输入。** `ensureDefaultLauncherIcon` 在 `assets/<module>/resources/base/media` 补 `icon.png`。源码没有 `icon` 时，index 里没有这条媒体，`iconId` 也可能没有。myapp 自己有图标，这次不受影响。

不在这次改动里做的事：

- 不把 `i18n/zh-CN.json` 的 `strings.app_name` 写进 `string.json`，也不反向拷贝。
- 不改 JS 目录的选取规则。当前是 ability 的 `srcPath`，没有则用 ability 名；myapp 没有 `srcPath`，`js.name` 又是 `default`，和运行时目录一致。hellolite 金样是 `srcPath=MainAbility`、`js.name=MyMainAbility`，目录是 `assets/js/MainAbility/`，维持金样。
- 不为 `$tc` 增加打包。`reqPermissions[].reason` 不新增 `reasonId`（规范没有要求这个字段）；引用的 `$string:` 名字必须在 `base` 里存在，否则打包失败。
- 不改工程模板。`base` 已有全部字符串时，语言目录只是覆盖项；模板不必为了打包去生成 `zh_CN`。

涉及文件：

- `packages/build/src/lite-restool.ts`：保留 restool 的 `resources/` 与 `ResourceTable.txt`，再交给打包。
- `packages/build/src/lite-resources.ts`：用 ResourceTable 填 id；暂存全部限定词媒体；缺省图标先进入 restool 能看到的输入。
- `packages/build/src/hap-packer.ts`：在 webpack 产物之后，按规则校验并原样覆盖 `i18n/*.json`。
- `packages/build/src/lite-restool.test.ts`、`lite-resources.test.ts`，以及一个新的页面 i18n 校验测试。
- `packages/build/test/fixtures/restool-shim/restool.cjs`：除金样 index 外，把调用方输入里的 `resources/<限定词>/media` 抄到输出，便于断言没有丢文件。hellolite 金样字节对比保持不变。

## 3. 架构与详细设计

### 3.1 安装期资源

restool 仍用源码 `config.json`（保留 `$string:` / `$media:`）和完整 `src/main`。

restool 成功后：

1. 读取 `.restool-work/ResourceTable.txt`。每行 `string <name> 0x........` 或 `media <name> 0x........`。空文件或无法解析则 `BLD-FAILED`。
2. 将 `.restool-work/resources.index` 放到 `assets/<moduleName>/resources.index`。
3. 若存在 `.restool-work/resources/`，整树覆盖到 `assets/<moduleName>/resources/`。这样 index 里的 `entry/resources/zh_CN/media/icon.png` 对应包内 `assets/entry/resources/zh_CN/media/icon.png`。
4. 然后删除 `.restool-work`。
5. 不再事先只拷 `base/media`。媒体以 restool 输出为准。

`labelId` / `iconId` / `descriptionId` 只从这张表查。页面 ability 的 `label` 以 `$string:` 开头时，表里没有这个名字就失败，不许省略 `labelId`。`icon` 以 `$media:` 开头时同样处理。字面量 label / 显式图标路径保持现状，不改写成引用。

缺省图标：源码 `base/media` 没有名为 `icon` 的文件时，把内置 `icon.png` 放进 restool 的输入副本（临时目录，不改用户源码），`-i` 指向这份副本。这样 index、媒体文件和 `iconId` 来自同一次编译。用户已有图标时不替换。

`base/element/string.json` 必须包含语言目录里出现的每个 `name`。语言目录多出来的名字直接失败，避免 restool 编号和「base 才是全集」不一致。

### 3.2 页面文案

webpack 之后，从 `src/main/js/<实际打包目录>/i18n/` 再拷一次 JSON 到 `assets/js/<同一目录>/i18n/`，覆盖 CopyPlugin 的结果，保证是源码字节。

校验失败即 `BLD-FAILED`，不改名、不合并：

- 必须有 `en-US.json`。
- 文件名只允许 `语言-地区.json`：语言 2 到 3 个小写字母，地区 2 个大写字母或 3 个数字，中间一个连字符。拒绝 `zh_CN.json`、`zh-Hans-CN.json`。
- 每个文件是 JSON 对象，叶子是字符串。
- 各文件的点号 key 集合相同。
- 不生成、不检查 `$tc`。

`<实际打包目录>` 继续用现有 `jsSrcPath`（myapp 为 `default`）。

### 3.3 边界

- restool 工作目录没有 `resources/`（只有 index、没有媒体）时允许，不制造空目录。
- 金样 hellolite 的 index 字节、`assets/js/MainAbility/` 路径、`labelId` / `iconId` 数值保持与 DevEco 金样一致。shim 继续回放金样 index；另外把输入中的媒体树抄到输出，避免新逻辑把金样图标弄丢。
- CI shim 的 `ResourceTable.txt` 已是 `string` / `media` 行，解析逻辑与真 restool 5.009 相同。

## 4. 分步实施清单

1. `packages/build/src/lite-restool.ts`：解析 `ResourceTable.txt`；把 `resources/` 与 `resources.index` 一并安装到 `assets/<module>/`；返回资源表。
2. `packages/build/src/lite-resources.ts`：`enrichPackagedConfig` 改用该表；`$string` / `$media` 解析失败则抛错；缺省图标进入 restool 输入；校验语言目录的 string 名字都在 `base`。
3. `packages/build/src/hap-packer.ts`：按上面的顺序调用；webpack 暂存后校验并覆盖页面 `i18n`。
4. `packages/build/test/fixtures/restool-shim/restool.cjs`：回放金样 index 的同时拷贝输入媒体树。
5. 补测试：限定词媒体被保留；错误 id 不再自行编号；缺 `labelId` 的引用失败；非法 i18n 文件名、缺 `en-US.json`、key 不一致失败；合法 `en-US.json` / `zh-CN.json` 原样进入暂存目录。
6. 跑 `packages/build` 的现有单测和 `hap-gold.test.ts`。不在这一步改 myapp 源码。

## 5. 测试与验证方案

- 单元测试覆盖第 5 步的失败与成功路径。金样 HAP 路径集合和 `resources.index` 字节不变。
- 用当前 myapp 再打一次包后检查 zip：
  - `config.json` 仍是 `$string:app_name` + `labelId`，`$media:icon` + `iconId`。
  - `resources.index` 同时含 `My App`、`我的应用`、`en_US`、`zh_CN`。
  - 三个 `assets/entry/resources/<base|en_US|zh_CN>/media/icon.png` 都在。
  - `assets/js/default/i18n/en-US.json` 与 `zh-CN.json` 与源码一致，且没有 `zh_CN.json` 或 `zh-Hans-CN.json`。
