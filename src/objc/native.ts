import {
  byref,
  c_bool,
  c_char_p,
  c_double,
  c_int8,
  c_long,
  c_longdouble,
  c_size_t,
  c_ulong,
  c_void,
  c_void_p,
  CDLL,
  CFUNCTYPE,
  CType,
  sizeof,
  Structure,
  Union,
} from "node-ctypes";
import { loadFramework, loadMacOSLibrary } from "../c/native.ts";

/** Objective-C `BOOL` CType: `bool` (`c_bool`, 1 byte) on Apple Silicon (`arm64`), `signed char` (`c_int8`) on Intel (`x64`). */
export const ObjCBoolCType: typeof c_bool | typeof c_int8 = process.arch === "arm64" ? c_bool : c_int8;

/** Objective-C `NSInteger` (`long`, 64-bit signed on 64-bit macOS). */
export const NSIntegerCType: typeof c_long = c_long;

/** Objective-C `NSUInteger` (`unsigned long`, 64-bit unsigned on 64-bit macOS). */
export const NSUIntegerCType: typeof c_ulong = c_ulong;

/** CoreGraphics / Foundation `CGFloat` (`double` on 64-bit macOS). */
export const CGFloatCType: typeof c_double = c_double;

/** Convert a JavaScript boolean into the platform-appropriate `BOOL` argument for `objc_msgSend`. */
export function toObjCBool(value: boolean): boolean | number {
  return process.arch === "arm64" ? Boolean(value) : value ? 1 : 0;
}

/** Convert an Objective-C `BOOL` return value (`boolean` on `arm64`, `number` on `x64`) into a JavaScript `boolean`. */
export function fromObjCBool(value: unknown): boolean {
  return Boolean(value);
}

/** `objc_super` structure passed to `objc_msgSendSuper` / `objc_msgSendSuper_stret`. */
export class ObjCSuper extends Structure {
  static override _fields_ = [
    ["receiver", c_void_p],
    ["super_class", c_void_p],
  ];
}

/** Objective-C association policy constants (`objc_setAssociatedObject`). */
export const OBJC_ASSOCIATION_ASSIGN = 0;
export const OBJC_ASSOCIATION_RETAIN_NONATOMIC = 1;
export const OBJC_ASSOCIATION_COPY_NONATOMIC = 3;
export const OBJC_ASSOCIATION_RETAIN = 0x301;
export const OBJC_ASSOCIATION_COPY = 0x303;

interface LibObjCBindings {
  readonly dll: CDLL;
  readonly msgSendAddr: bigint;
  readonly msgSendSuperAddr: bigint;
  readonly msgSendStretAddr: bigint;
  readonly msgSendSuperStretAddr: bigint;
  readonly msgSendFpretAddr: bigint;
  readonly objc_getClass: (name: string) => bigint | null;
  readonly objc_lookUpClass: (name: string) => bigint | null;
  readonly objc_getProtocol: (name: string) => bigint | null;
  readonly sel_registerName: (name: string) => bigint | null;
  readonly sel_getName: (sel: bigint) => string | null;
  readonly object_getClass: (obj: bigint) => bigint | null;
  readonly class_getName: (cls: bigint) => string | null;
  readonly class_getSuperclass: (cls: bigint) => bigint | null;
  readonly class_respondsToSelector: (cls: bigint, sel: bigint) => boolean | number;
  readonly class_conformsToProtocol: (cls: bigint, proto: bigint) => boolean | number;
  readonly objc_retain: (obj: bigint) => bigint | null;
  readonly objc_release: (obj: bigint) => void;
  readonly objc_autoreleasePoolPush: () => bigint | null;
  readonly objc_autoreleasePoolPop: (pool: bigint) => void;
  readonly objc_initWeak: (location: bigint, val: bigint) => bigint | null;
  readonly objc_loadWeakRetained: (location: bigint) => bigint | null;
  readonly objc_destroyWeak: (location: bigint) => void;
  readonly objc_allocateClassPair: (superclass: bigint | null, name: string, extraBytes: number) => bigint | null;
  readonly objc_registerClassPair: (cls: bigint) => void;
  readonly class_addMethod: (cls: bigint, name: bigint, imp: bigint, types: string) => boolean | number;
  readonly class_addProtocol: (cls: bigint, protocol: bigint) => boolean | number;
  readonly objc_setAssociatedObject: (object: bigint, key: bigint, value: bigint | null, policy: number) => void;
  readonly objc_getAssociatedObject: (object: bigint, key: bigint) => bigint | null;
}

