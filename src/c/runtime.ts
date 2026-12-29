import { c_char_p, c_void_p, cast, CDLL, Structure, Union } from "node-ctypes";
import type { ExecutorTarget, SimpleCDataInstance } from "node-ctypes";
import { MACOS_NATIVE_HANDLE, tryReadExternPointer } from "./native.ts";

/** Bound native macOS C FFI function supporting sync, libuv threadpool (`callAsync`), and `Executor` (`callOn`) calls. */
export type MacOSBoundFunction = ((...args: any[]) => any) & {
  callAsync(...args: any[]): Promise<any>;
  callOn(target: ExecutorTarget, ...args: any[]): Promise<any>;
};

/** Native handle (`CFType` or `ObjCObject`) accepted by C pointer parameters. */
export interface MacOSNativeHandle {
  readonly [MACOS_NATIVE_HANDLE]: true;
  readonly address: bigint;
  readonly released: boolean;
}

/** Argument accepted by macOS C callback or block parameters (`CFUNCTYPE`, `ThreadSafeCFUNCTYPE`, `ObjCBlock`, raw address, or `null`). */
export type MacOSCallbackArg =
  | { readonly pointer: bigint }
  | { readonly address: bigint }
  | { readonly _as_parameter_: bigint }
  | bigint
  | number
  | null;

/** Pointer-valued `node-ctypes` simple scalar instance (`c_void_p`, `c_char_p`, `c_wchar_p`). */
export type MacOSPointerScalar = SimpleCDataInstance<bigint | string | null, "pointer" | "string" | "wstring">;

/** String input accepted by macOS UTF-8 C string (`const char *` / `char *`) parameters and struct fields. */
export type MacOSStringArg = string | Buffer | ArrayBufferView | MacOSPointerScalar | bigint | null;

/** Kind of pointer-valued field inside a generated macOS `Structure` or `Union`. */
export type MacOSPtrFieldKind = "utf8" | "utf16" | "ptr";

function isNativeHandle(value: unknown): value is MacOSNativeHandle {
  return (typeof value === "object" || typeof value === "function") && value !== null && MACOS_NATIVE_HANDLE in value;
}

/**
 * Unwrap a `CFType`, `ObjCObject`, `ObjCBlock`, `Structure`, `Union`, or `CFUNCTYPE`
 * callback to a `node-ctypes`-compatible pointer parameter while pinning the JS owner
 * for the duration of the FFI call (including `callAsync` and `callOn`).
 */
export function unwrapMacOSPointer(value: unknown): unknown {
  if (value === null || value === undefined || value === 0 || value === 0n) return null;
  if (isNativeHandle(value)) {
    if (value.released || value.address === 0n) {
      throw new TypeError("Cannot pass a released macOS native handle to a C function");
    }
    return { _as_parameter_: value.address, pin: value };
  }
  if (value instanceof Structure || value instanceof Union) return value._buffer;
  if (typeof value === "function" || (typeof value === "object" && value !== null)) {
    if ("_as_parameter_" in value) return value;
    if ("pointer" in value && typeof (value as { pointer: unknown }).pointer === "bigint") {
      return { _as_parameter_: (value as { pointer: bigint }).pointer, pin: value };
    }
    if ("address" in value && typeof (value as { address: unknown }).address === "bigint") {
      const addr = (value as { address: bigint }).address;
      return addr === 0n ? null : { _as_parameter_: addr, pin: value };
    }
  }
  return value;
}

/**
 * Marshal a macOS UTF-8 C string (`const char *`) argument:
 * - `string`, `Buffer`, `null`, `undefined` pass directly to `c_char_p`
 * - `number` / `bigint` raw address wraps in `c_char_p(addr)` (`0` / `0n` -> `null`)
 * - pointer-valued `SimpleCData` (`c_void_p`) casts to `c_char_p` (preserving `keptObjects`)
 */
export function unwrapMacOSUtf8String(value: unknown): unknown {
  if (value === null || value === undefined || typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "bigint") {
    return value === 0 || value === 0n ? null : new c_char_p(value);
  }
  if (typeof value === "object" && (value as { _isSimpleCDataInstance?: boolean })._isSimpleCDataInstance === true && !(value instanceof c_char_p)) {
    if ((value as { constructor?: { _isPointerValued?: boolean } }).constructor?._isPointerValued === true) {
      return cast(value as any, c_char_p);
    }
  }
  return value;
}

/**
 * Marshal a mutable `[Out]` or `[In, Out]` UTF-8 `char *` argument bound as `c_void_p`:
 * encodes JS `string` arguments into a mutable NUL-terminated UTF-8 `Buffer`
 * while passing caller `Buffer`s, `ArrayBufferView`s, and raw addresses in-place.
 */
export function unwrapMacOSOutUtf8String(value: unknown): unknown {
  if (typeof value === "string") {
    return Buffer.from(`${value}\0`, "utf8");
  }
  return unwrapMacOSPointer(value);
}

function isPlainInitObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function coerceMacOSStructPointer(value: unknown, kind: MacOSPtrFieldKind): unknown {
  if (value === null || value === undefined || value === 0 || value === 0n) return null;
  if (typeof value === "bigint" || typeof value === "number" || typeof value === "boolean") return value;
  if (value instanceof c_void_p) return value;
  if (typeof value === "string") {
    const encoded = kind === "utf16" ? Buffer.from(`${value}\0`, "utf16le") : Buffer.from(`${value}\0`, "utf8");
    return cast(encoded, c_void_p);
  }
  if (isNativeHandle(value)) {
    if (value.released || value.address === 0n) {
      throw new TypeError("Cannot store a released macOS native handle inside a Structure field");
    }
    return cast({ _as_parameter_: value.address, pin: value } as any, c_void_p);
  }
  if (typeof value === "object" || typeof value === "function") {
    try {
      return cast(value as any, c_void_p);
    } catch (err) {
      if ("pointer" in (value as object) && typeof (value as { pointer: unknown }).pointer === "bigint") {
        return cast({ _as_parameter_: (value as { pointer: bigint }).pointer, pin: value } as any, c_void_p);
      }
      if ("address" in (value as object) && typeof (value as { address: unknown }).address === "bigint") {
        return cast({ _as_parameter_: (value as { address: bigint }).address, pin: value } as any, c_void_p);
      }
      throw err;
    }
  }
  return value;
}

interface MacOSAggregateMeta {
  readonly ptrFields: Readonly<Record<string, MacOSPtrFieldKind>> | null;
  readonly fieldNames: readonly string[];
}

const aggregateMetaCache = new WeakMap<Function, MacOSAggregateMeta>();

function collectMacOSAggregateMeta(Ctor: Function): MacOSAggregateMeta {
  const chain: Function[] = [];
  for (
    let cur: unknown = Ctor;
    typeof cur === "function" && cur !== MacOSStructure && cur !== MacOSUnion && cur !== Structure && cur !== Union && cur !== Function.prototype;
    cur = Object.getPrototypeOf(cur)
  ) {
    chain.push(cur);
  }
  chain.reverse();

  let mergedPtr: Record<string, MacOSPtrFieldKind> | null = null;
  const fieldNames: string[] = [];
  for (const cls of chain) {
    if (Object.hasOwn(cls, "_ptrFields_")) {
      const pf = (cls as { _ptrFields_?: Readonly<Record<string, MacOSPtrFieldKind>> })._ptrFields_;
      if (pf) {
        mergedPtr ??= {};
        Object.assign(mergedPtr, pf);
      }
    }
    if (Object.hasOwn(cls, "_fields_")) {
      const f = (cls as { _fields_?: unknown })._fields_;
      if (Array.isArray(f)) {
        for (const entry of f) {
          if (Array.isArray(entry) && typeof entry[0] === "string") {
            fieldNames.push(entry[0]);
          }
        }
      } else if (f && typeof f === "object") {
        for (const k of Object.keys(f)) fieldNames.push(k);
      }
    }
  }
  return { ptrFields: mergedPtr, fieldNames };
}

function getMacOSAggregateMeta(Ctor: Function): MacOSAggregateMeta {
  let meta = aggregateMetaCache.get(Ctor);
  if (!meta) {
    meta = collectMacOSAggregateMeta(Ctor);
    aggregateMetaCache.set(Ctor, meta);
  }
  return meta;
}

function patchMacOSAggregateDef(Ctor: Function, def: any): void {
  const meta = collectMacOSAggregateMeta(Ctor);
  const resolvedNames = Array.isArray(def?.fields) ? def.fields.map((f: { name: string }) => f.name) : meta.fieldNames;
  aggregateMetaCache.set(Ctor, { ptrFields: meta.ptrFields, fieldNames: resolvedNames });
  const ptrFields = meta.ptrFields;
  if (!ptrFields || !def?.fieldWriters) return;
  for (const [fieldName, kind] of Object.entries(ptrFields)) {
    const orig = def.fieldWriters[fieldName];
    if (typeof orig === "function" && !(orig as { _macosPinned?: boolean })._macosPinned) {
      const wrapped = (buf: Buffer, val: unknown, relOff?: number) => {
        orig(buf, coerceMacOSStructPointer(val, kind), relOff);
      };
      (wrapped as { _macosPinned?: boolean })._macosPinned = true;
      def.fieldWriters[fieldName] = wrapped;
    }
  }
}

function preCoerceMacOSInitArgs(meta: MacOSAggregateMeta, args: unknown[]): unknown[] {
  const ptrFields = meta.ptrFields;
  if (!ptrFields) return args;
  if (args.length === 1 && isPlainInitObject(args[0])) {
    const src = args[0];
    let clone: Record<string, unknown> | null = null;
    for (const key of Object.keys(src)) {
      const kind = ptrFields[key];
      if (!kind) continue;
      const v = src[key];
      if (typeof v === "string" || typeof v === "function" || isNativeHandle(v)) {
        clone ??= { ...src };
        clone[key] = coerceMacOSStructPointer(v, kind);
      }
    }
    return clone ? [clone] : args;
  }
  const fieldNames = meta.fieldNames;
  if (fieldNames.length > 0) {
    let cloned: unknown[] | null = null;
    for (let i = 0; i < args.length && i < fieldNames.length; i++) {
      const kind = ptrFields[fieldNames[i]];
      if (!kind) continue;
      const v = args[i];
      if (typeof v === "string" || typeof v === "function" || isNativeHandle(v)) {
        cloned ??= [...args];
        cloned[i] = coerceMacOSStructPointer(v, kind);
      }
    }
    return cloned ?? args;
  }
  return args;
}

