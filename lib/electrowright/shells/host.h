#pragma once

/*
 * The shell for a computer: the device driven by a script on standard input, one call per line, its effects on
 * standard output. It is how the same rules are compared with their WebAssembly build.
 *
 *   boot <boots> <now>
 *   pin <name> <value> <now>
 *   command <name> <value> <now>
 *   link up|down <now>
 *   message <topic> <retained 0|1> <now> <payload>
 *   tick <now>
 *
 *   set <pin> <value>
 *   publish <topic> <qos> <retain> <payload>
 *   save <boots> <saved bytes in hex>
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "electrowright.h"
#include "ew_json.h"

namespace ew {
namespace host {

inline void drain(Device& device, SavedState& flash) {
  Effect effect;
  while (device.next(effect)) {
    if (effect.type == Effect::Type::SetPin) {
      char value[24];
      formatNumber(effect.value, value);
      printf("set %s %s\n", device.pin(effect.pin).name, value);
    } else if (effect.type == Effect::Type::Publish) {
      printf("publish %s %d %d %s\n", effect.topic, effect.qos, effect.retain ? 1 : 0, effect.payload);
    } else {
      flash = *effect.saved;
      printf("save %lu ", static_cast<unsigned long>(flash.boot));
      for (uint8_t i = 0; i < flash.length; i++) printf("%02x", flash.data[i]);
      printf("\n");
    }
  }
}

inline uint8_t pinNamed(const Device& device, const char* name) {
  for (uint8_t i = 0; i < device.pinCount(); i++) {
    if (equal(device.pin(i).name, name)) return i;
  }
  fprintf(stderr, "no pin %s\n", name);
  exit(2);
}

inline int run(Device& device) {
  static char line[4096];
  // Stays from one `boot` line to the next, as flash does.
  SavedState flash{};
  while (fgets(line, sizeof line, stdin)) {
    line[strcspn(line, "\r\n")] = 0;
    char* rest = line;
    const auto word = [&rest]() -> char* {
      while (*rest == ' ') rest++;
      char* from = rest;
      while (*rest && *rest != ' ') rest++;
      if (*rest) *rest++ = 0;
      return from;
    };
    const auto number = [&word]() { return static_cast<uint32_t>(strtoul(word(), nullptr, 10)); };
    const char* call = word();
    if (!*call) continue;
    if (equal(call, "boot")) {
      const uint32_t boots = number();
      if (boots) flash.boot = boots;
      device.boot(flash, number());
    } else if (equal(call, "pin")) {
      const uint8_t pin = pinNamed(device, word());
      const float value = strtof(word(), nullptr);
      device.input(Event::reading(pin, value), number());
    } else if (equal(call, "command")) {
      const char* name = word();
      const char* value = word();
      device.input(Event::command(name, value), number());
    } else if (equal(call, "link")) {
      const bool up = equal(word(), "up");
      device.input(Event::link(up), number());
    } else if (equal(call, "message")) {
      const char* topic = word();
      const bool retained = number() != 0;
      const uint32_t now = number();
      device.input(Event::message(topic, rest, strlen(rest), retained), now);
    } else if (equal(call, "tick")) {
      device.tick(number());
    } else {
      fprintf(stderr, "unknown call %s\n", call);
      return 2;
    }
    drain(device, flash);
  }
  return 0;
}

}  // namespace host
}  // namespace ew

#define EW_HOST_DEVICE(Type) \
  int main() {               \
    static Type device;      \
    return ew::host::run(device); \
  }