interface LibClosureBindings {
  readonly globalBlockIsa: bigint;
  readonly stackBlockIsa: bigint;
  readonly blockCopy: (blockAddr: bigint) => bigint | null;
  readonly blockRelease: (blockAddr: bigint) => void;
}

let objcBindings: LibObjCBindings | null = null;
let closureBindings: LibClosureBindings | null = null;
let foundationLoaded = false;

/** Ensure `Foundation.framework` is loaded into the process so `NSObject`, `NSString`, etc. are registered. */
export function ensureFoundationLoaded(): CDLL {
  const fw = loadFramework("Foundation");
  foundationLoaded = true;
  return fw;
}

function objc(): LibObjCBindings {
  if (objcBindings) return objcBindings;
  const dll = loadMacOSLibrary("/usr/lib/libobjc.A.dylib");
  if (!foundationLoaded) {
    ensureFoundationLoaded();
  }
  const msgSendAddr = dll.symbol("objc_msgSend");
  const msgSendSuperAddr = dll.symbol("objc_msgSendSuper");
  const msgSendStretAddr = process.arch === "x64" ? dll.symbol("objc_msgSend_stret") : msgSendAddr;
  const msgSendSuperStretAddr = process.arch === "x64" ? dll.symbol("objc_msgSendSuper_stret") : msgSendSuperAddr;
  const msgSendFpretAddr = process.arch === "x64" ? dll.symbol("objc_msgSend_fpret") : msgSendAddr;

  objcBindings = {
    dll,
    msgSendAddr,
    msgSendSuperAddr,
    msgSendStretAddr,
    msgSendSuperStretAddr,
    msgSendFpretAddr,
    objc_getClass: dll.func("objc_getClass", c_void_p, [c_char_p]) as LibObjCBindings["objc_getClass"],
    objc_lookUpClass: dll.func("objc_lookUpClass", c_void_p, [c_char_p]) as LibObjCBindings["objc_lookUpClass"],
    objc_getProtocol: dll.func("objc_getProtocol", c_void_p, [c_char_p]) as LibObjCBindings["objc_getProtocol"],
    sel_registerName: dll.func("sel_registerName", c_void_p, [c_char_p]) as LibObjCBindings["sel_registerName"],
    sel_getName: dll.func("sel_getName", c_char_p, [c_void_p]) as LibObjCBindings["sel_getName"],
    object_getClass: dll.func("object_getClass", c_void_p, [c_void_p]) as LibObjCBindings["object_getClass"],
    class_getName: dll.func("class_getName", c_char_p, [c_void_p]) as LibObjCBindings["class_getName"],
    class_getSuperclass: dll.func("class_getSuperclass", c_void_p, [c_void_p]) as LibObjCBindings["class_getSuperclass"],
    class_respondsToSelector: dll.func("class_respondsToSelector", ObjCBoolCType, [c_void_p, c_void_p]) as LibObjCBindings["class_respondsToSelector"],
    class_conformsToProtocol: dll.func("class_conformsToProtocol", ObjCBoolCType, [c_void_p, c_void_p]) as LibObjCBindings["class_conformsToProtocol"],
    objc_retain: dll.func("objc_retain", c_void_p, [c_void_p]) as LibObjCBindings["objc_retain"],
    objc_release: dll.func("objc_release", c_void, [c_void_p]) as LibObjCBindings["objc_release"],
    objc_autoreleasePoolPush: dll.func("objc_autoreleasePoolPush", c_void_p, []) as LibObjCBindings["objc_autoreleasePoolPush"],
    objc_autoreleasePoolPop: dll.func("objc_autoreleasePoolPop", c_void, [c_void_p]) as LibObjCBindings["objc_autoreleasePoolPop"],
    objc_initWeak: dll.func("objc_initWeak", c_void_p, [c_void_p, c_void_p]) as LibObjCBindings["objc_initWeak"],
    objc_loadWeakRetained: dll.func("objc_loadWeakRetained", c_void_p, [c_void_p]) as LibObjCBindings["objc_loadWeakRetained"],
    objc_destroyWeak: dll.func("objc_destroyWeak", c_void, [c_void_p]) as LibObjCBindings["objc_destroyWeak"],
    objc_allocateClassPair: dll.func("objc_allocateClassPair", c_void_p, [c_void_p, c_char_p, c_size_t]) as LibObjCBindings["objc_allocateClassPair"],
    objc_registerClassPair: dll.func("objc_registerClassPair", c_void, [c_void_p]) as LibObjCBindings["objc_registerClassPair"],
    class_addMethod: dll.func("class_addMethod", ObjCBoolCType, [c_void_p, c_void_p, c_void_p, c_char_p]) as LibObjCBindings["class_addMethod"],
    class_addProtocol: dll.func("class_addProtocol", ObjCBoolCType, [c_void_p, c_void_p]) as LibObjCBindings["class_addProtocol"],
    objc_setAssociatedObject: dll.func("objc_setAssociatedObject", c_void, [c_void_p, c_void_p, c_void_p, c_ulong]) as LibObjCBindings["objc_setAssociatedObject"],
    objc_getAssociatedObject: dll.func("objc_getAssociatedObject", c_void_p, [c_void_p, c_void_p]) as LibObjCBindings["objc_getAssociatedObject"],
  };
  return objcBindings;
}

