import type {
  CFType,
  MacOSStructure,
  ObjCArray,
  ObjCAsyncCallOptions,
  ObjCDictionary,
  ObjCErrorBox,
  ObjCObject,
  ObjCWeakRef,
} from "../../src/index.ts";
import { ctypes } from "../../src/index.ts";

class SampleStruct extends (class extends ctypes.Structure {}) {
  declare x: number;
}
void SampleStruct;

type Expect<T extends true> = T;
type Equal<A, B> = (<G>() => G extends A ? 1 : 2) extends <G>() => G extends B ? 1 : 2 ? true : false;

// Verify Disposable contracts for `using` declarations
type _CFDisposable = Expect<CFType extends Disposable ? true : false>;
type _ObjCDisposable = Expect<ObjCObject extends Disposable ? true : false>;
type _WeakDisposable = Expect<ObjCWeakRef<ObjCObject> extends Disposable ? true : false>;

// Verify Iterable contracts on ObjCArray & ObjCDictionary
type _ArrIter = Expect<ObjCArray<string> extends Iterable<string> ? true : false>;
type _DictIter = Expect<ObjCDictionary<string, number> extends Iterable<[string, number]> ? true : false>;
type _AsyncOpts = Expect<Equal<ObjCAsyncCallOptions["timeoutMs"], number | undefined>>;
type _ErrBox = Expect<ObjCErrorBox["current"] extends Error | null ? true : false>;
type _MacStruct = Expect<MacOSStructure<{ a?: string }> extends ctypes.Structure ? true : false>;
