import {
  addressof,
  array,
  byref,
  c_bool,
  c_double,
  c_int32,
  c_int64,
  c_long,
  c_uint8,
  c_uint32,
  c_ulong,
  c_void,
  c_void_p,
  memmove,
  Structure,
} from "node-ctypes";
import { flushMirror, loadFramework, MACOS_NATIVE_HANDLE, POINTER_SIZE, readExternPointer, refreshMirror } from "../c/native.ts";

/** CoreFoundation UTF-8 `CFStringEncoding` (`kCFStringEncodingUTF8 = 0x08000100`). */
export const kCFStringEncodingUTF8 = 0x08000100;

/** `CFNumberType` constants used for lossless JS `number` / `bigint` marshaling. */
export const CFNumberType = {
  SInt8: 1,
  SInt16: 2,
  SInt32: 3,
  SInt64: 4,
  Float32: 5,
  Float64: 6,
  Char: 7,
  Short: 8,
  Int: 9,
  Long: 10,
  LongLong: 11,
  Float: 12,
  Double: 13,
  CFIndex: 14,
  NSInteger: 15,
  CGFloat: 16,
} as const;

/** `CFURLPathStyle` constants (`kCFURLPOSIXPathStyle = 0`). */
export const kCFURLPOSIXPathStyle = 0;

/** Return codes from `CFRunLoopRunInMode`. */
export const CFRunLoopRunResult = {
  Finished: 1,
  Stopped: 2,
  TimedOut: 3,
  HandledSource: 4,
} as const;

class CFRangeStruct extends Structure {
  static override _fields_ = [
    ["location", c_long],
    ["length", c_long],
  ];
}

interface CoreFoundationBindings {
  readonly CFRetain: (cf: bigint) => bigint | null;
  readonly CFRelease: (cf: bigint) => void;
  readonly CFGetTypeID: (cf: bigint) => bigint;
  readonly CFGetRetainCount: (cf: bigint) => bigint;
  readonly CFEqual: (cf1: bigint, cf2: bigint) => number;
  readonly CFCopyDescription: (cf: bigint) => bigint | null;
  readonly CFCopyTypeIDDescription: (typeId: bigint) => bigint | null;

  readonly CFStringGetTypeID: () => bigint;
  readonly CFStringCreateWithBytes: (alloc: bigint | null, bytes: Uint8Array, numBytes: number, encoding: number, isExternal: number) => bigint | null;
  readonly CFStringGetLength: (str: bigint) => bigint;
  readonly CFStringGetMaximumSizeForEncoding: (length: bigint, encoding: number) => bigint;
  readonly CFStringGetBytes: (
    str: bigint,
    range: InstanceType<typeof CFRangeStruct>,
    encoding: number,
    lossByte: number,
    isExternalRepresentation: number,
    buffer: Uint8Array | null,
    maxBufLen: number,
    usedBufLen: unknown,
  ) => bigint;

  readonly CFBooleanGetTypeID: () => bigint;
  readonly CFBooleanGetValue: (b: bigint) => number;
  readonly kCFBooleanTrue: bigint;
  readonly kCFBooleanFalse: bigint;

  readonly CFNumberGetTypeID: () => bigint;
  readonly CFNumberCreate: (alloc: bigint | null, theType: number, valuePtr: unknown) => bigint | null;
  readonly CFNumberIsFloatType: (num: bigint) => number;
  readonly CFNumberGetValue: (num: bigint, theType: number, valuePtr: unknown) => number;

  readonly CFDataGetTypeID: () => bigint;
  readonly CFDataCreate: (alloc: bigint | null, bytes: Uint8Array | null, length: number) => bigint | null;
  readonly CFDataGetLength: (data: bigint) => bigint;
  readonly CFDataGetBytePtr: (data: bigint) => bigint | null;

  readonly CFArrayGetTypeID: () => bigint;
  readonly CFArrayCreate: (alloc: bigint | null, values: unknown, numValues: number, callBacks: bigint) => bigint | null;
  readonly CFArrayGetCount: (arr: bigint) => bigint;
  readonly CFArrayGetValueAtIndex: (arr: bigint, idx: number) => bigint | null;
  readonly kCFTypeArrayCallBacksAddr: bigint;

