import { addressof, array, c_char_p, c_double, c_int64, c_ulong, c_void_p, memmove } from "node-ctypes";
import { MACOS_NATIVE_HANDLE } from "../c/native.ts";
import { readCFString } from "../cf/runtime.ts";
import {
  allocObjCInstance,
  isObjCKindOfClass,
  ObjCObject,
} from "./object.ts";
import {
  fromObjCBool,
  getMsgSend,
  ObjCBoolCType,
  objcRetain,
  readUtf8Ptr,
  requireObjCClass,
  sel,
  toObjCBool,
  withAutoreleasePool,
} from "./native.ts";

/** Foundation `NSUTF8StringEncoding = 4`. */
export const NSUTF8StringEncoding = 4;

/** Temporary marshaled `id` argument whose owned box (if any) must be disposed after the native call. */
export interface MarshaledObjCArg {
  /** Raw pointer address (or `null` for `nil`), also usable directly when `tempOwned` keeps the box alive. */
  readonly address: bigint | null;
  /** Pinning FFI argument wrapper (`{ _as_parameter_, pin }` for borrowed handles) safe to pass directly to `objc_msgSend`. */
  readonly param: unknown;
  /** Owned temporary `+1` box to dispose in `finally` (`null` when borrowing an existing handle). */
  readonly tempOwned: ObjCObject | null;
}

/** Values accepted automatically wherever an Objective-C `id` / `NSObject *` parameter is expected. */
export type ObjCBoxableInput =
  | ObjCObject
  | string
  | number
  | bigint
  | boolean
  | Date
  | URL
  | Uint8Array
  | readonly ObjCBoxableInput[]
  | { readonly [key: string]: ObjCBoxableInput | undefined }
  | ReadonlyMap<string, ObjCBoxableInput>
  | { readonly [MACOS_NATIVE_HANDLE]: true; readonly address: bigint; readonly released: boolean }
  | null
  | undefined;

/** Create an owned (`+1`) `NSString *` wrapped in {@link ObjCObject} from a JS UTF-8 `string` (zero autorelease pool churn). */
export function stringToNSString(value: string): ObjCObject {
  const utf8 = Buffer.from(value, "utf8");
  const cls = requireObjCClass("NSString", "Foundation");
  const raw = allocObjCInstance(cls);
  const sendInit = getMsgSend("id:pQq", c_void_p, [c_void_p, c_ulong, c_ulong]);
  const ptr = sendInit(raw, sel("initWithBytes:length:encoding:"), utf8.byteLength > 0 ? utf8 : null, utf8.byteLength, NSUTF8StringEncoding) as bigint | null;
  if (!ptr) throw new Error("-[NSString initWithBytes:length:encoding:] returned nil");
  return ObjCObject.fromAddress(ptr, { retain: false });
}

/** Read an `NSString *` pointer or wrapper into a JavaScript `string` (`null` if `nil`). */
export function nsStringToString(value: bigint | ObjCObject | null | undefined): string | null {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;
  // Use `readCFString` (`CFStringGetBytes` via toll-free bridging) first when possible, falling back to `UTF8String` inside an `@autoreleasepool`.
  return withAutoreleasePool(() => {
    const sendUTF8 = getMsgSend("s:", c_char_p, []);
    const ptr = sendUTF8(addr, sel("UTF8String")) as string | bigint | null;
    if (typeof ptr === "string") return ptr;
    if (ptr && ptr !== 0n) return readUtf8Ptr(ptr);
    return readCFString(addr);
  });
}

/** Create an owned (`+1`) `NSNumber *` from a JavaScript `boolean`, `number`, or `bigint`. */
export function numberToNSNumber(value: number | bigint | boolean): ObjCObject {
  const cls = requireObjCClass("NSNumber", "Foundation");
  const raw = allocObjCInstance(cls);
  let ptr: bigint | null;
  if (typeof value === "boolean") {
    const sendBool = getMsgSend("id:B", c_void_p, [ObjCBoolCType]);
    ptr = sendBool(raw, sel("initWithBool:"), toObjCBool(value)) as bigint | null;
  } else if (typeof value === "bigint") {
    const sendLL = getMsgSend("id:q", c_void_p, [c_int64]);
    ptr = sendLL(raw, sel("initWithLongLong:"), value) as bigint | null;
  } else if (Number.isInteger(value) && value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER) {
    const sendLL = getMsgSend("id:q", c_void_p, [c_int64]);
    ptr = sendLL(raw, sel("initWithLongLong:"), BigInt(value)) as bigint | null;
  } else {
    const sendDbl = getMsgSend("id:d", c_void_p, [c_double]);
    ptr = sendDbl(raw, sel("initWithDouble:"), value) as bigint | null;
  }
  if (!ptr) throw new Error("-[NSNumber initWith...] returned nil");
  return ObjCObject.fromAddress(ptr, { retain: false });
}

