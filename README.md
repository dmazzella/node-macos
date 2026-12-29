# node-macos (`@node-ctypes/macos`)

[![npm version](https://img.shields.io/npm/v/@node-ctypes/macos.svg)](https://www.npmjs.com/package/@node-ctypes/macos)
[![npm downloads](https://img.shields.io/npm/dm/@node-ctypes/macos.svg)](https://www.npmjs.com/package/@node-ctypes/macos)
[![CI](https://github.com/dmazzella/node-macos/actions/workflows/ci.yml/badge.svg)](https://github.com/dmazzella/node-macos/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

**Typed macOS (C, CoreFoundation, Objective-C & AppKit) projections and `MacOSX.sdk` TypeScript code generator for Node.js**, powered by
[`node-ctypes`](https://www.npmjs.com/package/node-ctypes).
Think of it as **`objc2` / `PyObjC` for Node.js** — pure TypeScript, zero C++ compilation, and the macOS sibling of [`@node-ctypes/windows`](https://www.npmjs.com/package/@node-ctypes/windows).

- **Node.js 24+**, ESM (with native `require(esm)` CommonJS support), `--isolatedDeclarations`-compliant TypeScript output, and domain-scoped entry points (`@node-ctypes/macos`, `/objc`, `/cf`, `/c`, `/sdk`, `/codegen`).
- **Sub-second `MacOSX.sdk` metadata extractor, zero-config `--scan`, symbol search & tree-shakeable codegen**: reads Apple's official `MacOSX.sdk` via Clang Modules (`-fmodules -fmodule-name=<Fw>`) + `.tbd` (`tapi-tbd` v3/v4) export stubs + a pure-TypeScript `#define` evaluator (zero `eval()`), caching compact `<Framework>.macos.json` metadata for instant reuse (`--metadata` portable offline codegen), with zero-config project import scanning (`npx node-macos generate --scan src`), cross-SDK `npx node-macos search` across 280+ frameworks, smart transitive `--only` filtering, cross-framework Objective-C class inheritance (`NSButton extends NSControl extends NSView extends NSResponder extends NSObject` + `instanceof` via `[Symbol.hasInstance]`), fast single-pass `--js` (`.js` + `.d.ts`) emit, and `/* @__PURE__ */` annotations.
- **Ergonomic Objective-C ARC, Apple Blocks ABI, GCD async, `NSError**` & ES6 subclassing**: `ObjCObject` (`objc_retain`/`objc_release` + `using` `[Symbol.dispose]` + `FinalizationRegistry`), `ObjCWeakRef` (`objc_initWeak` / `objc_loadWeakRetained`), automatic `NSString`/`NSNumber`/`NSData`/`NSDate`/`NSURL`/`NSArray`/`NSDictionary` marshaling and `for...of` iteration (`ObjCArray`, `ObjCDictionary`), automatic `NSError **` unwrapping into typed `ObjCError` exceptions, thread-safe GCD completion handler blocks projected as `Promise<T>` (`*Async` methods with `{ timeoutMs, signal }`), dynamic ES6 subclassing (`class WaveformView extends NSView { override drawRect(r) { super.drawRect(r); } }`) and `implementObjCProtocol`, plus a non-blocking `startAppKitEventLoop` interleaved with Node.js's libuv event loop.
- **Memory-safe C FFI & CoreFoundation**: `CFType` (`CFRetain`/`CFRelease`/`using` following the CoreFoundation *Create/Get Rule* + zero-cost `CF` ↔ `NS` toll-free bridging), `MacOSStructure` and `MacOSUnion` with automatic V8 GC pointer/string/handle lifetime pinning (`keptObjects`), lazy `extern` global constants (`kCFBooleanTrue`, `kCTFontAttributeName`), and sync / `.async(...)` / `.callOn(executor, ...)` C function bindings.

---

## Quick start

```sh
npm install @node-ctypes/macos
npx node-macos search LAContext VNRecognizeTextRequest CGMainDisplayID
npx node-macos generate LocalAuthentication Vision --out src/macos
# Or auto-discover all macOS framework imports directly from your project's source files:
npx node-macos generate --scan src
```

```typescript
import { LABiometryType, LAContext, LAPolicy } from "./macos/LocalAuthentication.ts";

// Disposable Objective-C classes (`using` -> deterministic `objc_release`)
using context = new LAContext();
console.log("Biometry type:", context.biometryType, "Touch ID:", LABiometryType.LABiometryTypeTouchID);

// Trailing `NSError **` parameters throw typed `ObjCError` automatically (or populate an optional `{ current }` box)
if (context.canEvaluatePolicy(LAPolicy.LAPolicyDeviceOwnerAuthenticationWithBiometrics)) {
  // GCD completion-handler Block -> Promise<boolean> with optional `{ timeoutMs, signal }`
  const ok = await context.evaluatePolicyLocalizedReasonAsync(
    LAPolicy.LAPolicyDeviceOwnerAuthenticationWithBiometrics,
    "Confirm access from Node.js",
    { timeoutMs: 30_000 },
  );
  console.log("Authenticated:", ok);
}
```

### CoreFoundation & C Frameworks (`CoreGraphics`, `ImageIO`, `ApplicationServices`, ...)

```sh
npx node-macos generate CoreGraphics ApplicationServices \
  --only CoreGraphics:CGRect,CGMainDisplayID,CGDisplayBounds \
  --only ApplicationServices:AXIsProcessTrusted,AXUIElementCreateSystemWide \
  --out src/macos
```

## Supported platforms

| Operating system | ARM64 (Apple Silicon) | x64 (Intel) | Notes |
| --- | --- | --- | --- |
| macOS 12+ | ✅ | ✅ | Full Objective-C/Blocks/AppKit/CoreFoundation runtime and `MacOSX.sdk` codegen |
| Windows / Linux | ✅ | ✅ | Portable `.macos.json` metadata reader (`--metadata`), scanner and TypeScript codegen |

Node.js 24 or later. Verified in Electron / mirror mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`).

---

## Guides

- [Getting started](guides/getting-started.md) — installation, requirements, CLI quick start and entry points
- [SDK metadata and code generation](guides/sdk-and-codegen.md) — Clang Modules + `.tbd` extraction, symbol `search`, `--scan`, `--only` tree-shaking, `--js` emit and type mappings
- [C frameworks and CoreFoundation](guides/c-and-corefoundation.md) — `CFType` Create/Get ownership, toll-free bridging, `MacOSStructure` GC pinning, lazy `extern` constants and `.async` / `.callOn`
- [Objective-C, Blocks and async](guides/objc-blocks-and-async.md) — `ObjCObject` ARC, `ObjCWeakRef`, auto-boxing, `ObjCArray` & `ObjCDictionary`, `NSError**` (`ObjCError`), Apple Blocks ABI and `*Async` Promises
- [AppKit UI and ES6 subclassing](guides/appkit-and-subclassing.md) — non-blocking `startAppKitEventLoop`, `bindControlAction`, `implementObjCProtocol`, and ES6 `class CustomView extends NSView` with `super`
- [Building, testing and internals](guides/contributing.md) — scripts, mirror-mode testing, example regeneration and architecture

Release history: [CHANGELOG.md](CHANGELOG.md).

---

## Examples

Generate projections for all examples (`npm run examples:gen`), then run any example directly with `node examples/<group>/<name>/index.ts`; see the [examples index](examples/README.md).

- **C / CoreFoundation (`examples/c/`)**: [System Info](examples/c/system-info/index.ts) (`CoreGraphics` + `NSProcessInfo` + `.async`), [CoreGraphics + CoreText + ImageIO PNG](examples/c/coregraphics-imageio/index.ts), [Accessibility UI Automation](examples/c/accessibility/index.ts) (`AXUIElement`)
- **Objective-C (`examples/objc/`)**: [Touch ID](examples/objc/touch-id/index.ts) (`LocalAuthentication`), [Vision OCR](examples/objc/vision-ocr/index.ts) (`VNRecognizeTextRequest`), [User Notifications](examples/objc/notifications/index.ts), [Bluetooth LE Scanner](examples/objc/bluetooth-scan/index.ts) (`CoreBluetooth`)
- **AppKit (`examples/appkit/`)**: [Hello AppKit](examples/appkit/hello/index.ts), [Async AppKit](examples/appkit/async/index.ts), [Controls Gallery & Custom `NSView`](examples/appkit/gallery/index.ts)

---

## License

[MIT](LICENSE).
