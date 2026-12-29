# Building, Testing and Internals

## Scripts

Run from the `node-macos` root directory:

- `npm run build` — clean `dist/` and compile TypeScript (`tsconfig.build.json`)
- `npm run typecheck` — strict typecheck across `src/`, `tests/`, `scripts/`, and static type assertions (`tests/types/`)
- `npm test` — build, typecheck, and run unit + live macOS tests sequentially
- `npm run test:mirror` — run the entire test suite under Electron / V8 pointer-cage mirror mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`)
- `npm run test:unit` — run cross-platform unit tests (`tests/checks/*.test.ts`) without requiring live macOS frameworks
- `npm run examples:gen` — scan and regenerate `./generated/*.ts` projections for all 10 examples
- `npm run docs` — generate TypeDoc API documentation into `docs/`

## Architecture Overview

- **`src/c/`**: `CDLL` framework loader, `flushMirror` / `refreshMirror`, `MacOSStructure` / `MacOSUnion` V8 GC `keptObjects` pinning, and lazy `extern` pointer/string constants.
- **`src/cf/`**: `CFType` (`Disposable` + `FinalizationRegistry`), CoreFoundation primitive/collection bridges, toll-free bridging, and `pumpCFRunLoop`.
- **`src/objc/`**: `libobjc.A.dylib` bindings (`arm64` vs `x64` ABI), `ObjCObject`, `ObjCWeakRef`, Foundation auto-boxing, `ObjCArray` / `ObjCDictionary`, `ObjCError` (`NSError **`), `_NSConcreteGlobalBlock` Blocks ABI, `awaitObjCAsync` (`threadSafeCallback`), dynamic ES6 subclassing, and `AppKit` cooperative event loop.
- **`src/sdk/`**: `MacOSX.sdk` discovery, multi-doc `tapi-tbd` parser, zero-`eval` `#define` evaluator, Clang `-fmodules -fmodule-name` JSON AST extractor, and cached `MacOSSdkStore`.
- **`src/codegen/` & `src/cli/`**: comment/regex/template-aware `scanProjectImports()`, `--isolatedDeclarations`-compliant `writeFrameworkModules()` with smart transitive `--only` filtering, and `node-macos` CLI (including fast single-pass `--js` `.js` + `.d.ts` output).
