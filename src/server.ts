#!/usr/bin/env node
// src/server.ts
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dumps } from "jpcl-lang/core";
import {
  CompletionItemKind,
  createConnection,
  SymbolKind,
  TextDocuments,
  TextDocumentSyncKind,
  type DocumentSymbol,
  type FoldingRange,
} from "vscode-languageserver/node.js";
import { TextDocument } from "vscode-languageserver-textdocument";
import { contextAt, describe, inspect, range, type Model } from "./model.js";
import type { OutlineSymbol } from "./outline.js";

const connection = createConnection(process.stdin, process.stdout);
const documents = new TextDocuments(TextDocument);
const models = new Map<string, Model>();
let roots: string[] = [];

connection.onInitialize(params => {
  const folders = params.workspaceFolders?.map(folder => folder.uri) ?? [params.rootUri];
  roots = folders.flatMap(uri => {
    if (!uri?.startsWith("file:")) return [];
    try {
      return [realpathSync(fileURLToPath(uri))];
    } catch {
      return [];
    }
  });
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      documentSymbolProvider: true,
      foldingRangeProvider: true,
      documentFormattingProvider: true,
      hoverProvider: true,
      definitionProvider: true,
      completionProvider: { triggerCharacters: [":", " "] },
    },
  };
});

function validate(document: TextDocument) {
  const model = inspect(document, roots, uri => documents.get(uri));
  models.set(document.uri, model);
  void connection.sendDiagnostics({
    uri: document.uri,
    version: document.version,
    diagnostics: model.diagnostics,
  });
}

function refresh(uri: string) {
  for (const model of models.values()) {
    if (model.document.uri !== uri && model.schema?.uri === uri) validate(model.document);
  }
}

documents.onDidChangeContent(({ document }) => {
  validate(document);
  refresh(document.uri);
});
documents.onDidClose(({ document }) => {
  models.delete(document.uri);
  void connection.sendDiagnostics({ uri: document.uri, diagnostics: [] });
  refresh(document.uri);
});
connection.onDidChangeWatchedFiles(() => documents.all().forEach(validate));

connection.onDocumentSymbol(({ textDocument }) => {
  const model = models.get(textDocument.uri);
  if (!model) return [];
  function symbol(entry: OutlineSymbol): DocumentSymbol {
    return {
      name: entry.name || '""',
      kind: entry.kind === "section" ? SymbolKind.Namespace : SymbolKind.Property,
      range: range(model!.document, entry.start, entry.end),
      selectionRange: range(model!.document, entry.nameStart, entry.nameEnd),
      children: entry.children.map(symbol),
    };
  }
  return model.outline.symbols.map(symbol);
});

connection.onFoldingRanges(({ textDocument }) => {
  const model = models.get(textDocument.uri);
  if (!model) return [];
  const folds: FoldingRange[] = [];
  const add = (entry: { start: number; end: number }) => {
    const startLine = model.document.positionAt(entry.start).line;
    const endLine = model.document.positionAt(entry.end).line;
    if (endLine > startLine) folds.push({ startLine, endLine });
  };
  const visit = (field: OutlineSymbol) => {
    add(field);
    field.children.forEach(visit);
  };
  model.outline.symbols.forEach(visit);
  model.outline.blockComments.forEach(add);
  return folds;
});

connection.onDocumentFormatting(({ textDocument, options }) => {
  const model = models.get(textDocument.uri);
  if (!model?.data || model.outline.comments.length) return [];
  const text = model.document.getText();
  // Schema shorthand would be quoted as a literal key by the data writer.
  if (/\?\s*:|^\s*\[string\]/m.test(text) && !model.schema) return [];
  const newText = dumps(model.data, { indent: Math.min(16, Math.max(1, options.tabSize)) });
  if (newText === text) return [];
  return [{ range: range(model.document, 0, text.length), newText }];
});

connection.onCompletion(({ textDocument, position }) => {
  const model = models.get(textDocument.uri);
  if (!model) return [];
  const offset = model.document.offsetAt(position);
  const { fields, rules } = contextAt(model, offset);
  const prefix = model.document.getText().slice(0, offset).split("\n").at(-1)!;
  if (/:\s*\w*$/.test(prefix)) {
    return ["true", "false", "null"].map(label => ({ label, kind: CompletionItemKind.Value }));
  }
  return rules.filter(rule => rule.kind === "key").flatMap(rule => {
    const label = rule.name.replace(/\?$/, "");
    if (fields.some(field => field.name === label)) return [];
    const key = /^[\w.-]+$/.test(label) ? label : JSON.stringify(label);
    return [{
      label,
      detail: describe(model, rule),
      kind: CompletionItemKind.Property,
      insertText: key + ": ",
    }];
  });
});

connection.onHover(({ textDocument, position }) => {
  const model = models.get(textDocument.uri);
  if (!model) return null;
  const { rule, field } = contextAt(model, model.document.offsetAt(position));
  if (!rule || !field) return null;
  return {
    contents: field.name + ": " + describe(model, rule),
    range: range(model.document, field.nameStart, field.nameEnd),
  };
});

connection.onDefinition(({ textDocument, position }) => {
  const model = models.get(textDocument.uri);
  if (!model?.schema) return null;
  const { rule, field } = contextAt(model, model.document.offsetAt(position));
  if (!rule && field?.name !== "~schema") return null;
  return {
    uri: model.schema.uri,
    range: range(model.schema, rule?.nameStart ?? 0, rule?.nameEnd ?? 0),
  };
});

documents.listen(connection);
connection.listen();
