---
title: Guides
children:
  - ./getting-started.md
  - ./sdk-and-codegen.md
  - ./c-and-corefoundation.md
  - ./objc-blocks-and-async.md
  - ./appkit-and-subclassing.md
  - ./contributing.md
---

# Guides

- [Getting started](getting-started.md) — installation, requirements, CLI quick start and entry points
- [SDK metadata and code generation](sdk-and-codegen.md) — `MacOSX.sdk` Clang Modules + `.tbd` stubs, `--scan` tree-shaking, `--only`, portable `.macos.json` metadata and `--js` emit
- [C FFI and CoreFoundation](c-and-corefoundation.md) — `CFType` (`using`), Create/Get Rule ownership, toll-free bridging (`CF` ↔ `NS`), `MacOSStructure` GC pinning and `CFRunLoop`
- [Objective-C, Blocks and GCD Async](objc-blocks-and-async.md) — `ObjCObject`, `ObjCWeakRef`, `ObjCArray` / `ObjCDictionary`, `NSError **` → `ObjCError`, `_NSConcreteMallocBlock` lifetime and `*Async` Promises
- [AppKit UI and ES6 subclassing](appkit-and-subclassing.md) — cooperative `startAppKitEventLoop`, `bindControlAction`, direct ES6 `class ... extends NSView` (`override` + `super`) and protocol delegates
- [Building, testing and internals](contributing.md) — scripts, Electron mirror-mode testing, example regeneration, TypeDoc and CI

The [examples](../examples/README.md) are runnable C, CoreFoundation, Objective-C, and AppKit applications built on these APIs.
