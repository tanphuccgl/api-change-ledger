"use strict";
const YAML = require("yaml");

const MAX_BYTES = 2 * 1024 * 1024;
const MAX_DEPTH = 120;
const MAX_NODES = 180000;
const METHODS = ["get", "put", "post", "delete", "options", "head", "patch", "trace"];

function pointerEscape(s) { return String(s).replace(/~/g, "~0").replace(/\//g, "~1"); }
function decodePointer(s) { return s.replace(/~1/g, "/").replace(/~0/g, "~"); }
function countTree(value, depth = 0, state = { count: 0 }, seen = new Set()) {
  if (depth > MAX_DEPTH) throw Error(`OpenAPI document exceeds the ${MAX_DEPTH}-level nesting limit.`);
  if (value && typeof value === "object") {
    if (seen.has(value)) return state;
    seen.add(value);
    if (++state.count > MAX_NODES) throw Error(`OpenAPI document exceeds the ${MAX_NODES.toLocaleString()}-node limit.`);
    for (const v of Object.values(value)) countTree(v, depth + 1, state, seen);
  }
  return state;
}
function parseSpec(text, name = "OpenAPI document") {
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw Error(`${name} exceeds the 2 MiB local-analysis limit.`);
  const doc = YAML.parseDocument(text, { uniqueKeys: true, merge: false, schema: "core", prettyErrors: true });
  if (doc.errors.length) throw Error(`${name}: ${doc.errors[0].message}`);
  if (doc.warnings.length) throw Error(`${name}: unsupported or ambiguous YAML: ${doc.warnings[0].message}`);
  let spec;
  try { spec = doc.toJS({ maxAliasCount: 25 }); } catch (e) { throw Error(`${name}: ${e.message}`); }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) throw Error(`${name} must contain one OpenAPI object.`);
  if (!/^3\.(0|1)(?:\.|$)/.test(String(spec.openapi || ""))) throw Error(`${name} must declare OpenAPI 3.0.x or 3.1.x.`);
  if (!spec.paths || typeof spec.paths !== "object" || Array.isArray(spec.paths)) throw Error(`${name} must contain a paths object.`);
  countTree(spec);
  return spec;
}
function getPointer(root, ref) {
  if (typeof ref !== "string" || !ref.startsWith("#/")) return undefined;
  let cur = root;
  for (const part of ref.slice(2).split("/").map(decodePointer)) {
    if (!cur || typeof cur !== "object" || !Object.prototype.hasOwnProperty.call(cur, part)) return undefined;
    cur = cur[part];
  }
  return cur;
}
function resolver(root, warnings) {
  return function resolve(value, stack = new Set(), depth = 0) {
    if (!value || typeof value !== "object" || !value.$ref) return value;
    if (typeof value.$ref !== "string" || !value.$ref.startsWith("#/")) {
      warnings.add(`External reference not analyzed: ${String(value.$ref)}`); return undefined;
    }
    if (depth > 40) { warnings.add(`Reference depth limit reached at ${value.$ref}`); return undefined; }
    if (stack.has(value.$ref)) { warnings.add(`Circular reference inspected once: ${value.$ref}`); return getPointer(root, value.$ref); }
    const target = getPointer(root, value.$ref);
    if (!target) { warnings.add(`Unresolved internal reference: ${value.$ref}`); return undefined; }
    const next = new Set(stack); next.add(value.$ref);
    return target.$ref ? resolve(target, next, depth + 1) : target;
  };
}
function schemaTypes(s) {
  if (!s) return [];
  const t = Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
  return s.nullable && !t.includes("null") ? [...t, "null"] : t;
}
function hasUnsupported(s, where, warnings) {
  for (const keyword of ["allOf", "anyOf", "oneOf", "not", "if", "then", "else", "dependentSchemas", "unevaluatedProperties", "patternProperties", "discriminator"])
    if (s && Object.prototype.hasOwnProperty.call(s, keyword)) warnings.add(`Unsupported JSON Schema keyword '${keyword}' at ${where}; report may be incomplete.`);
}
function change(severity, code, message, pointer, side = "candidate", detail = {}) {
  return { severity, code, message, pointer, side, ...detail };
}
function compareSchema(oldRaw, newRaw, direction, pointer, oldResolve, newResolve, changes, warnings, seen = new Set(), depth = 0) {
  if (depth > 45) { warnings.add(`Schema depth limit reached at ${pointer}`); return; }
  const refPair = oldRaw?.$ref && newRaw?.$ref ? `${direction}|${oldRaw.$ref}|${newRaw.$ref}` : null;
  if (refPair && seen.has(refPair)) { warnings.add(`Circular reference comparison stopped at ${oldRaw.$ref} ↔ ${newRaw.$ref}.`); return; }
  const oldS = oldResolve(oldRaw), newS = newResolve(newRaw);
  if (!oldS || !newS) return;
  const key = refPair || `${direction}|${pointer}`;
  if (seen.has(key)) return; seen.add(key);
  hasUnsupported(oldS, pointer, warnings); hasUnsupported(newS, pointer, warnings);
  const ot = schemaTypes(oldS), nt = schemaTypes(newS);
  if ((ot.length === 0) !== (nt.length === 0)) warnings.add(`Type compatibility could not be proven at ${pointer} because one schema has no explicit type.`);
  if (ot.length && nt.length) {
    const requestRejected = direction === "request" && ot.some(x => !nt.includes(x));
    const responseAdded = direction === "response" && nt.some(x => !ot.includes(x));
    if (requestRejected || responseAdded) changes.push(change("breaking", "schema-type-changed", `${direction} schema type changed from ${ot.join(" | ")} to ${nt.join(" | ")}.`, pointer));
  }
  if (Array.isArray(oldS.enum) && Array.isArray(newS.enum)) {
    const oldVals = new Set(oldS.enum.map(JSON.stringify)), newVals = new Set(newS.enum.map(JSON.stringify));
    const removed = [...oldVals].filter(v => !newVals.has(v)), added = [...newVals].filter(v => !oldVals.has(v));
    if (direction === "request" && removed.length) changes.push(change("breaking", "request-enum-narrowed", `Request enum no longer accepts ${removed.join(", ")}.`, pointer));
    if (direction === "response" && added.length) changes.push(change("breaking", "response-enum-expanded", `Response enum may now return ${added.join(", ")}.`, pointer));
  }
  const oldReq = new Set(Array.isArray(oldS.required) ? oldS.required : []), newReq = new Set(Array.isArray(newS.required) ? newS.required : []);
  if (direction === "request") for (const name of newReq) if (!oldReq.has(name)) changes.push(change("breaking", "request-property-required", `Request property '${name}' became required.`, `${pointer}/required`));
  if (direction === "response") for (const name of oldReq) if (!newReq.has(name)) changes.push(change("breaking", "response-property-optional", `Required response property '${name}' is no longer guaranteed.`, `${pointer}/required`));
  const oldProps = oldS.properties && typeof oldS.properties === "object" ? oldS.properties : {};
  const newProps = newS.properties && typeof newS.properties === "object" ? newS.properties : {};
  if (direction === "response") for (const name of Object.keys(oldProps)) if (!Object.prototype.hasOwnProperty.call(newProps, name)) changes.push(change("breaking", "response-property-removed", `Response property '${name}' was removed.`, `${pointer}/properties/${pointerEscape(name)}`, "baseline"));
  if (direction === "request" && newS.additionalProperties === false) for (const name of Object.keys(oldProps)) if (!Object.prototype.hasOwnProperty.call(newProps, name)) changes.push(change("breaking", "request-property-removed", `Request property '${name}' was removed while undeclared properties are rejected.`, `${pointer}/properties/${pointerEscape(name)}`, "baseline"));
  for (const name of Object.keys(oldProps)) if (Object.prototype.hasOwnProperty.call(newProps, name)) compareSchema(oldProps[name], newProps[name], direction, `${pointer}/properties/${pointerEscape(name)}`, oldResolve, newResolve, changes, warnings, seen, depth + 1);
  if (oldS.items && newS.items) compareSchema(oldS.items, newS.items, direction, `${pointer}/items`, oldResolve, newResolve, changes, warnings, seen, depth + 1);
  if (direction === "request" && oldS.additionalProperties !== false && newS.additionalProperties === false) changes.push(change("breaking", "request-additional-properties-closed", "Request schema no longer accepts undeclared properties.", `${pointer}/additionalProperties`));
}
function params(pathItem, op, resolve, basePointer) {
  const out = new Map();
  const pathParams = Array.isArray(pathItem?.parameters) ? pathItem.parameters : [], opParams = Array.isArray(op?.parameters) ? op.parameters : [];
  for (const [i, raw] of pathParams.entries()) {
    const p = resolve(raw); if (p && p.name && p.in) out.set(`${p.in}:${p.name}`, { value: p, pointer: `${basePointer.replace(/\/[^/]+$/, "")}/parameters/${i}` });
  }
  for (const [i, raw] of opParams.entries()) {
    const p = resolve(raw); if (p && p.name && p.in) out.set(`${p.in}:${p.name}`, { value: p, pointer: `${basePointer}/parameters/${i}` });
  }
  return out;
}
function contentSchemas(content, pointer, warnings) {
  const out = new Map();
  if (!content || typeof content !== "object") return out;
  for (const [media, entry] of Object.entries(content)) {
    if (media.includes("*")) warnings.add(`Wildcard media type '${media}' at ${pointer} is compared literally; negotiation behavior may differ.`);
    if (entry?.schema) out.set(media.toLowerCase(), { schema: entry.schema, pointer: `${pointer}/${pointerEscape(media)}/schema` });
    else warnings.add(`Media type '${media}' at ${pointer} has no schema and was not structurally compared.`);
  }
  return out;
}
function effectiveSecurity(spec, op) { return op.security === undefined ? spec.security : op.security; }
function allowsAnonymous(sec) { return !Array.isArray(sec) || sec.length === 0 || sec.some(item => item && typeof item === "object" && Object.keys(item).length === 0); }
function securityAlternatives(sec) {
  if (!Array.isArray(sec) || sec.length === 0) return [new Map()];
  return sec.filter(x => x && typeof x === "object" && !Array.isArray(x)).map(item => new Map(Object.entries(item).map(([scheme, scopes]) => [scheme, new Set(Array.isArray(scopes) ? scopes : [])])));
}
function oldSecurityStillWorks(oldReq, newReq) {
  for (const [scheme, newScopes] of newReq) {
    const oldScopes = oldReq.get(scheme); if (!oldScopes) return false;
    for (const scope of newScopes) if (!oldScopes.has(scope)) return false;
  }
  return true;
}
function compareSpecs(oldSpec, newSpec, { pro = false } = {}) {
  const changes = [], warnings = new Set();
  const oldResolve = resolver(oldSpec, warnings), newResolve = resolver(newSpec, warnings);
  for (const [path, oldPathRaw] of Object.entries(oldSpec.paths)) {
    const oldPath = oldResolve(oldPathRaw) || oldPathRaw, newPathRaw = newSpec.paths[path], newPath = newResolve(newPathRaw) || newPathRaw;
    for (const method of METHODS) {
      const oldOp = oldPath?.[method]; if (!oldOp) continue;
      const ptr = `/paths/${pointerEscape(path)}/${method}`;
      const newOp = newPath?.[method];
      if (!newOp) { changes.push(change("breaking", "operation-removed", `${method.toUpperCase()} ${path} was removed.`, ptr, "baseline")); continue; }
      const oldParams = params(oldPath, oldOp, oldResolve, ptr), newParams = params(newPath, newOp, newResolve, ptr);
      for (const [id, pEntry] of newParams) {
        const p = pEntry.value, before = oldParams.get(id)?.value;
        if (p.required === true && before?.required !== true) changes.push(change("breaking", "parameter-required", `${p.in} parameter '${p.name}' is newly required for ${method.toUpperCase()} ${path}.`, pEntry.pointer, "candidate", { free: true }));
      }
      if (!pro) continue;
      for (const [id, pEntry] of oldParams) if (!newParams.has(id)) changes.push(change("warning", "parameter-removed", `${pEntry.value.in} parameter '${pEntry.value.name}' was removed from the contract.`, pEntry.pointer, "baseline"));
      for (const [id, oldEntry] of oldParams) if (newParams.has(id)) { const newEntry = newParams.get(id); compareSchema(oldEntry.value.schema, newEntry.value.schema, "request", `${newEntry.pointer}/schema`, oldResolve, newResolve, changes, warnings); }
      const oldBodyDef = oldResolve(oldOp.requestBody) || oldOp.requestBody, newBodyDef = newResolve(newOp.requestBody) || newOp.requestBody;
      const oldBodies = contentSchemas(oldBodyDef?.content, `${ptr}/requestBody/content`, warnings), newBodies = contentSchemas(newBodyDef?.content, `${ptr}/requestBody/content`, warnings);
      if (oldBodyDef?.required !== true && newBodyDef?.required === true) changes.push(change("breaking", "request-body-required", `Request body became required for ${method.toUpperCase()} ${path}.`, `${ptr}/requestBody`));
      for (const [media, oldBody] of oldBodies) {
        const newBody = newBodies.get(media);
        if (!newBody) changes.push(change("breaking", "request-media-type-removed", `Request media type '${media}' is no longer accepted.`, oldBody.pointer.replace(/\/schema$/, ""), "baseline"));
        else compareSchema(oldBody.schema, newBody.schema, "request", newBody.pointer, oldResolve, newResolve, changes, warnings);
      }
      const oldResponses = oldOp.responses || {}, newResponses = newOp.responses || {};
      for (const [status, oldResponseRaw] of Object.entries(oldResponses)) {
        if (!newResponses[status]) { changes.push(change("breaking", "response-removed", `Response ${status} was removed from ${method.toUpperCase()} ${path}.`, `${ptr}/responses/${pointerEscape(status)}`, "baseline")); continue; }
        const oldResponse = oldResolve(oldResponseRaw) || oldResponseRaw, newResponse = newResolve(newResponses[status]) || newResponses[status];
        const responsePointer = `${ptr}/responses/${pointerEscape(status)}/content`;
        const oldSchemas = contentSchemas(oldResponse?.content, responsePointer, warnings), newSchemas = contentSchemas(newResponse?.content, responsePointer, warnings);
        for (const [media, oldSchema] of oldSchemas) {
          const newSchema = newSchemas.get(media);
          if (!newSchema) changes.push(change("breaking", "response-media-type-removed", `Response ${status} no longer declares media type '${media}'.`, oldSchema.pointer.replace(/\/schema$/, ""), "baseline"));
          else compareSchema(oldSchema.schema, newSchema.schema, "response", newSchema.pointer, oldResolve, newResolve, changes, warnings);
        }
        for (const media of newSchemas.keys()) if (!oldSchemas.has(media)) changes.push(change("warning", "response-media-type-added", `Response ${status} may now negotiate media type '${media}'; verify strict consumers.`, `${ptr}/responses/${pointerEscape(status)}/content/${pointerEscape(media)}`));
      }
      const oldSec = effectiveSecurity(oldSpec, oldOp), newSec = effectiveSecurity(newSpec, newOp), oldAlternatives = securityAlternatives(oldSec), newAlternatives = securityAlternatives(newSec);
      const authBreak = oldAlternatives.some(oldReq => !newAlternatives.some(newReq => oldSecurityStillWorks(oldReq, newReq)));
      if (authBreak) changes.push(change("breaking", allowsAnonymous(oldSec) ? "security-now-required" : "security-requirements-tightened", `Security requirements were tightened for ${method.toUpperCase()} ${path}; an authorization option or OAuth scope accepted before no longer satisfies the contract.`, `${ptr}/security`));
    }
  }
  const rank = { breaking: 0, warning: 1, info: 2 };
  changes.sort((a, b) => rank[a.severity] - rank[b.severity] || a.pointer.localeCompare(b.pointer) || a.code.localeCompare(b.code));
  return { changes, warnings: [...warnings].sort(), summary: { breaking: changes.filter(c => c.severity === "breaking").length, warnings: changes.filter(c => c.severity === "warning").length, incomplete: warnings.size > 0, mode: pro ? "pro" : "free" } };
}
function compareTexts(oldText, newText, options = {}) {
  return compareSpecs(parseSpec(oldText, options.baselineName || "Baseline"), parseSpec(newText, options.candidateName || "Candidate"), options);
}
function markdownReport(result, meta = {}) {
  const label = (name, value, display) => value && /^(file|vscode-remote):/.test(value) ? `${name}: [${display || "open source"}](${value})` : `${name}: ${display || value || name.toLowerCase()}`;
  const lines = ["# API Change Ledger", "", label("Baseline", meta.baseline, meta.baselineLabel), label("Candidate", meta.candidate, meta.candidateLabel), `Mode: **${result.summary.mode === "pro" ? "Pro recursive analysis" : "Free core analysis"}**`, `Generated: ${meta.generatedAt || new Date().toISOString()}`, "", "| Breaking | Warnings | Analysis limits |", "| ---: | ---: | ---: |", `| **${result.summary.breaking}** | ${result.summary.warnings} | ${result.warnings.length} |`, ""];
  for (const severity of ["breaking", "warning", "info"]) {
    const items = result.changes.filter(c => c.severity === severity); if (!items.length) continue;
    lines.push(`## ${severity[0].toUpperCase() + severity.slice(1)}`, "");
    for (const c of items) lines.push(`- **${c.code}** — ${c.message}${c.sourceUri ? ` ([open source](${c.sourceUri}${Number.isInteger(c.line) ? `#L${c.line + 1}` : ""}))` : ""}  `, `  \`${c.pointer}\``);
    lines.push("");
  }
  if (result.warnings.length) { lines.push("## Analysis limits", "", ...result.warnings.map(w => `- ${w}`), ""); }
  lines.push("Static OpenAPI analysis cannot prove runtime compatibility. Test consumers before release.", "");
  return lines.join("\n");
}
module.exports = { parseSpec, compareSpecs, compareTexts, markdownReport, getPointer, MAX_BYTES };