  readonly CFDictionaryGetTypeID: () => bigint;
  readonly CFDictionaryCreate: (alloc: bigint | null, keys: unknown, values: unknown, numValues: number, keyCallBacks: bigint, valCallBacks: bigint) => bigint | null;
  readonly CFDictionaryGetCount: (dict: bigint) => bigint;
  readonly CFDictionaryGetKeysAndValues: (dict: bigint, keys: unknown, values: unknown) => void;
  readonly CFDictionaryGetValue: (dict: bigint, key: bigint) => bigint | null;
  readonly kCFTypeDictionaryKeyCallBacksAddr: bigint;
  readonly kCFTypeDictionaryValueCallBacksAddr: bigint;

  readonly CFURLGetTypeID: () => bigint;
  readonly CFURLCreateWithFileSystemPath: (alloc: bigint | null, filePath: bigint, pathStyle: number, isDirectory: number) => bigint | null;
  readonly CFURLCreateWithString: (alloc: bigint | null, urlString: bigint, baseURL: bigint | null) => bigint | null;
  readonly CFURLCopyFileSystemPath: (anURL: bigint, pathStyle: number) => bigint | null;
  readonly CFURLGetString: (anURL: bigint) => bigint | null;

  readonly CFErrorGetTypeID: () => bigint;
  readonly CFErrorGetDomain: (err: bigint) => bigint | null;
  readonly CFErrorGetCode: (err: bigint) => bigint;
  readonly CFErrorCopyDescription: (err: bigint) => bigint | null;

  readonly CFRunLoopGetCurrent: () => bigint | null;
  readonly CFRunLoopGetMain: () => bigint | null;
  readonly CFRunLoopRunInMode: (mode: bigint, seconds: number, returnAfterSourceHandled: boolean) => number;
  readonly CFRunLoopStop: (rl: bigint) => void;
  readonly kCFRunLoopDefaultMode: bigint;
  readonly kCFRunLoopCommonModes: bigint;

  readonly stringTypeId: bigint;
  readonly booleanTypeId: bigint;
  readonly numberTypeId: bigint;
  readonly dataTypeId: bigint;
  readonly arrayTypeId: bigint;
  readonly dictTypeId: bigint;
  readonly urlTypeId: bigint;
  readonly errorTypeId: bigint;
}

let cfBindings: CoreFoundationBindings | null = null;