/**
 * `ctypes.Structure` subclass for generated macOS structures with pointer, string
 * (`const char *`), handle (`CFTypeRef` / `id`), or callback/block fields.
 *
 * Automatically pins JS strings, `Buffer`s, `TypedArray`s, nested `Structure`s,
 * `CFType` / `ObjCObject` handles, and `CFUNCTYPE` / `ObjCBlock` callbacks inside
 * `node-ctypes`'s root-`ArrayBuffer` `keptObjects` table across direct construction,
 * `from_buffer`, `from_address`, `.array()`, subclasses, and Electron mirror mode.
 */
export class MacOSStructure<TFields extends Record<string, any> = Record<string, any>> extends Structure {
  declare static _ptrFields_?: Readonly<Record<string, MacOSPtrFieldKind>>;

  static get _structDef(): any {
    return Reflect.get(Structure, "_structDef", this);
  }

  static set _structDef(def: any) {
    aggregateMetaCache.delete(this);
    if (def !== null && def !== undefined) {
      patchMacOSAggregateDef(this, def);
    }
    Reflect.set(Structure, "_structDef", def, this);
  }

  constructor(init?: TFields);
  constructor(...args: any[]);
  constructor(...args: any[]) {
    const meta = getMacOSAggregateMeta(new.target);
    if (meta.ptrFields && args.length > 0) {
      args = preCoerceMacOSInitArgs(meta, args);
    }
    super(...args);
  }
}

/** `ctypes.Union` counterpart to {@link MacOSStructure} with automatic pointer/string/callback GC pinning. */
export class MacOSUnion<TFields extends Record<string, any> = Record<string, any>> extends Union {
  declare static _ptrFields_?: Readonly<Record<string, MacOSPtrFieldKind>>;

  static get _structDef(): any {
    return Reflect.get(Union, "_structDef", this);
  }

  static set _structDef(def: any) {
    aggregateMetaCache.delete(this);
    if (def !== null && def !== undefined) {
      patchMacOSAggregateDef(this, def);
    }
    Reflect.set(Union, "_structDef", def, this);
  }

  constructor(init?: TFields);
  constructor(...args: any[]);
  constructor(...args: any[]) {
    const meta = getMacOSAggregateMeta(new.target);
    if (meta.ptrFields && args.length > 0) {
      args = preCoerceMacOSInitArgs(meta, args);
    }
    super(...args);
  }
}

/** Lazy `extern` global pointer (`CFTypeRef` / `id` / `void *`) resolved via `dlsym` on first use. */
export interface LazyExternPointerConstant extends MacOSNativeHandle {
  readonly symbol: string;
}

/** Lazy `extern CFStringRef` constant usable directly as a `CFStringRef` handle or read via `.value` / `toString()`. */
export interface LazyExternStringConstant extends LazyExternPointerConstant {
  readonly value: string;
  toString(): string;
}

/** Create a zero-startup-cost lazy `extern` pointer constant from a framework loader. */
export function createLazyExternPointer(libLoader: () => CDLL, symbol: string): LazyExternPointerConstant {
  let cached: bigint | undefined;
  return {
    [MACOS_NATIVE_HANDLE]: true,
    symbol,
    released: false,
    get address(): bigint {
      if (cached === undefined) {
        cached = tryReadExternPointer(libLoader(), symbol) ?? 0n;
      }
      return cached;
    },
  };
}

/** Create a zero-startup-cost lazy `extern CFStringRef` or `extern NSString *` constant. */
export function createLazyExternString(
  libLoader: () => CDLL,
  symbol: string,
  readStr: (addr: bigint) => string | null,
): LazyExternStringConstant {
  let cachedAddr: bigint | undefined;
  let cachedStr: string | undefined;
  const resolveAddr = (): bigint => {
    if (cachedAddr === undefined) {
      cachedAddr = tryReadExternPointer(libLoader(), symbol) ?? 0n;
    }
    return cachedAddr;
  };
  const resolveStr = (): string => {
    if (cachedStr === undefined) {
      const addr = resolveAddr();
      cachedStr = addr !== 0n ? (readStr(addr) ?? "") : "";
    }
    return cachedStr;
  };
  return {
    [MACOS_NATIVE_HANDLE]: true,
    symbol,
    released: false,
    get address(): bigint {
      return resolveAddr();
    },
    get value(): string {
      return resolveStr();
    },
    toString(): string {
      return resolveStr();
    },
  };
}

