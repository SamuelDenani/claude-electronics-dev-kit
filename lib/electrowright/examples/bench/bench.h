#pragma once

/*
 * The bench's demo: a button turns the LED on and off, the potentiometer past the middle closes the relay, and a
 * LED forgotten on goes off by itself after ten minutes. The button pulls D2 to GND and the relay module closes
 * on a low level, as the common ones do.
 */

#include "electrowright.h"

class BenchDemo : public ew::Device {
 public:
  enum : uint8_t { kLed, kButton, kRelay, kPot };

  BenchDemo() : ew::Device({"bench", "bench", "esp8266-nodemcu", "1.0.0"}, kPins, 4) {}

 protected:
  void onBoot(const ew::SavedState& saved) override {
    (void)saved;
    held_ = stable_ = false;
    since_ = litAt_ = now();
  }

  void onInput(uint8_t pin, float value) override {
    if (pin == kButton) {
      held_ = value < 0.5f;
      since_ = now();
    } else if (pin == kPot) {
      // Two thresholds, so a knob left near the middle does not chatter the relay.
      if (value >= kOn) set(kRelay, 0);
      else if (value <= kOff) set(kRelay, 1);
    }
  }

  void onTick() override {
    if (held_ != stable_ && now() - since_ >= kDebounceMs) {
      stable_ = held_;
      if (stable_) {
        set(kLed, value(kLed) == 0 ? 1 : 0);
        litAt_ = now();
      }
    }
    if (value(kLed) != 0 && now() - litAt_ >= kForgottenMs) set(kLed, 0);
  }

 private:
  static constexpr uint32_t kDebounceMs = 30;
  static constexpr uint32_t kForgottenMs = 10u * 60u * 1000u;
  static constexpr float kOn = 600;
  static constexpr float kOff = 400;
  static constexpr ew::Pin kPins[4] = {
      {"D1", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"D2", ew::Dir::In, ew::Signal::Digital, 0, 0},
      {"D5", ew::Dir::Out, ew::Signal::Digital, 1, 0},
      {"A0", ew::Dir::In, ew::Signal::Analog, 0, 16},
  };

  bool held_ = false;
  bool stable_ = false;
  uint32_t since_ = 0;
  uint32_t litAt_ = 0;
};
