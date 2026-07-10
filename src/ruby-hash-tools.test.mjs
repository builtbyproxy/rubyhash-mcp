import { test } from "node:test";
import assert from "node:assert/strict";
import {
  parseRubyHash,
  rubyToJson,
  diffRubyHashes,
  diffFromInput,
  extractHashes,
  getDisplayType,
  RubySymbol,
} from "./ruby-hash-tools.mjs";

// --- parsing ---

test("hashrocket string keys", () => {
  assert.deepEqual(rubyToJson('{"a"=>1, "b"=>2}'), { a: 1, b: 2 });
});

test("hashrocket symbol keys", () => {
  assert.deepEqual(rubyToJson("{:name => \"x\", :role => :admin}"), {
    ":name": "x",
    ":role": ":admin",
  });
});

test("modern shorthand keys", () => {
  assert.deepEqual(rubyToJson("{name: \"x\", active: true}"), {
    ":active": true,
    ":name": "x",
  });
});

test("quoted symbol keys via shorthand", () => {
  assert.deepEqual(rubyToJson('{"foo-bar": 1}'), { ":foo-bar": 1 });
});

test("mixed key styles in one hash", () => {
  assert.deepEqual(rubyToJson('{:name => "x", "role" => :admin, seats: 3}'), {
    ":name": "x",
    role: ":admin",
    ":seats": 3,
  });
});

test("symbol and string keys do not collide", () => {
  const parsed = parseRubyHash('{:name => 1, "name" => 2}');
  assert.equal(parsed.size, 2);
});

test("nested hashes and arrays", () => {
  assert.deepEqual(rubyToJson('{"a"=>{"b"=>[1, 2, {"c"=>nil}]}}'), {
    a: { b: [1, 2, { c: null }] },
  });
});

test("nil true false", () => {
  assert.deepEqual(rubyToJson('{"a"=>nil, "b"=>true, "c"=>false}'), {
    a: null,
    b: true,
    c: false,
  });
});

test("trailing commas", () => {
  assert.deepEqual(rubyToJson('{"a"=>1,}'), { a: 1 });
  assert.deepEqual(rubyToJson('{"a"=>[1, 2,],}'), { a: [1, 2] });
});

test("string escapes", () => {
  assert.deepEqual(rubyToJson('{"a"=>"line\\nbreak \\"quoted\\""}'), {
    a: 'line\nbreak "quoted"',
  });
});

test("single quoted strings keep escapes literal except quote and backslash", () => {
  assert.deepEqual(rubyToJson("{'a'=>'no\\nnewline'}"), { a: "no\\nnewline" });
});

test("unicode escapes", () => {
  assert.deepEqual(rubyToJson('{"a"=>"\\u00e9\\u{1F600}"}'), { a: "é\u{1F600}" });
});

test("numbers: negatives, underscores, floats, exponents", () => {
  assert.deepEqual(rubyToJson('{"a"=>-5, "b"=>1_000_000, "c"=>1.5, "d"=>1.0e-5}'), {
    a: -5,
    b: 1000000,
    c: 1.5,
    d: 0.00001,
  });
});

test("integer keys with hashrockets", () => {
  assert.deepEqual(rubyToJson('{1 => "one", 2 => "two"}'), { 1: "one", 2: "two" });
});

test("symbols with ? and !", () => {
  assert.deepEqual(rubyToJson('{"a"=>:valid?, "b"=>:save!}'), { a: ":valid?", b: ":save!" });
});

test("keys are sorted in JSON output", () => {
  const json = rubyToJson('{"z"=>1, "a"=>2, "m"=>3}');
  assert.deepEqual(Object.keys(json), ["a", "m", "z"]);
});

test("top-level arrays parse", () => {
  assert.deepEqual(rubyToJson('[{"a"=>1}, nil]'), [{ a: 1 }, null]);
});

// --- errors ---

test("descriptive error on unquoted word value", () => {
  assert.throws(() => parseRubyHash('{"a"=>admin}'), /Cannot parse 'admin'/);
});

test("descriptive error on object inspection output", () => {
  assert.throws(() => parseRubyHash('{"a"=>#<User id: 1>}'), /Unexpected character|not supported/);
});

test("error on unterminated string", () => {
  assert.throws(() => parseRubyHash('{"a"=>"oops}'), /Unterminated string/);
});

test("error on empty input", () => {
  assert.throws(() => parseRubyHash("  "), /Input is empty/);
});

test("error on trailing content", () => {
  assert.throws(() => parseRubyHash('{"a"=>1} garbage'), /trailing content/);
});

// --- type detection ---

