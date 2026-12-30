#include "../porch-light/porch_light.h"

/** The next version, with its rule broken on purpose: it goes off after twelve minutes instead of ten. */
class Light : public PorchLight {
 public:
  Light() : PorchLight("1.1.0", 12u * 60u * 1000u) {}
};

EW_DEVICE(Light)
