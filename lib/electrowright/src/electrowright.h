#pragma once

/*
 * The rules of a device, without its hardware. A shell feeds `Event`s in and carries out the `Effect`s that come
 * out: on the board it reads pins, network and flash; on the bench the parts of the scene and a virtual clock.
 *
 * C++17. No Arduino, no heap, no clock of its own, no network. docs/firmware.md says the same in words.
 */

#include <stddef.h>
#include <stdint.h>

namespace ew {

constexpr uint8_t kProtocol = 1;
constexpr uint8_t kMaxPins = 24;
constexpr uint8_t kMaxSaved = 32;
/** Events waiting for the network. Enough for one state of every pin and what an outage piles up. */
constexpr uint8_t kQueue = 64;
constexpr uint8_t kCommandSlots = 4;
constexpr uint32_t kSampleEveryMs = 60000;
/** An analog input with a `step` reports a change at most this often. */
constexpr uint32_t kReportEveryMs = 1000;
constexpr uint32_t kLiveEveryMs = 100;
/** While watched, every pin is told this often, so a quiet board does not look gone. */
constexpr uint32_t kBeatEveryMs = 10000;
/** Keeps a `live` message under the 1024 bytes of the protocol. */
constexpr uint8_t kLiveSamples = 16;
/** The largest message of the protocol, `hello`. */
constexpr size_t kPayload = 2048;

enum class Dir : uint8_t { In, Out };
enum class Signal : uint8_t { Digital, Analog };

struct Pin {
  /** As printed on the board: "D1", "A0". 1 to 16 characters. */
  const char* name;
  Dir dir;
  Signal signal;
  /** Outputs: the value at boot, the one that does no harm. */
  float safe;
  /** Analog inputs: also report when the value moved this much. 0 leaves only the sample of each minute. */
  float step;
};

/** Printable ASCII, up to 32 characters each. `id` follows the topic rule of docs/protocol.md. */
struct Identity {
  const char* id;
  const char* kind;
  const char* board;
  const char* firmware;
};

/** What the shell keeps in flash and hands back at the next boot. */
struct SavedState {
  /** How many times the board has booted. */
  uint32_t boot;
  uint8_t length;
  uint8_t data[kMaxSaved];
};

struct Event {
  enum class Type : uint8_t { Pin, Command, Link, Message };
  Type type;
  /** Pin: the index in the table, and what was read. */
  uint8_t pin;
  float value;
  /** Command: from the product's own channel. */
  const char* name;
  const char* text;
  /** Link: the broker is reachable. */
  bool up;
  /** Message: an MQTT message on one of this device's `ew/<id>/...` topics. */
  const char* topic;
  const char* payload;
  size_t length;
  bool retained;

  static Event reading(uint8_t pin, float value);
  static Event command(const char* name, const char* text);
  static Event link(bool up);
  static Event message(const char* topic, const char* payload, size_t length, bool retained);
};

/** Pointers are good until the next call on the device. */
struct Effect {
  enum class Type : uint8_t { SetPin, Publish, Save };
  Type type;
  uint8_t pin;
  float value;
  const char* topic;
  const char* payload;
  size_t length;
  uint8_t qos;
  bool retain;
  const SavedState* saved;
};

/**
 * A product derives from this and writes its rules in the `on...` methods. The shell calls `boot` once, then
 * `input` and `tick`, and after each call takes every effect with `next`.
 */
class Device {
 public:
  Device(const Identity& identity, const Pin* pins, uint8_t count);

  /** Before `boot`, when the id comes from the board's registration. */
  void setId(const char* id);
  void boot(const SavedState& saved, uint32_t now);
  void input(const Event& event, uint32_t now);
  void tick(uint32_t now);
  /**
   * Pins first, then what to save, then what to publish: telling never delays doing. A shell with no room to send
   * passes `publish` false, and the messages wait in the queue.
   */
  bool next(Effect& effect, bool publish = true);

  const Identity& identity() const { return identity_; }
  uint8_t pinCount() const { return count_; }
  const Pin& pin(uint8_t index) const { return pins_[index]; }
  float value(uint8_t index) const { return index < count_ ? value_[index] : 0; }
  /** False until an input has been read once. */
  bool known(uint8_t index) const { return index < count_ && known_[index]; }

 protected:
  ~Device() = default;

  virtual void onBoot(const SavedState& saved) { (void)saved; }
  /** An input changed, or was read for the first time. */
  virtual void onInput(uint8_t pin, float value) { (void)pin, (void)value; }
  virtual void onCommand(const char* name, const char* value) { (void)name, (void)value; }
  virtual void onTick() {}

  uint32_t now() const { return now_; }
  bool linked() const { return linked_; }
  /** Commands an output. It is what the board commands, not a measurement. */
  void set(uint8_t pin, float value);
  /** Keeps up to `kMaxSaved` bytes across boots. */
  void save(const uint8_t* data, uint8_t length);

 private:
  enum class Kind : uint8_t { Boot, Pin, Command, Link };
  struct Record {
    uint32_t seq;
    uint32_t t;
    float value;
    Kind kind;
    /** Pin: its index. Command: its slot. Link: 1 when up. */
    uint8_t arg;
    /** A sample may be lost before anything else. */
    bool sample;
  };
  struct Command {
    char name[33];
    char value[65];
  };

  void push(Kind kind, uint8_t arg, float value = 0, bool sample = false);
  void remove(uint8_t index);
  void report(uint8_t pin, bool sample);
  void command(const char* name, const char* text);
  void link(bool up);
  void message(const Event& event);
  void beat();
  /** Whether this pin goes in the next `live`. */
  bool telling(uint8_t pin) const;
  bool liveDue() const;
  void writeTopic(const char* suffix);
  void writeHello();
  void writeEvent(const Record& record);
  void writeLive();

  Identity identity_;
  const Pin* pins_;
  uint8_t count_;

  float value_[kMaxPins];
  bool known_[kMaxPins];
  float reported_[kMaxPins];
  uint32_t reportedAt_[kMaxPins];
  float lived_[kMaxPins];
  bool livedKnown_[kMaxPins];

  /** Outputs still to be written, in the order they were last set. */
  uint8_t pending_[kMaxPins];
  uint8_t pendingCount_;

  Record queue_[kQueue];
  uint8_t queued_;
  Command commands_[kCommandSlots];
  uint8_t slot_;

  SavedState saved_;
  bool savePending_;
  uint32_t now_;
  uint32_t seq_;
  bool linked_;
  bool helloPending_;
  bool watching_;
  uint32_t watchUntil_;
  uint32_t liveAt_;
  /** One bit per pin still to be told by the running beat. */
  uint32_t beat_;
  uint32_t beatAt_;

  char topic_[64];
  char payload_[kPayload];
  size_t length_;
};

}  // namespace ew
