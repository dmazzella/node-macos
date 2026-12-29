import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  arrayToNSArray,
  awaitObjCAsync,
  boxObjCId,
  ctypes,
  defineObjCClass,
  getMsgSend,
  loadMacOSLibrary,
  nsStringToString,
  ObjCArray,
  ObjCDictionary,
  ObjCError,
  ObjCObject,
  recordToNSDictionary,
  requireObjCClass,
  sel,
  stringToNSString,
  unboxObjCId,
  withAutoreleasePool,
  withObjCBlock,
  withOutNSError,
} from "../../src/index.ts";
import type { ObjCErrorBox, ObjCMethodDescriptor } from "../../src/index.ts";

describe("Objective-C runtime, Blocks ABI, GCD async, NSError**, and ES6 subclassing (live macOS)", { skip: process.platform !== "darwin" }, () => {
  it("manages ObjCObject ARC lifecycle, weak references (ObjCWeakRef), and autorelease pools", () => {
    let weakRef!: ReturnType<ObjCObject["asWeak"]>;

    withAutoreleasePool(() => {
      // Use a freshly allocated NSMutableArray (non-tagged heap object) so its dealloc zeroes weak slots deterministically.
      const NSMutableArray = requireObjCClass("NSMutableArray", "Foundation");
      const raw = getMsgSend("id:", ctypes.c_void_p, [])(
        getMsgSend("id:", ctypes.c_void_p, [])(NSMutableArray, sel("alloc")),
        sel("init"),
      ) as bigint;
      const obj = ObjCObject.fromAddress(raw, { retain: false });
      weakRef = obj.asWeak();

      using upgraded = weakRef.resolve();
      assert.ok(upgraded !== null);
      assert.equal(upgraded!.address, obj.address);

      // Release our wrapper (upgraded is already disposed at end of its `using` if block ends, so dispose upgraded explicitly first)
      upgraded!.dispose();
      obj.dispose();
    });

    assert.equal(weakRef.resolve(), null);
    weakRef.dispose();
  });

  it("boxes and unboxes Foundation types and iterates ObjCArray & ObjCDictionary with for...of", () => {
    using nsArr = arrayToNSArray(["uno", "due", "tre"]);
    using typedArr = new ObjCArray<string>(nsArr.address, { retain: true });
    assert.equal(typedArr.count, 3);
    assert.equal(typedArr.getAt(1), "due");
    assert.deepEqual([...typedArr], ["uno", "due", "tre"]);

    using nsDict = recordToNSDictionary({ framework: "Vision", year: 2026, fast: true });
    using typedDict = new ObjCDictionary<string, unknown>(nsDict.address, { retain: true });
    assert.equal(typedDict.count, 3);
    assert.equal(typedDict.lookup("framework"), "Vision");
    assert.equal(typedDict.hasKey("year"), true);
    assert.equal(typedDict.hasKey("missing"), false);

    using boxedDate = boxObjCId(new Date(1700000000000))!;
    const unboxedDate = unboxObjCId(boxedDate) as Date;
    assert.ok(unboxedDate instanceof Date);
    assert.equal(unboxedDate.getTime(), 1700000000000);
  });

  it("unwraps NSError** out-parameters into ObjCError exceptions or non-throwing ObjCErrorBox", () => {
    const fmCls = requireObjCClass("NSFileManager", "Foundation");
    const fm = getMsgSend("id:", ctypes.c_void_p, [])(fmCls, sel("defaultManager")) as bigint;
    using bogusPath = stringToNSString("/nonexistent-node-macos-path-xyz-99999/nope.txt");
    const sendAttrs = getMsgSend("id:idp", ctypes.c_void_p, [ctypes.c_void_p, ctypes.c_void_p]);

    assert.throws(
      () =>
        withOutNSError((errPtr) =>
          sendAttrs(fm, sel("attributesOfItemAtPath:error:"), bogusPath.address, errPtr),
        ),
      (err: unknown) => {
        assert.ok(err instanceof ObjCError);
        assert.equal(err.domain, "NSCocoaErrorDomain");
        assert.ok(err.code !== 0);
        assert.ok(err.localizedDescription.length > 0);
        err.raw.dispose();
        return true;
      },
    );

    const box: ObjCErrorBox = { current: null };
    const res = withOutNSError(
      (errPtr) => sendAttrs(fm, sel("attributesOfItemAtPath:error:"), bogusPath.address, errPtr),
      { outError: box },
    );
    assert.equal(res, null);
    assert.ok(box.current instanceof ObjCError);
    box.current!.raw.dispose();
  });

  it("executes synchronous ObjCBlocks and multi-threaded background GCD awaitObjCAsync with timeoutMs and AbortSignal", async () => {
    // 1. Synchronous block on -[NSArray enumerateObjectsUsingBlock:]
    using arr = arrayToNSArray(["apple", "silicon", "blocks"]);
    const visited: string[] = [];
    const sendEnum = getMsgSend("v:p", ctypes.c_void, [ctypes.c_void_p]);
    withObjCBlock(
      {
        restype: ctypes.c_void,
        argtypes: [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p],
      },
      (objAddr: bigint, idx: bigint) => {
        visited.push(`${Number(idx)}:${nsStringToString(objAddr)}`);
      },
      (block) => {
        sendEnum(arr.address, sel("enumerateObjectsUsingBlock:"), block.address);
      },
    );
    assert.deepEqual(visited, ["0:apple", "1:silicon", "2:blocks"]);

    // 2. Real background Grand Central Dispatch queue (`dispatch_async(dispatch_get_global_queue(0, 0), block)`)!
    const libSystem = loadMacOSLibrary("/usr/lib/libSystem.B.dylib");
    const dispatchGetGlobalQueue = libSystem.func("dispatch_get_global_queue", ctypes.c_void_p, [
      ctypes.c_long,
      ctypes.c_ulong,
    ]) as (id: number, flags: number) => bigint;
    const dispatchAsync = libSystem.func("dispatch_async", ctypes.c_void, [
      ctypes.c_void_p,
      ctypes.c_void_p,
    ]) as (q: bigint, blk: bigint) => void;

    const bgQueue = dispatchGetGlobalQueue(0, 0);
    let firedFromBg = false;
    await awaitObjCAsync<void>(
      (blockAddr) => {
        dispatchAsync(bgQueue, blockAddr);
      },
      {
        kind: "custom",
        argtypes: [],
        resolveArgs: () => {
          firedFromBg = true;
        },
      },
      { timeoutMs: 5000 },
    );
    assert.equal(firedFromBg, true);

    // 3. Timeout & AbortSignal handling
    await assert.rejects(
      () =>
        awaitObjCAsync<void>(
          () => {
            // Never invokes completion handler
          },
          { kind: "void_error" },
          { timeoutMs: 40 },
        ),
      (err: Error) => err.name === "TimeoutError",
    );

    const ac = new AbortController();
    ac.abort(new Error("UserAborted"));
    await assert.rejects(
      () => awaitObjCAsync<void>(() => {}, { kind: "void_error" }, { signal: ac.signal }),
      /UserAborted/,
    );
  });

  it("supports dynamic Objective-C classes, ES6 subclassing, super calls, and instanceof", () => {
    // Define a projected-style base class wrapping NSObject with `description` in `_objcMethods_`
    class ProjectedNSObject extends ObjCObject {
      static override readonly objcClassName = "NSObject";
      static override readonly objcFramework = "Foundation";

      override get description(): string {
        const raw = getMsgSend("id:", ctypes.c_void_p, [])(this.address, sel("description")) as bigint | null;
        return nsStringToString(raw) ?? "";
      }

      customTag(): number {
        return 10;
      }

      static override get _objcMethods_(): Readonly<Record<string, ObjCMethodDescriptor>> {
        return {
          isEqual: {
            selector: "isEqual:",
            encoding: "",
            sigKey: "B:id",
            restype: ctypes.c_bool,
            argtypes: [ctypes.c_void_p],
            definingClass: () => ProjectedNSObject.objcClass,
          },
        };
      }
    }

    const GreeterClass = defineObjCClass({
      name: "NodeMacOSTestGreeter",
      superclass: ProjectedNSObject,
      methods: {
        "computeSumWithA:andB:": {
          returns: ctypes.c_long,
          args: [ctypes.c_long, ctypes.c_long],
          impl(a: bigint | number, b: bigint | number) {
            return Number(a) + Number(b);
          },
        },
      },
    });

    const Ctor = GreeterClass as unknown as new () => ProjectedNSObject;
    using greeter = new Ctor();
    assert.equal(greeter instanceof ProjectedNSObject, true);
    assert.equal(greeter instanceof ObjCObject, true);

    const sendSum = getMsgSend("q:qq", ctypes.c_long, [ctypes.c_long, ctypes.c_long]);
    const sum = Number(sendSum(greeter.address, sel("computeSumWithA:andB:"), 19, 23));
    assert.equal(sum, 42);
  });
});
