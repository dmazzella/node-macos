import { c_void, c_void_p, callback } from "node-ctypes";
import type { CallbackWrapper } from "node-ctypes";
import { encodeObjCType } from "./blocks.ts";
import {
  callMsgSendSuper,
  classAddMethod,
  classAddProtocol,
  getObjCClass,
  getObjCProtocol,
  objcAllocateClassPair,
  objcRegisterClassPair,
  requireObjCClass,
  sel,
  withAutoreleasePool,
} from "./native.ts";
import {
  isProjectedObjCClassCtor,
  OBJC_RAW_PTR,
  ObjCObject,
  registerObjCSubclassHooks,
} from "./object.ts";
import type { ObjCClassConstructor, ObjCMethodDescriptor } from "./object.ts";

/** Explicit method specification for custom selectors or protocol methods on dynamic Objective-C classes. */
export interface CustomObjCMethodSpec {
  /** Native return CType (default `c_void`). */
  readonly returns?: any;
  /** Native parameter CTypes (excluding `self` and `_cmd`). */
  readonly args?: readonly any[];
  /** Explicit Objective-C `@encode` string (auto-computed from `returns` and `args` if omitted). */
  readonly encoding?: string;
  /** Optional JS method name on the class prototype (defaults to camelCase selector or exact key). */
  readonly jsName?: string;
  /** Optional incoming C -> JS argument converter. */
  readonly mapArgs?: (rawArgs: readonly any[]) => any[];
  /** Optional outgoing JS -> C return value converter. */
  readonly mapReturn?: (result: any) => any;
}

/** Options for {@link defineObjCClass}. */
export interface DefineObjCClassOptions<TBase extends ObjCClassConstructor<any> = typeof ObjCObject> {
  /** Unique Objective-C class name (auto-suffixed if already registered in the process). */
  readonly name?: string;
  /** Base Objective-C class constructor (default `ObjCObject` / `NSObject`). */
  readonly superclass?: TBase;
  /** Optional Objective-C protocol names to adopt (`class_addProtocol`). */
  readonly protocols?: readonly string[];
  /** Map of Objective-C selector (e.g. `"windowWillClose:"`, `"drawRect:"`) to implementation & signature. */
  readonly methods: Readonly<
    Record<
      string,
      | ((this: TBase["prototype"], ...args: any[]) => any)
      | (CustomObjCMethodSpec & { readonly impl: (this: TBase["prototype"], ...args: any[]) => any })
    >
  >;
}

let dynamicClassCounter = 0;

/** Retained native FFI callbacks (`IMP`s) for registered Objective-C classes (classes live for the process lifetime in `libobjc`). */
const retainedClassImps = new Map<bigint, CallbackWrapper[]>();

/** Weak map by native `id` address while JS owns the live wrapper. */
const weakInstances = new Map<bigint, WeakRef<ObjCObject>>();

/** Strong pin map for JS-disposed wrappers whose native Objective-C object is still retained by Cocoa/AppKit (`retainCount >= 1`). */
const nativeHeldInstances = new Map<bigint, ObjCObject>();

/** Scoped map tracking addresses currently inside `ObjCObject.dispose() -> objcRelease(addr)` (`false` -> set to `true` if `deallocImp` fires synchronously). */
const inFlightDisposals = new Map<bigint, boolean>();

function buildMethodTypeEncoding(restype: any, argtypes: readonly any[]): string {
  const retEnc = encodeObjCType(restype);
  const argEncs = argtypes.map((a) => encodeObjCType(a)).join("");
  return `${retEnc}@:${argEncs}`;
}

function selectorToDefaultJsName(selector: string): string {
  const parts = selector.split(":").filter(Boolean);
  if (parts.length <= 1) return parts[0] ?? selector;
  return parts[0] + parts.slice(1).map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join("");
}

