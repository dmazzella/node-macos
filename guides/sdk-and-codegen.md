# SDK Metadata and Code Generation

Unlike Windows (`.winmd`), macOS ships framework definitions as C/Objective-C headers and `.tbd` (`tapi-tbd`) dynamic library stubs inside `MacOSX.sdk`. `@node-ctypes/macos` bridges this with a fast two-tier metadata pipeline:

1. **Instant `.tbd` Stub Index (`src/sdk/tbd.ts`)**: parses multi-document `--- !tapi-tbd` v3/v4 files across all 280+ SDK frameworks in milliseconds without launching Clang — filtering strictly for `-macos` targets on the selected architecture (`arm64` or `x64`, excluding Mac Catalyst-only symbols) and verifying which C functions and global variables are genuinely exported in the dyld shared cache.
2. **Clang Module AST Isolation (`src/sdk/clang-ast.ts`)**: invokes `clang -x objective-c -fmodules -fmodule-name=<Framework> -fblocks -Xclang -ast-dump=json`, loading dependency frameworks from precompiled `.pcm` modules while expanding **only** the target framework's declarations (100–525 ms even for `Foundation` and `AppKit`), paired with a pure-TypeScript `#define` constant evaluator (zero `eval()`, `BigInt`-exact).

Distilled metadata is cached as compact `<Framework>.macos.json` documents so subsequent `search`, `info`, and `generate` runs complete in `<10 ms`.

## CLI Commands

```sh
# List frameworks in MacOSX.sdk
npx node-macos frameworks --filter Media

# Inspect classes, protocols, functions, structs, enums, and constants in a framework
npx node-macos info LocalAuthentication

# Search symbols across all frameworks
npx node-macos search VNRecognizeTextRequest CGImageDestination

# Auto-discover imports in src/ and emit tree-shaken .ts projections
npx node-macos generate --scan src

# Explicit generation with --only tree-shaking and single-pass .js + .d.ts output
npx node-macos generate CoreGraphics --only CoreGraphics:CGRect,CGMainDisplayID,CGDisplayBounds --out src/macos --js

# Pre-index portable .macos.json files for offline / cross-platform CI
npx node-macos index-sdk Foundation LocalAuthentication Vision --out .macos-metadata
npx node-macos generate --scan src --metadata .macos-metadata
```

## Selector Naming & Type Mappings

- **Objective-C selectors**: full-segment `camelCase` (`evaluatePolicy:localizedReason:reply:` → `evaluatePolicyLocalizedReasonReply`).
- **Trailing `NSError **`**: automatically unwrapped into a thrown `ObjCError` (with an optional trailing `outError?: ObjCErrorBox` parameter and an `Error`-less alias such as `canEvaluatePolicy(policy, outError?)` when unambiguous).
- **Completion handlers**: trailing `void (^)(...)` completion blocks also emit a `Promise`-returning `*Async` method (`evaluatePolicyLocalizedReasonAsync(policy, reason, { timeoutMs, signal })`).
- **Bundler & TS 5.5+/6.0 readiness**: all generated code is 100% `--isolatedDeclarations`-compliant and annotated with `/* @__PURE__ */` for tree-shaking in esbuild, Rollup, Rolldown, and Webpack.
