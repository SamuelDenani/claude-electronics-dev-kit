#include "porch_light.h"

/** Goes off after ten minutes. */
class Light : public PorchLight {
 public:
  Light() : PorchLight("1.0.0", 10u * 60u * 1000u) {}
};

EW_DEVICE(Light)
