// The invented plant pot of protocol/examples: one soil sensor, in percent.
#include "device.h"

class PlantPot : public ew::Device {
 public:
  PlantPot() : ew::Device({"plant-pot", "plant-pot", "esp8266-nodemcu", "0.2.0"}, kPins, 1) {}

 private:
  static constexpr ew::Pin kPins[1] = {{"A0", ew::Dir::In, ew::Signal::Analog, 0, 0}};
};

EW_DEVICE(PlantPot)
