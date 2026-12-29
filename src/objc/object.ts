import { c_char_p, c_ulong, c_void_p } from "node-ctypes";
import { libcCalloc, libcFree, MACOS_NATIVE_HANDLE, POINTER_SIZE } from "../c/native.ts";
import { CFType } from "../cf/runtime.ts";
import {
  classGetName,
  fromObjCBool,
  getMsgSend,
  objectGetClass,
  ObjCBoolCType,
  objcDestroyWeak,
  objcInitWeak,
  objcLoadWeakRetained,
  objcRelease,
  objcRetain,
  readUtf8Ptr,
  requireObjCClass,
  sel,
  withAutoreleasePool,
} from "./native.ts";

/** Internal constructor token wrapping an existing raw Objective-C pointer address. */
export const OBJC_RAW_PTR: unique symbol = Symbol.for("node-macos.objcRawPtr");

/** Internal constructor token allocating & initializing an instance via a custom `-init...` closure. */
export const OBJC_INIT_WITH: unique symbol = Symbol.for("node-macos.objcInitWith");

/** Options when wrapping a raw Objective-C `id` pointer into an {@link ObjCObject}. */
export interface ObjCWrapOptions {
  /**
   * Call `objc_retain` on construction (`true` for autoreleased / non-owned return values;
   * `false` for `+alloc`/`-init*`, `+new*`, `-copy*`, `-mutableCopy*`, or `NS_RETURNS_RETAINED`).
   * Default: `false` on `fromAddress` unless specified.
   */
  readonly retain?: boolean;
}

/** Metadata recorded on projected prototype methods so dynamic ES6 subclasses can auto-bridge overrides and `super` calls. */
export interface ObjCMethodDescriptor {
  readonly selector: string;
  readonly encoding: string;
  readonly sigKey: string;
  readonly restype: any;
  readonly argtypes: readonly any[];
  readonly definingClass: () => bigint;
  readonly marshalCallbackArgs?: (rawArgs: readonly any[]) => any[];
  readonly marshalCallbackReturn?: (jsResult: any) => any;
}

/** Constructor / class statics interface of a projected or dynamically registered {@link ObjCObject} class. */
export interface ObjCClassConstructor<T extends ObjCObject = ObjCObject> {
  readonly prototype: T;
  readonly objcClassName: string;
  readonly objcFramework?: string;
  readonly objcInstallName?: string;
  readonly objcClass: bigint;
  fromAddress<U extends ObjCObject>(this: { readonly prototype: U }, address: bigint, options?: ObjCWrapOptions): U;
  tryFromAddress<U extends ObjCObject>(this: { readonly prototype: U }, address: bigint | null | undefined, options?: ObjCWrapOptions): U | null;
}

interface SubclassLifecycleHooks {
  prepareSubclass(ctor: Function): bigint;
  bindInstanceBeforeInit(addr: bigint, instance: ObjCObject): void;
  rebindInstanceAfterInit(oldAddr: bigint, newAddr: bigint, instance: ObjCObject): void;
  unbindInstanceOnFailure(addr: bigint, instance: ObjCObject): void;
  lookupExistingInstance(addr: bigint): ObjCObject | undefined;
  onWrapperDisposing(addr: bigint, instance: ObjCObject, releaseNative: () => void): boolean;
}

let subclassHooks: SubclassLifecycleHooks | null = null;

/** Internal hook wired by `src/objc/subclass.ts` to avoid circular module initialization. */
export function registerObjCSubclassHooks(hooks: SubclassLifecycleHooks): void {
  subclassHooks = hooks;
}

/** Return `true` when `ctor` is a native projected Objective-C class (or `ObjCObject` itself), not a user ES6 subclass. */
export function isProjectedObjCClassCtor(ctor: Function): boolean {
  if (ctor === ObjCObject) return true;
  if (Object.hasOwn(ctor, "_isDynamicObjCSubclass")) return false;
  if (Object.hasOwn(ctor, "_isProjectedObjCClass")) return true;
  // Backwards compatibility for classes declaring `static objcClassName` AND `static objcFramework` without `_isDynamicObjCSubclass`.
  return Object.hasOwn(ctor, "objcClassName") && Object.hasOwn(ctor, "objcFramework");
}

