import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import {
  classifyCompletionMethod,
  evaluateMacroExpression,
  extractObjectLikeDefines,
  generateFrameworkModule,
  MacOSSdkStore,
  parseMacOSType,
  parseTbdContent,
  scanProjectImports,
} from "../../src/index.ts";
import type { MacOSFrameworkDoc, TypeLookupTables } from "../../src/index.ts";

function collectFiles(dir: string, ext: string, out: string[] = []): string[] {
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) collectFiles(full, ext, out);
    else if (entry.endsWith(ext)) out.push(full);
  }
  return out;
}

describe("Adversarial review unit, packaging, AST, scanner & CLI regressions", () => {
  it("verifies dist subpath exports, CommonJS require(esm), and .js relative specifiers in dist/**/*.d.ts", async () => {
    const distRoot = resolve(import.meta.dirname, "..", "..", "dist");
    assert.ok(existsSync(join(distRoot, "index.js")), "Expected dist/index.js to exist");

    const esmMain = await import("../../dist/index.js");
    const esmObjc = await import("../../dist/objc/index.js");
    const esmCf = await import("../../dist/cf/index.js");
    const esmC = await import("../../dist/c/index.js");
    const esmSdk = await import("../../dist/sdk/index.js");
    const esmCodegen = await import("../../dist/codegen/index.js");

    assert.equal(typeof esmMain.ObjCObject, "function");
    assert.equal(typeof esmObjc.createObjCBlock, "function");
    assert.equal(typeof esmCf.CFType, "function");
    assert.equal(typeof esmC.readExternValue, "function");
    assert.equal(typeof esmSdk.MacOSSdkStore, "function");
    assert.equal(typeof esmCodegen.generateFrameworkModule, "function");

    const req = createRequire(import.meta.url);
    const cjsMain = req("../../dist/index.js");
    assert.equal(cjsMain.ObjCObject, esmMain.ObjCObject);

    const dtsFiles = collectFiles(distRoot, ".d.ts");
    assert.ok(dtsFiles.length >= 6);
    for (const file of dtsFiles) {
      const text = readFileSync(file, "utf8");
      assert.equal(
        /from\s+["']\.\.?\/[^"']+\.ts["']/.test(text),
        false,
        `Found unrewritten .ts relative import specifier in ${file}`,
      );
    }
  });

  it("fixes macro-eval false C-casts, unsigned ~0U / shifts, signed OSStatus casts, 64-bit comparisons, escapes & #if branches", () => {
    const empty = new Map<string, bigint | number | string>();
    // Unknown identifiers in parens must NEVER be misparsed as C type casts!
    assert.equal(evaluateMacroExpression("((UNKNOWN_MACRO) - 1)", empty), undefined);
    assert.equal(evaluateMacroExpression("(SOME_FUNC)(123)", empty), undefined);

    // Unsigned literal suffixes & signed/unsigned casts
    assert.equal(evaluateMacroExpression("~0U", empty), 0xffffffffn);
    assert.equal(evaluateMacroExpression("(~0U >> 1)", empty), 0x7fffffffn);
    assert.equal(evaluateMacroExpression("(OSStatus)0xFFFFFFCE", empty), -50n);
    assert.equal(evaluateMacroExpression("(uint16_t)-1", empty), 65535n);

    // Exact 64-bit BigInt relational comparison above MAX_SAFE_INTEGER
    assert.equal(evaluateMacroExpression("9007199254740993ULL > 9007199254740992ULL", empty), 1n);
    assert.equal(evaluateMacroExpression("9007199254740992ULL > 9007199254740993ULL", empty), 0n);

    // Hex and octal string escapes
    assert.equal(evaluateMacroExpression('"\\x41\\033\\n"', empty), "A\x1b\n");

    // Dead `#if TARGET_OS_IPHONE` branch & `NULL` filtering
    const defs = extractObjectLikeDefines(`
      #define NULL ((void *)0)
      #if TARGET_OS_IPHONE
      #define SEC_OS_IPHONE 1
      #define SEC_OS_OSX 0
      #else
      #define SEC_OS_IPHONE 0
      #define SEC_OS_OSX 1
      #endif
    `);
    const byName = new Map(defs.map((d) => [d.name, evaluateMacroExpression(d.body, empty)]));
    assert.equal(byName.has("NULL"), false);
    assert.equal(byName.get("SEC_OS_IPHONE"), 0n);
    assert.equal(byName.get("SEC_OS_OSX"), 1n);
  });

  it("parses .tbd weak-symbols and re-exports", () => {
    const tbd = `--- !tapi-tbd
tbd-version: 4
targets: [ arm64-macos ]
install-name: '/System/Library/Frameworks/SampleUmbrella.framework/Versions/A/SampleUmbrella'
reexported-libraries:
  - targets: [ arm64-macos ]
    re-exports: [ '/System/Library/Frameworks/CoreGraphics.framework/Versions/A/CoreGraphics' ]
exports:
  - targets: [ arm64-macos ]
    weak-symbols: [ _SampleWeakFunc ]
    symbols: [ _SampleStrongFunc ]
...`;
    const parsed = parseTbdContent(tbd, "SampleUmbrella", "arm64");
    assert.equal(parsed.cSymbols.has("SampleWeakFunc"), true);
    assert.equal(parsed.cSymbols.has("SampleStrongFunc"), true);
    assert.deepEqual(parsed.reexportedFrameworks, ["CoreGraphics"]);
  });

  it("fixes parseMacOSType for Boolean, SIMD vectors, 2D arrays, fn-ptr arrays, nested block nullability, non-CF *Ref, and untagged struct pointers", () => {
    const tables: TypeLookupTables = {
      knownStructs: new Set(["CVTimeStamp"]),
      structAliasToName: new Map(),
      knownEnums: new Map(),
      cfHandleNames: new Set(["CFStringRef"]),
      knownObjCClasses: new Set(["NSError", "NSString"]),
      rawTypedefs: new Map([
        ["ATSFontRef", { qualType: "UInt32", desugaredQualType: "unsigned int" }],
        ["FSEventStreamRef", { qualType: "struct __FSEventStream *", desugaredQualType: "struct __FSEventStream *" }],
        ["SFNTLookupValue", { qualType: "UInt16", desugaredQualType: "unsigned short" }],
      ]),
    };

    // CoreFoundation `Boolean` -> `cf_bool`
    assert.deepEqual(parseMacOSType({ qualType: "Boolean", desugaredQualType: "unsigned char" }, tables), {
      kind: "scalar",
      scalar: "cf_bool",
    });

    // SIMD `simd_float4` -> 4-element float array (16 bytes)
    assert.deepEqual(
      parseMacOSType(
        { qualType: "simd_float4", desugaredQualType: "float __attribute__((ext_vector_type(4)))" },
        tables,
      ),
      {
        kind: "array",
        length: 4,
        element: { kind: "scalar", scalar: "float" },
      },
    );

    // Multi-dimensional C array `float[2][3]` -> outer 2, inner 3
    assert.deepEqual(parseMacOSType({ qualType: "float[2][3]", desugaredQualType: "float[2][3]" }, tables), {
      kind: "array",
      length: 2,
      element: {
        kind: "array",
        length: 3,
        element: { kind: "scalar", scalar: "float" },
      },
    });

    // Typedef-element array `SFNTLookupValue[1]` -> `uint16[1]`
    assert.deepEqual(parseMacOSType({ qualType: "SFNTLookupValue[1]" }, tables), {
      kind: "array",
      length: 1,
      element: { kind: "scalar", scalar: "uint16" },
    });

    // Array of function pointers `int (*[2])(int)` -> 2-element array of `fn_ptr`
    const fnPtrArr = parseMacOSType({ qualType: "int (*[2])(int)", desugaredQualType: "int (*[2])(int)" }, tables);
    assert.equal(fnPtrArr.kind, "array");
    if (fnPtrArr.kind === "array") {
      assert.equal(fnPtrArr.length, 2);
      assert.equal(fnPtrArr.element.kind, "fn_ptr");
    }

    // Outer nonnull block with inner nullable `NSError * _Nullable`
    const blk = parseMacOSType(
      {
        qualType: "void (^ _Nonnull)(BOOL, NSError * _Nullable)",
        desugaredQualType: "void (^)(BOOL, NSError *)",
      },
      tables,
    );
    assert.equal(blk.kind, "block");
    if (blk.kind === "block") {
      assert.equal(blk.nullable, false);
      assert.equal(blk.params[1].type.kind, "objc_object");
      if (blk.params[1].type.kind === "objc_object") {
        assert.equal(blk.params[1].type.nullable, true);
      }
    }

    // Integer `ATSFontRef` -> `uint32` (NEVER `cf_ref`), non-CF `FSEventStreamRef` -> `void_p` (NEVER `cf_ref`)
    assert.deepEqual(parseMacOSType({ qualType: "ATSFontRef", desugaredQualType: "ATSFontRef" }, tables), {
      kind: "scalar",
      scalar: "uint32",
    });
    assert.deepEqual(parseMacOSType({ qualType: "FSEventStreamRef", desugaredQualType: "struct __FSEventStream *" }, tables), {
      kind: "scalar",
      scalar: "void_p",
    });

    // Untagged C struct pointer `const CVTimeStamp *` -> `pointer` to `struct CVTimeStamp` (NEVER `objc_object`!)
    assert.deepEqual(parseMacOSType({ qualType: "const CVTimeStamp *", desugaredQualType: "const CVTimeStamp *" }, tables), {
      kind: "pointer",
      pointee: { kind: "struct", name: "CVTimeStamp" },
      isConst: true,
      nullable: false,
    });
  });

  it("excludes work blocks, scoped locks, noescape blocks, and streaming readers from *Async while supporting 3-arg tuple completion handlers", () => {
    const voidBlock = {
      kind: "block" as const,
      returnType: { kind: "scalar" as const, scalar: "void" as const },
      params: [],
    };
    assert.equal(
      classifyCompletionMethod({
        selector: "addOperationWithBlock:",
        isClass: false,
        returnType: { kind: "scalar", scalar: "void" },
        params: [{ name: "block", type: voidBlock }],
      }),
      null,
    );
    assert.equal(
      classifyCompletionMethod({
        selector: "coordinateAccessWithIntents:queue:byAccessor:",
        isClass: false,
        returnType: { kind: "scalar", scalar: "void" },
        params: [
          { name: "intents", type: { kind: "objc_object", className: "NSArray" } },
          { name: "queue", type: { kind: "objc_object", className: "NSOperationQueue" } },
          { name: "accessor", type: voidBlock },
        ],
      }),
      null,
    );
    assert.equal(
      classifyCompletionMethod({
        selector: "enumerateObjectsWithCompletion:",
        isClass: false,
        returnType: { kind: "scalar", scalar: "void" },
        params: [{ name: "completion", type: voidBlock, noEscape: true }],
      }),
      null,
    );

    const urlSessionInfo = classifyCompletionMethod({
      selector: "dataTaskWithURL:completionHandler:",
      isClass: false,
      returnType: { kind: "objc_object", className: "NSURLSessionDataTask" },
      params: [
        { name: "url", type: { kind: "objc_object", className: "NSURL" } },
        {
          name: "completionHandler",
          type: {
            kind: "block",
            returnType: { kind: "scalar", scalar: "void" },
            params: [
              { name: "data", type: { kind: "objc_object", className: "NSData", nullable: true } },
              { name: "response", type: { kind: "objc_object", className: "NSURLResponse", nullable: true } },
              { name: "error", type: { kind: "objc_object", className: "NSError", nullable: true } },
            ],
          },
        },
      ],
    });
    assert.equal(urlSessionInfo?.asyncMethodName, "dataTaskWithURLAsync");
    assert.equal(urlSessionInfo?.pattern, "tuple_error");
  });

  it("handles TSX closing tags </div>, get_<Extern> imports, store search ranking across >200 items, path traversal guards, and portable --metadata CLI", () => {
    const tmp = mkdtempSync(join(tmpdir(), "node-macos-adv-cli-"));
    try {
      // 1. TSX `</div>` + `${...}` template + `get_CGRectZero` scanner check
      mkdirSync(join(tmp, "ui"), { recursive: true });
      writeFileSync(
        join(tmp, "ui", "View.tsx"),
        `
        import { get_CGRectZero } from "./generated/CoreGraphics.ts";
        const msg = \`value: \${{ a: 1 }.a}\`;
        export function Widget() {
          return <div><span>{String(Boolean(get_CGRectZero))}</span></div>;
        }
        import { LAContext } from "./generated/LocalAuthentication.ts";
        void msg; void LAContext;
      `,
        "utf8",
      );
      const scanned = scanProjectImports([join(tmp, "ui")]);
      assert.deepEqual(scanned.frameworks, ["CoreGraphics", "LocalAuthentication"]);
      assert.ok(scanned.includeTypes.CoreGraphics.includes("CGRectZero"));
      assert.deepEqual(scanned.includeTypes.LocalAuthentication, ["LAContext"]);

      // 2. Store search ranking across >200 alphabetical items + path traversal & package.json exclusion
      const metaDir = join(tmp, "meta");
      mkdirSync(metaDir, { recursive: true });
      writeFileSync(join(metaDir, "package.json"), JSON.stringify({ name: "not-a-framework" }), "utf8");

      const alphaDoc: MacOSFrameworkDoc = {
        formatVersion: 1,
        framework: "AlphaKit",
        installName: "/System/Library/Frameworks/AlphaKit.framework/AlphaKit",
        arch: "arm64",
        sdkVersion: "26.0",
        dependencies: [],
        classes: [],
        categories: [],
        protocols: [],
        structs: [],
        enums: [],
        typedefs: [],
        constants: [],
        functions: Array.from({ length: 220 }, (_, i) => ({
          name: `AlphaTargetHelper${i}`,
          symbol: `AlphaTargetHelper${i}`,
          returnType: { kind: "scalar" as const, scalar: "void" as const },
          params: [],
        })),
      };
      const zetaDoc: MacOSFrameworkDoc = {
        ...alphaDoc,
        framework: "ZetaKit",
        installName: "/System/Library/Frameworks/ZetaKit.framework/ZetaKit",
        functions: [
          {
            name: "Target",
            symbol: "Target",
            returnType: { kind: "scalar", scalar: "cf_bool" },
            params: [],
          },
        ],
      };
      writeFileSync(join(metaDir, "AlphaKit.macos.json"), JSON.stringify(alphaDoc), "utf8");
      writeFileSync(join(metaDir, "ZetaKit.macos.json"), JSON.stringify(zetaDoc), "utf8");

      const store = new MacOSSdkStore({ sdkPath: join(tmp, "no-sdk"), metadataDirs: [metaDir] });
      assert.deepEqual(store.listFrameworks(), ["AlphaKit", "ZetaKit"]);
      assert.throws(() => store.getFramework("../evil"), /Invalid macOS framework identifier/);
      assert.throws(() => generateFrameworkModule(store, "../evil"), /Invalid macOS framework identifier/);

      const results = store.search("Target", { limit: 50 });
      assert.equal(results.length, 50);
      assert.equal(results[0].framework, "ZetaKit");
      assert.equal(results[0].name, "Target");

      // 3. Cross-platform CLI `--metadata` (`frameworks`, `info`, `search`, `generate --js`)
      const cli = resolve(import.meta.dirname, "..", "..", "dist", "cli", "index.js");
      const outJs = join(tmp, "out-js");
      const genRes = spawnSync(
        process.execPath,
        [cli, "generate", "ZetaKit", "--metadata", metaDir, "--sdk", join(tmp, "no-sdk"), "--out", outJs, "--js"],
        { encoding: "utf8" },
      );
      assert.equal(genRes.status, 0, genRes.stderr);
      assert.ok(existsSync(join(outJs, "ZetaKit.js")));
      assert.ok(existsSync(join(outJs, "ZetaKit.d.ts")));
      assert.ok(!existsSync(join(outJs, "ZetaKit.ts")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
