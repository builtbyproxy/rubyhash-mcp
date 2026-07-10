/**
 * ruby-hash-tools: parse Ruby hash literals, convert them to JSON, and diff
 * two hashes with type-change detection. Powers the RubyHash MCP server and
 * the RubyHash agent API. Plain ESM, runs in Node and Deno, zero dependencies.
 *
 * This is a fresh implementation written for machine consumers. It is not the
 * rubyhash.dev browser parser, but it targets the same grammar: hashrocket and
 * shorthand keys, quoted symbols, nesting, nil/true/false, string escapes,
 * numbers with underscores and exponents, and trailing commas.
 */

export class RubySymbol {
  constructor(name) {
    this.name = name;
  }
}

export class RubyNum {
  constructor(value, isFloat) {
    this.value = value;
    this.isFloat = isFloat;
  }
}

// Internal key encoding, so that :name and "name" never collide.
const KEY_SYM = "s:";
const KEY_STR = "q:";
const KEY_NUM = "n:";
const KEY_BOOL = "b:";
const KEY_NIL = "z:";

function encodeKey(v) {
  if (v instanceof RubySymbol) return KEY_SYM + v.name;
  if (typeof v === "string") return KEY_STR + v;
  if (v instanceof RubyNum) return KEY_NUM + String(v.value);
  if (typeof v === "boolean") return KEY_BOOL + String(v);
  if (v === null) return KEY_NIL;
  throw new Error("Unsupported hash key type");
}

export function displayKey(encoded) {
  if (encoded.startsWith(KEY_SYM)) return ":" + encoded.slice(2);
  if (encoded.startsWith(KEY_STR)) return encoded.slice(2);
  if (encoded.startsWith(KEY_NUM)) return encoded.slice(2);
  if (encoded.startsWith(KEY_BOOL)) return encoded.slice(2);
  if (encoded === KEY_NIL) return "nil";
  return encoded;
}

const IDENT_START = /[A-Za-z_]/;
const IDENT_CHAR = /[A-Za-z0-9_]/;

class Parser {
  constructor(source) {
    this.s = source;
    this.i = 0;
  }

  fail(message) {
    const context = this.s.slice(Math.max(0, this.i - 10), this.i + 10);
    throw new SyntaxError(`${message} at position ${this.i} (near "${context}")`);
  }

  eof() {
    return this.i >= this.s.length;
  }

  peek() {
    return this.s[this.i];
  }

  ws() {
    while (!this.eof() && /[\s]/.test(this.s[this.i])) this.i++;
  }

  expect(ch) {
    if (this.peek() !== ch) this.fail(`Expected '${ch}', got '${this.peek() ?? "end of input"}'`);
    this.i++;
  }

  parseDocument() {
    this.ws();
    const c = this.peek();
    let value;
    if (c === "{") value = this.parseHash();
    else if (c === "[") value = this.parseArray();
    else this.fail(`Expected '{' or '[' to start a Ruby hash or array, got '${c ?? "end of input"}'`);
    this.ws();
    if (!this.eof()) this.fail(`Unexpected trailing content '${this.s.slice(this.i, this.i + 12)}'`);
    return value;
  }

  // Parses one value and returns it, leaving this.i just past it.
  // Used by the extractor, which tolerates trailing content.
  parseOneValue() {
    this.ws();
    return this.parseValue();
  }

  parseHash() {
    this.expect("{");
    const map = new Map();
    this.ws();
    if (this.peek() === "}") {
      this.i++;
      return map;
    }
    for (;;) {
      this.ws();
      const [key, value] = this.parsePair();
      map.set(encodeKey(key), value);
      this.ws();
      if (this.peek() === ",") {
        this.i++;
        this.ws();
        if (this.peek() === "}") {
          this.i++;
          return map;
        }
        continue;
      }
      if (this.peek() === "}") {
        this.i++;
        return map;
      }
      this.fail(`Expected ',' or '}' after hash value, got '${this.peek() ?? "end of input"}'`);
    }
  }

