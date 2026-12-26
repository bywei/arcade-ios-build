#import "SrtpBridge.h"

#include <string.h>

#if __has_include(<srtp2/srtp.h>)
#include <srtp2/srtp.h>
#define ARCADE_HAVE_SRTP 1
#else
#define ARCADE_HAVE_SRTP 0
#endif

int arcade_srtp_ready(void) {
#if ARCADE_HAVE_SRTP
    static int initialized = 0;
    if (!initialized) {
        if (srtp_init() != srtp_err_status_ok) return 0;
        initialized = 1;
    }
    return 1;
#else
    return 0;
#endif
}

int arcade_srtp_open(void** out, const uint8_t* master_key, int inbound) {
#if ARCADE_HAVE_SRTP
    if (!out || !master_key) return -1;
    if (!arcade_srtp_ready()) return -1;

    srtp_policy_t policy;
    memset(&policy, 0, sizeof(policy));
    srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtp);
    srtp_crypto_policy_set_aes_cm_128_hmac_sha1_80(&policy.rtcp);
    policy.ssrc.type = inbound ? ssrc_any_inbound : ssrc_any_outbound;
    policy.ssrc.value = 0;
    policy.key = (uint8_t*)master_key;
    policy.window_size = 128;
    policy.allow_repeat_tx = 0;
    policy.next = NULL;

    srtp_t session = NULL;
    if (srtp_create(&session, &policy) != srtp_err_status_ok) return -2;
    *out = (void*)session;
    return 0;
#else
    (void)out; (void)master_key; (void)inbound;
    return -3;
#endif
}

int arcade_srtp_protect(void* context, uint8_t* buffer, int length, int rtcp) {
#if ARCADE_HAVE_SRTP
    if (!context || !buffer || length <= 0) return -1;
    int size = length;
    srtp_err_status_t status = rtcp
        ? srtp_protect_rtcp((srtp_t)context, buffer, &size)
        : srtp_protect((srtp_t)context, buffer, &size);
    return status == srtp_err_status_ok ? size : -2;
#else
    (void)context; (void)buffer; (void)length; (void)rtcp;
    return -3;
#endif
}

int arcade_srtp_unprotect(void* context, uint8_t* buffer, int length, int rtcp) {
#if ARCADE_HAVE_SRTP
    if (!context || !buffer || length <= 0) return -1;
    int size = length;
    srtp_err_status_t status = rtcp
        ? srtp_unprotect_rtcp((srtp_t)context, buffer, &size)
        : srtp_unprotect((srtp_t)context, buffer, &size);
    return status == srtp_err_status_ok ? size : -2;
#else
    (void)context; (void)buffer; (void)length; (void)rtcp;
    return -3;
#endif
}

void arcade_srtp_close(void* context) {
#if ARCADE_HAVE_SRTP
    if (context) srtp_dealloc((srtp_t)context);
#else
    (void)context;
#endif
}
