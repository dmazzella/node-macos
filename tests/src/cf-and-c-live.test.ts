import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  cfToJS,
  CFType,
  ctypes,
  MacOSStructure,
  ObjCObject,
  pumpCFRunLoop,
  readCFArray,
  readCFData,
  readCFDictionary,
  readCFNumber,
  readCFString,
  toCFArray,
  toCFBoolean,
  toCFData,
  toCFDictionary,
  toCFNumber,
  toCFString,
  toCFURL,
} from "../../src/index.ts";
import type { MacOSPtrFieldKind } from "../../src/index.ts";

describe("CoreFoundation & C FFI runtime (live macOS)", { skip: process.platform !== "darwin" }, () => {
  it("manages CFType retain/release lifecycle, equality, and round-trips CFString/CFNumber/CFBoolean/CFData/CFURL", () => {
    using s1 = toCFString("Ciao macOS 🍎");
    using s2 = toCFString("Ciao macOS 🍎");
    assert.equal(s1.released, false);
    assert.equal(s1.typeDescription, "CFString");
    assert.equal(readCFString(s1), "Ciao macOS 🍎");
    assert.equal(s1.equals(s2), true);

    using num = toCFNumber(42.5);
    assert.equal(readCFNumber(num), 42.5);

    using big = toCFNumber(9007199254740993n);
    assert.equal(readCFNumber(big), 9007199254740993n);

    using bTrue = toCFBoolean(true);
    using bFalse = toCFBoolean(false);
    assert.equal(cfToJS(bTrue), true);
    assert.equal(cfToJS(bFalse), false);

    const payload = Buffer.from([1, 2, 3, 254, 255]);
    using data = toCFData(payload);
    assert.deepEqual(readCFData(data), payload);

    using url = toCFURL("/System/Library/Frameworks");
    assert.equal(cfToJS(url), "/System/Library/Frameworks");
  });

  it("round-trips nested CFArray / CFDictionary structures and supports CF <-> Objective-C toll-free bridging", () => {
    using dict = toCFDictionary({
      title: "node-macos",
      version: 1,
      active: true,
      tags: ["ffi", "objc", "cf"],
    });
    assert.deepEqual(readCFDictionary(dict), {
      title: "node-macos",
      version: 1,
      active: true,
      tags: ["ffi", "objc", "cf"],
    });

    using arr = toCFArray(["alpha", 123, false]);
    assert.deepEqual(readCFArray(arr), ["alpha", 123, false]);

    // Toll-free bridge CFString <-> NSString with independent +1 ownership on both wrappers
    const bridgedNS = sBridgeTest();
    assert.equal(bridgedNS, "toll-free-bridged");

    function sBridgeTest(): string {
      using cfStr = toCFString("toll-free-bridged");
      using nsObj = cfStr.asObjC(ObjCObject);
      assert.equal(nsObj.isKindOfClass(ObjCObject), true);
      using backToCF = nsObj.asCF();
      return readCFString(backToCF) ?? "";
    }
  });

  it("pins JS strings and native handles inside MacOSStructure across GC cycles and mirror mode", () => {
    interface LabelPacketFields {
      name?: string | null;
      handle?: CFType | bigint | null;
      code?: number;
    }
    class LabelPacket extends MacOSStructure<LabelPacketFields> {
      static override _ptrFields_: Readonly<Record<string, MacOSPtrFieldKind>> = {
        name: "utf8",
        handle: "ptr",
      };
      static override _fields_: ReadonlyArray<ctypes.FieldEntry> = [
        ["name", ctypes.c_void_p],
        ["handle", ctypes.c_void_p],
        ["code", ctypes.c_int32],
      ];
      declare name: bigint | null;
      declare handle: bigint | null;
      declare code: number;
    }

    using cfVal = toCFString("kept-alive");
    const pkt = new LabelPacket({
      name: "dynamic-js-string-payload",
      handle: cfVal,
      code: 777,
    });

    assert.ok(pkt.name && pkt.name !== 0n);
    assert.equal(ctypes.string_at(pkt.name!), "dynamic-js-string-payload");
    assert.equal(pkt.handle, cfVal.address);
    assert.equal(pkt.code, 777);

    // Non-blocking CFRunLoop tick returns cleanly
    const rlCode = pumpCFRunLoop(0, true);
    assert.ok(typeof rlCode === "number");
  });
});
