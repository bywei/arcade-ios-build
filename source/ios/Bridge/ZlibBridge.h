#ifndef ZlibBridge_h
#define ZlibBridge_h

// 让 Swift 直接看到 zlib 的 C 接口，避免依赖 SDK 是否提供 `zlib` 模块。
#include <zlib.h>
// PSP 投屏的媒体加密（libSRTP）。
#include "SrtpBridge.h"

#endif /* ZlibBridge_h */
