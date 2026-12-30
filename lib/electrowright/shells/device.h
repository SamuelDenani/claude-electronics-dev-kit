#pragma once

/* One line makes a device's program: `EW_DEVICE(MyDevice)`. The target picks the shell. */

#ifdef __wasm__
#include "wasm.h"
#define EW_DEVICE(Type) EW_WASM_DEVICE(Type)
#else
#include "host.h"
#define EW_DEVICE(Type) EW_HOST_DEVICE(Type)
#endif