function cf(): CoreFoundationBindings {
  if (cfBindings) return cfBindings;
  const lib = loadFramework("CoreFoundation");

  const CFStringGetTypeID = lib.func("CFStringGetTypeID", c_ulong, []) as () => bigint;
  const CFBooleanGetTypeID = lib.func("CFBooleanGetTypeID", c_ulong, []) as () => bigint;
  const CFNumberGetTypeID = lib.func("CFNumberGetTypeID", c_ulong, []) as () => bigint;
  const CFDataGetTypeID = lib.func("CFDataGetTypeID", c_ulong, []) as () => bigint;
  const CFArrayGetTypeID = lib.func("CFArrayGetTypeID", c_ulong, []) as () => bigint;
  const CFDictionaryGetTypeID = lib.func("CFDictionaryGetTypeID", c_ulong, []) as () => bigint;
  const CFURLGetTypeID = lib.func("CFURLGetTypeID", c_ulong, []) as () => bigint;
  const CFErrorGetTypeID = lib.func("CFErrorGetTypeID", c_ulong, []) as () => bigint;

  cfBindings = {
    CFRetain: lib.func("CFRetain", c_void_p, [c_void_p]) as CoreFoundationBindings["CFRetain"],
    CFRelease: lib.func("CFRelease", c_void, [c_void_p]) as CoreFoundationBindings["CFRelease"],
    CFGetTypeID: lib.func("CFGetTypeID", c_ulong, [c_void_p]) as CoreFoundationBindings["CFGetTypeID"],
    CFGetRetainCount: lib.func("CFGetRetainCount", c_long, [c_void_p]) as CoreFoundationBindings["CFGetRetainCount"],
    CFEqual: lib.func("CFEqual", c_uint8, [c_void_p, c_void_p]) as CoreFoundationBindings["CFEqual"],
    CFCopyDescription: lib.func("CFCopyDescription", c_void_p, [c_void_p]) as CoreFoundationBindings["CFCopyDescription"],
    CFCopyTypeIDDescription: lib.func("CFCopyTypeIDDescription", c_void_p, [c_ulong]) as CoreFoundationBindings["CFCopyTypeIDDescription"],

    CFStringGetTypeID,
    CFStringCreateWithBytes: lib.func("CFStringCreateWithBytes", c_void_p, [c_void_p, c_void_p, c_long, c_uint32, c_uint8]) as CoreFoundationBindings["CFStringCreateWithBytes"],
    CFStringGetLength: lib.func("CFStringGetLength", c_long, [c_void_p]) as CoreFoundationBindings["CFStringGetLength"],
    CFStringGetMaximumSizeForEncoding: lib.func("CFStringGetMaximumSizeForEncoding", c_long, [c_long, c_uint32]) as CoreFoundationBindings["CFStringGetMaximumSizeForEncoding"],
    CFStringGetBytes: lib.func("CFStringGetBytes", c_long, [
      c_void_p,
      CFRangeStruct,
      c_uint32,
      c_uint8,
      c_uint8,
      c_void_p,
      c_long,
      c_void_p,
    ]) as CoreFoundationBindings["CFStringGetBytes"],

    CFBooleanGetTypeID,
    CFBooleanGetValue: lib.func("CFBooleanGetValue", c_uint8, [c_void_p]) as CoreFoundationBindings["CFBooleanGetValue"],
    kCFBooleanTrue: readExternPointer(lib, "kCFBooleanTrue")!,
    kCFBooleanFalse: readExternPointer(lib, "kCFBooleanFalse")!,

    CFNumberGetTypeID,
    CFNumberCreate: lib.func("CFNumberCreate", c_void_p, [c_void_p, c_long, c_void_p]) as CoreFoundationBindings["CFNumberCreate"],
    CFNumberIsFloatType: lib.func("CFNumberIsFloatType", c_uint8, [c_void_p]) as CoreFoundationBindings["CFNumberIsFloatType"],
    CFNumberGetValue: lib.func("CFNumberGetValue", c_uint8, [c_void_p, c_long, c_void_p]) as CoreFoundationBindings["CFNumberGetValue"],

    CFDataGetTypeID,
    CFDataCreate: lib.func("CFDataCreate", c_void_p, [c_void_p, c_void_p, c_long]) as CoreFoundationBindings["CFDataCreate"],
    CFDataGetLength: lib.func("CFDataGetLength", c_long, [c_void_p]) as CoreFoundationBindings["CFDataGetLength"],
    CFDataGetBytePtr: lib.func("CFDataGetBytePtr", c_void_p, [c_void_p]) as CoreFoundationBindings["CFDataGetBytePtr"],

    CFArrayGetTypeID,
    CFArrayCreate: lib.func("CFArrayCreate", c_void_p, [c_void_p, c_void_p, c_long, c_void_p]) as CoreFoundationBindings["CFArrayCreate"],
    CFArrayGetCount: lib.func("CFArrayGetCount", c_long, [c_void_p]) as CoreFoundationBindings["CFArrayGetCount"],
    CFArrayGetValueAtIndex: lib.func("CFArrayGetValueAtIndex", c_void_p, [c_void_p, c_long]) as CoreFoundationBindings["CFArrayGetValueAtIndex"],
    kCFTypeArrayCallBacksAddr: lib.symbol("kCFTypeArrayCallBacks"),

    CFDictionaryGetTypeID,
    CFDictionaryCreate: lib.func("CFDictionaryCreate", c_void_p, [c_void_p, c_void_p, c_void_p, c_long, c_void_p, c_void_p]) as CoreFoundationBindings["CFDictionaryCreate"],
    CFDictionaryGetCount: lib.func("CFDictionaryGetCount", c_long, [c_void_p]) as CoreFoundationBindings["CFDictionaryGetCount"],
    CFDictionaryGetKeysAndValues: lib.func("CFDictionaryGetKeysAndValues", c_void, [c_void_p, c_void_p, c_void_p]) as CoreFoundationBindings["CFDictionaryGetKeysAndValues"],
    CFDictionaryGetValue: lib.func("CFDictionaryGetValue", c_void_p, [c_void_p, c_void_p]) as CoreFoundationBindings["CFDictionaryGetValue"],
    kCFTypeDictionaryKeyCallBacksAddr: lib.symbol("kCFTypeDictionaryKeyCallBacks"),
    kCFTypeDictionaryValueCallBacksAddr: lib.symbol("kCFTypeDictionaryValueCallBacks"),

    CFURLGetTypeID,
    CFURLCreateWithFileSystemPath: lib.func("CFURLCreateWithFileSystemPath", c_void_p, [c_void_p, c_void_p, c_long, c_uint8]) as CoreFoundationBindings["CFURLCreateWithFileSystemPath"],
    CFURLCreateWithString: lib.func("CFURLCreateWithString", c_void_p, [c_void_p, c_void_p, c_void_p]) as CoreFoundationBindings["CFURLCreateWithString"],
    CFURLCopyFileSystemPath: lib.func("CFURLCopyFileSystemPath", c_void_p, [c_void_p, c_long]) as CoreFoundationBindings["CFURLCopyFileSystemPath"],
    CFURLGetString: lib.func("CFURLGetString", c_void_p, [c_void_p]) as CoreFoundationBindings["CFURLGetString"],

    CFErrorGetTypeID,
    CFErrorGetDomain: lib.func("CFErrorGetDomain", c_void_p, [c_void_p]) as CoreFoundationBindings["CFErrorGetDomain"],
    CFErrorGetCode: lib.func("CFErrorGetCode", c_long, [c_void_p]) as CoreFoundationBindings["CFErrorGetCode"],
    CFErrorCopyDescription: lib.func("CFErrorCopyDescription", c_void_p, [c_void_p]) as CoreFoundationBindings["CFErrorCopyDescription"],

    CFRunLoopGetCurrent: lib.func("CFRunLoopGetCurrent", c_void_p, []) as CoreFoundationBindings["CFRunLoopGetCurrent"],
    CFRunLoopGetMain: lib.func("CFRunLoopGetMain", c_void_p, []) as CoreFoundationBindings["CFRunLoopGetMain"],
    CFRunLoopRunInMode: lib.func("CFRunLoopRunInMode", c_int32, [c_void_p, c_double, c_bool]) as CoreFoundationBindings["CFRunLoopRunInMode"],
    CFRunLoopStop: lib.func("CFRunLoopStop", c_void, [c_void_p]) as CoreFoundationBindings["CFRunLoopStop"],
    kCFRunLoopDefaultMode: readExternPointer(lib, "kCFRunLoopDefaultMode")!,
    kCFRunLoopCommonModes: readExternPointer(lib, "kCFRunLoopCommonModes")!,

    stringTypeId: BigInt(CFStringGetTypeID()),
    booleanTypeId: BigInt(CFBooleanGetTypeID()),
    numberTypeId: BigInt(CFNumberGetTypeID()),
    dataTypeId: BigInt(CFDataGetTypeID()),
    arrayTypeId: BigInt(CFArrayGetTypeID()),
    dictTypeId: BigInt(CFDictionaryGetTypeID()),
    urlTypeId: BigInt(CFURLGetTypeID()),
    errorTypeId: BigInt(CFErrorGetTypeID()),
  };
  return cfBindings;
}