function closure(): LibClosureBindings {
  if (closureBindings) return closureBindings;
  const sys = loadMacOSLibrary("/usr/lib/libSystem.B.dylib");
  closureBindings = {
    globalBlockIsa: sys.symbol("_NSConcreteGlobalBlock"),
    stackBlockIsa: sys.symbol("_NSConcreteStackBlock"),
    blockCopy: sys.func("_Block_copy", c_void_p, [c_void_p]) as LibClosureBindings["blockCopy"],
    blockRelease: sys.func("_Block_release", c_void, [c_void_p]) as LibClosureBindings["blockRelease"],
  };
  return closureBindings;
}

/** Return the address of `_NSConcreteGlobalBlock` in `libSystem.B.dylib`. */
export function globalBlockIsa(): bigint {
  return closure().globalBlockIsa;
}

/** Return the address of `_NSConcreteStackBlock` in `libSystem.B.dylib`. */
export function stackBlockIsa(): bigint {
  return closure().stackBlockIsa;
}

/** Copy or retain an Objective-C block via `_Block_copy` (`libclosure`). */
export function nativeBlockCopy(blockAddr: bigint): bigint {
  if (blockAddr === 0n) return 0n;
  return closure().blockCopy(blockAddr) ?? 0n;
}

/** Release an Objective-C block via `_Block_release` (`libclosure`). */
export function nativeBlockRelease(blockAddr: bigint): void {
  if (blockAddr !== 0n) {
    closure().blockRelease(blockAddr);
  }
}

const selectorCache = new Map<string, bigint>();

/** Register or look up an Objective-C selector (`SEL`) by name (cached globally). */
export function sel(name: string): bigint {
  let cached = selectorCache.get(name);
  if (cached === undefined) {
    const ptr = objc().sel_registerName(name);
    if (!ptr) throw new Error(`sel_registerName failed for "${name}"`);
    cached = ptr;
    selectorCache.set(name, cached);
  }
  return cached;
}

/** Read the string name of an Objective-C `SEL` pointer. */
export function selName(selector: bigint): string {
  if (selector === 0n) return "<null SEL>";
  return objc().sel_getName(selector) ?? `<SEL 0x${selector.toString(16)}>`;
}

/** Look up an Objective-C `Class` pointer by name (`0n` if not currently loaded). */
export function getObjCClass(name: string): bigint {
  return objc().objc_lookUpClass(name) ?? 0n;
}