/** Unbox an `NSNumber *` into a JavaScript `boolean`, `number`, or `bigint` (`null` if `nil`). */
export function nsNumberToValue(value: bigint | ObjCObject | null | undefined): boolean | number | bigint | null {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;
  const cfBoolClass = requireObjCClass("__NSCFBoolean", "CoreFoundation");
  if (cfBoolClass !== 0n && isObjCKindOfClass(addr, cfBoolClass)) {
    const sendBool = getMsgSend("B:", ObjCBoolCType, []);
    return fromObjCBool(sendBool(addr, sel("boolValue")));
  }
  const sendType = getMsgSend("s:", c_char_p, []);
  const encRaw = sendType(addr, sel("objCType")) as string | bigint | null;
  const enc = typeof encRaw === "string" ? encRaw : readUtf8Ptr(encRaw) ?? "";
  if (enc === "B") {
    const sendBool = getMsgSend("B:", ObjCBoolCType, []);
    return fromObjCBool(sendBool(addr, sel("boolValue")));
  }
  if (enc === "f" || enc === "d") {
    const sendDbl = getMsgSend("d:", c_double, []);
    return Number(sendDbl(addr, sel("doubleValue")));
  }
  if (enc === "Q") {
    const sendULL = getMsgSend("Q:", c_ulong, []);
    const ubig = BigInt.asUintN(64, BigInt(sendULL(addr, sel("unsignedLongLongValue"))));
    if (ubig <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(ubig);
    }
    return ubig;
  }
  const sendLL = getMsgSend("q:", c_int64, []);
  const big = BigInt(sendLL(addr, sel("longLongValue")));
  if (big >= BigInt(Number.MIN_SAFE_INTEGER) && big <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(big);
  }
  return big;
}

/** Create an owned (`+1`) `NSData *` copying `bytes`. */
export function bufferToNSData(bytes: Uint8Array): ObjCObject {
  const view = bytes.byteLength > 0 ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength) : null;
  const cls = requireObjCClass("NSData", "Foundation");
  const raw = allocObjCInstance(cls);
  const sendInit = getMsgSend("id:pQ", c_void_p, [c_void_p, c_ulong]);
  const ptr = sendInit(raw, sel("initWithBytes:length:"), view, bytes.byteLength) as bigint | null;
  if (!ptr) throw new Error("-[NSData initWithBytes:length:] returned nil");
  return ObjCObject.fromAddress(ptr, { retain: false });
}

/** Copy an `NSData *` into a Node.js `Buffer` (`null` if `nil`). */
export function nsDataToBuffer(value: bigint | ObjCObject | null | undefined): Buffer | null {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;
  const sendLen = getMsgSend("Q:", c_ulong, []);
  const sendBytes = getMsgSend("p:", c_void_p, []);
  const len = Number(sendLen(addr, sel("length")));
  if (len <= 0) return Buffer.alloc(0);
  const bytesPtr = sendBytes(addr, sel("bytes")) as bigint | null;
  if (!bytesPtr) return Buffer.alloc(0);
  const out = Buffer.allocUnsafe(len);
  memmove(out, bytesPtr, len);
  return out;
}

/** Create an owned (`+1`) `NSDate *` from a JavaScript `Date`. */
export function dateToNSDate(date: Date): ObjCObject {
  const sec = date.getTime() / 1000;
  const cls = requireObjCClass("NSDate", "Foundation");
  const raw = allocObjCInstance(cls);
  const sendInit = getMsgSend("id:d", c_void_p, [c_double]);
  const ptr = sendInit(raw, sel("initWithTimeIntervalSince1970:"), sec) as bigint | null;
  if (!ptr) throw new Error("-[NSDate initWithTimeIntervalSince1970:] returned nil");
  return ObjCObject.fromAddress(ptr, { retain: false });
}

