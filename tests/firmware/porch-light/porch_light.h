#pragma once

/*
 * An invented porch light. D2 is a button that turns the lamp on D1 on and off, the command "lamp" does the same,
 * and a lamp left on goes off by itself. A0 is a light sensor: in the dark the relay on D5 closes.
 */

#include "device.h"

class PorchLight : public ew::Device {
 public:
  PorchLight(const char* version, uint32_t forgottenMs)
      : ew::Device({"porch-light", "porch-light", "esp32-c3", version}, kPins, 4), forgottenMs_(forgottenMs) {}

 protected:
  void onBoot(const ew::SavedState&) override { since_ = litAt_ = now(); }

  void onInput(uint8_t pin, float value) override {
    if (pin == kButton) {
      held_ = value < 0.5f;
      since_ = now();
    } else if (pin == kSensor) {
      if (value <= 300) set(kRelay, 1);
      else if (value >= 400) set(kRelay, 0);
    }
  }

  void onCommand(const char* name, const char* value) override {
    if (name[0] == 'l') show(value[0] == 'o' && value[1] == 'n');
  }

  void onTick() override {
    if (held_ != stable_ && now() - since_ >= 30) {
      stable_ = held_;
      if (stable_) show(value(kLamp) == 0);
    }
    if (value(kLamp) != 0 && now() - litAt_ >= forgottenMs_) show(false);
  }

 private:
  enum : uint8_t { kLamp, kButton, kRelay, kSensor };
  static constexpr ew::Pin kPins[4] = {
      {"D1", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"D2", ew::Dir::In, ew::Signal::Digital, 0, 0},
      {"D5", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"A0", ew::Dir::In, ew::Signal::Analog, 0, 16},
  };

  void show(bool on) {
    set(kLamp, on ? 1 : 0);
    litAt_ = now();
  }

  uint32_t forgottenMs_;
  bool held_ = false;
  bool stable_ = false;
  uint32_t since_ = 0;
  uint32_t litAt_ = 0;
};
