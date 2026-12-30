#include "ew_json.h"

namespace ew {

size_t length(const char* text) {
  size_t n = 0;
  while (text[n]) n++;
  return n;
}

bool equal(const char* a, const char* b) {
  while (*a && *a == *b) a++, b++;
  return *a == *b;
}

void copyText(char* out, const char* in, size_t max) {
  size_t n = 0;
  for (; in && in[n] && n < max; n++) out[n] = in[n] >= ' ' && in[n] <= '~' ? in[n] : '?';
  out[n] = 0;
}

namespace {

size_t formatUnsigned(uint64_t value, char* out) {
  char digits[24];
  size_t n = 0;
  do {
    digits[n++] = static_cast<char>('0' + value % 10);
    value /= 10;
  } while (value);
  for (size_t i = 0; i < n; i++) out[i] = digits[n - 1 - i];
  return n;
}

}  // namespace

size_t formatNumber(float value, char* out) {
  double v = value;
  if (v != v) v = 0;
  const bool negative = v < 0;
  if (negative) v = -v;
  if (v > 4e9) v = 4e9;
  const uint64_t scaled = static_cast<uint64_t>(v * 1000 + 0.5);
  size_t n = 0;
  if (negative && scaled) out[n++] = '-';
  n += formatUnsigned(scaled / 1000, out + n);
  uint32_t fraction = static_cast<uint32_t>(scaled % 1000);
  if (fraction) {
    out[n++] = '.';
    for (uint32_t place = 100; fraction; place /= 10) {
      out[n++] = static_cast<char>('0' + fraction / place);
      fraction %= place;
    }
  }
  out[n] = 0;
  return n;
}

JsonWriter::JsonWriter(char* out, size_t capacity) : out_(out), capacity_(capacity), length_(0), full_(false) {}

void JsonWriter::put(char c) {
  if (length_ + 1 < capacity_) out_[length_++] = c;
  else full_ = true;
}

void JsonWriter::raw(const char* text) {
  while (*text) put(*text++);
}

void JsonWriter::string(const char* text, size_t max) {
  put('"');
  for (size_t i = 0; text[i] && i < max; i++) {
    const char c = text[i];
    if (c == '"' || c == '\\') put('\\');
    put(c >= ' ' && c <= '~' ? c : '?');
  }
  put('"');
}

void JsonWriter::number(float value) {
  char text[24];
  formatNumber(value, text);
  raw(text);
}

void JsonWriter::integer(uint32_t value) {
  char text[24];
  text[formatUnsigned(value, text)] = 0;
  raw(text);
}

size_t JsonWriter::finish() {
  if (!capacity_) return 0;
  out_[length_] = 0;
  return full_ ? 0 : length_;
}

namespace {

constexpr int kDepth = 16;
constexpr size_t kMaxJson = 1024;

struct Reader {
  const char* at;
  const char* end;

  char peek() const { return at < end ? *at : 0; }
  void space() {
    while (at < end && (*at == ' ' || *at == '\t' || *at == '\n' || *at == '\r')) at++;
  }
  bool take(char c) {
    space();
    if (peek() != c) return false;
    at++;
    return true;
  }
  bool word(const char* text) {
    for (; *text; text++, at++) {
      if (peek() != *text) return false;
    }
    return true;
  }
  /** Leaves `from` and `to` around the text as written, escapes and all. */
  bool string(const char*& from, const char*& to) {
    if (!take('"')) return false;
    from = at;
    while (at < end) {
      const unsigned char c = static_cast<unsigned char>(*at);
      if (c == '"') {
        to = at++;
        return true;
      }
      if (c < 0x20) return false;
      if (c == '\\') {
        at++;
        const char e = peek();
        if (e == 'u') {
          for (int i = 0; i < 4; i++) {
            at++;
            const char h = peek();
            if (!((h >= '0' && h <= '9') || (h >= 'a' && h <= 'f') || (h >= 'A' && h <= 'F'))) return false;
          }
        } else if (e != '"' && e != '\\' && e != '/' && e != 'b' && e != 'f' && e != 'n' && e != 'r' && e != 't') {
          return false;
        }
      }
      at++;
    }
    return false;
  }
  bool digits(double& value, int& count) {
    count = 0;
    while (peek() >= '0' && peek() <= '9') {
      value = value * 10 + (*at++ - '0');
      count++;
    }
    return count > 0;
  }
  bool number(double& out) {
    space();
    const bool negative = peek() == '-';
    if (negative) at++;
    double value = 0;
    int count = 0;
    if (peek() == '0') at++;
    else if (!digits(value, count)) return false;
    int exponent = 0;
    if (peek() == '.') {
      at++;
      if (!digits(value, count)) return false;
      exponent = -count;
    }
    if (peek() == 'e' || peek() == 'E') {
      at++;
      const bool down = peek() == '-';
      if (down || peek() == '+') at++;
      double e = 0;
      if (!digits(e, count)) return false;
      if (e > 400) e = 400;
      exponent += down ? -static_cast<int>(e) : static_cast<int>(e);
    }
    for (; exponent > 0; exponent--) value *= 10;
    double divisor = 1;
    for (; exponent < 0; exponent++) divisor *= 10;
    value /= divisor;
    out = negative ? -value : value;
    return true;
  }
  bool skip(int depth) {
    if (depth > kDepth) return false;
    space();
    const char *from, *to;
    double n;
    switch (peek()) {
      case '"': return string(from, to);
      case 't': return word("true");
      case 'f': return word("false");
      case 'n': return word("null");
      case '{':
        at++;
        if (take('}')) return true;
        do {
          if (!string(from, to) || !take(':') || !skip(depth + 1)) return false;
        } while (take(','));
        return take('}');
      case '[':
        at++;
        if (take(']')) return true;
        do {
          if (!skip(depth + 1)) return false;
        } while (take(','));
        return take(']');
      default: return number(n);
    }
  }
};

bool keyIs(const char* from, const char* to, const char* key) {
  while (from < to && *key && *from == *key) from++, key++;
  return from == to && !*key;
}

}  // namespace

bool readWatch(const char* payload, size_t size, uint32_t& lease) {
  if (!payload || size > kMaxJson) return false;
  Reader in{payload, payload + size};
  if (!in.take('{')) return false;
  bool found = false;
  double value = 0;
  if (!in.take('}')) {
    do {
      const char *from, *to;
      if (!in.string(from, to) || !in.take(':')) return false;
      if (keyIs(from, to, "lease_s")) {
        // As JSON.parse does, the last one wins, so a later non-number undoes an earlier good one.
        in.space();
        const char c = in.peek();
        found = c == '-' || (c >= '0' && c <= '9');
        if (found ? !in.number(value) : !in.skip(1)) return false;
      } else if (!in.skip(1)) {
        return false;
      }
    } while (in.take(','));
    if (!in.take('}')) return false;
  }
  in.space();
  if (in.at != in.end || !found) return false;
  if (value < 1 || value > 30 || value != static_cast<double>(static_cast<uint32_t>(value))) return false;
  lease = static_cast<uint32_t>(value);
  return true;
}

}  // namespace ew