/** Ensure a projected class or user ES6 subclass has been registered with the Objective-C runtime and return its `Class` pointer. */
export function ensureObjCClassRegistered(ctor: Function): bigint {
  if (Object.hasOwn(ctor, "_objcRegisteredClassAddr")) {
    return (ctor as unknown as { _objcRegisteredClassAddr: bigint })._objcRegisteredClassAddr;
  }
  if (!isProjectedObjCClassCtor(ctor)) {
    if (!subclassHooks) {
      throw new Error("Objective-C subclassing runtime is not initialized");
    }
    return subclassHooks.prepareSubclass(ctor);
  }
  return (ctor as unknown as ObjCClassConstructor).objcClass;
}

/**
 * Resolve the nearest native projected Objective-C `Class` pointer above a dynamic ES6 subclass instance
 * for `objc_msgSendSuper` dispatch (ensuring intermediate native classes such as `NSButton` -> `NSControl` -> `NSView`
 * are never skipped when an inherited method was originally declared on `NSResponder` or `NSView`).
 */
export function resolveSuperClassForInstance(instance: ObjCObject, fallbackClsAddr: bigint): bigint {
  let cur: unknown = instance.constructor;
  while (typeof cur === "function" && cur !== Function.prototype) {
    if (isProjectedObjCClassCtor(cur)) {
      try {
        const addr = (cur as unknown as ObjCClassConstructor).objcClass;
        if (addr !== 0n) return addr;
      } catch {
        // Fall through to fallbackClsAddr.
      }
      break;
    }
    cur = Object.getPrototypeOf(cur);
  }
  return fallbackClsAddr;
}

/**
 * Check whether `instance` is a dynamically defined JS ES6 subclass of a projected Objective-C class,
 * and `memberName` (`"method"`, `"get"`, or `"set"`) is overridden below `definingProto`.
 */
export function shouldDispatchSuperFromProjectedMethod(
  instance: ObjCObject,
  definingProto: object,
  memberName: string,
  kind: "method" | "get" | "set" = "method",
): boolean {
  if (!(instance.constructor as { _isDynamicObjCSubclass?: boolean })._isDynamicObjCSubclass) {
    return false;
  }
  let cur: object | null = Object.getPrototypeOf(instance);
  while (cur && cur !== definingProto && cur !== ObjCObject.prototype && cur !== Object.prototype) {
    const desc = Object.getOwnPropertyDescriptor(cur, memberName);
    if (desc) {
      if (kind === "method" && typeof desc.value === "function") return true;
      if (kind === "get" && typeof desc.get === "function") return true;
      if (kind === "set" && typeof desc.set === "function") return true;
    }
    cur = Object.getPrototypeOf(cur);
  }
  return false;
}

const deferredBaseLinks: Array<() => void> = [];

/**
 * Circular-ESM-safe cross-framework base class resolver (counterpart to `resolveProjectedBase` in `@node-ctypes/windows`).
 *
 * When two generated framework modules have mutual imports, evaluating `getBase()` at module top-level
 * may hit an uninitialized ESM binding (`ReferenceError`). In that case, the class temporarily extends
 * {@link ObjCObject} and links its prototype chain deterministically on {@link flushProjectedObjCBases}.
 */
export function resolveProjectedObjCBase<TBase extends typeof ObjCObject>(
  getBase: () => TBase | undefined,
  onDeferred?: (registerSubClass: (subClass: Function) => void) => void,
): TBase {
  try {
    const resolved = getBase();
    if (typeof resolved === "function") return resolved;
  } catch {
    // ESM circular Temporal Dead Zone — defer linking until flushProjectedObjCBases().
  }
  let capturedSub: Function | null = null;
  onDeferred?.((sub) => {
    capturedSub = sub;
  });
  deferredBaseLinks.push(() => {
    const resolved = getBase();
    if (typeof resolved === "function" && capturedSub) {
      Object.setPrototypeOf(capturedSub, resolved);
      Object.setPrototypeOf(capturedSub.prototype, resolved.prototype);
    }
  });
  return ObjCObject as unknown as TBase;
}

