import * as ctypes from "node-ctypes";
import { CDLL, Structure, Union, c_size_t, c_void, c_void_p } from "node-ctypes";

export { ctypes };

/** Shared brand symbol identifying `CFType` and `ObjCObject` native pointer wrappers (`{ address: bigint, released: boolean }`). */
export const MACOS_NATIVE_HANDLE: unique symbol = Symbol.for("node-macos.nativeHandle");

/** Whether the current platform is macOS (`darwin`). */
export const isMacOS: boolean = process.platform === "darwin";

/** Pointer size in bytes on 64-bit macOS (`arm64` and `x64`). */
export const POINTER_SIZE = 8;

/**
 * Convert a `Structure`, `Union`, `ctypes.array` (`AggregateBytes`), or typed array view
 * into a Node `Buffer` sharing the underlying `ArrayBuffer` slice with exact `byteLength`.
 */
export function viewAsBuffer(source: Structure | Union | ArrayBufferView | { readonly _buffer: Buffer }): Buffer {
  if (typeof source === "object" && source !== null) {
    // Read `._buffer` directly (do NOT guard with `"_buffer" in source`: `ctypes.array` Proxy implements
    // `_buffer` in its `get` trap while its `has` trap delegates to the underlying `AggregateBytes`).
    const inner = (source as { readonly _buffer?: unknown })._buffer;
    if (Buffer.isBuffer(inner)) return inner;
    if (ArrayBuffer.isView(inner)) {
      return Buffer.from(inner.buffer, inner.byteOffset, inner.byteLength);
    }
  }
  if (Buffer.isBuffer(source)) return source;
  const view = source as ArrayBufferView;
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength);
}

/**
 * Copy current native bytes into `target` when external buffers are disabled
 * (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1` / Electron). No-op when `ctypes.EXTERNAL_BUFFERS` is `true`.
 */
export function refreshMirror(target: Structure | Union | ArrayBufferView | { readonly _buffer: Buffer }): void {
  if (ctypes.EXTERNAL_BUFFERS) return;
  const buffer = viewAsBuffer(target);
  if (!buffer.byteLength) return;
  const copy = Buffer.allocUnsafe(buffer.byteLength);
  ctypes.memmove(copy, buffer, buffer.byteLength);
  copy.copy(buffer);
}

/**
 * Copy JS heap bytes from `target` to its mirrored native allocation when external buffers
 * are disabled (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1` / Electron). No-op when `ctypes.EXTERNAL_BUFFERS` is `true`.
 */
export function flushMirror(target: Structure | Union | ArrayBufferView | { readonly _buffer: Buffer }): void {
  if (ctypes.EXTERNAL_BUFFERS) return;
  const buffer = viewAsBuffer(target);
  if (!buffer.byteLength) return;
  ctypes.memmove(buffer, Buffer.from(buffer), buffer.byteLength);
}

const dylibCache = new Map<string, CDLL>();

/**
 * Load and cache a macOS dynamic library or framework binary (`dlopen` / dyld shared cache).
 */
export function loadMacOSLibrary(installNameOrPath: string, useErrno = false): CDLL {
  const key = `${installNameOrPath}|${useErrno ? 1 : 0}`;
  let lib = dylibCache.get(key);
  if (!lib) {
    lib = new CDLL(installNameOrPath, { use_errno: useErrno });
    dylibCache.set(key, lib);
  }
  return lib;
}

interface LibSystemAllocators {
  readonly malloc: (size: number | bigint) => bigint | null;
  readonly calloc: (count: number | bigint, size: number | bigint) => bigint | null;
  readonly free: (ptr: bigint) => void;
}

let cachedAllocators: LibSystemAllocators | null = null;

function sysAlloc(): LibSystemAllocators {
  if (cachedAllocators) return cachedAllocators;
  const sys = loadMacOSLibrary("/usr/lib/libSystem.B.dylib");
  cachedAllocators = {
    malloc: sys.func("malloc", c_void_p, [c_size_t]) as LibSystemAllocators["malloc"],
    calloc: sys.func("calloc", c_void_p, [c_size_t, c_size_t]) as LibSystemAllocators["calloc"],
    free: sys.func("free", c_void, [c_void_p]) as LibSystemAllocators["free"],
  };
  return cachedAllocators;
}