const cfFinalizer = new FinalizationRegistry<bigint>((addr) => {
  if (addr !== 0n) {
    try {
      cf().CFRelease(addr);
    } catch {
      // Process teardown guard.
    }
  }
});

/** Options when constructing a {@link CFType} wrapper around a raw `CFTypeRef` address. */
export interface CFTypeWrapOptions {
  /**
   * Call `CFRetain` on construction (`true` for CoreFoundation *Get Rule* borrowed pointers;
   * `false` — the default — for *Create/Copy Rule* `+1` owned pointers).
   */
  readonly retain?: boolean;
}

/** Minimal constructor interface for toll-free bridging a {@link CFType} into a projected `ObjCObject` class. */
export type TollFreeObjCTarget<T> = (abstract new (...args: any[]) => T) & {
  fromAddress(this: any, address: bigint, options?: { readonly retain?: boolean }): any;
};

/**
 * Memory-safe, `Disposable` (`using ref = ...`) wrapper around a CoreFoundation `CFTypeRef`
 * (`CFStringRef`, `CFDictionaryRef`, `CGContextRef`, `CGImageRef`, `AXUIElementRef`, `SecKeyRef`, ...).
 *
 * Holds a `+1` reference count released deterministically on `dispose()` / `[Symbol.dispose]()`,
 * with a `FinalizationRegistry` safety net if garbage-collected without explicit disposal.
 */
export class CFType implements Disposable {
  readonly [MACOS_NATIVE_HANDLE] = true as const;
  readonly #address: bigint;
  #released = false;