  parsePair() {
    const c = this.peek();

    // :symbol => value, or :"quoted symbol" => value
    if (c === ":") {
      const sym = this.parseSymbol();
      this.ws();
      this.expectHashrocket();
      return [sym, this.parseValueAfterSeparator()];
    }

    // "string" => value, 'string' => value, or "quoted": value (symbol key)
    if (c === '"' || c === "'") {
      const str = this.parseString();
      this.ws();
      if (this.peek() === ":") {
        this.i++;
        return [new RubySymbol(str), this.parseValueAfterSeparator()];
      }
      this.expectHashrocket();
      return [str, this.parseValueAfterSeparator()];
    }

    // bare identifier shorthand: name: value
    if (IDENT_START.test(c ?? "")) {
      const start = this.i;
      const word = this.readIdentifier();
      this.ws();
      if (this.peek() === ":" && this.s[this.i + 1] !== ":") {
        this.i++;
        return [new RubySymbol(word), this.parseValueAfterSeparator()];
      }
      // nil / true / false / number-like words used as hashrocket keys
      if (word === "nil" || word === "true" || word === "false") {
        this.ws();
        this.expectHashrocket();
        const key = word === "nil" ? null : word === "true";
        return [key, this.parseValueAfterSeparator()];
      }
      this.i = start;
      this.fail(`Unquoted word '${word}' cannot be a key, write :${word} or "${word}"`);
    }

    // numeric key: 1 => value
    if (/[-+0-9]/.test(c ?? "")) {
      const num = this.parseNumber();
      this.ws();
      this.expectHashrocket();
      return [num, this.parseValueAfterSeparator()];
    }

    this.fail(`Expected a hash key, got '${c ?? "end of input"}'`);
  }

  expectHashrocket() {
    if (this.s.startsWith("=>", this.i)) {
      this.i += 2;
      return;
    }
    this.fail(`Expected '=>' after hash key, got '${this.s.slice(this.i, this.i + 2)}'`);
  }

  parseValueAfterSeparator() {
    this.ws();
    return this.parseValue();
  }

  parseArray() {
    this.expect("[");
    const arr = [];
    this.ws();
    if (this.peek() === "]") {
      this.i++;
      return arr;
    }
    for (;;) {
      this.ws();
      arr.push(this.parseValue());
      this.ws();
      if (this.peek() === ",") {
        this.i++;
        this.ws();
        if (this.peek() === "]") {
          this.i++;
          return arr;
        }
        continue;
      }
      if (this.peek() === "]") {
        this.i++;
        return arr;
      }
      this.fail(`Expected ',' or ']' in array, got '${this.peek() ?? "end of input"}'`);
    }
  }

  parseValue() {
    const c = this.peek();
    if (c === "{") return this.parseHash();
    if (c === "[") return this.parseArray();
    if (c === '"' || c === "'") return this.parseString();
    if (c === ":") return this.parseSymbol();
    if (/[-+0-9]/.test(c ?? "")) return this.parseNumber();
    if (IDENT_START.test(c ?? "")) {
      const start = this.i;
      const word = this.readIdentifier();
      if (word === "nil") return null;
      if (word === "true") return true;
      if (word === "false") return false;
      this.i = start;
      if (this.s.startsWith("#<", this.i) || word.length > 0) {
        this.fail(`Cannot parse '${word}'. Ruby object inspection output like #<...> and bare words are not supported, only hash literals`);
      }
    }
    this.fail(`Unexpected character '${c ?? "end of input"}'`);
  }

  readIdentifier() {
    let out = "";
    while (!this.eof() && IDENT_CHAR.test(this.peek())) {
      out += this.s[this.i++];
    }
    return out;
  }

  parseSymbol() {
    this.expect(":");
    if (this.peek() === '"' || this.peek() === "'") {
      return new RubySymbol(this.parseString());
    }
    if (!IDENT_START.test(this.peek() ?? "")) {
      this.fail(`Expected a symbol name after ':'`);
    }
    let name = this.readIdentifier();
    // Ruby method-ish symbol endings
    if (this.peek() === "?" || this.peek() === "!" || this.peek() === "=") {
      if (!this.s.startsWith("=>", this.i)) name += this.s[this.i++];
    }
    return new RubySymbol(name);
  }

  parseString() {
    const quote = this.peek();
    this.i++;
    let out = "";
    for (;;) {
      if (this.eof()) this.fail("Unterminated string");
      const ch = this.s[this.i++];
      if (ch === quote) return out;
      if (ch === "\\") {
        const esc = this.s[this.i++];
        if (esc === undefined) this.fail("Unterminated string escape");
        if (quote === "'") {
          // single quotes only escape \' and \\
          out += esc === "'" || esc === "\\" ? esc : "\\" + esc;
          continue;
        }
        switch (esc) {
          case "n": out += "\n"; break;
          case "t": out += "\t"; break;
          case "r": out += "\r"; break;
          case "f": out += "\f"; break;
          case "v": out += "\v"; break;
          case "b": out += "\b"; break;
          case "0": out += "\0"; break;
          case "a": out += "\x07"; break;
          case "e": out += "\x1b"; break;
          case "s": out += " "; break;
          case '"': out += '"'; break;
          case "'": out += "'"; break;
          case "\\": out += "\\"; break;
          case "u": {
            if (this.peek() === "{") {
              this.i++;
              let hex = "";
              while (this.peek() !== "}") {
                if (this.eof()) this.fail("Unterminated \\u{...} escape");
                hex += this.s[this.i++];
              }
              this.i++;
              out += String.fromCodePoint(parseInt(hex, 16));
            } else {
              const hex = this.s.slice(this.i, this.i + 4);
              if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail("Invalid \\u escape");
              this.i += 4;
              out += String.fromCharCode(parseInt(hex, 16));
            }
            break;
          }
          default:
            // Lenient: keep unknown escapes as the literal character
            out += esc;
        }
        continue;
      }
      out += ch;
    }
  }

