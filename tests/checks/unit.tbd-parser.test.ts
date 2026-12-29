import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseTbdContent } from "../../src/sdk/tbd.ts";

const SAMPLE_MULTI_DOC_TBD = `--- !tapi-tbd
tbd-version:     4
targets:         [ x86_64-macos, arm64e-macos ]
install-name:    '/System/Library/Frameworks/SampleKit.framework/Versions/A/SampleKit'
reexported-libraries:
  - targets:         [ x86_64-macos, arm64e-macos ]
    libraries:       [ '/System/Library/Frameworks/SampleKit.framework/Versions/A/Frameworks/SubKit.framework/Versions/A/SubKit',
                       '/System/Library/Frameworks/CoreGraphics.framework/Versions/A/CoreGraphics' ]
exports:
  - targets:         [ arm64e-macos ]
    symbols:         [ _SKCreateSession, _kSKOptionKey, '_$s9SampleKit7SwiftFnYYF', '__ZN3Foo3barEv' ]
    objc-classes:    [ SKSession, SKArmOnlyDevice ]
  - targets:         [ x86_64-macos ]
    symbols:         [ _SKCreateSession, _SKLegacyIntelOnly ]
    objc-classes:    [ SKSession, SKIntelOnlyDevice ]
  - targets:         [ arm64e-maccatalyst, x86_64-maccatalyst ]
    symbols:         [ _SKCatalystOnlyFunc ]
    objc-classes:    [ SKCatalystOnlyView ]
--- !tapi-tbd
tbd-version:     4
targets:         [ x86_64-macos, arm64e-macos ]
install-name:    '/System/Library/Frameworks/SampleKit.framework/Versions/A/Frameworks/SubKit.framework/Versions/A/SubKit'
exports:
  - targets:         [ x86_64-macos, arm64e-macos ]
    symbols:         [ _SubKitDoWork, '_OBJC_CLASS_$_SKSubHelper' ]
...
`;

describe("Apple .tbd (tapi-tbd v3/v4) parser", () => {
  it("extracts architecture-specific macOS symbols, sub-framework docs, and filters out Catalyst/Swift/C++ symbols", () => {
    const arm = parseTbdContent(SAMPLE_MULTI_DOC_TBD, "SampleKit", "arm64");
    assert.equal(arm.installName, "/System/Library/Frameworks/SampleKit.framework/Versions/A/SampleKit");
    assert.deepEqual(arm.reexportedFrameworks, ["CoreGraphics"]);

    assert.ok(arm.cSymbols.has("SKCreateSession"));
    assert.ok(arm.cSymbols.has("kSKOptionKey"));
    assert.ok(arm.cSymbols.has("SubKitDoWork"));
    assert.ok(!arm.cSymbols.has("SKLegacyIntelOnly"));
    assert.ok(!arm.cSymbols.has("SKCatalystOnlyFunc"));
    for (const s of arm.cSymbols) {
      assert.ok(!s.includes("$s") && !s.startsWith("_Z"));
    }

    assert.ok(arm.objcClasses.has("SKSession"));
    assert.ok(arm.objcClasses.has("SKArmOnlyDevice"));
    assert.ok(arm.objcClasses.has("SKSubHelper"));
    assert.ok(!arm.objcClasses.has("SKIntelOnlyDevice"));
    assert.ok(!arm.objcClasses.has("SKCatalystOnlyView"));

    const x64 = parseTbdContent(SAMPLE_MULTI_DOC_TBD, "SampleKit", "x64");
    assert.ok(x64.cSymbols.has("SKLegacyIntelOnly"));
    assert.ok(x64.objcClasses.has("SKIntelOnlyDevice"));
    assert.ok(!x64.objcClasses.has("SKArmOnlyDevice"));
  });
});
