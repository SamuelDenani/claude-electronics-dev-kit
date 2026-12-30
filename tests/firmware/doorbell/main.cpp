// An invented doorbell: D2 is its button, D1 the bell. It also has two exports of its own.
#include "device.h"

class Doorbell : public ew::Device {
 public:
  Doorbell() : ew::Device({"doorbell", "doorbell", "esp32-c3", "1.0.0"}, kPins, 2) {}
  int rings() const { return rings_; }

 protected:
  void onInput(uint8_t pin, float value) override {
    if (pin != 1) return;
    set(0, value);
    if (value != 0) rings_++;
  }

 private:
  static constexpr ew::Pin kPins[2] = {
      {"D1", ew::Dir::Out, ew::Signal::Digital, 0, 0},
      {"D2", ew::Dir::In, ew::Signal::Digital, 0, 0},
  };
  int rings_ = 0;
};

EW_DEVICE(Doorbell)

EW_EXPORT(doorbell_rings) int doorbell_rings() { return device.rings(); }

/** Presses the button as a shell with no room to send would, and says how many messages came out: none may. */
EW_EXPORT(doorbell_press_unsent) int doorbell_press_unsent(uint32_t now) {
  int sent = 0;
  device.input(ew::Event::reading(1, 1), now);
  while (device.next(effect, false)) sent += effect.type == ew::Effect::Type::Publish;
  return sent;
}