  parseNumber() {
    const start = this.i;
    if (this.peek() === "-" || this.peek() === "+") this.i++;
    if (!/[0-9]/.test(this.peek() ?? "")) this.fail("Expected a digit");
    while (/[0-9_]/.test(this.peek() ?? "")) this.i++;
    let isFloat = false;
    if (this.peek() === "." && /[0-9]/.test(this.s[this.i + 1] ?? "")) {
      isFloat = true;
      this.i++;
      while (/[0-9_]/.test(this.peek() ?? "")) this.i++;
    }
    if (this.peek() === "e" || this.peek() === "E") {
      const save = this.i;
      this.i++;
      if (this.peek() === "-" || this.peek() === "+") this.i++;
      if (/[0-9]/.test(this.peek() ?? "")) {
        isFloat = true;
        while (/[0-9]/.test(this.peek() ?? "")) this.i++;
      } else {
        this.i = save;
      }
    }
    const raw = this.s.slice(start, this.i).replace(/_/g, "");
    const value = isFloat ? parseFloat(raw) : parseInt(raw, 10);
    if (Number.isNaN(value)) this.fail(`Invalid number '${raw}'`);
    return new RubyNum(value, isFloat);
  }
}

/** Parse a single Ruby hash or array literal. Throws SyntaxError with position info. */
export function parseRubyHash(input) {
  if (typeof input !== "string" || input.trim() === "") {
    throw new SyntaxError("Input is empty, paste a Ruby hash literal like {\"a\"=>1}");
  }
  return new Parser(input).parseDocument();
}

/** Ruby-flavoured display type of a parsed value. */
export function getDisplayType(v) {
  if (v === null) return "nil";
  if (typeof v === "boolean") return "Boolean";
  if (typeof v === "string") return "String";
  if (v instanceof RubySymbol) return "Symbol";
  if (v instanceof RubyNum) return v.isFloat ? "Float" : "Integer";
  if (Array.isArray(v)) return "Array";
  if (v instanceof Map) return "Hash";
  return "Unknown";
}

/** Convert a parsed value to a plain JSON-ready JS value. Symbols render as ":name". */
export function toJsonValue(v, { sortKeys = true } = {}) {
  if (v === null || typeof v === "boolean" || typeof v === "string") return v;
  if (v instanceof RubySymbol) return ":" + v.name;
  if (v instanceof RubyNum) return v.value;
  if (Array.isArray(v)) return v.map((x) => toJsonValue(x, { sortKeys }));
  if (v instanceof Map) {
    const keys = [...v.keys()];
    if (sortKeys) keys.sort((a, b) => displayKey(a).localeCompare(displayKey(b)));
    const out = {};
    for (const k of keys) out[displayKey(k)] = toJsonValue(v.get(k), { sortKeys });
    return out;
  }
  return String(v);
}

/** Parse Ruby hash text and return a JSON-ready value with sorted keys. */
export function rubyToJson(input, opts = {}) {
  return toJsonValue(parseRubyHash(input), opts);
}

function deepEqual(a, b) {
  if (a === null || typeof a === "boolean" || typeof a === "string") return a === b;
  if (a instanceof RubySymbol) return b instanceof RubySymbol && a.name === b.name;
  if (a instanceof RubyNum) {
    return b instanceof RubyNum && a.value === b.value && a.isFloat === b.isFloat;
  }
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((x, i) => deepEqual(x, b[i]));
  }
  if (a instanceof Map) {
    if (!(b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) {
      if (!b.has(k) || !deepEqual(v, b.get(k))) return false;
    }
    return true;
  }
  return false;
}

function pathToString(segments) {
  let out = "";
  for (const seg of segments) {
    if (seg.startsWith("[")) out += seg;
    else out += (out === "" ? "" : ".") + seg;
  }
  return out === "" ? "(root)" : out;
}

