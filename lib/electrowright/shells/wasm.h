#pragma once

/*
 * The shell for the bench and the server: the device as a WebAssembly module with no imports, so it can reach
 * neither files nor network. src/core/firmware.ts is the other side. Change both together, and `kAbi` with them.
 */

#include "electrowright.h"

namespace ew {
namespace wasm {

constexpr int kAbi = 1;
constexpr size_t kIo = 2048;

}  // namespace wasm
}  // namespace ew

extern "C" void __wasm_call_ctors();

#define EW_EXPORT(name) extern "C" __attribute__((export_name(#name)))

#define EW_WASM_DEVICE(Type)                                                                                      \
  namespace {                                                                                                     \
  Type device;                                                                                                    \
  ew::Effect effect;                                                                                              \
  char io[ew::wasm::kIo];                                                                                         \
  }                                                                                                               \
  EW_EXPORT(ew_init) void ew_init() {                                                                             \
    static bool done = false;                                                                                     \
    if (!done) __wasm_call_ctors(), done = true;                                                                  \
  }                                                                                                               \
  EW_EXPORT(ew_abi) int ew_abi() { return ew::wasm::kAbi; }                                                       \
  EW_EXPORT(ew_io) char* ew_io() { return io; }                                                                   \
  EW_EXPORT(ew_io_size) int ew_io_size() { return static_cast<int>(sizeof io); }                                  \
  EW_EXPORT(ew_id) const char* ew_id() { return device.identity().id; }                                           \
  EW_EXPORT(ew_kind) const char* ew_kind() { return device.identity().kind; }                                     \
  EW_EXPORT(ew_board) const char* ew_board() { return device.identity().board; }                                  \
  EW_EXPORT(ew_firmware) const char* ew_firmware() { return device.identity().firmware; }                         \
  EW_EXPORT(ew_pin_count) int ew_pin_count() { return device.pinCount(); }                                        \
  EW_EXPORT(ew_pin_name) const char* ew_pin_name(int i) { return device.pin(static_cast<uint8_t>(i)).name; }      \
  EW_EXPORT(ew_pin_dir) int ew_pin_dir(int i) { return static_cast<int>(device.pin(static_cast<uint8_t>(i)).dir); } \
  EW_EXPORT(ew_pin_signal) int ew_pin_signal(int i) {                                                             \
    return static_cast<int>(device.pin(static_cast<uint8_t>(i)).signal);                                          \
  }                                                                                                               \
  EW_EXPORT(ew_pin_value) float ew_pin_value(int i) { return device.value(static_cast<uint8_t>(i)); }             \
  /* The saved bytes are in `io`. */                                                                              \
  EW_EXPORT(ew_boot) void ew_boot(uint32_t boots, int length, uint32_t now) {                                     \
    ew::SavedState saved{};                                                                                       \
    saved.boot = boots;                                                                                           \
    saved.length = static_cast<uint8_t>(length < 0 || length > ew::kMaxSaved ? 0 : length);                       \
    for (int i = 0; i < saved.length; i++) saved.data[i] = static_cast<uint8_t>(io[i]);                           \
    device.boot(saved, now);                                                                                      \
  }                                                                                                               \
  EW_EXPORT(ew_pin) void ew_pin(int pin, float value, uint32_t now) {                                             \
    device.input(ew::Event::reading(static_cast<uint8_t>(pin), value), now);                                      \
  }                                                                                                               \
  /* `io` holds the name and the value, each ended by a zero byte. */                                             \
  EW_EXPORT(ew_command) void ew_command(int text, uint32_t now) {                                                 \
    device.input(ew::Event::command(io, io + text), now);                                                         \
  }                                                                                                               \
  EW_EXPORT(ew_link) void ew_link(int up, uint32_t now) { device.input(ew::Event::link(up != 0), now); }          \
  /* `io` holds the topic ended by a zero byte, then the payload. */                                              \
  EW_EXPORT(ew_message) void ew_message(int payload, int length, int retained, uint32_t now) {                    \
    device.input(ew::Event::message(io, io + payload, static_cast<size_t>(length), retained != 0), now);          \
  }                                                                                                               \
  EW_EXPORT(ew_tick) void ew_tick(uint32_t now) { device.tick(now); }                                             \
  /* 0 nothing left, 1 set a pin, 2 publish, 3 save. */                                                           \
  EW_EXPORT(ew_next) int ew_next() {                                                                              \
    return device.next(effect) ? static_cast<int>(effect.type) + 1 : 0;                                           \
  }                                                                                                               \
  EW_EXPORT(ew_effect_pin) int ew_effect_pin() { return effect.pin; }                                             \
  EW_EXPORT(ew_effect_value) float ew_effect_value() { return effect.value; }                                     \
  EW_EXPORT(ew_effect_topic) const char* ew_effect_topic() { return effect.topic; }                               \
  EW_EXPORT(ew_effect_payload) const char* ew_effect_payload() { return effect.payload; }                         \
  EW_EXPORT(ew_effect_length) int ew_effect_length() { return static_cast<int>(effect.length); }                  \
  EW_EXPORT(ew_effect_qos) int ew_effect_qos() { return effect.qos; }                                             \
  EW_EXPORT(ew_effect_retain) int ew_effect_retain() { return effect.retain; }                                    \
  EW_EXPORT(ew_saved_boot) uint32_t ew_saved_boot() { return effect.saved->boot; }                                \
  EW_EXPORT(ew_saved_length) int ew_saved_length() { return effect.saved->length; }                               \
  EW_EXPORT(ew_saved_data) const uint8_t* ew_saved_data() { return effect.saved->data; }
