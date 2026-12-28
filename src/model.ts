// src/model.ts
import { readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JPDecodeError, loads, type JPObject } from "jpcl-lang/core";
import { TextDocument } from "vscode-languageserver-textdocument";
import { DiagnosticSeverity, type Diagnostic } from "vscode-languageserver/node.js";
import { analyse, type OutlineSymbol } from "./outline.js";

export function range(doc: TextDocument, start: number, end: number) {
  return {
    start: doc.positionAt(start),
    end: doc.positionAt(end),
  };
}

function inside(root: string, file: string) {
  const path = relative(root, file);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep);
}

function schemaDocument(
  document: TextDocument,
  reference: string,
  roots: string[],
  lookup: (uri: string) => TextDocument | undefined,
) {
  if (!document.uri.startsWith("file:") || isAbsolute(reference) || !reference.endsWith(".jp")) {
    throw new Error("Expected a relative .jp schema path in a local document");
  }

  const folder = realpathSync(dirname(fileURLToPath(document.uri)));
  const workspace = roots.filter(root => inside(root, folder));
  const target = resolve(folder, reference);
  const allowed = workspace.length ? workspace : [folder];
  if (!allowed.some(root => inside(root, target))) throw new Error("Schema outside workspace");
  const uri = pathToFileURL(target).href;
  const open = lookup(uri);
  if (open) return open;

  const file = realpathSync(target);
  if (!allowed.some(root => inside(root, file))) throw new Error("Schema outside workspace");
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 2 ** 22) throw new Error("Expected a schema file up to 4 MiB");
  const source = new TextDecoder("utf-8", { fatal: true }).decode(readFileSync(file));
  return TextDocument.create(uri, "jpcl", 0, source);
}

export function inspect(
  document: TextDocument,
  roots: string[],
  lookup: (uri: string) => TextDocument | undefined,
) {
  const text = document.getText();
  const outline = analyse(text);
  const diagnostics: Diagnostic[] = [];
  let data: JPObject | undefined;
  let schema: TextDocument | undefined;

  try {
    data = loads(text, {
      resolveSchema(reference) {
        schema = schemaDocument(document, reference, roots, lookup);
        return schema.getText();
      },
    });
  } catch (error) {
    const syntax = error instanceof JPDecodeError && error.filename === null;
    const message = syntax ? error.rawMessage : error instanceof Error ? error.message : String(error);
    const path = /^<input>: (\/.*?): /.exec(message)?.[1];
    let fields = outline.symbols;
    let target = fields.find(field => field.name === "~schema");
    for (const part of path?.slice(1).split("/") ?? []) {
      const name = part.replaceAll("~1", "/").replaceAll("~0", "~");
      const field = fields.find(entry => entry.name === name);
      if (!field) break;
      target = field;
      fields = field.children;
    }
    const start = syntax ? error.pos : target?.nameStart ?? 0;
    diagnostics.push({
      range: range(document, start, syntax ? start + 1 : target?.nameEnd ?? start + 1),
      message,
      severity: DiagnosticSeverity.Error,
      source: "jpcl",
    });
  }

  return {
    document,
    outline,
    data,
    diagnostics,
    schema,
    rules: schema ? analyse(schema.getText()).symbols : [],
  };
}

export type Model = ReturnType<typeof inspect>;

function ruleName(rule: OutlineSymbol) {
  return rule.name.replace(/\?$/, "");
}

export function contextAt(model: Model, offset: number) {
  let rules = model.rules;
  let fields = model.outline.symbols;
  const text = model.document.getText();
  const section = fields.filter(field => field.kind === "section" && field.start <= offset).at(-1);
  if (section) {
    const header = rules.find(rule => rule.kind === "section" && rule.name === "string");
    rules = header?.children ?? rules;
    fields = section.children;
    if (!header) {
      const named = rules.find(rule => ruleName(rule) === section.name);
      rules = named?.children.find(rule => rule.name === "fields")?.children ?? named?.children ?? [];
    }
  }
  for (;;) {
    const field = fields.find(entry => entry.start <= offset && offset <= entry.end);
    const rule = rules.find(entry => ruleName(entry) === field?.name);
    if (!field || offset <= field.nameEnd || !text.slice(field.nameEnd, offset).match(/^\s*:\s*\{/)) {
      return { rules, fields, field, rule };
    }
    fields = field.children;
    rules = rule?.children.find(entry => entry.name === "fields")?.children ?? rule?.children ?? [];
  }
}

export function describe(model: Model, rule: OutlineSymbol) {
  const source = model.schema?.getText() ?? "";
  const type = rule.children.find(entry => entry.name === "type");
  const item = type ?? rule;
  const value = source.slice(item.nameEnd, item.end).replace(/^\s*:\s*/, "");
  const optional = rule.name.endsWith("?") || rule.children.some(entry =>
    entry.name === "optional" && /:\s*true/i.test(source.slice(entry.nameEnd, entry.end))
  );
  return (value.startsWith("{") ? "object" : value) + (optional ? " (optional)" : " (required)");
}
