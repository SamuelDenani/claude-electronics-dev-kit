#include "electrowright.h"

#include "ew_json.h"

namespace ew {

Event Event::reading(uint8_t pin, float value) {
  Event event{};
  event.type = Type::Pin;
  event.pin = pin;
  event.value = value;
  return event;
}

Event Event::command(const char* name, const char* text) {
  Event event{};
  event.type = Type::Command;
  event.name = name;
  event.text = text;
  return event;
}

Event Event::link(bool up) {
  Event event{};
  event.type = Type::Link;
  event.up = up;
  return event;
}

Event Event::message(const char* topic, const char* payload, size_t length, bool retained) {
  Event event{};
  event.type = Type::Message;
  event.topic = topic;
  event.payload = payload;
  event.length = length;
  event.retained = retained;
  return event;
}

Device::Device(const Identity& identity, const Pin* pins, uint8_t count)
    : identity_(identity), pins_(pins), count_(count > kMaxPins ? kMaxPins : count),
      value_{}, known_{}, reported_{}, reportedAt_{}, lived_{}, livedKnown_{}, pending_{}, pendingCount_(0),
      queue_{}, queued_(0), commands_{}, slot_(0), saved_{}, savePending_(false), now_(0), seq_(0), linked_(false),
      helloPending_(false), watching_(false), watchUntil_(0), liveAt_(0),
      beat_(0), beatAt_(0), topic_{}, payload_{}, length_(0) {}

void Device::setId(const char* id) { identity_.id = id; }

void Device::boot(const SavedState& saved, uint32_t now) {
  now_ = now;
  saved_ = saved;
  if (saved_.length > kMaxSaved) saved_.length = 0;
  saved_.boot = saved.boot + 1;
  savePending_ = true;
  seq_ = 0;
  queued_ = slot_ = pendingCount_ = 0;
  beat_ = 0;
  linked_ = helloPending_ = watching_ = false;
  for (uint8_t i = 0; i < count_; i++) {
    const bool output = pins_[i].dir == Dir::Out;
    value_[i] = output ? pins_[i].safe : 0;
    known_[i] = output;
    reported_[i] = value_[i];
    reportedAt_[i] = now;
    livedKnown_[i] = false;
    if (output) pending_[pendingCount_++] = i;
  }
  push(Kind::Boot, 0);
  onBoot(saved_);
}

void Device::input(const Event& event, uint32_t now) {
  now_ = now;
  switch (event.type) {
    case Event::Type::Pin: {
      const uint8_t i = event.pin;
      if (i >= count_ || pins_[i].dir != Dir::In) return;
      if (known_[i] && value_[i] == event.value) return;
      const bool first = !known_[i];
      value_[i] = event.value;
      known_[i] = true;
      if (pins_[i].signal == Signal::Digital) {
        report(i, false);
      } else if (first) {
        report(i, true);
      } else {
        const float moved = value_[i] > reported_[i] ? value_[i] - reported_[i] : reported_[i] - value_[i];
        if (pins_[i].step > 0 && moved >= pins_[i].step && now - reportedAt_[i] >= kReportEveryMs) report(i, true);
      }
      onInput(i, event.value);
      return;
    }
    case Event::Type::Command:
      return command(event.name, event.text);
    case Event::Type::Link:
      return link(event.up);
    case Event::Type::Message:
      return message(event);
  }
}

void Device::tick(uint32_t now) {
  now_ = now;
  if (watching_ && static_cast<int32_t>(now - watchUntil_) >= 0) watching_ = false;
  if (watching_ && now - beatAt_ >= kBeatEveryMs) beat();
  for (uint8_t i = 0; i < count_; i++) {
    const Pin& pin = pins_[i];
    if (pin.dir != Dir::In || pin.signal != Signal::Analog || !known_[i]) continue;
    const float moved = value_[i] > reported_[i] ? value_[i] - reported_[i] : reported_[i] - value_[i];
    const uint32_t since = now - reportedAt_[i];
    if (since >= kSampleEveryMs || (pin.step > 0 && moved >= pin.step && since >= kReportEveryMs)) report(i, true);
  }
  onTick();
}

void Device::set(uint8_t pin, float value) {
  if (pin >= count_ || pins_[pin].dir != Dir::Out || value_[pin] == value) return;
  value_[pin] = value;
  // Written last, so break-before-make reaches the pins in that order.
  uint8_t kept = 0;
  for (uint8_t i = 0; i < pendingCount_; i++) {
    if (pending_[i] != pin) pending_[kept++] = pending_[i];
  }
  pending_[kept] = pin;
  pendingCount_ = kept + 1;
  // The reading that decided this may be one between two samples. Without it a replay could not decide the same.
  for (uint8_t i = 0; i < count_; i++) {
    if (pins_[i].dir == Dir::In && known_[i] && value_[i] != reported_[i]) report(i, false);
  }
  report(pin, false);
}

void Device::save(const uint8_t* data, uint8_t length) {
  if (length > kMaxSaved) length = kMaxSaved;
  bool same = length == saved_.length;
  for (uint8_t i = 0; same && i < length; i++) same = saved_.data[i] == data[i];
  if (same) return;
  saved_.length = length;
  for (uint8_t i = 0; i < length; i++) saved_.data[i] = data[i];
  savePending_ = true;
}

void Device::report(uint8_t pin, bool sample) {
  reported_[pin] = value_[pin];
  reportedAt_[pin] = now_;
  push(Kind::Pin, pin, value_[pin], sample);
}

void Device::remove(uint8_t index) {
  for (uint8_t i = index; i + 1 < queued_; i++) queue_[i] = queue_[i + 1];
  queued_--;
}

void Device::push(Kind kind, uint8_t arg, float value, bool sample) {
  // The number is taken even when the event is lost, so the loss shows as a gap.
  const uint32_t seq = seq_++;
  if (queued_ == kQueue) {
    uint8_t lost = 0;
    while (lost < queued_ && !queue_[lost].sample) lost++;
    if (lost == queued_) {
      if (sample) return;
      lost = 0;
    }
    remove(lost);
  }
  queue_[queued_++] = Record{seq, now_, value, kind, arg, sample};
}

void Device::command(const char* name, const char* text) {
  // A slot taken again takes its old event with it.
  for (uint8_t i = 0; i < queued_; i++) {
    if (queue_[i].kind == Kind::Command && queue_[i].arg == slot_) {
      remove(i);
      break;
    }
  }
  Command& command = commands_[slot_];
  copyText(command.name, name, sizeof command.name - 1);
  copyText(command.value, text, sizeof command.value - 1);
  push(Kind::Command, slot_);
  slot_ = (slot_ + 1) % kCommandSlots;
  onCommand(command.name, command.value);
}

void Device::link(bool up) {
  if (up == linked_) return;
  linked_ = up;
  helloPending_ = up;
  push(Kind::Link, up ? 1 : 0);
  if (!up) {
    watching_ = false;
    return;
  }
  for (uint8_t i = 0; i < count_; i++) {
    if (known_[i]) report(i, false);
  }
}

void Device::message(const Event& event) {
  if (!event.topic) return;
  writeTopic("watch");
  if (!equal(event.topic, topic_) || event.retained) return;
  uint32_t lease = 0;
  if (!readWatch(event.payload, event.length, lease)) return;
  if (!watching_) {
    // Whoever starts looking gets every pin at once.
    beat();
    liveAt_ = now_ - kLiveEveryMs;
  }
  watching_ = true;
  watchUntil_ = now_ + lease * 1000;
}

void Device::beat() {
  beat_ = 0;
  for (uint8_t i = 0; i < count_; i++) {
    if (known_[i]) beat_ |= uint32_t{1} << i;
  }
  beatAt_ = now_;
}

bool Device::telling(uint8_t i) const {
  if (!known_[i]) return false;
  if (beat_ & (uint32_t{1} << i)) return true;
  return pins_[i].dir == Dir::In && pins_[i].signal == Signal::Analog && (!livedKnown_[i] || lived_[i] != value_[i]);
}

bool Device::liveDue() const {
  if (!watching_ || static_cast<int32_t>(now_ - watchUntil_) >= 0 || now_ - liveAt_ < kLiveEveryMs) return false;
  for (uint8_t i = 0; i < count_; i++) {
    if (telling(i)) return true;
  }
  return false;
}

void Device::writeTopic(const char* suffix) {
  JsonWriter out(topic_, sizeof topic_);
  out.raw("ew/");
  out.raw(identity_.id);
  out.raw("/");
  out.raw(suffix);
  out.finish();
}

void Device::writeHello() {
  JsonWriter out(payload_, sizeof payload_);
  out.raw("{\"proto\":");
  out.integer(kProtocol);
  out.raw(",\"kind\":");
  out.string(identity_.kind, 32);
  out.raw(",\"board\":");
  out.string(identity_.board, 32);
  out.raw(",\"firmware\":");
  out.string(identity_.firmware, 32);
  out.raw(",\"boot\":");
  out.integer(saved_.boot);
  out.raw(",\"pins\":[");
  for (uint8_t i = 0; i < count_; i++) {
    out.raw(i ? ",{\"pin\":" : "{\"pin\":");
    out.string(pins_[i].name, 16);
    out.raw(pins_[i].dir == Dir::In ? ",\"dir\":\"in\"" : ",\"dir\":\"out\"");
    out.raw(pins_[i].signal == Signal::Digital ? ",\"signal\":\"digital\"}" : ",\"signal\":\"analog\"}");
  }
  out.raw("]}");
  length_ = out.finish();
}

void Device::writeEvent(const Record& record) {
  JsonWriter out(payload_, sizeof payload_);
  out.raw("{\"boot\":");
  out.integer(saved_.boot);
  out.raw(",\"seq\":");
  out.integer(record.seq);
  out.raw(",\"t\":");
  out.integer(record.t);
  switch (record.kind) {
    case Kind::Boot:
      out.raw(",\"type\":\"boot\"}");
      break;
    case Kind::Link:
      out.raw(record.arg ? ",\"type\":\"link\",\"up\":true}" : ",\"type\":\"link\",\"up\":false}");
      break;
    case Kind::Command:
      out.raw(",\"type\":\"command\",\"name\":");
      out.string(commands_[record.arg].name, 32);
      out.raw(",\"value\":");
      out.string(commands_[record.arg].value, 64);
      out.raw("}");
      break;
    case Kind::Pin:
      out.raw(",\"pin\":");
      out.string(pins_[record.arg].name, 16);
      out.raw(pins_[record.arg].dir == Dir::In ? ",\"dir\":\"in\",\"value\":" : ",\"dir\":\"out\",\"value\":");
      out.number(record.value);
      out.raw("}");
      break;
  }
  length_ = out.finish();
}

void Device::writeLive() {
  JsonWriter out(payload_, sizeof payload_);
  out.raw("{\"boot\":");
  out.integer(saved_.boot);
  out.raw(",\"t\":");
  out.integer(now_);
  out.raw(",\"samples\":[");
  uint8_t some = 0;
  // What does not fit goes in the next one.
  for (uint8_t i = 0; i < count_ && some < kLiveSamples; i++) {
    if (!telling(i)) continue;
    out.raw(some ? ",{\"pin\":" : "{\"pin\":");
    out.string(pins_[i].name, 16);
    out.raw(",\"value\":");
    out.number(value_[i]);
    out.raw("}");
    lived_[i] = value_[i];
    livedKnown_[i] = true;
    beat_ &= ~(uint32_t{1} << i);
    some++;
  }
  out.raw("]}");
  length_ = out.finish();
  liveAt_ = now_;
}

bool Device::next(Effect& effect, bool publish) {
  effect = Effect{};
  if (pendingCount_) {
    effect.type = Effect::Type::SetPin;
    effect.pin = pending_[0];
    effect.value = value_[effect.pin];
    pendingCount_--;
    for (uint8_t i = 0; i < pendingCount_; i++) pending_[i] = pending_[i + 1];
    return true;
  }
  if (savePending_) {
    savePending_ = false;
    effect.type = Effect::Type::Save;
    effect.saved = &saved_;
    return true;
  }
  if (!linked_ || !publish) return false;
  effect.type = Effect::Type::Publish;
  if (helloPending_) {
    helloPending_ = false;
    writeTopic("hello");
    writeHello();
    effect.qos = 1;
    effect.retain = true;
  } else if (queued_) {
    const Record record = queue_[0];
    remove(0);
    writeTopic("event");
    writeEvent(record);
    effect.qos = 1;
  } else if (liveDue()) {
    writeTopic("live");
    writeLive();
  } else {
    return false;
  }
  effect.topic = topic_;
  effect.payload = payload_;
  effect.length = length_;
  return true;
}

}  // namespace ew
