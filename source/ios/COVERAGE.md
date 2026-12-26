# iOS 桥覆盖表（对照 3.2.4 大厅脚本）

前端实际调用的 91 个 `native.*` 方法由 `Bridge/NativeArcade.js` 全部提供，调用协议统一为：

```
window.prompt('__arcade__' + JSON.stringify({m: 方法名, a: 参数数组}), '')
  → WKUIDelegate → SyncBridge.handle(method:args:) → 字符串
```

`NativeArcadeShimTest` 会扫描 `assets/*.js` 的实际调用点，缺一个就失败。

## 真实实现（本地可验证）

| 分组 | 方法 | 说明 |
| --- | --- | --- |
| 键值存储 | `readStore` `writeStore` `listStoreKeys` | `Library/store/*.json`，原子写 |
| 游戏库 | `readGameLibrary` | SQLite 全量分页；回推 `window.Arcade.libraryChunk(id,json,true)` |
| 资源读取 | `readAsset` | 沙箱内 ROM → base64，供 JSNES 回退路径 |
| 删除 | `deleteGame` `deleteGameSaves` | 删索引 + 文件 / 删存档目录 |
| 导入 | `pickCustomGames` `scanAndImportGames` | 系统文件选择器（多选）→ `ImportService` → `customGameProgress/customGamesResult` |
| 设备 | `deviceInfo` `inputCapabilities` `controllerSnapshot` `keyboardSnapshot` | GameController 实时读取；键盘/触屏恒可用 |
| 空间 | `gameStorageStatus` `importStorageStatus` | 剩余空间，`external=false` |
| 备份 | `prepareBackup` `exportBackup` | 写 `Backups/backup-<时间戳>.json`，回推 `backupPrepared/backupResult` |
| 诊断 | `requestDiagnostics` `copyDiagnostics` | 设备/系统/空间/包名；复制到剪贴板 |
| 启动 | `launchGame` `stopGame` | 原生全屏页；退出回推 `window.ARCADE_IOS_EXIT` |
| 金手指 | `setCheats` | 页面编译好的代码行直接下发核心（`retro_cheat_reset` + 逐条 `retro_cheat_set`），与 Android 同语义；运行中改码即时生效 |
| 街机金手指 | `arcadeCheatList` `arcadeCheatStatus` `setArcadeCheat` | 走 FBNeo core option 通道：核心把 `cheat.dat` 展开成 `fbneo-cheat-*`，开关写 option 并置 `GET_VARIABLE_UPDATE`；状态含 `supported/installed/requiresRestart` |
| 在线资源 | `fetchOnlineResourceIndex` `downloadResourcePack` `importOnlineResourcePack` `cancelResourcePackDownload` `deleteResourcePack` `onlineResourceTaskActive` `cancelGamePackImport` | 随包索引（`online-resources-preview.json`）；`URLSession` 下载 + 字节数/SHA-256 校验；自写 ZIP 解包（store+deflate）→ `ImportService` 逐个入库，`cheat.dat` 落 `Library/fbneo/cheats`；进度回推 `onlineResource*` |
| 读档 | `save.restore`（契约路由） | 交给运行中的核心 `retro_unserialize`，存档不兼容时报 `SAVE_INCOMPATIBLE` |
| 退出 | `finishApp` | 结束进程（与 Android 一致） |
| 开关类 | `setVideoMode` `setKeyboardCapture` `setHoldFastForwardEnabled` `setInputConfig` `configureScreenControls` `configureGameStorage` `clearGameResources` | 原生侧暂不需要，返回 `true` 保证流程继续 |

## 安全空实现（界面走“不支持/稍后”分支，不崩溃）

| 分组 | 方法 | 现状 |
| --- | --- | --- |
| 串流 / PSP | `pspAvailable` `pspStreamAvailable` `pspHasSave` `openPsp` `openPspBackup` `openPspReceiver` `isTelevision` | 恒 `false`（iOS 不做串流，PSP 核心未编入） |
| 金手指库下载 | `cheatLibraryStatus` `queryCheatLibrary` `syncArcadeCheats` `syncCheatLibrary` `scanCheats` | 依赖签名索引的下载链路未接；`syncArcadeCheats` 会明确回推“请从在线资源导入” |
| 在线资源（剩余） | `exportImportedResources` `resourceApiBase` | 未做资源反导出；远程索引服务未接（先读随包索引） |
| 远程目录 | `refreshRemoteCatalog` `refreshRemoteCatalogIfChanged` `refreshVerifiedRemoteCatalog` `readRemoteCatalogChunk` `gameLibraryHealthy` `checkGameInstallations` | 由页面内 `remote-library.js` 走网络；原生只保证不抛错 |
| 更新 / 发布包 | `checkForUpdates` `checkTestVersion` `releaseDownloadState` `requestReleaseDownloadState` `downloadReleaseApk` `installReleaseApk` `markReleaseDownloadRead` | iOS 更新走 IPA口袋，这里恒为空/未下载 |
| 云存档 / 联机 | `setBuddy` `nativeGameControls` `keyboardButton` | 页面内联机逻辑不依赖原生；返回 0/false |
| 备份读取 | `backupExportLocations` `scanBackups` `readBackup` `exportBackupTo` `readAutomaticBackup` `readAutomaticBackupPart` | 暂只支持导出到应用内 |
| 文本输入 | `beginTextInput` `endTextInput` `focusImportControls` | 页面内 DOM 输入可用，原生无需介入 |
| 封面 | `coverUploadStart` `coverUploadStatus` `coverUploadStop` `customCoverIndex` `discardCustomCover` | 自定义封面暂未接 |

## 待 Mac 首编时重点验证

1. `LibretroCore` 的 C 函数指针转换（`retro_set_*`）与 `dlsym` 前缀符号是否被 `-force_load` 正确保留。
2. Metal 纹理格式（BGRA8888）与核心像素格式（1555/565/8888）逐平台是否正确。
3. `prompt` 同步桥在页面高频调用（`readStore`/`writeStore`）下的主线程开销。
4. 存档：原生槽位（`Saves/<hash>/slot*.state`）与页面 `Store` 槽位记录尚未合并，页面读不到原生存档属预期。
5. `Store/ZipArchive.swift` 依赖系统 `zlib`（`import zlib`，工程已带 `-lz`）：确认 SDK 能解析该模块，并跑一次真实资源包解包对拍。
6. `core options`：FBNeo 的 `SET_VARIABLES` 存在“单条、无 NULL 结尾”的老式调用，已按 Android 同样特判；首次跑街机时确认金手指列表能出现在暂停菜单。
