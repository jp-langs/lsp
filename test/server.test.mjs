// test/server.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  createMessageConnection,
  StreamMessageReader,
  StreamMessageWriter,
} from "vscode-jsonrpc/node.js";

test("JPCL over stdio", { timeout: 10000 }, async t => {
  const root = mkdtempSync(join(tmpdir(), "jpcl-lsp-"));
  const server = spawn(process.execPath, ["dist/server.js", "--stdio"], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  const client = createMessageConnection(
    new StreamMessageReader(server.stdout),
    new StreamMessageWriter(server.stdin),
  );
  t.after(() => {
    client.dispose();
    server.kill();
    rmSync(root, { recursive: true, force: true });
  });
  const diagnostics = new Map();
  client.onNotification("textDocument/publishDiagnostics", result => {
    diagnostics.set(result.uri, result.diagnostics);
  });
  client.listen();
  const request = (method, params) => client.sendRequest(method, params);
  const notify = (method, params) => client.sendNotification(method, params);
  const uri = name => pathToFileURL(join(root, name)).href;
  const result = await request("initialize", {
    processId: process.pid,
    rootUri: uri("."),
    capabilities: {},
  });
  assert.ok(result.capabilities.hoverProvider);
  await notify("initialized", {});
  const textDocument = { uri: uri("data.jp") };
  const open = (name, text) => notify("textDocument/didOpen", {
    textDocument: {
      uri: uri(name),
      version: 1,
      languageId: "jpcl",
      text,
    },
  });
  const schema = "[string]\nport: integer\nsettings?: {enabled: boolean}";
  writeFileSync(join(root, "schema.jp"), schema);
  await open("data.jp", "~schema: ./schema.jp\n[web]\nport:3032\n");
  const symbols = () => request("textDocument/documentSymbol", { textDocument });
  const at = (line, character) => ({
    textDocument,
    position: { line, character },
  });
  assert.equal((await symbols())[1].children[0].name, "port");
  assert.deepEqual(diagnostics.get(textDocument.uri), []);
  const completions = await request("textDocument/completion", at(3, 0));
  assert.equal(completions[0].label, "settings");
  assert.match(completions[0].detail, /optional/);
  const hover = await request("textDocument/hover", at(2, 1));
  assert.match(hover.contents, /integer/);
  const definition = await request("textDocument/definition", at(2, 1));
  assert.equal(definition.uri, uri("schema.jp"));
  assert.equal(definition.range.start.line, 1);
  assert.ok((await request("textDocument/foldingRange", { textDocument })).length);
  const format = () => request("textDocument/formatting", {
    textDocument,
    options: { tabSize: 2, insertSpaces: true },
  });
  assert.match((await format())[0].newText, /port: 3032/);
  await open("schema.jp", schema.replace("integer", "string"));
  await symbols();
  assert.match(diagnostics.get(textDocument.uri)[0].message, /expected string/);
  assert.equal(diagnostics.get(textDocument.uri)[0].range.start.line, 2);
  await notify("textDocument/didClose", { textDocument: { uri: uri("schema.jp") } });
  await symbols();
  assert.deepEqual(diagnostics.get(textDocument.uri), []);
  let version = 1;
  const change = async text => {
    await notify("textDocument/didChange", {
      textDocument: { ...textDocument, version: ++version },
      contentChanges: [{ text }],
    });
    await symbols();
    return diagnostics.get(textDocument.uri);
  };
  assert.deepEqual(await change("~~ keep\na:1"), []);
  assert.deepEqual(await format(), []);
  assert.equal((await change("broken: ["))[0].severity, 1);
  assert.match((await change("~schema: ../outside.jp"))[0].message, /outside workspace/);
  symlinkSync(process.execPath, join(root, "outside.jp"));
  assert.match((await change("~schema: ./outside.jp"))[0].message, /outside workspace/);
  await request("shutdown");
  await notify("exit");
});
