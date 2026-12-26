#ifndef ARCADE_SRTP_BRIDGE_H
#define ARCADE_SRTP_BRIDGE_H

#include <stdint.h>

/// libSRTP 薄封装：与安卓端 `arcade_psp_srtp` 使用同一策略
/// （AES_CM_128_HMAC_SHA1_80，30 字节 master key = 16 字节 key + 14 字节 salt）。
/// 未链接 libsrtp 时所有入口返回负值，Swift 侧据此把投屏标为不可用。

int arcade_srtp_ready(void);

/// inbound=0 发送方向（保护），inbound=1 接收方向（解保护）。
int arcade_srtp_open(void **out, const uint8_t *master_key, int inbound);

/// 就地加密/解密。返回新的包长度，负值表示失败。
int arcade_srtp_protect(void *context, uint8_t *buffer, int length, int rtcp);
int arcade_srtp_unprotect(void *context, uint8_t *buffer, int length, int rtcp);

void arcade_srtp_close(void *context);

#endif
