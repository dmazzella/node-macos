import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";
import ts from "typescript";
import {
  generateFrameworkModule,
  MacOSSdkStore,
  scanProjectImports,
} from "../../src/index.ts";
import type { MacOSFrameworkDoc } from "../../src/index.ts";

describe("Import scanner, --isolatedDeclarations codegen, and single-pass --js CLI emitter", () => {
  it("scans project TypeScript files while ignoring comments, string literals, templates, and regexes", () => {
    const tmp = mkdtempSync(join(tmpdir(), "node-macos-scan-"));
    try {
      mkdirSync(join(tmp, "src"), { recursive: true });
      writeFileSync(
        join(tmp, "src", "app.ts"),
        `
        // import { Fake } from "./generated/FakeComment.ts";
        const str = 'import { Fake2 } from "./generated/FakeString.ts"';
        const rx = /import\\s+from\\s+"\\.\\/generated\\/FakeRegex\\.ts"/g;
        const tpl = \`hello \${1 + 2} ./generated/FakeTpl.ts\`;
        import { LAContext, LAPolicy } from "./generated/LocalAuthentication.ts";
        import type { CGRectFields } from "./generated/CoreGraphics.ts";
        import * as VisionNs from "./generated/Vision.ts";
        const req = new VisionNs.VNRecognizeTextRequest();
        void LAContext; void LAPolicy; void req;
        export type MyRect = CGRectFields;
      `,
        "utf8",
      );

      const scanned = scanProjectImports([join(tmp, "src")]);
      assert.deepEqual(scanned.frameworks, ["CoreGraphics", "LocalAuthentication", "Vision"]);
      assert.deepEqual(scanned.includeTypes.LocalAuthentication, ["LAContext", "LAPolicy"]);
      assert.deepEqual(scanned.includeTypes.CoreGraphics, ["CGRect", "CGRectFields"]);
      assert.deepEqual(scanned.includeTypes.Vision, ["VNRecognizeTextRequest"]);
      assert.equal(scanned.outDirs.length, 1);
      assert.equal(scanned.outDirs[0], resolve(tmp, "src", "generated"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("emits --isolatedDeclarations-clean TypeScript from portable MacOSFrameworkDoc metadata without MacOSX.sdk", () => {
    const store = new MacOSSdkStore();
    const syntheticDoc: MacOSFrameworkDoc = {
      formatVersion: 1,
      framework: "DemoKit",
      installName: "/System/Library/Frameworks/DemoKit.framework/DemoKit",
      arch: "arm64",
      sdkVersion: "26.0",
      dependencies: [],
      enums: [
        {
          name: "DKMode",
          underlying: "long",
          members: [
            { name: "DKModeFast", value: 0 },
            { name: "DKModeAccurate", value: 1 },
          ],
        },
      ],
      structs: [
        {
          name: "DKMetrics",
          isUnion: false,
          fields: [
            { name: "score", type: { kind: "scalar", scalar: "double" } },
            { name: "label", type: { kind: "scalar", scalar: "char_p" } },
          ],
        },
      ],
      typedefs: [
        {
          name: "DKSessionRef",
          target: { kind: "cf_ref", name: "DKSessionRef" },
          isCFHandle: true,
        },
      ],
      constants: [
        { name: "kDKVersion", kind: "number", value: 100 },
        { name: "kDKDomain", kind: "extern_objc_string", symbol: "kDKDomain" },
      ],
      functions: [
        {
          name: "DKSessionCreate",
          symbol: "DKSessionCreate",
          returnType: { kind: "cf_ref", name: "DKSessionRef" },
          params: [{ name: "mode", type: { kind: "enum", name: "DKMode", underlying: "long" } }],
          returnsRetained: true,
        },
      ],
      protocols: [],
      categories: [],
      classes: [
        {
          name: "DKAnalyzer",
          superclass: "NSObject",
          protocols: [],
          typeParams: [],
          properties: [
            {
              name: "mode",
              type: { kind: "enum", name: "DKMode", underlying: "long" },
              readonly: false,
              isClass: false,
              getterSelector: "mode",
              setterSelector: "setMode:",
            },
          ],
          methods: [
            {
              selector: "analyzeText:error:",
              isClass: false,
              returnType: { kind: "objc_object", className: "NSString", nullable: true },
              params: [
                { name: "text", type: { kind: "objc_object", className: "NSString" } },
                { name: "error", type: { kind: "objc_error_out" } },
              ],
            },
            {
              selector: "runWithCompletionHandler:",
              isClass: false,
              returnType: { kind: "scalar", scalar: "void" },
              params: [
                {
                  name: "completionHandler",
                  type: {
                    kind: "block",
                    returnType: { kind: "scalar", scalar: "void" },
                    params: [
                      { name: "ok", type: { kind: "scalar", scalar: "objc_bool" } },
                      { name: "error", type: { kind: "objc_object", className: "NSError", nullable: true } },
                    ],
                  },
                },
              ],
            },
          ],
        },
      ],
    };

    store.addFrameworkDoc(syntheticDoc);
    const tsSource = generateFrameworkModule(store, "DemoKit");

    assert.ok(tsSource.includes("export class DKAnalyzer extends macos$.ObjCObject"));
    assert.ok(tsSource.includes("analyzeText(text:"));
    assert.ok(tsSource.includes("runAsync(options?: macos$.ObjCAsyncCallOptions): Promise<boolean>"));

    const decl = ts.transpileDeclaration(tsSource, {
      fileName: "DemoKit.ts",
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.ESNext,
        strict: true,
        isolatedDeclarations: true,
      },
    });
    assert.deepEqual(decl.diagnostics ?? [], []);
    assert.ok(decl.outputText.includes("export declare class DKAnalyzer"));
  });

  it("supports single-pass --js (.js + .d.ts) CLI emission", () => {
    if (process.platform !== "darwin") return;
    const tmp = mkdtempSync(join(tmpdir(), "node-macos-cli-js-"));
    try {
      const cli = resolve(import.meta.dirname, "..", "..", "dist", "cli", "index.js");
      const res = spawnSync(
        process.execPath,
        [cli, "generate", "LocalAuthentication", "--only", "LocalAuthentication:LAContext,LAPolicy", "--out", tmp, "--js"],
        { encoding: "utf8" },
      );
      assert.equal(res.status, 0, res.stderr);
      assert.ok(existsSync(join(tmp, "LocalAuthentication.js")));
      assert.ok(existsSync(join(tmp, "LocalAuthentication.d.ts")));
      assert.ok(!existsSync(join(tmp, "LocalAuthentication.ts")));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