/** Look up an Objective-C `Class` pointer, loading `framework` (and optional `installName`) first if specified. */
export function requireObjCClass(name: string, framework?: string, installName?: string): bigint {
  let cls = getObjCClass(name);
  if (cls === 0n && framework) {
    loadFramework(framework, installName);
    cls = getObjCClass(name);
  }
  if (cls === 0n) {
    throw new Error(`Objective-C class "${name}" is not loaded${framework ? ` (framework: ${framework})` : ""}`);
  }
  return cls;
}

/** Look up a runtime Objective-C `Protocol *` by name (`0n` if not loaded). */
export function getObjCProtocol(name: string, framework?: string, installName?: string): bigint {
  let proto = objc().objc_getProtocol(name) ?? 0n;
  if (proto === 0n && framework) {
    loadFramework(framework, installName);
    proto = objc().objc_getProtocol(name) ?? 0n;
  }
  return proto;
}

/** Return the `isa` class pointer of an Objective-C object (`object_getClass`). */
export function objectGetClass(objAddr: bigint): bigint {
  if (objAddr === 0n) return 0n;
  return objc().object_getClass(objAddr) ?? 0n;
}

/** Return the runtime class name of a `Class` pointer (`class_getName`). */
export function classGetName(clsAddr: bigint): string {
  if (clsAddr === 0n) return "nil";
  return objc().class_getName(clsAddr) ?? "UnknownClass";
}

/** Return the superclass pointer of a `Class` (`class_getSuperclass`). */
export function classGetSuperclass(clsAddr: bigint): bigint {
  if (clsAddr === 0n) return 0n;
  return objc().class_getSuperclass(clsAddr) ?? 0n;
}

/** Check whether `clsAddr` responds to `selector` (`class_respondsToSelector`). */
export function classRespondsToSelector(clsAddr: bigint, selector: bigint | string): boolean {
  if (clsAddr === 0n) return false;
  const s = typeof selector === "string" ? sel(selector) : selector;
  return fromObjCBool(objc().class_respondsToSelector(clsAddr, s));
}

/** Check whether `clsAddr` conforms to `protocol` (`class_conformsToProtocol`). */
export function classConformsToProtocol(clsAddr: bigint, protoAddr: bigint): boolean {
  if (clsAddr === 0n || protoAddr === 0n) return false;
  return fromObjCBool(objc().class_conformsToProtocol(clsAddr, protoAddr));
}

/** Retain (`objc_retain`) an Objective-C object pointer. */
export function objcRetain(objAddr: bigint): bigint {
  if (objAddr === 0n) return 0n;
  return objc().objc_retain(objAddr) ?? objAddr;
}

/** Release (`objc_release`) an Objective-C object pointer. */
export function objcRelease(objAddr: bigint): void {
  if (objAddr !== 0n) {
    objc().objc_release(objAddr);
  }
}

/** Push a new Objective-C `@autoreleasepool` frame on the current thread. */
export function objcAutoreleasePoolPush(): bigint {
  return objc().objc_autoreleasePoolPush() ?? 0n;
}

/** Pop an Objective-C `@autoreleasepool` frame pushed by {@link objcAutoreleasePoolPush}. */
export function objcAutoreleasePoolPop(pool: bigint): void {
  if (pool !== 0n) {
    objc().objc_autoreleasePoolPop(pool);
  }
}

/**
 * Execute synchronous function `fn` inside a native Objective-C `@autoreleasepool`,
 * draining all autoreleased temporaries deterministically on exit.
 */
export function withAutoreleasePool<T>(fn: () => T): T {
  const pool = objcAutoreleasePoolPush();
  try {
    return fn();
  } finally {
    objcAutoreleasePoolPop(pool);
  }
}

/** Initialize a zeroed 8-byte native weak slot to reference `objAddr` (`objc_initWeak`). */
export function objcInitWeak(slotAddr: bigint, objAddr: bigint): bigint {
  return objc().objc_initWeak(slotAddr, objAddr) ?? 0n;
}