/** Flush any cross-framework base class prototype links whose target bindings have finished ESM initialization. */
export function flushProjectedObjCBases(): void {
  if (deferredBaseLinks.length === 0) return;
  const batch = deferredBaseLinks.splice(0);
  for (const task of batch) {
    try {
      task();
    } catch (err) {
      if (err instanceof ReferenceError) {
        // Target module in circular ESM cycle is still in TDZ; retry on that module's flushProjectedObjCBases().
        deferredBaseLinks.push(task);
      } else {
        throw err;
      }
    }
  }
}

const weakFinalizer = new FinalizationRegistry<bigint>((slotAddr) => {
  if (slotAddr !== 0n) {
    try {
      objcDestroyWeak(slotAddr);
      libcFree(slotAddr);
    } catch {
      // Teardown guard.
    }
  }
});

/**
 * Native Objective-C zeroing weak reference (`__weak`, backed by `objc_initWeak` / `objc_loadWeakRetained`).
 *
 * Uses native `calloc`/`free` memory rather than V8 `ArrayBuffer`s so `libobjc`'s global `weak_table`
 * can never write to freed V8 backing stores during Worker or process teardown.
 */
export class ObjCWeakRef<T extends ObjCObject = ObjCObject> implements Disposable {
  readonly #slotAddr: bigint;
  readonly #ctor: ObjCClassConstructor<T>;
  #disposed = false;

  constructor(targetAddress: bigint, ctor: ObjCClassConstructor<T>) {
    const slotAddr = libcCalloc(1, POINTER_SIZE);
    objcInitWeak(slotAddr, targetAddress);
    this.#slotAddr = slotAddr;
    this.#ctor = ctor;
    weakFinalizer.register(this, slotAddr, this);
  }

  get released(): boolean {
    return this.#disposed;
  }