/** Convert an `NSDate *` into a JavaScript `Date` (`null` if `nil`). */
export function nsDateToDate(value: bigint | ObjCObject | null | undefined): Date | null {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;
  const sendSec = getMsgSend("d:", c_double, []);
  const sec = Number(sendSec(addr, sel("timeIntervalSince1970")));
  return new Date(sec * 1000);
}

/** Create an owned (`+1`) `NSURL *` from a JavaScript `URL` or POSIX file path / URL string. */
export function urlToNSURL(urlOrPath: URL | string): ObjCObject {
  const cls = requireObjCClass("NSURL", "Foundation");
  const sendInit = getMsgSend("id:id", c_void_p, [c_void_p]);
  if (urlOrPath instanceof globalThis.URL || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(urlOrPath)) {
    using nsStr = stringToNSString(urlOrPath instanceof globalThis.URL ? urlOrPath.href : urlOrPath);
    const raw = allocObjCInstance(cls);
    const ptr = sendInit(raw, sel("initWithString:"), nsStr.address) as bigint | null;
    if (!ptr) throw new Error(`-[NSURL initWithString:] returned nil for "${String(urlOrPath)}"`);
    return ObjCObject.fromAddress(ptr, { retain: false });
  }
  using nsPath = stringToNSString(urlOrPath);
  const raw = allocObjCInstance(cls);
  const ptr = sendInit(raw, sel("initFileURLWithPath:"), nsPath.address) as bigint | null;
  if (!ptr) throw new Error(`-[NSURL initFileURLWithPath:] returned nil for "${urlOrPath}"`);
  return ObjCObject.fromAddress(ptr, { retain: false });
}

/** Read an `NSURL *` into a POSIX path (for `file:` URLs) or `absoluteString`. */
export function nsURLToString(value: bigint | ObjCObject | null | undefined): string | null {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;
  return withAutoreleasePool(() => {
    const sendBool = getMsgSend("B:", ObjCBoolCType, []);
    const sendId = getMsgSend("id:", c_void_p, []);
    const isFile = fromObjCBool(sendBool(addr, sel("isFileURL")));
    const strPtr = sendId(addr, sel(isFile ? "path" : "absoluteString")) as bigint | null;
    return nsStringToString(strPtr);
  });
}

/** Create an owned (`+1`) `NSArray *` from an array of boxable JavaScript or Objective-C values. */
export function arrayToNSArray(items: readonly unknown[]): ObjCObject {
  const cls = requireObjCClass("NSArray", "Foundation");
  const owned: ObjCObject[] = [];
  try {
    for (const item of items) {
      const boxed = boxObjCId(item);
      if (!boxed) {
        const nullCls = requireObjCClass("NSNull", "Foundation");
        const sendNull = getMsgSend("id:", c_void_p, []);
        const nsNull = sendNull(nullCls, sel("null")) as bigint;
        owned.push(ObjCObject.fromAddress(nsNull, { retain: true }));
      } else {
        owned.push(boxed);
      }
    }
    const count = owned.length;
    const buf = count > 0 ? new (array(c_void_p, count))(...owned.map((o) => o.address)) : null;
    const raw = allocObjCInstance(cls);
    const sendInit = getMsgSend("id:pQ", c_void_p, [c_void_p, c_ulong]);
    const ptr = sendInit(raw, sel("initWithObjects:count:"), buf ? addressof(buf) : null, count) as bigint | null;
    if (!ptr) throw new Error("-[NSArray initWithObjects:count:] returned nil");
    return ObjCObject.fromAddress(ptr, { retain: false });
  } finally {
    for (const o of owned) o.dispose();
  }
}

