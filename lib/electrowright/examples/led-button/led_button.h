#pragma once

/* A button that turns a LED on and off. The LED comes back as it was after a power cut. */

#include "electrowright.h"

class LedButton : public ew::Device {
 public:
  enum : uint8_t { kLed, kButton };

  LedButton() : ew::Device({"led-button", "led-button", "esp8266-nodemcu", "1.0.0"}, kPins, 2) {}

 protected:
  void onBoot(const ew::SavedState& saved) override {
    held_ = false;
    since_ = now();
    stable_ = false;
    if (saved.length && saved.data[0]) set(kLed, 1);
  }

  void onInput(uint8_t pin, float value) override {
    if (pin != kButton) return;
    held_ = value >= 0.5f;
    since_ = now();
  }

  /** The command "led" takes "on" or "off". */
  void onCommand(const char* name, const char* value) override {
    if (name[0] == 'l' && name[1] == 'e' && name[2] == 'd' && !name[3]) show(value[0] == 'o' && value[1] == 'n');
  }

  void onTick() override {
    // A contact bounces: only a level that held for a moment counts.
    if (held_ == stable_ || now() - since_ < kDebounceMs) return;
    stable_ = held_;
    if (stable_) show(value(kLed) == 0);
  }

 private:
  static constexpr uint32_t kDebounceMs = 30;
  static constexpr ew::Pin kPins[2] = {
      {"D1", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"D2", ew::Dir::In, ew::Signal::Digital, 0, 0},
  };

  void show(bool on) {
    set(kLed, on ? 1 : 0);
    const uint8_t kept = on ? 1 : 0;
    save(&kept, 1);
  }

  bool held_ = false;
  bool stable_ = false;
  uint32_t since_ = 0;
};