function collectAncestorMethodMap(ctor: Function): Map<string, ObjCMethodDescriptor> {
  const chain: Function[] = [];
  let cur: unknown = ctor;
  while (typeof cur === "function" && cur !== ObjCObject && cur !== Function.prototype) {
    chain.push(cur);
    cur = Object.getPrototypeOf(cur);
  }
  chain.reverse();
  const out = new Map<string, ObjCMethodDescriptor>();
  for (const c of chain) {
    if (Object.hasOwn(c, "_objcMethods_")) {
      const map = (c as { _objcMethods_?: Readonly<Record<string, ObjCMethodDescriptor>> })._objcMethods_;
      if (map) {
        for (const [jsName, desc] of Object.entries(map)) {
          out.set(jsName, desc);
        }
      }
    }
  }
  return out;
}

function resolveImmediateObjCSuperclass(SubClass: Function): bigint {
  const parent: unknown = Object.getPrototypeOf(SubClass);
  if (typeof parent === "function" && parent !== Function.prototype) {
    if (Object.hasOwn(parent, "_objcRegisteredClassAddr")) {
      return (parent as unknown as { _objcRegisteredClassAddr: bigint })._objcRegisteredClassAddr;
    }
    if (!isProjectedObjCClassCtor(parent)) {
      // Multi-level ES6 subclassing (`class C extends B` where `B extends NSView`): register `B` first!
      return prepareObjCSubclass(parent);
    }
    return (parent as unknown as ObjCClassConstructor).objcClass;
  }
  return requireObjCClass("NSObject", "Foundation");
}

function peekExistingJsInstance(selfAddr: bigint): ObjCObject | undefined {
  return nativeHeldInstances.get(selfAddr) ?? weakInstances.get(selfAddr)?.deref();
}

function lookupJsInstance(selfAddr: bigint, SubClass: Function): ObjCObject {
  const existing = peekExistingJsInstance(selfAddr);
  if (existing) return existing;
  // Objective-C instantiated our class directly (e.g. from nib/storyboard or `+new`), or the prior
  // JS wrapper was garbage-collected without `.dispose()`: construct via `Reflect.construct` so custom
  // user subclass constructors (`constructor(label) { super(); }`) are never invoked with symbol tokens!
  const wrapped = Reflect.construct(ObjCObject, [OBJC_RAW_PTR, selfAddr, true], SubClass) as ObjCObject;
  weakInstances.set(selfAddr, new WeakRef(wrapped));
  return wrapped;
}

function allocateUniqueObjCClassName(baseName: string): string {
  const sanitized = baseName.replace(/[^A-Za-z0-9_]/g, "_") || "NodeMacOSObject";
  if (getObjCClass(sanitized) === 0n) return sanitized;
  let candidate: string;
  do {
    dynamicClassCounter += 1;
    candidate = `${sanitized}_${dynamicClassCounter}`;
  } while (getObjCClass(candidate) !== 0n);
  return candidate;
}

/**
 * Register a user ES6 subclass of `ObjCObject` (or any projected Objective-C class such as `NSView`)
 * as a native Objective-C class pair (`objc_allocateClassPair` + `class_addMethod`).
 *
 * Called automatically on first `new CustomSubclass()` or `CustomSubclass.initWith...()`, and idempotent.
 *
 * Overridden methods & accessors are discovered automatically from:
 * 1. ES6 `override` methods, getters, and setters matching projected base class `_objcMethods_` descriptors.
 * 2. Optional `static objcMethods: Record<selector, CustomObjCMethodSpec>` declared on the subclass for custom/protocol selectors.
 * 3. Optional `static objcProtocols: readonly string[]` declared on the subclass.
 */
