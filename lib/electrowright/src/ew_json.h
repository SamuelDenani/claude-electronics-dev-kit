#pragma once

/* Just enough JSON for the protocol, with no library under it. */

#include <stddef.h>
#include <stdint.h>

namespace ew {

size_t length(const char* text);
bool equal(const char* a, const char* b);
/** Copies at most `max` characters. What is not printable ASCII becomes '?'. */
void copyText(char* out, const char* in, size_t max);

/**
 * A number with up to three decimals: "0", "41.5", "-3.25". Not a number is "0", and what is beyond 4e9 stays
 * there. `out` takes at least 24 bytes and ends in a zero byte. Returns the length.
 */
size_t formatNumber(float value, char* out);

class JsonWriter {
 public:
  JsonWriter(char* out, size_t capacity);
  void raw(const char* text);
  /** Quoted and escaped, at most `max` characters of it. */
  void string(const char* text, size_t max);
  void number(float value);
  void integer(uint32_t value);
  /** Ends the text with a zero byte and returns its length, or 0 if it did not fit. */
  size_t finish();

 private:
  void put(char c);
  char* out_;
  size_t capacity_;
  size_t length_;
  bool full_;
};

/**
 * The payload of `ew/<id>/watch`, judged like the reader of the bench does: a JSON object of up to 1024 bytes
 * whose `lease_s` is an integer from 1 to 30. Other fields are ignored.
 */
bool readWatch(const char* payload, size_t length, uint32_t& lease);

}  // namespace ew