/** Create an owned (`+1`) `NSDictionary *` from a JavaScript plain object or `Map`. */
export function recordToNSDictionary(entries: Readonly<Record<string, unknown>> | ReadonlyMap<unknown, unknown>): ObjCObject {
  const cls = requireObjCClass("NSDictionary", "Foundation");
  const pairs: Array<readonly [unknown, unknown]> =
    entries instanceof Map ? [...entries.entries()] : Object.entries(entries).filter(([, v]) => v !== undefined);
  const ownedKeys: ObjCObject[] = [];
  const ownedVals: ObjCObject[] = [];
  try {
    for (const [k, v] of pairs) {
      const bk = boxObjCId(k);
      const bv = boxObjCId(v);
      if (!bk) {
        bv?.dispose();
        continue;
      }
      if (!bv) {
        bk.dispose();
        continue;
      }
      ownedKeys.push(bk);
      ownedVals.push(bv);
    }
    const count = ownedKeys.length;
    const kBuf = count > 0 ? new (array(c_void_p, count))(...ownedKeys.map((k) => k.address)) : null;
    const vBuf = count > 0 ? new (array(c_void_p, count))(...ownedVals.map((v) => v.address)) : null;
    const raw = allocObjCInstance(cls);
    const sendInit = getMsgSend("id:ppQ", c_void_p, [c_void_p, c_void_p, c_ulong]);
    const ptr = sendInit(
      raw,
      sel("initWithObjects:forKeys:count:"),
      vBuf ? addressof(vBuf) : null,
      kBuf ? addressof(kBuf) : null,
      count,
    ) as bigint | null;
    if (!ptr) throw new Error("-[NSDictionary initWithObjects:forKeys:count:] returned nil");
    return ObjCObject.fromAddress(ptr, { retain: false });
  } finally {
    for (const k of ownedKeys) k.dispose();
    for (const v of ownedVals) v.dispose();
  }
}

/**
 * Box a JavaScript primitive, `Date`, `URL`, `Uint8Array`, `Array`, plain `Object`, `Map`,
 * `CFType`, or `ObjCObject` into an owned (`+1`) {@link ObjCObject} (`null` for `null`/`undefined`).
 */
export function boxObjCId(value: unknown): ObjCObject | null {
  if (value === null || value === undefined) return null;
  if (value instanceof ObjCObject) {
    if (value.released) throw new TypeError("Cannot box a disposed ObjCObject");
    return ObjCObject.fromAddress(value.address, { retain: true });
  }
  if (typeof value === "string") return stringToNSString(value);
  if (typeof value === "boolean" || typeof value === "number" || typeof value === "bigint") {
    return numberToNSNumber(value);
  }
  if (value instanceof Date) return dateToNSDate(value);
  if (value instanceof globalThis.URL) return urlToNSURL(value);
  if (value instanceof Uint8Array) return bufferToNSData(value);
  if (Array.isArray(value)) return arrayToNSArray(value);
  if (value instanceof Map) return recordToNSDictionary(value);
  if (typeof value === "object") {
    if (MACOS_NATIVE_HANDLE in value) {
      const h = value as unknown as { address: bigint; released: boolean };
      if (h.released || h.address === 0n) throw new TypeError("Cannot box a released native handle");
      return ObjCObject.fromAddress(h.address, { retain: true });
    }
    return recordToNSDictionary(value as Record<string, unknown>);
  }
  throw new TypeError(`Cannot box value of type "${typeof value}" as an Objective-C object`);
}

/**
 * Zero-copy borrow an existing `ObjCObject` / `CFType` (pinning the JS wrapper across the native call)
 * or allocate a temporary `+1` boxed Objective-C object for the duration of a single native call.
 */
export function marshalObjCIdArg(value: unknown): MarshaledObjCArg {
  if (value === null || value === undefined || value === 0n) {
    return { address: null, param: null, tempOwned: null };
  }
  if (value instanceof ObjCObject) {
    if (value.released) throw new TypeError("Cannot pass a disposed ObjCObject as an argument");
    const addr = value.address;
    return { address: addr, param: { _as_parameter_: addr, pin: value }, tempOwned: null };
  }
  if (typeof value === "bigint") {
    return { address: value, param: value, tempOwned: null };
  }
  if (typeof value === "object" && MACOS_NATIVE_HANDLE in value) {
    const h = value as unknown as { address: bigint; released: boolean };
    if (h.released || h.address === 0n) throw new TypeError("Cannot pass a released native handle as an Objective-C argument");
    return { address: h.address, param: { _as_parameter_: h.address, pin: value }, tempOwned: null };
  }
  const boxed = boxObjCId(value);
  const addr = boxed ? boxed.address : null;
  return { address: addr, param: boxed ? { _as_parameter_: addr, pin: boxed } : null, tempOwned: boxed };
}

/**
 * Marshal a JavaScript return value from an Objective-C block or dynamic ES6 subclass override
 * into a raw native `id` / `CFTypeRef` pointer (`+0` autoreleased by default, or `+1` owned when `returnsOwned` is `true`).
 */