export function prepareObjCSubclass(SubClass: Function): bigint {
  if (Object.hasOwn(SubClass, "_objcRegisteredClassAddr")) {
    return (SubClass as unknown as { _objcRegisteredClassAddr: bigint })._objcRegisteredClassAddr;
  }

  const superClsAddr = resolveImmediateObjCSuperclass(SubClass);
  const requestedName =
    (Object.hasOwn(SubClass, "objcClassName") ? (SubClass as { objcClassName?: string }).objcClassName : undefined) ||
    SubClass.name ||
    "NodeMacOSSubclass";
  const uniqueName = allocateUniqueObjCClassName(requestedName);

  const newClsAddr = objcAllocateClassPair(superClsAddr, uniqueName, 0);
  if (newClsAddr === 0n) {
    throw new Error(`objc_allocateClassPair failed for subclass "${uniqueName}"`);
  }

  const imps: CallbackWrapper[] = [];

  // 1. Add declared protocols (`static objcProtocols = ["NSWindowDelegate", ...]`).
  const declaredProtocols = Object.hasOwn(SubClass, "objcProtocols")
    ? (SubClass as { objcProtocols?: readonly string[] }).objcProtocols
    : undefined;
  if (declaredProtocols) {
    for (const protoName of declaredProtocols) {
      const protoAddr = getObjCProtocol(protoName);
      if (protoAddr !== 0n) {
        classAddProtocol(newClsAddr, protoAddr);
      }
    }
  }

  const ancestorMethods = collectAncestorMethodMap(Object.getPrototypeOf(SubClass));
  const explicitSpecs = Object.hasOwn(SubClass, "objcMethods")
    ? (SubClass as { objcMethods?: Readonly<Record<string, CustomObjCMethodSpec>> }).objcMethods
    : undefined;

  const addedSelectors = new Set<string>();
  let userDeallocHook: ((this: ObjCObject) => void) | null = null;

  // 2. Register explicit `static objcMethods` entries (`"windowWillClose:": { returns: c_void, args: [c_void_p] }`).
  if (explicitSpecs) {
    for (const [selector, spec] of Object.entries(explicitSpecs)) {
      const jsName = spec.jsName ?? (selector in SubClass.prototype ? selector : selectorToDefaultJsName(selector));
      const fn = SubClass.prototype[jsName];
      if (typeof fn !== "function") continue;
      if (selector === "dealloc") {
        userDeallocHook = fn;
        continue;
      }
      const restype = spec.returns ?? c_void;
      const argtypes = spec.args ?? [];
      const encoding = spec.encoding || buildMethodTypeEncoding(restype, argtypes);
      const imp = callback(
        ((selfAddr: bigint | null, _cmd: bigint | null, ...rawArgs: any[]) => {
          if (!selfAddr) return undefined;
          return withAutoreleasePool(() => {
            const inst = lookupJsInstance(selfAddr, SubClass);
            const mapped = spec.mapArgs ? spec.mapArgs(rawArgs) : rawArgs;
            const res = fn.apply(inst, mapped);
            return spec.mapReturn ? spec.mapReturn(res) : res;
          });
        }) as any,
        restype,
        [c_void_p, c_void_p, ...argtypes],
      );
      imps.push(imp);
      classAddMethod(newClsAddr, selector, imp.pointer, encoding);
      addedSelectors.add(selector);
    }
  }

  // 3. Auto-discover ES6 overridden prototype methods, getters, and setters on `SubClass.prototype` itself
  // (parent dynamic ES6 subclasses already registered their own IMPs onto `superClsAddr`!).
  const ownProto = SubClass.prototype;
  if (ownProto) {
    for (const propName of Object.getOwnPropertyNames(ownProto)) {
      if (propName === "constructor") continue;
      const desc = Object.getOwnPropertyDescriptor(ownProto, propName);
      if (!desc) continue;
      if (propName === "dealloc" && typeof desc.value === "function") {
        userDeallocHook = userDeallocHook ?? desc.value;
        continue;
      }
      if (typeof desc.value === "function") {
        const meta = ancestorMethods.get(propName);
        if (!meta || addedSelectors.has(meta.selector)) continue;
        const userMethod = desc.value;
        const encoding = meta.encoding || buildMethodTypeEncoding(meta.restype, meta.argtypes);
        const imp = callback(
          ((selfAddr: bigint | null, _cmd: bigint | null, ...rawArgs: any[]) => {
            if (!selfAddr) return undefined;
            const inst = lookupJsInstance(selfAddr, SubClass);
            const jsArgs = meta.marshalCallbackArgs ? meta.marshalCallbackArgs(rawArgs) : rawArgs;
            const jsRet = userMethod.apply(inst, jsArgs);
            return meta.marshalCallbackReturn ? meta.marshalCallbackReturn(jsRet) : jsRet;
          }) as any,
          meta.restype,
          [c_void_p, c_void_p, ...meta.argtypes],
        );
        imps.push(imp);
        classAddMethod(newClsAddr, meta.selector, imp.pointer, encoding);
        addedSelectors.add(meta.selector);
      } else {
        if (typeof desc.get === "function") {
          const meta = ancestorMethods.get(`get:${propName}`) ?? ancestorMethods.get(propName);
          if (meta && !addedSelectors.has(meta.selector)) {
            const userGetter = desc.get;
            const encoding = meta.encoding || buildMethodTypeEncoding(meta.restype, []);
            const imp = callback(
              ((selfAddr: bigint | null) => {
                if (!selfAddr) return undefined;
                const inst = lookupJsInstance(selfAddr, SubClass);
                const jsRet = userGetter.call(inst);
                return meta.marshalCallbackReturn ? meta.marshalCallbackReturn(jsRet) : jsRet;
              }) as any,
              meta.restype,
              [c_void_p, c_void_p],
            );
            imps.push(imp);
            classAddMethod(newClsAddr, meta.selector, imp.pointer, encoding);
            addedSelectors.add(meta.selector);
          }
        }
        if (typeof desc.set === "function") {
          const meta = ancestorMethods.get(`set:${propName}`);
          if (meta && !addedSelectors.has(meta.selector)) {
            const userSetter = desc.set;
            const encoding = meta.encoding || buildMethodTypeEncoding(c_void, meta.argtypes);
            const imp = callback(
              ((selfAddr: bigint | null, _cmd: bigint | null, ...rawArgs: any[]) => {
                if (!selfAddr) return undefined;
                const inst = lookupJsInstance(selfAddr, SubClass);
                const jsArgs = meta.marshalCallbackArgs ? meta.marshalCallbackArgs(rawArgs) : rawArgs;
                userSetter.call(inst, jsArgs[0]);
              }) as any,
              c_void,
              [c_void_p, c_void_p, ...meta.argtypes],
            );
            imps.push(imp);
            classAddMethod(newClsAddr, meta.selector, imp.pointer, encoding);
            addedSelectors.add(meta.selector);
          }
        }
      }
    }
  }

  // 4. Always intercept `dealloc` so `nativeHeldInstances` / `weakInstances` release cleanly when retainCount hits 0
  // (never calling `objcRetain` on the deallocating object!).
  const deallocSel = sel("dealloc");
  const deallocImp = callback(
    ((selfAddr: bigint | null) => {
      if (!selfAddr) return;
      if (inFlightDisposals.has(selfAddr)) {
        inFlightDisposals.set(selfAddr, true);
      }
      const existing = peekExistingJsInstance(selfAddr);
      if (userDeallocHook && existing) {
        try {
          userDeallocHook.call(existing);
        } catch {
          // Never throw across native Objective-C `dealloc`.
        }
      }
      existing?._markNativeDeallocated();
      weakInstances.delete(selfAddr);
      nativeHeldInstances.delete(selfAddr);
      callMsgSendSuper(selfAddr, superClsAddr, deallocSel, "v:", c_void, []);
    }) as any,
    c_void,
    [c_void_p, c_void_p],
  );
  imps.push(deallocImp);
  classAddMethod(newClsAddr, deallocSel, deallocImp.pointer, "v@:");

  objcRegisterClassPair(newClsAddr);
  retainedClassImps.set(newClsAddr, imps);

  Object.defineProperty(SubClass, "objcClassName", { value: uniqueName, configurable: true });
  Object.defineProperty(SubClass, "_objcRegisteredClassAddr", { value: newClsAddr, configurable: true });
  Object.defineProperty(SubClass, "_isDynamicObjCSubclass", { value: true, configurable: true });

  return newClsAddr;
}

