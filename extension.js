"use strict";
const vscode = require("vscode"), path = require("node:path"), YAML = require("yaml"), { compareTexts, markdownReport, MAX_BYTES } = require("./core"), { License } = require("./license.js"), billing = require("./billing-config.json");

function activate(context) {
  const license = new License(context), diagnostics = vscode.languages.createDiagnosticCollection("api-change-ledger");
  context.subscriptions.push(diagnostics);
  let last = null, reportColumn = null;
  async function plans() {
    const item = await vscode.window.showQuickPick([
      { label: "$1.99 / week", description: "Auto-renews until canceled", plan: "week" },
      { label: "$9.99 / year", description: "Auto-renews until canceled", plan: "year" },
      { label: "$19.99 lifetime", description: "One-time purchase", plan: "lifetime" },
      { label: "Activate an existing license", plan: "activate" }
    ], { title: "Optional API Change Ledger Pro: recursive contract checks, saved URI pairs and reports. Core comparison stays free.", placeHolder: "USD; tax may apply. Up to 3 installations. Purchases handled by Polar." });
    if (!item) return;
    if (item.plan === "activate") return activatePro();
    await vscode.env.openExternal(vscode.Uri.parse(billing.plans[item.plan].url));
  }
  async function requirePro() {
    if (await license.isPro()) return true;
    const choice = await vscode.window.showInformationMessage("This optional feature needs API Change Ledger Pro. Removed-operation and newly-required-parameter checks stay free.", "View plans", "Activate license");
    if (choice === "View plans") await plans(); else if (choice === "Activate license") await activatePro();
    return false;
  }
  async function activatePro() {
    const consent = await vscode.window.showWarningMessage("Activate optional Pro? Your license key, activation ID and random installation label will be sent to api.polar.sh. OpenAPI files and comparison reports are never sent. The key is stored using VS Code SecretStorage; successful validation is cached for up to 12 hours.", { modal: true }, "Agree and activate");
    if (consent !== "Agree and activate") return;
    const key = await vscode.window.showInputBox({ title: "API Change Ledger Pro license", prompt: "Paste your Polar license key. Each key supports up to 3 installations.", password: true, ignoreFocusOut: true, validateInput: v => v.trim().length < 6 ? "Enter a license key" : undefined });
    if (!key) return;
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: "Activating API Change Ledger Pro" }, () => license.activate(key.trim()));
    vscode.window.showInformationMessage("API Change Ledger Pro activated.");
  }
  function sourceLocation(text, pointer) {
    const doc = YAML.parseDocument(text, { uniqueKeys: true, merge: false, schema: "core", keepSourceTokens: true });
    const original = pointer.split("/").slice(1).map(s => s.replace(/~1/g, "/").replace(/~0/g, "~"));
    const parts = []; let node = doc.contents, offset = node?.range?.[0] || 0;
    for (const part of original) {
      let next, nextOffset;
      if (YAML.isSeq(node)) { next = node.get(Number(part), true); nextOffset = next?.range?.[0]; }
      else if (YAML.isMap(node)) { const pair = node.items.find(item => String(item.key?.value) === part); next = pair?.value; nextOffset = pair?.key?.range?.[0] ?? next?.range?.[0]; }
      if (!next) break; node = next; offset = nextOffset ?? offset; parts.push(part);
    }
    const before = text.slice(0, offset), line = (before.match(/\n/g) || []).length;
    return { line, exact: parts.length === original.length, resolvedPointer: "/" + parts.map(s => String(s).replace(/~/g, "~0").replace(/\//g, "~1")).join("/") };
  }
  async function openReport(content, language) {
    const doc = await vscode.workspace.openTextDocument({ language, content });
    if (!reportColumn) reportColumn = vscode.window.visibleTextEditors.length > 1 ? (vscode.window.activeTextEditor?.viewColumn || vscode.ViewColumn.One) : vscode.ViewColumn.Beside;
    const editor = await vscode.window.showTextDocument(doc, { preview: false, viewColumn: reportColumn, preserveFocus: false });
    reportColumn = editor.viewColumn;
    return doc.uri.toString();
  }
  function reportJson(result, meta) { return JSON.stringify({ tool: "API Change Ledger", version: "1.0.0", ...meta, ...result, notice: "Static OpenAPI analysis cannot prove runtime compatibility. Test consumers before release." }, null, 2) + "\n"; }
  async function compareUris(baselineUri, candidateUri) {
    const [baselineStat, candidateStat, pro] = await Promise.all([vscode.workspace.fs.stat(baselineUri), vscode.workspace.fs.stat(candidateUri), license.isPro()]);
    if (baselineStat.size > MAX_BYTES || candidateStat.size > MAX_BYTES) throw Error("Each OpenAPI file must be 2 MiB or smaller.");
    const [baseline, candidate] = await Promise.all([vscode.workspace.fs.readFile(baselineUri), vscode.workspace.fs.readFile(candidateUri)]);
    const oldText = Buffer.from(baseline).toString("utf8"), newText = Buffer.from(candidate).toString("utf8");
    const result = compareTexts(oldText, newText, { pro, baselineName: path.basename(baselineUri.fsPath), candidateName: path.basename(candidateUri.fsPath) });
    const meta = { baseline: baselineUri.toString(), candidate: candidateUri.toString(), baselineLabel: path.basename(baselineUri.fsPath || baselineUri.path), candidateLabel: path.basename(candidateUri.fsPath || candidateUri.path), generatedAt: new Date().toISOString() };
    last = { result, meta, oldText, newText, baselineUri, candidateUri };
    diagnostics.clear();
    const byUri = new Map([[baselineUri.toString(), []], [candidateUri.toString(), []]]);
    for (const c of result.changes) {
      const uri = c.side === "baseline" ? baselineUri : candidateUri, text = c.side === "baseline" ? oldText : newText, location = sourceLocation(text, c.pointer), line = location.line, d = new vscode.Diagnostic(new vscode.Range(line, 0, line, Math.max(1, text.split(/\r?\n/)[line]?.length || 1)), `${c.message} [${c.code}]${location.exact ? "" : ` (nearest source: ${location.resolvedPointer})`}`, c.severity === "breaking" ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning);
      d.source = "API Change Ledger"; d.code = c.code; c.sourceUri = uri.toString(); c.line = line; c.sourceExact = location.exact; c.resolvedPointer = location.resolvedPointer; byUri.get(uri.toString()).push(d);
    }
    for (const [uri, list] of byUri) diagnostics.set(vscode.Uri.parse(uri), list);
    const report = markdownReport(result, meta), opened = await openReport(report, "markdown");
    const mode = pro ? "Pro" : "Free";
    vscode.window.showInformationMessage(`API Change Ledger ${mode}: ${result.summary.breaking} breaking, ${result.summary.warnings} warning(s), ${result.warnings.length} analysis-limit warning(s). OpenAPI files stayed local.`);
    return { report: opened, ...result.summary, limitWarnings: result.warnings.length, mode };
  }
  async function choosePair() {
    const uris = await vscode.window.showOpenDialog({ title: "Select baseline, then candidate OpenAPI file", canSelectMany: true, canSelectFiles: true, canSelectFolders: false, filters: { "OpenAPI JSON or YAML": ["json", "yaml", "yml"] }, openLabel: "Compare selected files" });
    if (!uris) return;
    if (uris.length !== 2) throw Error("Select exactly two files. The first path alphabetically is treated as the baseline; use saved comparison to preserve an explicit order.");
    const sorted = [...uris].sort((a, b) => a.fsPath.localeCompare(b.fsPath));
    const pick = await vscode.window.showQuickPick([{ label: path.basename(sorted[0].fsPath), description: "Baseline", baseline: sorted[0], candidate: sorted[1] }, { label: path.basename(sorted[1].fsPath), description: "Use this as baseline instead", baseline: sorted[1], candidate: sorted[0] }], { title: "Choose the baseline; the other file is the candidate" });
    if (!pick) return;
    return compareUris(pick.baseline, pick.candidate);
  }
  async function saveComparison() {
    if (!(await requirePro())) return;
    const uris = await vscode.window.showOpenDialog({ title: "Select baseline, then candidate OpenAPI file", canSelectMany: true, filters: { "OpenAPI JSON or YAML": ["json", "yaml", "yml"] } });
    if (!uris || uris.length !== 2) throw Error("Select exactly two files.");
    const baseline = await vscode.window.showQuickPick(uris.map(uri => ({ label: path.basename(uri.fsPath), uri })), { title: "Which file is the baseline?" }); if (!baseline) return;
    const candidate = uris.find(uri => uri.toString() !== baseline.uri.toString());
    await context.workspaceState.update("apiChangeLedger.savedPair", { baseline: baseline.uri.toString(), candidate: candidate.toString() });
    vscode.window.showInformationMessage("Comparison file URIs saved in this workspace. File contents were not stored.");
  }
  async function runSavedComparison() {
    if (!(await requirePro())) return;
    const pair = context.workspaceState.get("apiChangeLedger.savedPair"); if (!pair) throw Error("Save a comparison pair in this workspace first.");
    return compareUris(vscode.Uri.parse(pair.baseline), vscode.Uri.parse(pair.candidate));
  }
  async function openSamplePair() {
    const baseline = vscode.Uri.joinPath(context.extensionUri, "samples", "baseline.yaml"), candidate = vscode.Uri.joinPath(context.extensionUri, "samples", "candidate.yaml");
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(baseline), { preview: false, viewColumn: vscode.ViewColumn.One });
    await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(candidate), { preview: false, viewColumn: vscode.ViewColumn.Two });
    return compareUris(baseline, candidate);
  }
  const commands = {
    compareFiles: choosePair, openSamplePair, saveComparison, runSavedComparison,
    exportMarkdown: async () => { if (!(await requirePro())) return; if (!last) throw Error("Run a comparison first."); return openReport(markdownReport(last.result, last.meta), "markdown"); },
    exportJson: async () => { if (!(await requirePro())) return; if (!last) throw Error("Run a comparison first."); return openReport(reportJson(last.result, last.meta), "json"); },
    activatePro, plans,
    deactivatePro: async () => { await license.deactivate(); vscode.window.showInformationMessage("License deactivated and removed from this installation."); }
  };
  for (const [name, fn] of Object.entries(commands)) context.subscriptions.push(vscode.commands.registerCommand(`apiChangeLedger.${name}`, async () => { try { return await fn(); } catch (e) { vscode.window.showErrorMessage(`API Change Ledger: ${e.message}`); return { error: e.message }; } }));
  return { version: "1.0.0", compareUris };
}
module.exports = { activate };