export function marshalObjCCallbackReturn(value: unknown, returnsOwned = false): bigint | null {
  if (value === null || value === undefined || value === 0n) return null;
  if (typeof value === "bigint") return value;
  if (value instanceof ObjCObject) {
    if (value.released) throw new TypeError("Cannot return a disposed ObjCObject from a native callback");
    return returnsOwned ? objcRetain(value.address) : value.address;
  }
  if (typeof value === "object" && MACOS_NATIVE_HANDLE in value) {
    const h = value as unknown as { address: bigint; released: boolean };
    if (h.released || h.address === 0n) throw new TypeError("Cannot return a released native handle from a native callback");
    return returnsOwned ? objcRetain(h.address) : h.address;
  }
  const boxed = boxObjCId(value);
  if (!boxed) return null;
  const addr = boxed.detachNativeOwnership();
  if (returnsOwned) {
    return addr;
  }
  const sendAutorelease = getMsgSend("id:", c_void_p, []);
  return (sendAutorelease(addr, sel("autorelease")) as bigint | null) ?? addr;
}

/**
 * Dynamically unbox a native Objective-C `id` pointer into its idiomatic JavaScript value
 * (`string`, `boolean`, `number`, `bigint`, `Buffer`, `Date`, `Array`, plain `Object`, `null` for `NSNull`/`nil`),
 * returning a retained {@link ObjCObject} for non-primitive Cocoa instances.
 */
export function unboxObjCId(value: bigint | ObjCObject | null | undefined): unknown {
  const addr = value instanceof ObjCObject ? value.address : value ?? 0n;
  if (addr === 0n) return null;

  return withAutoreleasePool(() => {
    const nsNullCls = requireObjCClass("NSNull", "Foundation");
    if (isObjCKindOfClass(addr, nsNullCls)) return null;

    const nsStringCls = requireObjCClass("NSString", "Foundation");
    if (isObjCKindOfClass(addr, nsStringCls)) return nsStringToString(addr);

    const nsNumberCls = requireObjCClass("NSNumber", "Foundation");
    if (isObjCKindOfClass(addr, nsNumberCls)) return nsNumberToValue(addr);

    const nsDataCls = requireObjCClass("NSData", "Foundation");
    if (isObjCKindOfClass(addr, nsDataCls)) return nsDataToBuffer(addr);

    const nsDateCls = requireObjCClass("NSDate", "Foundation");
    if (isObjCKindOfClass(addr, nsDateCls)) return nsDateToDate(addr);

    const nsUrlCls = requireObjCClass("NSURL", "Foundation");
    if (isObjCKindOfClass(addr, nsUrlCls)) return nsURLToString(addr);

    const nsArrayCls = requireObjCClass("NSArray", "Foundation");
    if (isObjCKindOfClass(addr, nsArrayCls)) {
      const sendCount = getMsgSend("Q:", c_ulong, []);
      const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
      const count = Number(sendCount(addr, sel("count")));
      const out: unknown[] = [];
      for (let i = 0; i < count; i++) {
        out.push(unboxObjCId(sendAt(addr, sel("objectAtIndex:"), i) as bigint | null));
      }
      return out;
    }

    const nsDictCls = requireObjCClass("NSDictionary", "Foundation");
    if (isObjCKindOfClass(addr, nsDictCls)) {
      const sendKeys = getMsgSend("id:", c_void_p, []);
      const sendCount = getMsgSend("Q:", c_ulong, []);
      const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
      const sendForKey = getMsgSend("id:id", c_void_p, [c_void_p]);
      const keysAddr = sendKeys(addr, sel("allKeys")) as bigint | null;
      if (!keysAddr) return {};
      const count = Number(sendCount(keysAddr, sel("count")));
      const out: Record<string, unknown> = {};
      for (let i = 0; i < count; i++) {
        const kPtr = sendAt(keysAddr, sel("objectAtIndex:"), i) as bigint | null;
        if (!kPtr) continue;
        const key = nsStringToString(kPtr) ?? String(unboxObjCId(kPtr));
        const vPtr = sendForKey(addr, sel("objectForKey:"), kPtr) as bigint | null;
        out[key] = unboxObjCId(vPtr);
      }
      return out;
    }

    return ObjCObject.fromAddress(addr, { retain: true });
  });
}