/** Upgrade a weak slot to a `+1` retained strong object address, or `0n` if deallocated (`objc_loadWeakRetained`). */
export function objcLoadWeakRetained(slotAddr: bigint): bigint {
  return objc().objc_loadWeakRetained(slotAddr) ?? 0n;
}

/** Destroy a weak slot previously initialized with {@link objcInitWeak} (`objc_destroyWeak`). */
export function objcDestroyWeak(slotAddr: bigint): void {
  objc().objc_destroyWeak(slotAddr);
}

/** Allocate a new dynamic Objective-C class pair (`objc_allocateClassPair`). */
export function objcAllocateClassPair(superClassAddr: bigint, name: string, extraBytes = 0): bigint {
  return objc().objc_allocateClassPair(superClassAddr === 0n ? null : superClassAddr, name, extraBytes) ?? 0n;
}

/** Register a dynamic Objective-C class pair created by {@link objcAllocateClassPair}. */
export function objcRegisterClassPair(clsAddr: bigint): void {
  objc().objc_registerClassPair(clsAddr);
}

/** Add a method implementation (`IMP` callback pointer) with `@encode` signature `typeEncoding` to `clsAddr`. */
export function classAddMethod(clsAddr: bigint, selector: bigint | string, impAddr: bigint, typeEncoding: string): boolean {
  const s = typeof selector === "string" ? sel(selector) : selector;
  return fromObjCBool(objc().class_addMethod(clsAddr, s, impAddr, typeEncoding));
}

/** Declare conformance to `protoAddr` on dynamic class `clsAddr`. */
export function classAddProtocol(clsAddr: bigint, protoAddr: bigint): boolean {
  return fromObjCBool(objc().class_addProtocol(clsAddr, protoAddr));
}

/** Attach an Objective-C associated object (`objc_setAssociatedObject`). */
export function objcSetAssociatedObject(objAddr: bigint, keyAddr: bigint, valueAddr: bigint | null, policy = OBJC_ASSOCIATION_RETAIN_NONATOMIC): void {
  objc().objc_setAssociatedObject(objAddr, keyAddr, valueAddr, policy);
}

/** Read an Objective-C associated object (`objc_getAssociatedObject`). */
export function objcGetAssociatedObject(objAddr: bigint, keyAddr: bigint): bigint {
  return objc().objc_getAssociatedObject(objAddr, keyAddr) ?? 0n;
}

function isAggregateCType(ctype: any): boolean {
  if (!ctype) return false;
  if (typeof ctype === "function" && (ctype.prototype instanceof Structure || ctype.prototype instanceof Union)) {
    return true;
  }
  return Boolean(typeof ctype === "object" && ctype._isStructType === true);
}

function hasSysvMemoryClassField(ctype: any, baseOffset = 0): boolean {
  const def = ctype?._structDef ?? (typeof ctype?._buildStruct === "function" ? ctype._buildStruct() : null);
  const fields: ReadonlyArray<any> | undefined = def?.fields;
  if (!Array.isArray(fields)) return false;
  for (const f of fields) {
    const fType = f?.ctype ?? f?.type;
    const fOffset = baseOffset + Number(f?.offset ?? 0);
    if (fType === c_longdouble || fType?._type === CType.LONGDOUBLE) {
      return true;
    }
    if (isAggregateCType(fType)) {
      if (hasSysvMemoryClassField(fType, fOffset)) return true;
    } else if (fType) {
      try {
        const fSize = Math.max(1, Math.min(8, sizeof(fType)));
        if (fOffset % fSize !== 0) return true;
      } catch {
        // Non-sized descriptor.
      }
    }
  }
  return false;
}

function needsFpretOnX64(restype: any): boolean {
  if (process.arch !== "x64" || !restype) return false;
  return restype === c_longdouble || restype?._type === CType.LONGDOUBLE;
}

function needsStretOnX64(restype: any): boolean {
  if (process.arch !== "x64" || !isAggregateCType(restype)) return false;
  const size = sizeof(restype);
  if (size > 16) return true;
  return hasSysvMemoryClassField(restype, 0);
}