/**
 * Structural diff of two parsed values. Returns { changed, added, removed },
 * where added means present in `actual` but not `expected`.
 */
function walkDiff(expected, actual, segments, report) {
  if (deepEqual(expected, actual)) return;

  const bothHashes = expected instanceof Map && actual instanceof Map;
  const bothArrays = Array.isArray(expected) && Array.isArray(actual);

  if (bothHashes) {
    const keys = new Set([...expected.keys(), ...actual.keys()]);
    for (const k of [...keys].sort((a, b) => displayKey(a).localeCompare(displayKey(b)))) {
      const path = [...segments, displayKey(k)];
      if (!expected.has(k)) {
        report.added.push({
          path: pathToString(path),
          value: toJsonValue(actual.get(k)),
          type: getDisplayType(actual.get(k)),
        });
      } else if (!actual.has(k)) {
        report.removed.push({
          path: pathToString(path),
          value: toJsonValue(expected.get(k)),
          type: getDisplayType(expected.get(k)),
        });
      } else {
        walkDiff(expected.get(k), actual.get(k), path, report);
      }
    }
    return;
  }

  if (bothArrays) {
    const max = Math.max(expected.length, actual.length);
    for (let i = 0; i < max; i++) {
      const path = [...segments, `[${i}]`];
      if (i >= expected.length) {
        report.added.push({
          path: pathToString(path),
          value: toJsonValue(actual[i]),
          type: getDisplayType(actual[i]),
        });
      } else if (i >= actual.length) {
        report.removed.push({
          path: pathToString(path),
          value: toJsonValue(expected[i]),
          type: getDisplayType(expected[i]),
        });
      } else {
        walkDiff(expected[i], actual[i], path, report);
      }
    }
    return;
  }

  const beforeType = getDisplayType(expected);
  const afterType = getDisplayType(actual);
  report.changed.push({
    path: pathToString(segments),
    before: toJsonValue(expected),
    after: toJsonValue(actual),
    beforeType,
    afterType,
    typeChanged: beforeType !== afterType,
  });
}

/**
 * Diff two Ruby hash literals. Returns a structured, agent-friendly report.
 */
export function diffRubyHashes(expectedStr, actualStr, { includeJson = true } = {}) {
  const expected = parseRubyHash(expectedStr);
  const actual = parseRubyHash(actualStr);
  const report = { changed: [], added: [], removed: [] };
  walkDiff(expected, actual, [], report);
  const equal = report.changed.length === 0 && report.added.length === 0 && report.removed.length === 0;
  const typeChanges = report.changed.filter((c) => c.typeChanged).length;
  const result = {
    equal,
    summary: equal
      ? "Hashes are equal"
      : `${report.changed.length} changed, ${report.added.length} added, ${report.removed.length} removed` +
        (typeChanges > 0 ? `, ${typeChanges} type change${typeChanges === 1 ? "" : "s"}` : ""),
    ...report,
  };
  if (includeJson) {
    result.expectedJson = toJsonValue(expected);
    result.actualJson = toJsonValue(actual);
  }
  return result;
}

/**
 * Find top-level Ruby hash/array literals inside raw test output, string-aware.
 * Handles Minitest/RSpec output where lines are prefixed with - and +, and
 * pretty-printed hashes spanning multiple lines.
 */
export function extractHashes(raw, { max = 4 } = {}) {
  const found = [];
  let i = 0;
  while (i < raw.length && found.length < max) {
    const ch = raw[i];
    if (ch === "{" || ch === "[") {
      const p = new Parser(raw.slice(i));
      try {
        const value = p.parseOneValue();
        found.push({ text: raw.slice(i, i + p.i), value });
        i += p.i;
        continue;
      } catch {
        // not a parseable literal from here, move on
      }
    }
    i++;
  }
  return found;
}

/**
 * Convenience for agents: take raw failing-test output OR two explicit hashes,
 * and return the diff report. Accepts { raw } or { expected, actual }.
 */
export function diffFromInput({ raw, expected, actual }, opts = {}) {
  if (expected !== undefined && actual !== undefined) {
    return diffRubyHashes(expected, actual, opts);
  }
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new SyntaxError("Provide either { expected, actual } hash strings or { raw } test output");
  }
  const found = extractHashes(raw);
  if (found.length < 2) {
    if (found.length === 1) {
      return {
        equal: null,
        summary: "Only one hash found in input, returning its JSON conversion",
        json: toJsonValue(found[0].value),
      };
    }
    throw new SyntaxError("Could not find two Ruby hash literals in the input");
  }
  return diffRubyHashes(found[0].text, found[1].text, opts);
}
