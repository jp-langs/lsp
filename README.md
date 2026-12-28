<!-- README.md -->
# JPCL language server

A standalone Node.js 20+ stdio language server for JPCL 3. Use language ID
`jpcl` for `.jp` files. The executable accepts `jpcl-lsp --stdio`.

## Build and install locally

From this directory, run

```sh
bun install --frozen-lockfile
bun run typecheck
bun run test
npm pack
npm install --global ./jpcl-language-server-0.1.0.tgz
```

Alternatively configure a client to run `node /absolute/path/to/dist/server.js --stdio`
after `bun run build`. No registry publication is needed.

## Editor features

- Incremental synchronization, syntax and schema diagnostics from `jpcl-lang`.
- Schema field completion, hover and go-to-definition for named fields and
  shared `[string]` sections, including optional fields. Go to definition
  on `~schema` opens the schema.
- Document symbols, folding and whole-document formatting. Formatting skips
  invalid files, comments and apparent schema shorthand to preserve them.
- Open schema buffers take precedence over disk. Clients can send
  `workspace/didChangeWatchedFiles` for external changes to `**/*.jp`.

Save both examples in the same workspace and try completion below `port`.

```jpcl
~~ services.jp
~schema: ./schema.jp
[web]
port: 3032
```

```jpcl
~~ schema.jp
[string]
port: {type: integer, min: 1, max: 65535}
settings?: {enabled: boolean}
```

Disk schema references must be relative `.jp` files up to 4 MiB inside
the workspace containing the document. Without a workspace root the
document directory is used. Symlinks are checked before reading.

Navigation uses a tolerant outline. Array elements and complex dotted
section paths may have validation without field-level navigation.
Standalone schemas are parsed as JPCL and their rules are checked when
a document references them.

## Clients

In VS Code set `jpcl.server.path` to the installed executable in user settings
and reload a trusted window. With the JPCL Vim package on Neovim 0.11+,
use `vim.lsp.enable('jpcl')`. Other clients should launch the server over
stdio with the project folder as root.