test("display types", () => {
  assert.equal(getDisplayType(null), "nil");
  assert.equal(getDisplayType(new RubySymbol("x")), "Symbol");
  assert.equal(getDisplayType(parseRubyHash('{"a"=>1}')), "Hash");
});

// --- diffing ---

test("diff finds a single changed value", () => {
  const r = diffRubyHashes(
    '{"uid"=>"u@example.test", "active"=>true, "role"=>"admin", "seats"=>3}',
    '{"uid"=>"u@example.test", "active"=>true, "role"=>"editor", "seats"=>3}'
  );
  assert.equal(r.equal, false);
  assert.equal(r.changed.length, 1);
  assert.equal(r.changed[0].path, "role");
  assert.equal(r.changed[0].before, "admin");
  assert.equal(r.changed[0].after, "editor");
  assert.equal(r.changed[0].typeChanged, false);
});

test("diff flags type changes", () => {
  const r = diffRubyHashes('{"count"=>1}', '{"count"=>1.0}');
  assert.equal(r.changed[0].typeChanged, true);
  assert.equal(r.changed[0].beforeType, "Integer");
  assert.equal(r.changed[0].afterType, "Float");
});

test("nil to string is a type change", () => {
  const r = diffRubyHashes('{"a"=>nil}', '{"a"=>"x"}');
  assert.equal(r.changed[0].typeChanged, true);
  assert.equal(r.changed[0].beforeType, "nil");
});

test("diff reports added and removed keys", () => {
  const r = diffRubyHashes('{"a"=>1, "b"=>2}', '{"a"=>1, "c"=>3}');
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].path, "c");
  assert.equal(r.removed.length, 1);
  assert.equal(r.removed[0].path, "b");
});

test("diff distinguishes symbol vs string keys", () => {
  const r = diffRubyHashes('{:name => "x"}', '{"name" => "x"}');
  assert.equal(r.equal, false);
  assert.equal(r.added.length, 1);
  assert.equal(r.removed.length, 1);
  assert.equal(r.removed[0].path, ":name");
  assert.equal(r.added[0].path, "name");
});

test("nested diff paths", () => {
  const r = diffRubyHashes(
    '{"user"=>{"roles"=>["admin", "editor"]}}',
    '{"user"=>{"roles"=>["admin", "viewer"]}}'
  );
  assert.equal(r.changed[0].path, 'user.roles[1]');
});

test("key order does not matter", () => {
  const r = diffRubyHashes('{"a"=>1, "b"=>2}', '{"b"=>2, "a"=>1}');
  assert.equal(r.equal, true);
});

test("array length differences", () => {
  const r = diffRubyHashes('{"a"=>[1]}', '{"a"=>[1, 2]}');
  assert.equal(r.added.length, 1);
  assert.equal(r.added[0].path, "a[1]");
});

// --- extraction from raw test output ---

test("extracts two hashes from minitest diff output", () => {
  const raw = [
    "Expected: {\"role\"=>\"admin\", \"seats\"=>3}",
    "  Actual: {\"role\"=>\"editor\", \"seats\"=>3}",
  ].join("\n");
  const found = extractHashes(raw);
  assert.equal(found.length, 2);
});

test("diffFromInput with raw minitest -/+ output", () => {
  const raw = [
    '-{"uid"=>"u@example.test", "role"=>"admin"}',
    '+{"uid"=>"u@example.test", "role"=>"editor"}',
  ].join("\n");
  const r = diffFromInput({ raw });
  assert.equal(r.equal, false);
  assert.equal(r.changed[0].path, "role");
});

test("diffFromInput with explicit expected and actual", () => {
  const r = diffFromInput({ expected: '{"a"=>1}', actual: '{"a"=>2}' });
  assert.equal(r.changed[0].before, 1);
  assert.equal(r.changed[0].after, 2);
});

test("diffFromInput with a single hash returns JSON conversion", () => {
  const r = diffFromInput({ raw: 'some noise {"a"=>1} more noise' });
  assert.equal(r.equal, null);
  assert.deepEqual(r.json, { a: 1 });
});

test("multiline pretty printed hashes", () => {
  const raw = `
-{"user"=>
-  {"name"=>"a",
-   "role"=>"admin"}}
+{"user"=>
+  {"name"=>"a",
+   "role"=>"editor"}}
`;
  // Diff markers interrupt the literal, so extraction should still find
  // the hashes once markers are stripped by the caller, or fall back sanely.
  const cleaned = raw
    .split("\n")
    .map((l) => l.replace(/^[-+]/, ""))
    .join("\n");
  const found = extractHashes(cleaned);
  assert.equal(found.length, 2);
});
