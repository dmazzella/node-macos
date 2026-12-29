import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  classifyCompletionMethod,
  deriveAsyncMethodName,
  evaluateMacroExpression,
  extractObjectLikeDefines,
  returnsOwnedObjCReference,
  selectorToCamelCase,
} from "../../src/index.ts";

describe("#define macro evaluator & Objective-C selector naming", () => {
  it("evaluates integer, hex, bitshift, FourCC, cast, ternary, and CFSTR/#define string macros without eval()", () => {
    const scope = new Map<string, bigint | number | string>([["BASE_FLAG", 4n]]);
    assert.equal(evaluateMacroExpression("0x08000100", scope), 0x08000100n);
    assert.equal(evaluateMacroExpression("(1UL << 20) | BASE_FLAG", scope), (1n << 20n) | 4n);
    assert.equal(evaluateMacroExpression("'APPL'", scope), 0x4150504cn);
    assert.equal(evaluateMacroExpression("(uint32_t)-1", scope), 0xffffffffn);
    assert.equal(evaluateMacroExpression("1 ? 42 : 99", scope), 42n);
    assert.equal(evaluateMacroExpression("3.14159", scope), 3.14159);
    assert.equal(evaluateMacroExpression('CFSTR("AXTitle")', scope), "AXTitle");
    assert.equal(evaluateMacroExpression('@"NSAppearanceNameDarkAqua"', scope), "NSAppearanceNameDarkAqua");

    const defines = extractObjectLikeDefines(`
      #ifndef MY_HEADER_H
      #define MY_HEADER_H
      /* multi-line
         comment */
      #define FUNC_LIKE(x) ((x) + 1)
      #define kMyMask \\
        ((1 << 3) | 1)
      #endif
    `);
    assert.equal(defines.length, 1);
    assert.equal(defines[0].name, "kMyMask");
    assert.equal(evaluateMacroExpression(defines[0].body, scope), 9n);
  });

  it("maps Objective-C selectors to full-segment camelCase and derives *Async completion names", () => {
    assert.equal(selectorToCamelCase("invalidate"), "invalidate");
    assert.equal(selectorToCamelCase("canEvaluatePolicy:error:"), "canEvaluatePolicyError");
    assert.equal(selectorToCamelCase("evaluatePolicy:localizedReason:reply:"), "evaluatePolicyLocalizedReasonReply");
    assert.equal(
      selectorToCamelCase("initWithContentRect:styleMask:backing:defer:"),
      "initWithContentRectStyleMaskBackingDefer",
    );

    assert.equal(deriveAsyncMethodName("evaluatePolicy:localizedReason:reply:"), "evaluatePolicyLocalizedReasonAsync");
    assert.equal(
      deriveAsyncMethodName("addNotificationRequest:withCompletionHandler:"),
      "addNotificationRequestAsync",
    );
    assert.equal(
      deriveAsyncMethodName("requestAuthorizationWithOptions:completionHandler:"),
      "requestAuthorizationWithOptionsAsync",
    );
  });

  it("classifies Cocoa ARC ownership rules (+alloc, +new, -init*, -copy*, -mutableCopy*)", () => {
    assert.equal(returnsOwnedObjCReference("alloc", true), true);
    assert.equal(returnsOwnedObjCReference("new", true), true);
    assert.equal(returnsOwnedObjCReference("newObject", true), true);
    assert.equal(returnsOwnedObjCReference("newlineCharacterSet", true), false);
    assert.equal(returnsOwnedObjCReference("init", false), true);
    assert.equal(returnsOwnedObjCReference("initWithFrame:", false), true);
    assert.equal(returnsOwnedObjCReference("initialFirstResponder", false), false);
    assert.equal(returnsOwnedObjCReference("copy", false), true);
    assert.equal(returnsOwnedObjCReference("copyWithZone:", false), true);
    assert.equal(returnsOwnedObjCReference("mutableCopy", false), true);
    assert.equal(returnsOwnedObjCReference("stringWithUTF8String:", true), false);
    assert.equal(returnsOwnedObjCReference("customFactory", true, true), true);
  });

  it("classifies completion-handler blocks for Promise *Async projections", () => {
    const boolErrInfo = classifyCompletionMethod({
      selector: "evaluatePolicy:localizedReason:reply:",
      isClass: false,
      returnType: { kind: "scalar", scalar: "void" },
      params: [
        { name: "policy", type: { kind: "scalar", scalar: "long" } },
        { name: "localizedReason", type: { kind: "objc_object", className: "NSString" } },
        {
          name: "reply",
          type: {
            kind: "block",
            returnType: { kind: "scalar", scalar: "void" },
            params: [
              { name: "success", type: { kind: "scalar", scalar: "objc_bool" } },
              { name: "error", type: { kind: "objc_object", className: "NSError", nullable: true } },
            ],
          },
        },
      ],
    });
    assert.deepEqual(boolErrInfo, {
      asyncMethodName: "evaluatePolicyLocalizedReasonAsync",
      pattern: "bool_error",
    });
  });
});
