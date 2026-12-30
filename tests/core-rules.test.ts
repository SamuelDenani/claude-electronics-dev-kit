// The rules of a device only stay honest in a simulator while no hardware gets into them.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const library = fileURLToPath(new URL('../lib/electrowright/', import.meta.url));
const own = join(library, 'src');
const HEADERS = new Set(['stddef.h', 'stdint.h']);
const HARDWARE = /\b(esp_\w+|ESP\.\w+|WiFi\w*|millis|micros|delay|delayMicroseconds|pinMode|digitalRead|digitalWrite|analogRead|analogWrite|Serial\w*)\b/g;
const HEAP = /\b(new|delete(?!;)|malloc|calloc|realloc|free|std::\w+)\b/g;

/** What a source file of the core may not do. `folder` is where its own includes come from. */
function violations(source: string, folder: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  const found = [...code.matchAll(/^\s*#\s*include\s*([<"])([^>"]+)[>"]/gm)].flatMap(([, quote, name]) =>
    HEADERS.has(name!) || (quote === '"' && (existsSync(join(own, name!)) || existsSync(join(folder, name!)))) ? [] : [`includes ${name}`]);
  const bare = code.replace(/"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g, '""').replace(/=\s*delete\b/g, '').replace(/^\s*#.*$/gm, '');
  return [...found, ...[...bare.matchAll(HARDWARE), ...bare.matchAll(HEAP)].map((m) => m[0])];
}

const files = (folder: string): string[] => readdirSync(folder, { withFileTypes: true })
  .flatMap((e) => (e.isDirectory() ? files(join(folder, e.name)) : [join(folder, e.name)]));
/** The library and the logic of its examples. The shells and each `main.cpp` are where the outside lives. */
const core = [...files(own), ...files(join(library, 'examples')).filter((f) => f.endsWith('.h'))];

describe('the core of a device', () => {
  it.each(core.map((f) => [relative(library, f), f]))('%s has no hardware, no heap and no clock of its own', (_name, file) => {
    expect(violations(readFileSync(file, 'utf8'), dirname(file))).toEqual([]);
  });

  it.each([
    ['#include <Arduino.h>', 'includes Arduino.h'],
    ['#include "Arduino.h"', 'includes Arduino.h'],
    ['#include <esp_wifi.h>', 'includes esp_wifi.h'],
    ['#include <string>', 'includes string'],
    ['void f() { esp_restart(); }', 'esp_restart'],
    ['uint32_t f() { return millis(); }', 'millis'],
    ['int f() { return digitalRead(5); }', 'digitalRead'],
    ['int* f() { return new int; }', 'new'],
  ])('refuses %s', (source, found) => {
    expect(violations(source, own)).toContain(found);
  });

  it('is not fooled by words in comments and texts', () => {
    expect(violations('// millis() of the new board\nconst char* a = "free delay";', own)).toEqual([]);
  });
});