let nextUniqueTypeId = 0;
const objectTypeIds = new WeakMap<object, number>();

function ctypeToken(ctype: any): string {
  if (ctype === null || ctype === undefined) return "v";
  if (typeof ctype === "number") return `#${ctype}`;
  if (typeof ctype === "object" || typeof ctype === "function") {
    let id = objectTypeIds.get(ctype);
    if (id === undefined) {
      id = ++nextUniqueTypeId;
      objectTypeIds.set(ctype, id);
    }
    return `@${id}`;
  }
  return String(ctype);
}

function canonicalMsgSendKey(restype: any, argtypes: readonly any[]): string {
  let k = ctypeToken(restype) + ":";
  for (let i = 0; i < argtypes.length; i++) {
    if (i > 0) k += ",";
    k += ctypeToken(argtypes[i]);
  }
  return k;
}

const msgSendCache = new Map<string, (...args: any[]) => any>();
const msgSendSuperCache = new Map<string, (...args: any[]) => any>();

/**
 * Obtain a cached, fixed-signature `objc_msgSend` (or `objc_msgSend_stret` / `objc_msgSend_fpret` on Intel x64)
 * caller typed as `(receiver: id, selector: SEL, ...args) => restype`.
 *
 * Keyed canonically by exact `restype` and `argtypes` references so distinct CTypes never collide.
 */
export function getMsgSend(_sigKey: string, restype: any, argtypes: readonly any[] = []): (receiver: unknown, selector: bigint, ...args: any[]) => any {
  const key = canonicalMsgSendKey(restype, argtypes);
  let fn = msgSendCache.get(key);
  if (!fn) {
    const api = objc();
    const targetAddr = needsStretOnX64(restype)
      ? api.msgSendStretAddr
      : needsFpretOnX64(restype)
        ? api.msgSendFpretAddr
        : api.msgSendAddr;
    fn = CFUNCTYPE(restype, c_void_p, c_void_p, ...argtypes)(targetAddr) as (...args: any[]) => any;
    msgSendCache.set(key, fn);
  }
  return fn;
}

/**
 * Obtain a cached, fixed-signature `objc_msgSendSuper` (or `objc_msgSendSuper_stret` on Intel x64)
 * caller typed as `(objcSuperPtr: objc_super *, selector: SEL, ...args) => restype`.
 */
export function getMsgSendSuper(_sigKey: string, restype: any, argtypes: readonly any[] = []): (superPtr: unknown, selector: bigint, ...args: any[]) => any {
  const key = canonicalMsgSendKey(restype, argtypes);
  let fn = msgSendSuperCache.get(key);
  if (!fn) {
    const api = objc();
    const targetAddr = needsStretOnX64(restype) ? api.msgSendSuperStretAddr : api.msgSendSuperAddr;
    fn = CFUNCTYPE(restype, c_void_p, c_void_p, ...argtypes)(targetAddr) as (...args: any[]) => any;
    msgSendSuperCache.set(key, fn);
  }
  return fn;
}

/**
 * Invoke `[super selector:...]` starting method lookup at `superClassAddr` (per `<objc/message.h>`,
 * `objc_super.super_class` is the first class searched).
 */
export function callMsgSendSuper(
  receiverAddr: bigint,
  superClassAddr: bigint,
  selector: bigint | string,
  sigKey: string,
  restype: any,
  argtypes: readonly any[],
  ...args: any[]
): any {
  const sup = new ObjCSuper({ receiver: receiverAddr, super_class: superClassAddr });
  const s = typeof selector === "string" ? sel(selector) : selector;
  const fn = getMsgSendSuper(sigKey, restype, argtypes);
  return fn(byref(sup), s, ...args);
}

/** Read a NUL-terminated UTF-8 C string pointer (`const char *`) into a JS UTF-8 string (`null` if `0n`). */
export function readUtf8Ptr(ptr: bigint | null | undefined): string | null {
  if (!ptr || ptr === 0n) return null;
  return (new c_char_p(ptr).value as string | null) ?? null;
}