registerObjCSubclassHooks({
  prepareSubclass: prepareObjCSubclass,
  bindInstanceBeforeInit(addr, instance) {
    weakInstances.set(addr, new WeakRef(instance));
  },
  rebindInstanceAfterInit(oldAddr, newAddr, instance) {
    if (weakInstances.get(oldAddr)?.deref() === instance) {
      weakInstances.delete(oldAddr);
    }
    weakInstances.set(newAddr, new WeakRef(instance));
  },
  unbindInstanceOnFailure(addr, instance) {
    if (weakInstances.get(addr)?.deref() === instance) {
      weakInstances.delete(addr);
    }
  },
  lookupExistingInstance(addr) {
    return peekExistingJsInstance(addr);
  },
  onWrapperDisposing(addr, instance, releaseNative) {
    inFlightDisposals.set(addr, false);
    let deallocatedNow = false;
    try {
      releaseNative();
      deallocatedNow = inFlightDisposals.get(addr) === true;
    } finally {
      inFlightDisposals.delete(addr);
    }
    if (deallocatedNow) {
      weakInstances.delete(addr);
      nativeHeldInstances.delete(addr);
      return true;
    }
    // External Objective-C consumer (e.g. `NSWindow.contentView` or `superview`) still retains `addr`!
    // Keep the JS subclass instance strongly alive (with `this.address === addr` intact) until `-[SubClass dealloc]` runs.
    nativeHeldInstances.set(addr, instance);
    return false;
  },
});

