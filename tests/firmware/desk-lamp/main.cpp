// The invented desk lamp of protocol/examples: D2 is a wall switch, D1 the lamp, A0 a light sensor.
#include "device.h"

class DeskLamp : public ew::Device {
 public:
  DeskLamp() : ew::Device({"desk-lamp", "desk-lamp", "esp32-c3", "1.3.0"}, kPins, 3) {}

 protected:
  void onInput(uint8_t pin, float value) override {
    if (pin == 1) set(0, value);
  }

 private:
  static constexpr ew::Pin kPins[3] = {
      {"D1", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"D2", ew::Dir::In, ew::Signal::Digital, 0, 0},
      {"A0", ew::Dir::In, ew::Signal::Analog, 0, 16},
  };
};

EW_DEVICE(DeskLamp)
