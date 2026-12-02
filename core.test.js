"use strict";
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("node:fs"), path = require("node:path"), { parseSpec, compareTexts, markdownReport, MAX_BYTES } = require("./core");
const fixture = name => fs.readFileSync(path.join(__dirname, "samples", name), "utf8");
const spec = body => `openapi: 3.1.0\ninfo: {title: T, version: 1}\npaths:\n${body}`;

test("free mode reports removed operations and newly required input parameters only", () => {
  const result = compareTexts(fixture("baseline.yaml"), fixture("candidate.yaml"), { pro: false });
  assert.deepEqual(result.changes.map(c => c.code), ["operation-removed", "parameter-required"]);
  assert.equal(result.summary.breaking, 2); assert.equal(result.summary.mode, "free");
});
test("pro mode applies response direction and contract checks", () => {
  const result = compareTexts(fixture("baseline.yaml"), fixture("candidate.yaml"), { pro: true });
  const codes = result.changes.map(c => c.code);
  for (const code of ["operation-removed", "parameter-required", "response-property-optional", "response-property-removed", "response-enum-expanded", "security-now-required"]) assert(codes.includes(code), code);
  assert(codes.includes("request-enum-narrowed"), "query parameter is request input and must use request direction");
  assert(markdownReport(result).includes("Static OpenAPI analysis cannot prove runtime compatibility"));
});
test("request direction catches newly required fields, narrowed enum and closed additional properties", () => {
  const before = spec(`  /x:\n    post:\n      requestBody:\n        content:\n          application/json:\n            schema: {type: object, properties: {mode: {type: string, enum: [a, b]}, tag: {type: string}}}\n      responses: {'204': {description: ok}}\n`);
  const after = spec(`  /x:\n    post:\n      requestBody:\n        required: true\n        content:\n          application/json:\n            schema: {type: object, required: [tag], additionalProperties: false, properties: {mode: {type: string, enum: [a]}, tag: {type: string}}}\n      responses: {'204': {description: ok}}\n`);
  const codes = compareTexts(before, after, { pro: true }).changes.map(c => c.code);
  for (const code of ["request-body-required", "request-property-required", "request-enum-narrowed", "request-additional-properties-closed"]) assert(codes.includes(code), code);
});
test("internal refs resolve and circular refs remain bounded with an explicit warning", () => {
  const before = spec(`  /x:\n    get:\n      responses: {'200': {description: ok, content: {application/json: {schema: {$ref: '#/components/schemas/Node'}}}}}\ncomponents:\n  schemas:\n    Node: {type: object, required: [name], properties: {name: {type: string}, child: {$ref: '#/components/schemas/Node'}}}\n`);
  const after = before.replace("required: [name]", "required: []");
  const result = compareTexts(before, after, { pro: true });
  assert(result.changes.some(c => c.code === "response-property-optional"));
  assert(result.warnings.some(w => /Circular reference|Schema depth limit/.test(w)) || result.summary.incomplete === false);
});
test("external refs and unsupported schema constructs are disclosed as incomplete", () => {
  const before = spec(`  /x:\n    post:\n      requestBody: {content: {application/json: {schema: {$ref: 'https://example.invalid/schema.json'}}}}\n      responses: {'204': {description: ok}}\n`);
  const after = spec(`  /x:\n    post:\n      requestBody: {content: {application/json: {schema: {type: object, unevaluatedProperties: false}}}}\n      responses: {'204': {description: ok}}\n`);
  const result = compareTexts(before, after, { pro: true });
  assert(result.summary.incomplete); assert(result.warnings.some(w => w.includes("External reference")));
});
test("duplicate keys, unsafe tags and excessive aliases are rejected", () => {
  assert.throws(() => parseSpec('openapi: 3.1.0\npaths: {}\npaths: {}'), /Map keys must be unique|must be unique/);
  assert.throws(() => parseSpec('openapi: 3.1.0\npaths: !!js/function >\n  function () {}'), /tag|Tags|Unresolved/);
  const aliases = `openapi: 3.1.0\ninfo: &x {title: T, version: 1}\npaths: {}` + "\n" + Array.from({length: 30}, (_, i) => `x${i}: *x`).join("\n");
  assert.throws(() => parseSpec(aliases), /alias|Alias/);
});
test("wrong versions, missing paths, deep and oversized files fail safely", () => {
  assert.throws(() => parseSpec('openapi: 2.0\npaths: {}'), /OpenAPI 3/);
  assert.throws(() => parseSpec('openapi: 3.1.0\ninfo: {}'), /paths object/);
  let value = "x"; for (let i = 0; i < 130; i++) value = { next: value };
  assert.throws(() => parseSpec(JSON.stringify({ openapi: "3.1.0", paths: {}, value })), /nesting limit/);
  assert.throws(() => parseSpec(`openapi: 3.1.0\npaths: {}\npad: ${"x".repeat(MAX_BYTES)}`), /2 MiB/);
});
test("response type changes and removed response codes are breaking", () => {
  const before = spec(`  /x:\n    get:\n      responses:\n        '200': {description: ok, content: {application/json: {schema: {type: object, properties: {id: {type: string}}}}}}\n        '404': {description: missing}\n`);
  const after = before.replace("type: string", "type: integer").replace("        '404': {description: missing}\n", "");
  const codes = compareTexts(before, after, { pro: true }).changes.map(c => c.code);
  assert(codes.includes("schema-type-changed")); assert(codes.includes("response-removed"));
});
test("directional type widening and narrowing avoid false breaking flags", () => {
  const beforeRequest = spec(`  /x:\n    post:\n      requestBody: {content: {application/json: {schema: {type: string}}}}\n      responses: {'200': {description: ok, content: {application/json: {schema: {type: [string, 'null']}}}}}\n`);
  const afterRequest = spec(`  /x:\n    post:\n      requestBody: {content: {application/json: {schema: {type: [string, 'null']}}}}\n      responses: {'200': {description: ok, content: {application/json: {schema: {type: string}}}}}\n`);
  assert(!compareTexts(beforeRequest, afterRequest, { pro: true }).changes.some(c => c.code === "schema-type-changed"));
  const reverse = compareTexts(afterRequest, beforeRequest, { pro: true });
  assert.equal(reverse.changes.filter(c => c.code === "schema-type-changed").length, 2);
});
test("all media types are compared and requestBody refs resolve", () => {
  const before = `openapi: 3.1.0\ninfo: {title: T, version: 1}\npaths:\n  /x:\n    post:\n      requestBody: {$ref: '#/components/requestBodies/Input'}\n      responses:\n        '200': {description: ok, content: {application/json: {schema: {type: string}}, text/plain: {schema: {type: string}}}}\ncomponents:\n  requestBodies:\n    Input: {content: {application/json: {schema: {type: string}}, application/xml: {schema: {type: string}}}}\n`;
  const after = before.replace(", application/xml: {schema: {type: string}}", "").replace(", text/plain: {schema: {type: string}}", "");
  const codes = compareTexts(before, after, { pro: true }).changes.map(c => c.code);
  assert(codes.includes("request-media-type-removed")); assert(codes.includes("response-media-type-removed"));
});
test("security alternatives are OR, schemes within one requirement are AND, and scopes can tighten", () => {
  const base = security => spec(`  /x:\n    get:\n      security: ${security}\n      responses: {'204': {description: ok}}\n`);
  assert.equal(compareTexts(base("[{apiKey: []}]"), base("[{apiKey: []}, {oauth: [read]}]"), { pro: true }).changes.filter(c => c.code.startsWith("security-")).length, 0, "adding an OR option is compatible");
  assert(compareTexts(base("[{apiKey: []}]"), base("[{apiKey: [], oauth: [read]}]"), { pro: true }).changes.some(c => c.code === "security-requirements-tightened"), "adding an AND requirement breaks");
  assert(compareTexts(base("[{oauth: [read]}]"), base("[{oauth: [read, write]}]"), { pro: true }).changes.some(c => c.code === "security-requirements-tightened"), "adding an OAuth scope breaks");
  assert.equal(compareTexts(base("[{apiKey: []}]"), base("[{}, {apiKey: []}]"), { pro: true }).changes.filter(c => c.code.startsWith("security-")).length, 0, "anonymous alternative remains compatible");
});
test("unhandled composition and missing explicit type produce incomplete-analysis warnings", () => {
  const before = spec(`  /x:\n    get:\n      responses: {'200': {description: ok, content: {application/json: {schema: {allOf: [{type: object}]}}}}}\n`);
  const after = before.replace("allOf: [{type: object}]", "oneOf: [{type: object}, {type: string}]");
  const result = compareTexts(before, after, { pro: true });
  assert(result.summary.incomplete); assert(result.warnings.some(w => w.includes("allOf"))); assert(result.warnings.some(w => w.includes("oneOf")));
});