  constructor(address: bigint, options: CFTypeWrapOptions = {}) {
    if (typeof address !== "bigint" || address === 0n) {
      throw new TypeError("CFType requires a non-null native pointer address (bigint)");
    }
    if (options.retain) {
      cf().CFRetain(address);
    }
    this.#address = address;
    cfFinalizer.register(this, address, this);
  }

  /** Adopt a `+1` owned `CFTypeRef` (*Create / Copy Rule*), returning `null` if `address` is `0n` / `null`. */
  static adopt(address: bigint | null | undefined): CFType | null {
    if (!address || address === 0n) return null;
    return new CFType(address, { retain: false });
  }

  /** Retain (`CFRetain`) a `+0` borrowed `CFTypeRef` (*Get Rule*), returning `null` if `address` is `0n` / `null`. */
  static retain(address: bigint | null | undefined): CFType | null {
    if (!address || address === 0n) return null;
    return new CFType(address, { retain: true });
  }

  get address(): bigint {
    return this.#released ? 0n : this.#address;
  }

  get _as_parameter_(): bigint {
    if (this.#released) throw new TypeError("Cannot pass a released CFType handle to native code");
    return this.#address;
  }

  get released(): boolean {
    return this.#released;
  }

  /** CoreFoundation runtime `CFTypeID` (`CFGetTypeID`). */
  get typeId(): bigint {
    this.#ensureAlive();
    return BigInt(cf().CFGetTypeID(this.#address));
  }

  /** Human-readable CoreFoundation type name (`CFCopyTypeIDDescription`), e.g. `"CFString"`, `"AXUIElement"`. */
  get typeDescription(): string {
    const descPtr = cf().CFCopyTypeIDDescription(this.typeId);
    return takeCFString(descPtr) ?? "CFType";
  }

  /** Human-readable description (`CFCopyDescription`). */
  get description(): string {
    this.#ensureAlive();
    return takeCFString(cf().CFCopyDescription(this.#address)) ?? `<CFType 0x${this.#address.toString(16)}>`;
  }

  /** Current native retain count (`CFGetRetainCount`). */
  get retainCount(): number {
    this.#ensureAlive();
    return Number(cf().CFGetRetainCount(this.#address));
  }

  /** Structural equality (`CFEqual`). */
  equals(other: CFType | bigint | null | undefined): boolean {
    if (this.#released || !other) return false;
    const otherAddr = other instanceof CFType ? other.address : other;
    if (otherAddr === 0n) return false;
    return cf().CFEqual(this.#address, otherAddr) !== 0;
  }

  /** Convert this `CFType` into its plain JavaScript representation (`string`, `number`, `boolean`, `Buffer`, `Array`, `Object`). */
  toJS(): unknown {
    this.#ensureAlive();
    return cfToJS(this.#address);
  }

  /**
   * Toll-free bridge this CoreFoundation reference to an Objective-C `ObjCObject`
   * wrapper (e.g. `cfStr.asObjC(NSString)` or `cfDict.asObjC(NSDictionary)`),
   * retaining an independent `+1` reference on the returned `ObjCObject`.
   */
  asObjC<T>(TargetClass: TollFreeObjCTarget<T>): T {
    this.#ensureAlive();
    return TargetClass.fromAddress(this.#address, { retain: true });
  }

  /** Release (`CFRelease`) the underlying CoreFoundation reference (idempotent). */
  dispose(): void {
    if (this.#released) return;
    this.#released = true;
    cfFinalizer.unregister(this);
    cf().CFRelease(this.#address);
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  #ensureAlive(): void {
    if (this.#released) {
      throw new TypeError("CFType handle has already been released");
    }
  }
}

function rawCFAddr(ptr: bigint | CFType | null | undefined): bigint {
  if (!ptr) return 0n;
  if (ptr instanceof CFType) return ptr.address;
  return ptr;
}

/** Create an owned (`+1`) `CFStringRef` wrapped in {@link CFType} from a JavaScript `string`. */
export function toCFString(text: string): CFType {
  const utf8 = Buffer.from(text, "utf8");
  const ptr = cf().CFStringCreateWithBytes(null, utf8, utf8.byteLength, kCFStringEncodingUTF8, 0);
  if (!ptr) throw new Error("CFStringCreateWithBytes returned NULL");
  return new CFType(ptr, { retain: false });
}

/**
 * Read a `CFStringRef` into a JavaScript UTF-8 `string` without releasing it (`null` if `NULL`).
 * Uses `CFStringGetBytes` so multi-byte UTF-8 and embedded `\0` code units decode losslessly.
 */
export function readCFString(ptr: bigint | CFType | null | undefined): string | null {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  const utf16Len = api.CFStringGetLength(addr);
  if (utf16Len <= 0n) return "";
  const maxBytes = Number(api.CFStringGetMaximumSizeForEncoding(utf16Len, kCFStringEncodingUTF8));
  const buf = Buffer.allocUnsafe(Math.max(1, maxBytes));
  const used = new c_long(0);
  const range = new CFRangeStruct({ location: 0, length: utf16Len });
  api.CFStringGetBytes(addr, range, kCFStringEncodingUTF8, 0, 0, buf, buf.byteLength, byref(used));
  const byteLen = Math.max(0, Math.min(buf.byteLength, Number(used.value)));
  return buf.toString("utf8", 0, byteLen);
}

/** Read an owned (`+1`) `CFStringRef` into a JavaScript `string` and immediately `CFRelease` it. */
export function takeCFString(ptr: bigint | null | undefined): string | null {
  if (!ptr || ptr === 0n) return null;
  try {
    return readCFString(ptr);
  } finally {
    cf().CFRelease(ptr);
  }
}

/** Return a retained {@link CFType} wrapping `kCFBooleanTrue` or `kCFBooleanFalse`. */
export function toCFBoolean(value: boolean): CFType {
  const api = cf();
  return new CFType(value ? api.kCFBooleanTrue : api.kCFBooleanFalse, { retain: true });
}

/** Read a `CFBooleanRef` into a JavaScript `boolean`. */
export function readCFBoolean(ptr: bigint | CFType | null | undefined): boolean {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return false;
  return cf().CFBooleanGetValue(addr) !== 0;
}

/** Create an owned (`+1`) `CFNumberRef` from a JavaScript `number` or 64-bit signed `bigint`. */
export function toCFNumber(value: number | bigint): CFType {
  const api = cf();
  let ptr: bigint | null;
  if (typeof value === "bigint") {
    const box = new c_int64(value);
    ptr = api.CFNumberCreate(null, CFNumberType.SInt64, byref(box));
  } else if (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) {
    const box = new c_int32(value);
    ptr = api.CFNumberCreate(null, CFNumberType.SInt32, byref(box));
  } else {
    const box = new c_double(value);
    ptr = api.CFNumberCreate(null, CFNumberType.Float64, byref(box));
  }
  if (!ptr) throw new Error("CFNumberCreate returned NULL");
  return new CFType(ptr, { retain: false });
}

/** Read a `CFNumberRef` into a JavaScript `number` (or `bigint` if outside safe integer precision). */
export function readCFNumber(ptr: bigint | CFType | null | undefined): number | bigint | null {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  if (api.CFNumberIsFloatType(addr) !== 0) {
    const box = new c_double(0);
    api.CFNumberGetValue(addr, CFNumberType.Float64, byref(box));
    return box.value;
  }
  const box = new c_int64(0n);
  api.CFNumberGetValue(addr, CFNumberType.SInt64, byref(box));
  const big = box.value;
  if (big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(big);
  }
  return big;
}

/** Create an owned (`+1`) `CFDataRef` copying the bytes of `bytes`. */
export function toCFData(bytes: Uint8Array): CFType {
  const buf = bytes.byteLength > 0 ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : Buffer.alloc(0);
  const ptr = cf().CFDataCreate(null, buf, buf.byteLength);
  if (!ptr) throw new Error("CFDataCreate returned NULL");
  return new CFType(ptr, { retain: false });
}

/** Copy a `CFDataRef` into a Node.js `Buffer` (`null` if `NULL`). */
export function readCFData(ptr: bigint | CFType | null | undefined): Buffer | null {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  const len = Number(api.CFDataGetLength(addr));
  if (len <= 0) return Buffer.alloc(0);
  const bytePtr = api.CFDataGetBytePtr(addr);
  if (!bytePtr) return Buffer.alloc(0);
  const out = Buffer.allocUnsafe(len);
  memmove(out, bytePtr, len);
  return out;
}

/** Create an owned (`+1`) `CFURLRef` from a POSIX file path or `http(s)://` / `file://` URL. */
export function toCFURL(pathOrUrl: string | URL, isDirectory = false): CFType {
  const api = cf();
  if (pathOrUrl instanceof URL || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathOrUrl)) {
    using cfStr = toCFString(pathOrUrl instanceof URL ? pathOrUrl.href : pathOrUrl);
    const ptr = api.CFURLCreateWithString(null, cfStr.address, null);
    if (!ptr) throw new Error(`CFURLCreateWithString failed for "${String(pathOrUrl)}"`);
    return new CFType(ptr, { retain: false });
  }
  using cfPath = toCFString(pathOrUrl);
  const ptr = api.CFURLCreateWithFileSystemPath(null, cfPath.address, kCFURLPOSIXPathStyle, isDirectory ? 1 : 0);
  if (!ptr) throw new Error(`CFURLCreateWithFileSystemPath failed for "${pathOrUrl}"`);
  return new CFType(ptr, { retain: false });
}

/** Read a `CFURLRef` into a POSIX path (for `file:` URLs) or URL string. */
export function readCFURL(ptr: bigint | CFType | null | undefined): string | null {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  const fsPath = takeCFString(api.CFURLCopyFileSystemPath(addr, kCFURLPOSIXPathStyle));
  if (fsPath !== null) return fsPath;
  return readCFString(api.CFURLGetString(addr));
}

/** Convert a JavaScript primitive, `Uint8Array`, `URL`, `Array`, plain `Object`, `Map`, or `CFType` into an owned (`+1`) `CFType`. */
export function jsToCF(value: unknown): CFType {
  if (value instanceof CFType) {
    return new CFType(value.address, { retain: true });
  }
  if (typeof value === "string") return toCFString(value);
  if (typeof value === "boolean") return toCFBoolean(value);
  if (typeof value === "number" || typeof value === "bigint") return toCFNumber(value);
  if (value instanceof Uint8Array) return toCFData(value);
  if (value instanceof URL) return toCFURL(value);
  if (Array.isArray(value)) return toCFArray(value);
  if (value instanceof Map) return toCFDictionary(value);
  if (value !== null && typeof value === "object") {
    if (MACOS_NATIVE_HANDLE in value && typeof (value as { address?: unknown }).address === "bigint") {
      return new CFType((value as unknown as { address: bigint }).address, { retain: true });
    }
    return toCFDictionary(value as Record<string, unknown>);
  }
  throw new TypeError(`Unsupported JavaScript value for CoreFoundation conversion: ${typeof value}`);
}

/** Create an owned (`+1`) `CFArrayRef` from an array of JavaScript values or `CFType` handles. */
export function toCFArray(items: readonly unknown[]): CFType {
  const api = cf();
  const owned: CFType[] = [];
  try {
    for (const item of items) {
      owned.push(jsToCF(item));
    }
    const count = owned.length;
    const ptrArray = count > 0 ? new (array(c_void_p, count))(...owned.map((o) => o.address)) : null;
    if (ptrArray) flushMirror(ptrArray);
    const arrPtr = api.CFArrayCreate(null, ptrArray ? addressof(ptrArray) : null, count, api.kCFTypeArrayCallBacksAddr);
    if (!arrPtr) throw new Error("CFArrayCreate returned NULL");
    return new CFType(arrPtr, { retain: false });
  } finally {
    for (const o of owned) o.dispose();
  }
}

/** Read a `CFArrayRef` recursively into a JavaScript array. */
export function readCFArray(ptr: bigint | CFType | null | undefined): unknown[] {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return [];
  const api = cf();
  const count = Number(api.CFArrayGetCount(addr));
  const out: unknown[] = [];
  for (let i = 0; i < count; i++) {
    const elem = api.CFArrayGetValueAtIndex(addr, i);
    out.push(cfToJS(elem));
  }
  return out;
}

/** Create an owned (`+1`) `CFDictionaryRef` from a plain object or `Map`. */
export function toCFDictionary(entries: Readonly<Record<string, unknown>> | ReadonlyMap<string, unknown>): CFType {
  const api = cf();
  const pairs: Array<readonly [string, unknown]> = entries instanceof Map ? [...entries.entries()] : Object.entries(entries).filter(([, v]) => v !== undefined);
  const ownedKeys: CFType[] = [];
  const ownedVals: CFType[] = [];
  try {
    for (const [k, v] of pairs) {
      ownedKeys.push(toCFString(k));
      ownedVals.push(jsToCF(v));
    }
    const count = pairs.length;
    const keyBuf = count > 0 ? new (array(c_void_p, count))(...ownedKeys.map((k) => k.address)) : null;
    const valBuf = count > 0 ? new (array(c_void_p, count))(...ownedVals.map((v) => v.address)) : null;
    if (keyBuf) flushMirror(keyBuf);
    if (valBuf) flushMirror(valBuf);
    const dictPtr = api.CFDictionaryCreate(
      null,
      keyBuf ? addressof(keyBuf) : null,
      valBuf ? addressof(valBuf) : null,
      count,
      api.kCFTypeDictionaryKeyCallBacksAddr,
      api.kCFTypeDictionaryValueCallBacksAddr,
    );
    if (!dictPtr) throw new Error("CFDictionaryCreate returned NULL");
    return new CFType(dictPtr, { retain: false });
  } finally {
    for (const k of ownedKeys) k.dispose();
    for (const v of ownedVals) v.dispose();
  }
}

/** Read a `CFDictionaryRef` with string keys into a plain JavaScript object. */
export function readCFDictionary(ptr: bigint | CFType | null | undefined): Record<string, unknown> {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return {};
  const api = cf();
  const count = Number(api.CFDictionaryGetCount(addr));
  if (count <= 0) return {};
  const keysBuf = Buffer.alloc(count * POINTER_SIZE);
  const valsBuf = Buffer.alloc(count * POINTER_SIZE);
  flushMirror(keysBuf);
  flushMirror(valsBuf);
  api.CFDictionaryGetKeysAndValues(addr, keysBuf, valsBuf);
  refreshMirror(keysBuf);
  refreshMirror(valsBuf);
  const out: Record<string, unknown> = {};
  for (let i = 0; i < count; i++) {
    const kAddr = keysBuf.readBigUInt64LE(i * POINTER_SIZE);
    const vAddr = valsBuf.readBigUInt64LE(i * POINTER_SIZE);
    const key = kAddr !== 0n ? (readCFString(kAddr) ?? `0x${kAddr.toString(16)}`) : "";
    out[key] = cfToJS(vAddr);
  }
  return out;
}

/** JavaScript `Error` subclass representing a CoreFoundation `CFErrorRef`. */
export class CFErrorException extends Error {
  readonly domain: string;
  readonly code: number;

  constructor(domain: string, code: number, description: string) {
    super(description || `${domain} error ${code}`);
    this.name = "CFErrorException";
    this.domain = domain;
    this.code = code;
  }
}

/** Read a `CFErrorRef` into a {@link CFErrorException} (`null` if `NULL`). */
export function readCFError(ptr: bigint | CFType | null | undefined): CFErrorException | null {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  const domain = readCFString(api.CFErrorGetDomain(addr)) ?? "CFErrorDomain";
  const code = Number(api.CFErrorGetCode(addr));
  const desc = takeCFString(api.CFErrorCopyDescription(addr)) ?? `${domain} (${code})`;
  return new CFErrorException(domain, code, desc);
}

/**
 * Dynamically convert any `CFTypeRef` to its idiomatic JavaScript value based on `CFGetTypeID()`.
 * Unrecognized opaque CoreFoundation objects (`AXUIElementRef`, `CGImageRef`, `SecKeyRef`, ...)
 * are returned as retained {@link CFType} wrappers.
 */
export function cfToJS(ptr: bigint | CFType | null | undefined): unknown {
  const addr = rawCFAddr(ptr);
  if (addr === 0n) return null;
  const api = cf();
  const tid = BigInt(api.CFGetTypeID(addr));
  if (tid === api.stringTypeId) return readCFString(addr);
  if (tid === api.booleanTypeId) return readCFBoolean(addr);
  if (tid === api.numberTypeId) return readCFNumber(addr);
  if (tid === api.dataTypeId) return readCFData(addr);
  if (tid === api.urlTypeId) return readCFURL(addr);
  if (tid === api.arrayTypeId) return readCFArray(addr);
  if (tid === api.dictTypeId) return readCFDictionary(addr);
  if (tid === api.errorTypeId) return readCFError(addr);
  return new CFType(addr, { retain: true });
}

/**
 * Pump the current thread's `CFRunLoop` for up to `seconds` (default `0`, non-blocking).
 * Returns one of {@link CFRunLoopRunResult}.
 */
export function pumpCFRunLoop(seconds = 0, returnAfterSourceHandled = true, commonModes = false): number {
  const api = cf();
  const mode = commonModes ? api.kCFRunLoopCommonModes : api.kCFRunLoopDefaultMode;
  return api.CFRunLoopRunInMode(mode, seconds, returnAfterSourceHandled);
}
