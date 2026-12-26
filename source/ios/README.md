# iOS 工程（Arcade）

iPhone / iPad 游戏厅的原生宿主。共享大厅来自 `source/app/src/main/assets/`，构建时拷入 bundle，不维护第二份。

## 目录

| 路径 | 作用 |
| --- | --- |
| `App/` | SwiftUI 外壳：启动、根视图、游戏运行页（Metal + 触屏手柄 + 暂停菜单） |
| `Bridge/` | 同步桥 `SyncBridge`、`prompt` 桥、`NativeArcade.js` 兼容层、资源 scheme、能力表、文件选择器、错误码 |
| `Store/` | SQLite 游戏库、存档、导入、沙箱路径、资源包下载与 ZIP 解包（`ResourceService`、`ZipArchive`） |
| `Engine/` | libretro 核心宿主（dlsym 前缀符号、core options）、Metal 呈现、音频输出、运行会话、街机金手指库（`ArcadeCheats`） |
| `Cores/` | 核心静态库与 `CORES.lock.json`、`LinkerFlags.xcconfig`（由脚本生成） |
| `Resources/` | `Info.plist`、`ExportOptions.plist`、构建生成的 `web/` |
| `contracts/bridge-contract.json` | 桥接口契约，JS 与 Swift 共用 |
| `COVERAGE.md` | 91 个 `native.*` 方法的实现/空实现逐项对照 |
| `project.yml` | XcodeGen 工程描述（不手写 pbxproj） |

## 当前实现状态

已落地（不依赖 Mac 即可审查）：

- 工程描述、Info.plist、导出配置；`xcodegen generate` 后可在 Xcode 打开。
- 桥：`arcade://` 资源 scheme、`WKScriptMessageHandlerWithReply` 路由、requestId/错误码、进度事件 `window.__arcadeEvent`。
- 同步桥：大厅脚本按 Android 习惯同步取结果，iOS 用 `window.prompt` + `WKUIDelegate` 同步返回，避免改数百处调用点。
- 兼容层：`window.NativeArcade` 覆盖前端实际调用的 91 个方法（`source/tests/NativeArcadeShimTest.js` 校验），布尔/数值语义与 Android 对齐；`readStore/writeStore/listStoreKeys/readAsset/readGameLibrary/deleteGame/deleteGameSaves/deviceInfo/inputCapabilities/controllerSnapshot` 为真实实现。
- 库：SQLite 建表与分页查询、重复检测、收藏、删除。
- 导入：流式复制、SHA-256、按扩展名识别平台、空间预检、staging 清理。
- 存档：槽 0–5 原子写入、退出档轮换、备份导出/导入（目录 + manifest）、电池存档 `battery.srm`。
- 引擎：libretro 核心加载（16 个前缀）、core options（`SET_VARIABLES/GET_VARIABLE/GET_VARIABLE_UPDATE`，支持 FBNeo 单条老式调用）、视频帧转换（1555/565/8888 → BGRA）、Metal 纹理呈现、AVAudioEngine 环形缓冲、触屏手柄（十字键/ABXY/肩键/START/SELECT）、暂停菜单存档读档重置、退出存档写槽 4。
- 街机金手指：`cheat.dat` 装到 `Library/fbneo/cheats/`，条目从核心 `fbneo-cheat-*` option 读出，开关写回 option 并置更新标记；状态回推 `supported/installed/requiresRestart`。
- 在线资源：随包索引 → `URLSession` 下载（进度、取消）→ 字节数/SHA-256 校验 → 自写 ZIP 解包（store+deflate，`import zlib`）→ `ImportService` 逐个入库；`cheat.dat` 自动安装，其余文件落 `Library/bios`；`onlineResource*` 回调与页面一致。
- 核心构建清单：`source/scripts/ios-cores.py --plan|--verify`，生成链接参数；缺库时入口按 `missing` 隐藏。
- 构建脚本：`source/scripts/build-ios.py`（Windows 可 `--prepare-only`，编译需 macOS）。
- 契约测试：`node source/tests/BridgeContractTest.js`、`node source/tests/NativeArcadeShimTest.js`。

未落地 / 待 Mac 验证：

- 首次 `xcodebuild` 编译（Swift 代码尚未经过编译器）。
- 大厅启动游戏的原生入口：`SyncBridge` 暴露 `launchGame(hash)` / `stopGame()`，需前端在“开始游戏”处调用（当前 Android 走 `native-nes.js` 自绘，iOS 用原生全屏页）。
- 账号云存档、联机与虚拟手柄（需要服务端增加 iOS 平台支持与平台标识，见评估文档 §8）。
- 金手指库下载（签名索引 + 票据链路）尚未接；街机金手指目前从在线资源包里的 `cheat.dat` 安装。
- 远程资源索引：当前读随包 `online-resources-preview.json`，远程索引服务接入后替换 `SyncBridge.sendOnlineIndex()`。
- PSP 核心（PPSSPP 静态库）与 PS1 核心需在 macOS 上交叉编译后放入 `Cores/`。

## 构建

```bash
# 1. 准备共享资源（Windows / macOS 均可）
python source/scripts/build-ios.py --prepare-only

# 2. 生成核心清单（可选；已就绪的 .a 会自动写入链接参数）
python source/scripts/ios-cores.py --plan

# 3. macOS：生成工程并编译（需要 Xcode + xcodegen）
brew install xcodegen
python source/scripts/build-ios.py --team <TEAM_ID> --version 3.2.4
```

产物：`artifacts/builds/ios/<version>/<时间>/export/*.ipa` 与 `report.json`。
IPA 交由 IPA口袋（`apple-ipa-pocket`）签名安装与续签，本工程不做签名。

## 桥接口约定

异步契约（新代码优先）：

```js
const reply = await window.webkit.messageHandlers.arcade.postMessage({
  requestId: "r1",
  method: "library.query",
  payload: { filter: "all", search: "", platform: "", offset: 0, limit: 60 }
});
// { requestId, ok, result } 或 { requestId, ok:false, error:{code,message,hint} }
```

同步兼容层（现有大厅脚本）：

```js
native.readStore("prefs");           // → JSON 字符串
native.pspAvailable();               // → false（真布尔）
native.launchGame(hash);             // → true，原生全屏启动
```

- 方法名与错误码以 `contracts/bridge-contract.json` 为准，新增方法先改契约再改代码。
- 长任务通过 `window.__arcadeEvent({type,id,done,total,message})` 推进度。
- 资源路径只走资源 ID，不向 JS 暴露任意文件 URL。

## 已知限制

- 未在 Xcode 编译过：本仓库当前开发机为 Windows，Swift 代码需要在 Mac 上首次编译验证。
- 核心尚未编入；`CoreRegistry` 会如实返回 `missing`，`game.start` 回 `CORE_UNAVAILABLE`。
- 联机、云存档、金手指库下载等方法仍为安全空实现，`Capabilities.features` 已把它们标成 `false`，界面走“当前版本不支持”的分支，不会崩溃。
