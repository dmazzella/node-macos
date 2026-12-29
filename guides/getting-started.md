# Getting Started

`@node-ctypes/macos` brings typed native macOS projections (C, CoreFoundation, Objective-C, Foundation, Vision, LocalAuthentication, CoreGraphics, ApplicationServices, CoreBluetooth, UserNotifications, AppKit, and 280+ SDK frameworks) to Node.js 24+ in pure TypeScript — zero C++ addon compilation required beyond [`node-ctypes`](https://www.npmjs.com/package/node-ctypes).

## Requirements

- **Node.js 24.0.0+**
- **macOS 12+** (`arm64` Apple Silicon or `x64` Intel) for live native execution
- **Xcode Command Line Tools** (`xcode-select --install`) when extracting metadata directly from `MacOSX.sdk` (or pre-extracted `.macos.json` metadata via `--metadata <dir>` for offline/cross-platform builds)

## Installation

```sh
npm install @node-ctypes/macos
```

## CLI Quick Start

1. **Search across all 280+ macOS frameworks** (instant `.tbd` stub scan):
   ```sh
   npx node-macos search LAContext VNRecognizeTextRequest CGMainDisplayID
   ```
2. **Write your TypeScript code importing the frameworks you need**:
   ```ts
   import { LAContext, LAPolicy } from "./macos/LocalAuthentication.ts";
   ```
3. **Auto-scan your source tree and generate tree-shaken projections**:
   ```sh
   npx node-macos generate --scan src
   ```

## Package Entry Points

| Subpath | Contents |
| --- | --- |
| `@node-ctypes/macos` | Complete runtime (`ctypes`, C, CoreFoundation, Objective-C, SDK metadata store, codegen) |
| `@node-ctypes/macos/objc` | Objective-C runtime (`ObjCObject`, `ObjCBlock`, `awaitObjCAsync`, `ObjCError`, subclassing, AppKit loop) |
| `@node-ctypes/macos/cf` | CoreFoundation runtime (`CFType`, `toCFString`/`readCFString`, `cfToJS`, toll-free bridging, `pumpCFRunLoop`) |
| `@node-ctypes/macos/c` | Low-level C FFI (`loadFramework`, `MacOSStructure`, `MacOSUnion`, lazy `extern` constants, mirror helpers) |
| `@node-ctypes/macos/sdk` | `MacOSSdkStore`, `.tbd` parser, `#define` evaluator, and Clang Module AST extractor |
| `@node-ctypes/macos/codegen` | `generateFrameworkModule`, `writeFrameworkModules`, `scanProjectImports`, selector naming helpers |

## Building from Source

```sh
git clone https://github.com/dmazzella/node-macos.git
cd node-macos
npm install
npm test
npm run examples:gen
node examples/c/system-info/index.ts
```
