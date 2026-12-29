# Changelog

All notable changes to `@node-ctypes/macos` are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-29

### Added

- **Unified macOS projection runtime & `MacOSX.sdk` TypeScript code generator (`@node-ctypes/macos`)**:
  - Domain-scoped modular architecture (`src/c/`, `src/cf/`, `src/objc/`, `src/sdk/`, `src/codegen/`, `src/cli/`) with subpath exports (`@node-ctypes/macos`, `/objc`, `/cf`, `/c`, `/sdk`, `/codegen`), Node.js 24+ native CommonJS `require(esm)` `"default"` conditions, and CLI `node-macos`.
  - Pure TypeScript built exclusively on `node-ctypes@^2.20.2` (zero C++ compilation).
- **Sub-second `MacOSX.sdk` metadata extraction, `.tbd` index & portable store (`MacOSSdkStore`)**:
  - Isolated per-framework Clang Module JSON AST extractor (`clang -x objective-c -fmodules -fmodule-name=<Fw> -fblocks -Xclang -ast-dump=json`), multi-document `tapi-tbd` v3/v4 `.tbd` parser (`parseTbdContent`, `readFrameworkTbd`), and zero-`eval()` `BigInt`-exact `#define` constant evaluator (`evaluateMacroExpression`, `evaluateFrameworkHeaderMacros`).
  - Cached portable `<Framework>.macos.json` documents (`--metadata`, `node-macos index-sdk`), instant cross-SDK `node-macos search` across 280+ frameworks, `node-macos frameworks`, and `node-macos info <Framework>`.
- **Objective-C Runtime, Apple Blocks ABI, GCD Async, `NSError**` & ES6 Subclassing (`/objc`)**:
  - Fixed-signature `objc_msgSend` / `objc_msgSendSuper` dispatchers (`arm64` register ABI & `x64` `_stret` struct-return ABI, platform `BOOL` `c_bool` vs `c_int8`).
  - `ObjCObject` (`objc_retain`/`objc_release`, `using` `[Symbol.dispose]`, `FinalizationRegistry`), native zeroing weak references (`ObjCWeakRef` via `objc_initWeak` / `objc_loadWeakRetained`), `withAutoreleasePool()`, cross-framework circular-ESM-safe class inheritance (`resolveProjectedObjCBase`, `flushProjectedObjCBases`), and `[Symbol.hasInstance]` (`instanceof` via `isKindOfClass:`).
  - Auto-boxing & collections: `NSString` ↔ `string`, `NSNumber` ↔ `number | boolean | bigint`, `NSData` ↔ `Uint8Array | Buffer`, `NSDate` ↔ `Date`, `NSURL` ↔ `URL | string`, and `for...of`-iterable `ObjCArray<T>` and `ObjCDictionary<K, V>`.
  - Automatic `NSError **` unwrapping into typed `ObjCError` exceptions (with optional non-throwing `ObjCErrorBox`).
  - Pure-TypeScript Apple Block ABI (`_NSConcreteStackBlock` -> `_Block_copy` `_NSConcreteMallocBlock`, `BLOCK_HAS_COPY_DISPOSE | BLOCK_HAS_SIGNATURE`, `createObjCBlock`, `withObjCBlock`) and `awaitObjCAsync` (`ThreadSafeCallback` GCD completion handlers -> `Promise<T>` with `{ timeoutMs, signal }`).
  - Dynamic Objective-C subclassing (`class CustomView extends NSView { override drawRect(r) { super.drawRect(r); } }`, `prepareObjCSubclass`, `defineObjCClass`, `implementObjCProtocol`) and cooperative non-blocking `AppKit` + Node.js libuv event loop (`pumpAppKitEvents`, `startAppKitEventLoop`, `bindControlAction`).
- **C FFI & CoreFoundation Runtime (`/c`, `/cf`)**:
  - `CFType` (`Disposable`, `CFRetain`/`CFRelease`, Create/Get ownership rules, `cfToJS` / `jsToCF`, `CFString`/`CFNumber`/`CFBoolean`/`CFData`/`CFURL`/`CFArray`/`CFDictionary`/`CFErrorException`, and `CF` ↔ `NS` toll-free bridging).
  - `MacOSStructure` & `MacOSUnion` with automatic V8 GC `keptObjects` pointer/string/handle pinning, lazy `extern` constants (`createLazyExternString`, `createLazyExternPointer`), sync / `.async(...)` / `.callOn(executor, ...)` C bindings, and full Electron mirror-mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`) compatibility.
- **Zero-config `--scan`, `--isolatedDeclarations` TypeScript & `--js` codegen (`/codegen`)**:
  - Comment-, string-, template-, and regex-aware project import scanner (`scanProjectImports`, `node-macos generate --scan`), smart transitive `--only` filtering, `/* @__PURE__ */` bundler annotations, `--isolatedDeclarations` compliance, and single-pass `--js` (`.js` + `.d.ts`) transpilation.
- **Documentation & 10 Runnable Examples**:
  - 6 in-depth guides, TypeDoc configuration, and 10 runnable TypeScript examples across `examples/c/`, `examples/objc/`, and `examples/appkit/`.