  /** Atomically upgrade to a strong owned instance of `T`, or `null` if the target has been deallocated. */
  resolve(): T | null {
    if (this.#disposed) return null;
    const retained = objcLoadWeakRetained(this.#slotAddr);
    if (retained === 0n) return null;
    try {
      return (this.#ctor as unknown as { fromAddress(a: bigint, o: ObjCWrapOptions): T }).fromAddress(retained, { retain: false });
    } catch (err) {
      objcRelease(retained);
      throw err;
    }
  }

  /** Atomically upgrade and cast to `TargetClass`, or `null` if deallocated or not an instance of `TargetClass`. */
  resolveAs<U extends ObjCObject>(TargetClass: ObjCClassConstructor<U>): U | null {
    using strong = this.resolve();
    if (!strong) return null;
    return strong.tryAs(TargetClass);
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    weakFinalizer.unregister(this);
    objcDestroyWeak(this.#slotAddr);
    libcFree(this.#slotAddr);
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

const objcFinalizer = new FinalizationRegistry<bigint>((addr) => {
  if (addr !== 0n) {
    try {
      objcRelease(addr);
    } catch {
      // Process teardown guard.
    }
  }
});

/** Allocate an uninitialized `+1` instance (`+[cls alloc]`). */
export function allocObjCInstance(clsAddr: bigint): bigint {
  const sendAlloc = getMsgSend("id:", c_void_p, []);
  const addr = sendAlloc(clsAddr, sel("alloc")) as bigint | null;
  if (!addr || addr === 0n) {
    throw new Error(`+[${classGetName(clsAddr)} alloc] returned nil`);
  }
  return addr;
}

/** Check `[objAddr isKindOfClass:targetClsAddr]` via `objc_msgSend`. */
export function isObjCKindOfClass(objAddr: bigint, targetClsAddr: bigint): boolean {
  if (objAddr === 0n || targetClsAddr === 0n) return false;
  const sendIsKind = getMsgSend("B:id", ObjCBoolCType, [c_void_p]);
  return fromObjCBool(sendIsKind(objAddr, sel("isKindOfClass:"), targetClsAddr));
}

function nearestProjectedObjCCtor(instance: ObjCObject): ObjCClassConstructor<any> {
  let cur: unknown = instance.constructor;
  while (typeof cur === "function" && cur !== ObjCObject && cur !== Function.prototype) {
    if (isProjectedObjCClassCtor(cur)) {
      return cur as unknown as ObjCClassConstructor<any>;
    }
    cur = Object.getPrototypeOf(cur);
  }
  return ObjCObject;
}

/**
 * Base class for all projected Objective-C objects (`NSObject` and subclasses) and dynamic ES6 subclasses.
 *
 * Holds a `+1` Objective-C strong reference (`objc_retain` / `objc_release`) supporting deterministic
 * cleanup with TypeScript `using obj = ...` (`[Symbol.dispose]`) and automatic `FinalizationRegistry`
 * release when garbage-collected.
 */
export class ObjCObject implements Disposable {
  static readonly _isProjectedObjCClass: boolean = true;
  static readonly objcClassName: string = "NSObject";
  static readonly objcFramework: string | undefined = "Foundation";
  static readonly objcInstallName: string | undefined = undefined;
  static get _objcMethods_(): Readonly<Record<string, ObjCMethodDescriptor>> | undefined {
    return undefined;
  }
  declare static readonly _isDynamicObjCSubclass?: boolean;

  /** Native Objective-C `Class` pointer for this projected class or dynamic ES6 subclass (lazily resolved). */
  static get objcClass(): bigint {
    if (Object.hasOwn(this, "_objcRegisteredClassAddr")) {
      return (this as unknown as { _objcRegisteredClassAddr: bigint })._objcRegisteredClassAddr;
    }
    if (!isProjectedObjCClassCtor(this)) {
      return ensureObjCClassRegistered(this);
    }
    return requireObjCClass(this.objcClassName, this.objcFramework, this.objcInstallName);
  }

  /** Allocate a raw uninitialized `+1` instance (`+[Class alloc]`). */
  static alloc(): bigint {
    return allocObjCInstance(this.objcClass);
  }

  /**
   * Wrap a non-null native Objective-C `id` pointer into an owned (`+1`) instance.
   * Pass `{ retain: true }` for autoreleased / non-owned return values, or `{ retain: false }` (default)
   * to adopt an existing `+1` reference (`alloc/init`, `new`, `copy`, `mutableCopy`).
   */
  static fromAddress<T extends ObjCObject>(
    this: { readonly prototype: T; readonly name?: string },
    address: bigint,
    options: ObjCWrapOptions = {},
  ): T {
    if (!address || address === 0n) {
      throw new TypeError(`${this.name || "ObjCObject"}.fromAddress received a nil (0n) pointer`);
    }
    const targetCtor = this as unknown as Function;
    if (!isProjectedObjCClassCtor(targetCtor)) {
      ensureObjCClassRegistered(targetCtor);
      const existing = subclassHooks?.lookupExistingInstance(address);
      if (existing && existing instanceof (targetCtor as any)) {
        if (!options.retain) {
          // Caller passed a +1 owned reference (e.g. from alloc/init) while `existing` already owns/tracks it.
          // If `existing` was only bound pre-init without finalizer or is a fresh wrapper, fall through.
        } else {
          return existing as T;
        }
      }
      return Reflect.construct(ObjCObject, [OBJC_RAW_PTR, address, Boolean(options.retain)], targetCtor) as T;
    }
    const Ctor = this as unknown as new (tok: typeof OBJC_RAW_PTR, addr: bigint, retain: boolean) => T;
    return new Ctor(OBJC_RAW_PTR, address, Boolean(options.retain));
  }

  /** Like {@link fromAddress}, returning `null` when `address` is `null`, `undefined`, or `0n` (`nil`). */
  static tryFromAddress<T extends ObjCObject>(
    this: { readonly prototype: T; readonly name?: string },
    address: bigint | null | undefined,
    options: ObjCWrapOptions = {},
  ): T | null {
    if (!address || address === 0n) return null;
    return (this as unknown as typeof ObjCObject).fromAddress(address, options) as T;
  }

  /**
   * Polymorphic `instanceof` support across projected class hierarchies, separately generated
   * framework modules, and dynamic downcasts (`view instanceof NSButton` probes `-[view isKindOfClass:[NSButton class]]`).
   */
  static [Symbol.hasInstance](instance: unknown): boolean {
    if (Function.prototype[Symbol.hasInstance].call(this, instance)) return true;
    if (this === ObjCObject) {
      return typeof instance === "object" && instance !== null && MACOS_NATIVE_HANDLE in instance && "objcClassName" in instance.constructor;
    }
    if (!(instance instanceof ObjCObject) || instance.released) return false;
    if (!isProjectedObjCClassCtor(this)) {
      if (!Object.hasOwn(this, "_objcRegisteredClassAddr")) return false;
      const dynCls = (this as unknown as { _objcRegisteredClassAddr: bigint })._objcRegisteredClassAddr;
      return isObjCKindOfClass(instance.address, dynCls);
    }
    let targetCls = 0n;
    try {
      targetCls = (this as unknown as ObjCClassConstructor).objcClass;
    } catch {
      return false;
    }
    return isObjCKindOfClass(instance.address, targetCls);
  }

  readonly [MACOS_NATIVE_HANDLE] = true as const;
  #address: bigint = 0n;
  #jsDisposed = false;
  #nativeDead = false;

  /** Construct a new `+1` Objective-C instance via `[[Class alloc] init]`. */
  constructor();
  /** @internal */
  constructor(token: typeof OBJC_RAW_PTR, address: bigint, retain?: boolean);
  /** @internal */
  constructor(token: typeof OBJC_INIT_WITH, initFn: (uninitAddr: bigint) => bigint | null);
  constructor(arg0?: unknown, arg1?: unknown, arg2?: unknown) {
    const isDynamicSub = !isProjectedObjCClassCtor(new.target);

    if (arg0 === OBJC_RAW_PTR) {
      const addr = arg1 as bigint;
      if (typeof addr !== "bigint" || addr === 0n) {
        throw new TypeError("ObjCObject requires a non-nil pointer address");
      }
      if (arg2 === true) {
        objcRetain(addr);
      }
      this.#address = addr;
      if (isDynamicSub && subclassHooks) {
        ensureObjCClassRegistered(new.target);
        subclassHooks.bindInstanceBeforeInit(addr, this);
      }
      objcFinalizer.register(this, addr, this);
      return;
    }

    const clsAddr = ensureObjCClassRegistered(new.target);
    const uninitAddr = allocObjCInstance(clsAddr);
    // Assign `#address` BEFORE `bindInstanceBeforeInit` so virtual calls during `-[super init...]` see a valid `this.address`!
    this.#address = uninitAddr;
    if (isDynamicSub && subclassHooks) {
      subclassHooks.bindInstanceBeforeInit(uninitAddr, this);
    }

    let initializedAddr: bigint | null = null;
    try {
      if (arg0 === OBJC_INIT_WITH && typeof arg1 === "function") {
        initializedAddr = (arg1 as (raw: bigint) => bigint | null)(uninitAddr);
      } else {
        const sendInit = getMsgSend("id:", c_void_p, []);
        initializedAddr = sendInit(uninitAddr, sel("init")) as bigint | null;
      }
    } catch (err) {
      if (isDynamicSub && subclassHooks) {
        subclassHooks.unbindInstanceOnFailure(uninitAddr, this);
      }
      this.#address = 0n;
      this.#jsDisposed = true;
      this.#nativeDead = true;
      throw err;
    }

    if (!initializedAddr || initializedAddr === 0n) {
      if (isDynamicSub && subclassHooks) {
        subclassHooks.unbindInstanceOnFailure(uninitAddr, this);
      }
      this.#address = 0n;
      this.#jsDisposed = true;
      this.#nativeDead = true;
      throw new Error(`-[${classGetName(clsAddr)} init] returned nil`);
    }

    this.#address = initializedAddr;
    if (isDynamicSub && subclassHooks && initializedAddr !== uninitAddr) {
      subclassHooks.rebindInstanceAfterInit(uninitAddr, initializedAddr, this);
    }

    objcFinalizer.register(this, initializedAddr, this);
  }

  /** Native Objective-C `id` pointer address (`0n` once dead/disposed). */
  get address(): bigint {
    return this.#nativeDead ? 0n : this.#address;
  }

  get _as_parameter_(): bigint {
    if (this.#nativeDead) {
      throw new TypeError("Cannot pass a disposed ObjCObject to native code");
    }
    return this.#address;
  }

  /** Whether this wrapper's Objective-C object is dead/disposed. */
  get released(): boolean {
    return this.#nativeDead;
  }

  /** Concrete Objective-C runtime class name of this instance (`object_getClass` + `class_getName`). */
  get objcClassName(): string {
    this.#ensureAlive();
    return classGetName(objectGetClass(this.#address));
  }

  /** Current Objective-C `retainCount` (`-[NSObject retainCount]`). */
  get retainCount(): number {
    this.#ensureAlive();
    const sendRC = getMsgSend("Q:", c_ulong, []);
    return Number(sendRC(this.#address, sel("retainCount")));
  }

  /** Objective-C `-[NSObject description]` converted to a JS string. */
  get description(): string {
    this.#ensureAlive();
    return withAutoreleasePool(() => {
      const sendId = getMsgSend("id:", c_void_p, []);
      const sendUTF8 = getMsgSend("s:", c_char_p, []);
      const nsStr = sendId(this.#address, sel("description")) as bigint | null;
      if (!nsStr) return `<ObjCObject 0x${this.#address.toString(16)}>`;
      const utf8 = sendUTF8(nsStr, sel("UTF8String")) as string | bigint | null;
      if (typeof utf8 === "string") return utf8;
      return readUtf8Ptr(utf8) ?? `<${this.objcClassName} 0x${this.#address.toString(16)}>`;
    });
  }

  /** Check `-[self isKindOfClass:TargetClass]` at runtime. */
  isKindOfClass(target: ObjCClassConstructor<any> | bigint): boolean {
    if (this.#nativeDead) return false;
    const clsAddr = typeof target === "bigint" ? target : target.objcClass;
    return isObjCKindOfClass(this.#address, clsAddr);
  }

  /** Check `-[self respondsToSelector:sel]` at runtime. */
  respondsToSelector(selector: string | bigint): boolean {
    if (this.#nativeDead) return false;
    const s = typeof selector === "string" ? sel(selector) : selector;
    const sendResp = getMsgSend("B:sel", ObjCBoolCType, [c_void_p]);
    return fromObjCBool(sendResp(this.#address, sel("respondsToSelector:"), s));
  }

  /** Check `-[self conformsToProtocol:proto]` at runtime. */
  conformsToProtocol(protoAddr: bigint): boolean {
    if (this.#nativeDead || protoAddr === 0n) return false;
    const sendConf = getMsgSend("B:id", ObjCBoolCType, [c_void_p]);
    return fromObjCBool(sendConf(this.#address, sel("conformsToProtocol:"), protoAddr));
  }

  /** Objective-C `-[self isEqual:other]` structural equality check. */
  isEqual(other: ObjCObject | bigint | null | undefined): boolean {
    if (this.#nativeDead || !other) return false;
    const otherAddr = other instanceof ObjCObject ? other.address : other;
    if (otherAddr === 0n) return false;
    if (this.#address === otherAddr) return true;
    const sendEq = getMsgSend("B:id", ObjCBoolCType, [c_void_p]);
    return fromObjCBool(sendEq(this.#address, sel("isEqual:"), otherAddr));
  }

  /**
   * Downcast / bridge this Objective-C object to `TargetClass`, verifying `isKindOfClass:`
   * and returning a new `+1` retained wrapper of type `T`. Throws `TypeError` if incompatible.
   */
  as<T extends ObjCObject>(TargetClass: ObjCClassConstructor<T>): T {
    const casted = this.tryAs(TargetClass);
    if (!casted) {
      throw new TypeError(`Cannot cast Objective-C instance of "${this.objcClassName}" to "${TargetClass.objcClassName}"`);
    }
    return casted;
  }

  /** Like {@link as}, returning `null` if this object is not an instance of `TargetClass`. */
  tryAs<T extends ObjCObject>(TargetClass: ObjCClassConstructor<T>): T | null {
    this.#ensureAlive();
    if (!isObjCKindOfClass(this.#address, TargetClass.objcClass)) {
      return null;
    }
    return (TargetClass as unknown as { fromAddress(a: bigint, o: ObjCWrapOptions): T }).fromAddress(this.#address, { retain: true });
  }

  /** Create a zeroing weak reference (`__weak` {@link ObjCWeakRef}) to this Objective-C object. */
  asWeak(): ObjCWeakRef<this> {
    this.#ensureAlive();
    const ctor = (
      !isProjectedObjCClassCtor(this.constructor)
        ? this.constructor
        : nearestProjectedObjCCtor(this)
    ) as unknown as ObjCClassConstructor<this>;
    return new ObjCWeakRef<this>(this.#address, ctor);
  }

  /** Toll-free bridge this Objective-C object into a retained CoreFoundation {@link CFType} (`+1` `CFRetain`). */
  asCF(): CFType {
    this.#ensureAlive();
    return new CFType(this.#address, { retain: true });
  }

  /**
   * @internal Detach this JS wrapper's `+1` native retain ownership without calling `objc_release`
   * (used when transferring a newly boxed object directly to Objective-C `+1` return or `autorelease`).
   */
  detachNativeOwnership(): bigint {
    this.#ensureAlive();
    const addr = this.#address;
    this.#jsDisposed = true;
    this.#nativeDead = true;
    objcFinalizer.unregister(this);
    return addr;
  }

  /** @internal Called by `subclass.ts` `deallocImp` when native `retainCount` finally reaches `0`. */
  _markNativeDeallocated(): void {
    this.#jsDisposed = true;
    this.#nativeDead = true;
    objcFinalizer.unregister(this);
  }

  /** Release (`objc_release`) this wrapper's `+1` strong reference (idempotent). */
  dispose(): void {
    if (this.#jsDisposed) return;
    this.#jsDisposed = true;
    objcFinalizer.unregister(this);
    const addr = this.#address;
    const isDynamicSub = Boolean((this.constructor as { _isDynamicObjCSubclass?: boolean })._isDynamicObjCSubclass);
    if (isDynamicSub && subclassHooks) {
      const deallocatedNow = subclassHooks.onWrapperDisposing(addr, this, () => objcRelease(addr));
      if (deallocatedNow) {
        this.#nativeDead = true;
      }
      // If `deallocatedNow` is false, Cocoa/AppKit still retains `addr` (`nativeHeldInstances`);
      // keep `this.address` alive until `-[SubClass dealloc]` calls `_markNativeDeallocated()`.
    } else {
      this.#nativeDead = true;
      objcRelease(addr);
    }
  }

  [Symbol.dispose](): void {
    this.dispose();
  }

  #ensureAlive(): void {
    if (this.#nativeDead) {
      throw new TypeError("ObjCObject has already been disposed");
    }
  }
}