/** Allocate `size` bytes on the native C heap (`malloc`), independent of V8 `ArrayBuffer` GC. */
export function libcMalloc(size: number): bigint {
  const ptr = sysAlloc().malloc(Math.max(1, size));
  if (!ptr || ptr === 0n) throw new Error(`malloc(${size}) returned NULL`);
  return ptr;
}

/** Allocate zero-initialized `count * size` bytes on the native C heap (`calloc`). */
export function libcCalloc(count: number, size: number): bigint {
  const ptr = sysAlloc().calloc(Math.max(1, count), Math.max(1, size));
  if (!ptr || ptr === 0n) throw new Error(`calloc(${count}, ${size}) returned NULL`);
  return ptr;
}

/** Free a native C heap pointer previously returned by {@link libcMalloc} or {@link libcCalloc}. */
export function libcFree(ptr: bigint | null | undefined): void {
  if (ptr && ptr !== 0n) {
    sysAlloc().free(ptr);
  }
}

/**
 * Load and cache a macOS system or third-party `.framework` binary.
 *
 * Searches `installName` first when provided (e.g. from `.tbd` metadata, including
 * umbrella sub-frameworks), falling back to `/System/Library/Frameworks/<Name>.framework/<Name>`
 * and `/Library/Frameworks/<Name>.framework/<Name>`.
 */
export function loadFramework(frameworkName: string, installName?: string, useErrno = false): CDLL {
  const cacheKey = `fw:${frameworkName}|${installName ?? ""}|${useErrno ? 1 : 0}`;
  const cached = dylibCache.get(cacheKey);
  if (cached) return cached;

  const candidates: string[] = [];
  if (installName) candidates.push(installName);
  const sysPath = `/System/Library/Frameworks/${frameworkName}.framework/${frameworkName}`;
  if (!candidates.includes(sysPath)) candidates.push(sysPath);
  const localPath = `/Library/Frameworks/${frameworkName}.framework/${frameworkName}`;
  if (!candidates.includes(localPath)) candidates.push(localPath);
  const privPath = `/System/Library/PrivateFrameworks/${frameworkName}.framework/${frameworkName}`;
  if (!candidates.includes(privPath)) candidates.push(privPath);

  let lastError: unknown;
  for (const candidate of candidates) {
    try {
      const lib = loadMacOSLibrary(candidate, useErrno);
      dylibCache.set(cacheKey, lib);
      return lib;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(`Unable to load macOS framework "${frameworkName}"`);
}

/**
 * Read an exported pointer variable (`extern CFStringRef const kFoo` or `extern NSString * const FooBar`)
 * from a loaded `CDLL`. Returns `null` when the pointer value is `NULL` (`0n`).
 */
export function readExternPointer(library: CDLL, symbolName: string): bigint | null {
  const box = c_void_p.in_dll(library, symbolName);
  const val = box.value;
  if (val === null || val === undefined || val === 0n) return null;
  return BigInt(val);
}

/**
 * Like {@link readExternPointer}, returning `null` instead of throwing `RangeError`
 * if `symbolName` is absent on the running macOS version.
 */
export function tryReadExternPointer(library: CDLL, symbolName: string): bigint | null {
  try {
    return readExternPointer(library, symbolName);
  } catch {
    return null;
  }
}

/**
 * Read an exported C global scalar, `Structure`, or `Union` (`extern const CGRect CGRectZero`,
 * `extern const double kCFCoreFoundationVersionNumber`), always returning a safe owned copy
 * for aggregates so mutating fields never faults on read-only Mach-O `__DATA_CONST` pages.
 */
export function readExternValue<T>(
  library: CDLL,
  symbolName: string,
  ctype: { in_dll(lib: CDLL, name: string): any; from_buffer_copy?(src: Buffer): any },
): T {
  const instance = ctype.in_dll(library, symbolName);
  if (
    instance instanceof Structure ||
    instance instanceof Union ||
    (typeof instance === "object" && instance !== null && "_buffer" in instance)
  ) {
    refreshMirror(instance);
    const rawBuf = viewAsBuffer(instance);
    if (typeof ctype.from_buffer_copy === "function") {
      return ctype.from_buffer_copy(rawBuf) as T;
    }
    const ownedCopy = Buffer.from(rawBuf);
    return (ctype as unknown as { from_buffer(b: Buffer): T }).from_buffer(ownedCopy);
  }
  if (instance && typeof instance === "object" && "_isSimpleCDataInstance" in instance) {
    return instance.value as T;
  }
  return instance as T;
}
