import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import v8 from "node:v8";
import vm from "node:vm";
import {
  arrayToNSArray,
  awaitObjCAsync,
  bindControlAction,
  createObjCBlock,
  ctypes,
  flushMirror,
  fromObjCBool,
  getMsgSend,
  MacOSSdkStore,
  OBJC_INIT_WITH,
  ObjCArray,
  ObjCBoolCType,
  ObjCDictionary,
  ObjCError,
  ObjCObject,
  pumpAppKitEvents,
  readCFString,
  readUtf8Ptr,
  recordToNSDictionary,
  refreshMirror,
  sel,
  startAppKitEventLoop,
  toCFArray,
  toCFString,
  viewAsBuffer,
  withAutoreleasePool,
  writeFrameworkModules,
} from "../../src/index.ts";

describe("Adversarial review live macOS runtime & SDK regressions", { skip: process.platform !== "darwin" }, () => {
  let genDir = "";
  let FoundationMod: any;
  let CoreGraphicsMod: any;
  let AppKitMod: any;
  let AppServicesMod: any;

  before(async () => {
    genDir = mkdtempSync(join(tmpdir(), "node-macos-adv-live-"));
    const runtimeUrl = pathToFileURL(resolve(import.meta.dirname, "..", "..", "src", "index.ts")).href;
    const store = new MacOSSdkStore({ forceRefresh: false });

    writeFrameworkModules(
      store,
      ["CoreGraphics", "Foundation", "ApplicationServices", "AppKit"],
      genDir,
      {
        importFrom: runtimeUrl,
        includeTypes: {
          CoreGraphics: ["CGPoint", "CGSize", "CGRect", "CGRectZero"],
          Foundation: [
            "NSProcessInfo",
            "NSOperatingSystemVersion",
            "NSString",
            "NSHomeDirectory",
            "NSClassFromString",
            "NSRange",
          ],
          ApplicationServices: ["AXIsProcessTrusted"],
          AppKit: ["NSView", "NSControl", "NSButton"],
        },
      },
    );

    CoreGraphicsMod = await import(pathToFileURL(join(genDir, "CoreGraphics.ts")).href);
    FoundationMod = await import(pathToFileURL(join(genDir, "Foundation.ts")).href);
    AppServicesMod = await import(pathToFileURL(join(genDir, "ApplicationServices.ts")).href);
    AppKitMod = await import(pathToFileURL(join(genDir, "AppKit.ts")).href);
  });

  after(() => {
    if (genDir) {
      rmSync(genDir, { recursive: true, force: true });
    }
  });

  it("extracts untagged typedef structs (NSOperatingSystemVersion), C functions with ObjC objects (NSHomeDirectory, NSClassFromString), Boolean (AXIsProcessTrusted), and IOKit multi-headers", () => {
    // 1. `NSProcessInfo.operatingSystemVersion` (24-byte untagged `typedef struct` > 16B `sret`!)
    using proc = FoundationMod.NSProcessInfo.processInfo;
    const ver = proc.operatingSystemVersion;
    assert.ok(Number(ver.majorVersion) >= 11, `Expected macOS >= 11, got ${ver.majorVersion}`);
    assert.equal(typeof ver.majorVersion, "bigint");

    // 2. `NSRange.location` field returns `bigint` matching its generated TS field type, while accepting `number` in constructor
    const range = new FoundationMod.NSRange({ location: 10, length: 25 });
    assert.equal(range.location, 10n);
    assert.equal(range.length, 25n);

    // 3. Exported C functions returning/accepting Objective-C `NSString *` / `Class`
    const home = FoundationMod.NSHomeDirectory();
    assert.equal(typeof home, "string");
    assert.ok(home.startsWith("/"));

    const nsObjCls = FoundationMod.NSClassFromString("NSObject");
    assert.equal(nsObjCls, ObjCObject.objcClass);

    // 4. CoreFoundation `Boolean` mapped to JS `boolean` (`AXIsProcessTrusted`)
    const trusted = AppServicesMod.AXIsProcessTrusted();
    assert.equal(typeof trusted, "boolean");

    // 5. `IOKit.framework` (no `Headers/IOKit.h` single umbrella) extracts full C API via multi-header TU
    const store = new MacOSSdkStore();
    const iokit = store.getFramework("IOKit");
    assert.ok(iokit.functions.some((f) => f.name === "IOServiceGetMatchingService"));
  });

  it("returns safe mutable copies from readExternValue (get_CGRectZero) without SIGBUS or constant corruption", () => {
    const r1 = CoreGraphicsMod.get_CGRectZero();
    assert.equal(r1.size.width, 0);
    // Mutating returned struct must NOT fault on `__DATA_CONST` nor corrupt `CGRectZero`!
    r1.size.width = 777;
    assert.equal(r1.size.width, 777);

    const r2 = CoreGraphicsMod.get_CGRectZero();
    assert.equal(r2.size.width, 0);
  });

  it("throws ObjCError on failing non-nullable NSString* NSError** methods instead of returning empty string", () => {
    assert.throws(
      () =>
        FoundationMod.NSString.stringWithContentsOfFileEncodingError(
          "/nonexistent-node-macos-regression-file-999999.txt",
          4,
        ),
      (err: unknown) => {
        assert.ok(err instanceof ObjCError);
        assert.equal(err.domain, "NSCocoaErrorDomain");
        err.raw.dispose();
        return true;
      },
    );
  });

  it("preserves non-ASCII UTF-8 and embedded NULs in readCFString / readUtf8Ptr, and handles ctypes.array in mirror helpers", () => {
    const sampleUtf8 = "Caffè macOS 🚀 日本語";
    using cfUtf8 = toCFString(sampleUtf8);
    assert.equal(readCFString(cfUtf8), sampleUtf8);

    const cBuf = Buffer.from(`${sampleUtf8}\0`, "utf8");
    assert.equal(readUtf8Ptr(ctypes.addressof(cBuf)), sampleUtf8);

    const withNul = "alpha\0omega\0🚀";
    using cfNul = toCFString(withNul);
    const roundTrippedNul = readCFString(cfNul);
    assert.equal(roundTrippedNul, withNul);
    assert.equal(roundTrippedNul?.length, withNul.length);

    // `ctypes.array` (`AggregateBytes`) in `viewAsBuffer`, `flushMirror`, `refreshMirror`
    const Uint64x4 = ctypes.array(ctypes.c_uint64, 4);
    const arr = new Uint64x4(101n, 202n, 303n, 404n);
    assert.equal(viewAsBuffer(arr).byteLength, 32);
    flushMirror(arr);
    refreshMirror(arr);
    assert.deepEqual([arr[0], arr[1], arr[2], arr[3]], [101n, 202n, 303n, 404n]);
  });

  it("supports _NSConcreteMallocBlock escaping block retention, struct-returning blocks, and releases callback slots on timeout", async () => {
    const poolBefore = ctypes.getCallbackPoolStats();

    // 1. Escaping block retained by an Objective-C `NSArray` AFTER JS drops its setup ref (`releaseSetupRef`)!
    let blockCalls = 0;
    const escapingBlk = createObjCBlock(
      { restype: ctypes.c_long, argtypes: [ctypes.c_long] },
      (x: bigint | number) => {
        blockCalls += 1;
        return Number(x) * 3;
      },
    );
    const blkAddr = escapingBlk.address;
    // Retain inside Objective-C `NSArray` (`[NSArray initWithObjects:count:]` retains/copies elements)
    const nsArr = arrayToNSArray([escapingBlk]);
    escapingBlk.releaseSetupRef();

    // Invoke the block directly through its `_NSConcreteMallocBlock->invoke` function pointer while retained ONLY by Objective-C!
    const invokeOffset = 16; // isa (8) + flags (4) + reserved (4)
    const invokePtr = ctypes.readValue(blkAddr + BigInt(invokeOffset), ctypes.c_void_p) as bigint;
    const callBlock = ctypes.CFUNCTYPE(ctypes.c_long, ctypes.c_void_p, ctypes.c_long)(invokePtr);
    assert.equal(Number(callBlock(blkAddr, 14)), 42);
    assert.equal(blockCalls, 1);

    // Disposing `nsArr` triggers `_Block_release` (`1 -> 0`) -> `dispose_helper` frees the native block & callback slot!
    nsArr.dispose();

    // 2. Struct-returning synchronous block (`CGRect` aggregate return via `ctypes.callback`)
    const { CGRect, CGPoint, CGSize } = CoreGraphicsMod;
    {
      using structBlk = createObjCBlock(
        { restype: CGRect, argtypes: [ctypes.c_double, ctypes.c_double] },
        (w: number, h: number) => new CGRect({ origin: new CGPoint({ x: 1, y: 2 }), size: new CGSize({ width: w, height: h }) }),
      );
      const structInvokePtr = ctypes.readValue(structBlk.address + 16n, ctypes.c_void_p) as bigint;
      const callStructBlk = ctypes.CFUNCTYPE(CGRect, ctypes.c_void_p, ctypes.c_double, ctypes.c_double)(structInvokePtr);
      const rectOut = callStructBlk(structBlk.address, 320, 200);
      assert.equal(rectOut.origin.x, 1);
      assert.equal(rectOut.size.width, 320);
      assert.equal(rectOut.size.height, 200);
    }

    // Synchronous blocks (`ctypes.callback`) reclaim their closure slots deterministically on the next check tick without GC!
    await new Promise((r) => setImmediate(r));
    const poolAfterSyncBlocks = ctypes.getCallbackPoolStats();
    assert.ok(
      poolAfterSyncBlocks.active <= poolBefore.active + 2,
      `Expected synchronous ObjCBlocks to reclaim slots without GC (before=${poolBefore.active}, afterSync=${poolAfterSyncBlocks.active})`,
    );

    // 3. Timed-out `awaitObjCAsync` calls release their TSFNs immediately and retire their ThreadSafeCallback slots once GC collects the wrappers
    for (let i = 0; i < 12; i++) {
      await assert.rejects(
        () => awaitObjCAsync<void>(() => {}, { kind: "void_error" }, { timeoutMs: 3 }),
        (e: Error) => e.name === "TimeoutError",
      );
    }
    v8.setFlagsFromString("--expose_gc");
    const forceGc = vm.runInNewContext("gc") as () => void;
    await new Promise((r) => setImmediate(r));
    forceGc();
    await new Promise((r) => setImmediate(r));
    forceGc();
    const poolAfter = ctypes.getCallbackPoolStats();
    // Account for the 2 shared immortal `libclosure` copy/dispose helpers initialized once per process.
    assert.ok(
      poolAfter.active <= poolBefore.active + 2,
      `Expected zero callback slot leak after 12 timeouts (before=${poolBefore.active}, after=${poolAfter.active})`,
    );
  });

  it("supports ObjCArray/ObjCDictionary fromAddress, asObjC, asWeak, typed mapValue, and post-dispose TypeError guards", () => {
    using cfArr = toCFArray(["one", "two"]);
    using bridgedArr = cfArr.asObjC(ObjCArray);
    assert.equal(bridgedArr.count, 2);
    assert.equal(bridgedArr.getAt(0), "one");

    const weakArr = bridgedArr.asWeak();
    using resolvedArr = weakArr.resolve();
    assert.ok(resolvedArr instanceof ObjCArray);
    assert.equal(resolvedArr!.count, 2);
    weakArr.dispose();

    const arrToDispose = ObjCArray.fromAddress(cfArr.address, { retain: true });
    arrToDispose.dispose();
    assert.throws(() => arrToDispose.count, /ObjCArray has already been disposed/);

    using rawDict = recordToNSDictionary({ first: ["a", "b"] });
    const typedDict = new ObjCDictionary<string, ObjCArray<string>>(rawDict.address, {
      retain: true,
      mapValue: (ptr) => new ObjCArray<string>(ptr, { retain: true }),
    });
    using subArr = typedDict.lookup("first")!;
    assert.ok(subArr instanceof ObjCArray);
    assert.deepEqual(subArr.toArray(), ["a", "b"]);
    typedDict.dispose();
    assert.throws(() => typedDict.count, /ObjCDictionary has already been disposed/);
  });

  it("fixes ES6 subclass init self.address, post-dispose nativeHeldInstances callbacks, super.<getter>, NSString/Struct returns, multi-level inheritance, methodSignatureForSelector:, and AppKit bindControlAction", () => {
    const { NSView, NSButton } = AppKitMod;
    const { CGRect, CGPoint, CGSize } = CoreGraphicsMod;

    let addressDuringInit = 0n;
    let drawCountAfterDispose = 0;
    let deallocCount = 0;

    abstract class NSViewShape extends ObjCObject {
      get flipped(): boolean {
        return false;
      }
      get toolTip(): string | null {
        return null;
      }
      get intrinsicContentSize(): any {
        return null;
      }
      setFrameSize(_sz: any): void {}
      drawRect(_r: any): void {}
    }

    class BaseCustomView extends (NSView as unknown as typeof NSViewShape & {
      new (...args: any[]): NSViewShape;
      initWithFrame<T>(this: any, frame: any): T;
    }) {
      static objcClassName = "NodeMacOSAdvBaseView";

      override get flipped(): boolean {
        if (addressDuringInit === 0n) {
          addressDuringInit = this.address;
        }
        // Calling `super.flipped` must NOT infinitely recurse AND must work even during `-init*`!
        return !super.flipped;
      }

      override get toolTip(): string | null {
        return "Custom Tooltip 🚀";
      }

      override get intrinsicContentSize(): any {
        return new CGSize({ width: 240, height: 80 });
      }
    }

    class LeafCustomView extends BaseCustomView {
      static override objcClassName = "NodeMacOSAdvLeafView";

      override drawRect(dirtyRect: any): void {
        assert.ok(this.address !== 0n, "Expected valid non-zero this.address inside post-dispose native callback");
        drawCountAfterDispose += 1;
        super.drawRect(dirtyRect);
      }

      dealloc(): void {
        deallocCount += 1;
      }
    }

    const r = new CGRect({ origin: new CGPoint({ x: 0, y: 0 }), size: new CGSize({ width: 200, height: 100 }) });

    withAutoreleasePool(() => {
      using parent = NSView.initWithFrame(r);
      const sendInitWithFrame = getMsgSend("id:CGRect", ctypes.c_void_p, [CGRect]);
      const sendBool = getMsgSend("B:", ObjCBoolCType, []);
      let leafAddr = 0n;
      {
        // Dispatch a virtual Objective-C message (`[inited isFlipped]`) to `self` *inside* the `-init*` closure
        // BEFORE `-init*` returns to JavaScript, verifying `this.address` and `super` dispatch work mid-init (`C4.1`)!
        using leaf = new (LeafCustomView as any)(OBJC_INIT_WITH, (allocAddr: bigint) => {
          const inited = (sendInitWithFrame(allocAddr, sel("initWithFrame:"), r) as bigint | null) ?? 0n;
          assert.equal(fromObjCBool(sendBool(inited, sel("isFlipped"))), true);
          return inited;
        }) as InstanceType<typeof LeafCustomView>;
        leafAddr = leaf.address;
        assert.equal(addressDuringInit, leafAddr, "Expected this.address to be valid during -init* before returning to JS");
        assert.equal(leaf instanceof LeafCustomView, true);
        assert.equal(leaf instanceof BaseCustomView, true);
        assert.equal(leaf instanceof NSView, true);

        // Verify non-empty `@encode` signature (`-[leaf methodSignatureForSelector:@selector(drawRect:)] != nil`)
        const sendSig = getMsgSend("id:sel", ctypes.c_void_p, [ctypes.c_void_p]);
        const sigPtr = sendSig(leafAddr, sel("methodSignatureForSelector:"), sel("drawRect:")) as bigint | null;
        assert.ok(sigPtr && sigPtr !== 0n, "Expected non-nil NSMethodSignature for ES6 overridden selector");

        // Verify `super.flipped` via native `objc_msgSend`
        assert.equal(fromObjCBool(sendBool(leafAddr, sel("isFlipped"))), true);

        // Verify `NSString *` return marshaling from ES6 getter override via native `objc_msgSend`
        assert.equal(leaf.toolTip, "Custom Tooltip 🚀");

        // Verify `CGSize` struct return from ES6 getter override via native `objc_msgSend`
        const sz = leaf.intrinsicContentSize;
        assert.equal(sz.width, 240);
        assert.equal(sz.height, 80);

        // Parent view retains `leaf` in Objective-C; `using leaf` disposes JS's +1 ref at block exit!
        parent.addSubview(leaf);
      }

      // Now JS `leaf.dispose()` has ALREADY run, while `parent` still retains `leafAddr`!
      // Sending `drawRect:` from native `objc_msgSend` must succeed with `this.address === leafAddr`!
      const sendDraw = getMsgSend("v:S(CGRect)", ctypes.c_void, [CGRect]);
      sendDraw(leafAddr, sel("drawRect:"), r);
      assert.equal(drawCountAfterDispose, 1);
    });

    // Once `parent` was disposed and the autorelease pool drained, `leaf` deallocated cleanly!
    assert.equal(deallocCount, 1);

    // Verify non-blocking `startAppKitEventLoop` (`NSApp` bootstrap) + `bindControlAction` target attachment & clean `nil` reset on disposal
    const loop = startAppKitEventLoop({
      activationPolicy: 2, // Prohibited (headless-safe in tests)
      activateIgnoringOtherApps: false,
    });
    try {
      pumpAppKitEvents();
      using btn = NSButton.buttonWithTitleTargetAction("Test", null, 0n);
      let clicks = 0;
      const binding = bindControlAction(btn, () => {
        clicks += 1;
      });
      using initialTarget = btn.target;
      assert.ok(initialTarget !== null);
      btn.performClick(null);
      if (clicks === 0) {
        // On headless CI runners without an interactive WindowServer session, `performClick:` skips cell highlight;
        // dispatch `sendAction:to:` directly through `NSControl` -> `NSApp` to verify Target-Action wiring.
        btn.sendActionTo(btn.action, initialTarget);
      }
      assert.equal(clicks, 1);
      binding[Symbol.dispose]();
      assert.equal(btn.target, null);
    } finally {
      loop.stop();
    }
  });
});