/**
 * Define and register a dynamic Objective-C class declaratively in TypeScript
 * (useful for delegates such as `NSApplicationDelegate`, `NSWindowDelegate`, `CBCentralManagerDelegate`, `UNUserNotificationCenterDelegate`).
 */
export function defineObjCClass<TBase extends ObjCClassConstructor<any> = typeof ObjCObject>(
  options: DefineObjCClassOptions<TBase>,
): TBase {
  const SuperClass = (options.superclass ?? ObjCObject) as unknown as typeof ObjCObject;
  const specs: Record<string, CustomObjCMethodSpec> = {};

  class DynamicObjCClass extends SuperClass {}

  if (options.name) {
    Object.defineProperty(DynamicObjCClass, "name", { value: options.name });
  }
  if (options.protocols?.length) {
    Object.defineProperty(DynamicObjCClass, "objcProtocols", { value: [...options.protocols] });
  }

  for (const [selector, entry] of Object.entries(options.methods)) {
    const isFn = typeof entry === "function";
    const impl = isFn ? entry : entry.impl;
    const jsName = !isFn && entry.jsName ? entry.jsName : selectorToDefaultJsName(selector);
    (DynamicObjCClass.prototype as unknown as Record<string, unknown>)[jsName] = impl;
    specs[selector] = isFn
      ? { returns: c_void, args: selector.includes(":") ? selector.split(":").slice(0, -1).map(() => c_void_p) : [], jsName }
      : { ...entry, jsName };
  }

  Object.defineProperty(DynamicObjCClass, "objcMethods", { value: specs });
  prepareObjCSubclass(DynamicObjCClass);
  return DynamicObjCClass as unknown as TBase;
}

/**
 * Instantiate an Objective-C delegate/protocol implementation object directly from a map of selector handlers
 * (counterpart to `implementWinRT` / `implementCOM` in `@node-ctypes/windows`).
 */
export function implementObjCProtocol(
  protocols: readonly string[],
  methods: DefineObjCClassOptions<typeof ObjCObject>["methods"],
  name?: string,
): ObjCObject {
  const Cls = defineObjCClass({
    name: name ?? `NodeMacOSProtocol_${protocols[0] ?? "Delegate"}`,
    protocols,
    methods,
  }) as unknown as new () => ObjCObject;
  return new Cls();
}
