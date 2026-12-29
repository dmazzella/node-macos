import {
  addressof,
  c_bool,
  c_char_p,
  c_double,
  c_float,
  c_int8,
  c_int16,
  c_int32,
  c_int64,
  c_long,
  c_longdouble,
  c_size_t,
  c_ssize_t,
  c_uint8,
  c_uint16,
  c_uint32,
  c_uint64,
  c_ulong,
  c_void,
  c_void_p,
  callback,
  CType,
  memmove,
  sizeof,
  Structure,
  threadSafeCallback,
  Union,
} from "node-ctypes";
import type { CallbackWrapper, ThreadSafeCallbackWrapper } from "node-ctypes";
import { libcFree, libcMalloc, MACOS_NATIVE_HANDLE, viewAsBuffer } from "../c/native.ts";
import { nativeBlockCopy, nativeBlockRelease, stackBlockIsa } from "./native.ts";

/** Apple Block ABI flag: descriptor carries `copy` and `dispose` helper function pointers. */
export const BLOCK_HAS_COPY_DISPOSE = 1 << 25;

/** Apple Block ABI flag: block is a global/immortal layout (`_Block_copy` and `_Block_release` are atomic C no-ops). */
export const BLOCK_IS_GLOBAL = 1 << 28;

/** Apple Block ABI flag: descriptor carries an `@encode` signature C string. */
export const BLOCK_HAS_SIGNATURE = 1 << 30;

class BlockDescriptorCopyDispose extends Structure {
  static override _fields_ = [
    ["reserved", c_ulong],
    ["size", c_ulong],
    ["copy", c_void_p],
    ["dispose", c_void_p],
    ["signature", c_void_p],
  ];
}

class BlockLayout extends Structure {
  static override _fields_ = [
    ["isa", c_void_p],
    ["flags", c_int32],
    ["reserved", c_int32],
    ["invoke", c_void_p],
    ["descriptor", c_void_p],
  ];
}

/** Compute an Objective-C `@encode(...)` type string for a `node-ctypes` FFI type. */
export function encodeObjCType(ctype: any, kindHint?: "id" | "sel" | "class" | "block" | "ptr"): string {
  if (kindHint === "id") return "@";
  if (kindHint === "sel") return ":";
  if (kindHint === "class") return "#";
  if (kindHint === "block") return "@?";
  if (kindHint === "ptr") return "^v";

  if (ctype === null || ctype === undefined || ctype === c_void) return "v";
  if (ctype === c_bool) return "B";
  if (ctype === c_int8) return "c";
  if (ctype === c_uint8) return "C";
  if (ctype === c_int16) return "s";
  if (ctype === c_uint16) return "S";
  if (ctype === c_int32) return "i";
  if (ctype === c_uint32) return "I";
  if (ctype === c_int64 || ctype === c_long || ctype === c_ssize_t) return "q";
  if (ctype === c_uint64 || ctype === c_ulong || ctype === c_size_t) return "Q";
  if (ctype === c_float) return "f";
  if (ctype === c_double) return "d";
  if (ctype === c_longdouble || ctype?._type === CType.LONGDOUBLE) return "D";
  if (ctype === c_char_p) return "*";
  if (ctype === c_void_p) return "^v";

  if (typeof ctype === "object" && ctype !== null && ctype._isArrayType === true) {
    const len = Number(ctype._length ?? 0);
    return `[${len}${encodeObjCType(ctype._elementType)}]`;
  }

  const isStruct = typeof ctype === "function" && ctype.prototype instanceof Structure;
  const isUnion = typeof ctype === "function" && ctype.prototype instanceof Union;
  if (isStruct || isUnion) {
    const name = ctype.name || "?";
    const def = (ctype as any)._structDef ?? (typeof (ctype as any)._buildStruct === "function" ? (ctype as any)._buildStruct() : null);
    let inner = "";
    if (Array.isArray(def?.fields)) {
      for (const f of def.fields) {
        if (typeof f?.bitWidth === "number" && f.bitWidth > 0) {
          inner += `b${f.bitWidth}`;
        } else {
          inner += encodeObjCType(f?.ctype ?? f?.type);
        }
      }
    } else {
      const fields = (ctype as { _fields_?: unknown })._fields_;
      if (Array.isArray(fields)) {
        for (const entry of fields) {
          if (Array.isArray(entry) && entry.length >= 2) {
            if (typeof entry[2] === "number" && entry[2] > 0) {
              inner += `b${entry[2]}`;
            } else {
              inner += encodeObjCType(entry[1]);
            }
          }
        }
      }
    }
    return isUnion ? `(${name}=${inner})` : `{${name}=${inner}}`;
  }

  return "^v";
}

function argByteSize(ctype: any): number {
  if (ctype === null || ctype === undefined || ctype === c_void) return 0;
  try {
    const sz = sizeof(ctype);
    return Math.max(8, (sz + 7) & ~7);
  } catch {
    return 8;
  }
}

/** Build an Objective-C block `@encode` signature string (e.g. `"v24@?0B8@16"`). */
export function buildBlockTypeEncoding(
  restype: any,
  argtypes: readonly any[],
  argHints?: ReadonlyArray<"id" | "sel" | "class" | "block" | "ptr" | undefined>,
  retHint?: "id" | "sel" | "class" | "block" | "ptr",
): string {
  const retEnc = encodeObjCType(restype, retHint);
  const parts: string[] = [];
  let offset = 8; // 0 is `@?` (the block literal pointer itself)
  for (let i = 0; i < argtypes.length; i++) {
    parts.push(`${encodeObjCType(argtypes[i], argHints?.[i])}${offset}`);
    offset += argByteSize(argtypes[i]);
  }
  return `${retEnc}${offset}@?0${parts.join("")}`;
}

interface LiveNativeBlockRecord {
  readonly callback: CallbackWrapper | ThreadSafeCallbackWrapper;
  readonly isThreadsafe: boolean;
  readonly descPtr: bigint;
  readonly sigPtr: bigint;
  neutralize: (() => void) | null;
}

const liveNativeBlocks = new Map<bigint, LiveNativeBlockRecord>();
const activeThreadSafeCallbacks = new Set<ThreadSafeCallbackWrapper>();

let sharedCopyHelper: ThreadSafeCallbackWrapper | null = null;
let sharedDisposeHelper: ThreadSafeCallbackWrapper | null = null;

function ensureBlockHelpers(): { readonly copyPtr: bigint; readonly disposePtr: bigint } {
  if (!sharedCopyHelper) {
    sharedCopyHelper = threadSafeCallback((_dst: bigint | null, _src: bigint | null) => {
      // Initial Stack -> Malloc transition runs synchronously on the JS thread inside `new ObjCBlock`.
      // Subsequent `_Block_copy` calls on `_NSConcreteMallocBlock` increment `libclosure`'s atomic refcount in C.
    }, c_void, [c_void_p, c_void_p]).unref();
    activeThreadSafeCallbacks.add(sharedCopyHelper);
  }
  if (!sharedDisposeHelper) {
    sharedDisposeHelper = threadSafeCallback((srcPtr: bigint | null) => {
      if (!srcPtr || srcPtr === 0n) return;
      const rec = liveNativeBlocks.get(srcPtr);
      if (!rec) return;
      liveNativeBlocks.delete(srcPtr);
      if (rec.neutralize) {
        rec.neutralize();
        rec.neutralize = null;
      }
      const cb = rec.callback;
      if (rec.isThreadsafe) {
        activeThreadSafeCallbacks.delete(cb as ThreadSafeCallbackWrapper);
        try {
          cb.release();
        } catch {
          // Ignore teardown release races.
        }
      } else {
        // `sharedDisposeHelper` executes inside an active FFI callback (`running_callbacks > 0`),
        // where `Callback::Release` defers `ReleaseClosure()` until GC. Scheduling `cb.release()`
        // on the next check tick (`running_callbacks === 0`) frees the closure slot deterministically.
        setImmediate(() => {
          try {
            cb.release();
          } catch {
            // Ignore teardown release races.
          }
        }).unref();
      }
      libcFree(rec.descPtr);
      libcFree(rec.sigPtr);
    }, c_void, [c_void_p]).unref();
    activeThreadSafeCallbacks.add(sharedDisposeHelper);
  }
  return { copyPtr: sharedCopyHelper.pointer, disposePtr: sharedDisposeHelper.pointer };
}

/**
 * Drain queued background thread-safe block invocations on the owning Node thread
 * (used by AppKit `CFRunLoopObserver` so modal panels, menu tracking, and window drag loops never deadlock GCD blocks).
 */
export function drainActiveThreadSafeBlocks(): number {
  let total = 0;
  for (const cb of [...activeThreadSafeCallbacks]) {
    try {
      total += cb.drain();
    } catch {
      activeThreadSafeCallbacks.delete(cb);
    }
  }
  return total;
}

const blockFinalizer = new FinalizationRegistry<bigint>((heapBlockAddr) => {
  if (heapBlockAddr !== 0n) {
    try {
      nativeBlockRelease(heapBlockAddr);
    } catch {
      // Teardown guard.
    }
  }
});

/** Specification of an Objective-C Block's C ABI and optional JS marshalers. */
export interface ObjCBlockSpec {
  /** Native return CType (default `c_void`). */
  readonly restype?: any;
  /** Native parameter CTypes (excluding the implicit leading `blockSelf` pointer). */
  readonly argtypes?: readonly any[];
  /** Optional explicit `@encode` block signature string (auto-computed if omitted). */
  readonly signature?: string;
  /** Optional incoming C -> JS argument converter. */
  readonly mapArgs?: (rawArgs: readonly any[]) => any[];
  /** Optional outgoing JS -> C return value converter. */
  readonly mapReturn?: (result: any) => any;
}

/** Options for {@link createObjCBlock}. */
export interface CreateObjCBlockOptions {
  /**
   * Use `threadSafeCallback` so the block can be invoked safely from background
   * Grand Central Dispatch (GCD) queues or OS worker threads (default `false`).
   */
  readonly threadsafe?: boolean;
  /**
   * When `threadsafe` is `true`, keep the Node.js event loop alive until the block
   * is disposed (default `false` for reusable/escaping blocks; `awaitObjCAsync` sets `true`).
   */
  readonly keepAlive?: boolean;
}

/**
 * Live Objective-C Block (`^`) backed by a genuine `libclosure` `_NSConcreteMallocBlock`
 * (`_Block_copy` / `_Block_release` atomic native reference counting + native `malloc` descriptor).
 *
 * - Safe when retained/copied by Cocoa containers (`NSArray`, `NSDictionary`), timers (`NSTimer`),
 *   property setters (`VNRequest.progressHandler`), or concurrent GCD background queues.
 * - The underlying FFI trampoline slot and native descriptor are freed only once **both** JavaScript
 *   (`dispose()` / `releaseSetupRef()` / V8 GC) **and** all native `_Block_copy` retainers have released the block.
 */
export class ObjCBlock implements Disposable {
  readonly [MACOS_NATIVE_HANDLE] = true as const;
  #callback: CallbackWrapper | ThreadSafeCallbackWrapper | null;
  readonly #isThreadsafe: boolean;
  readonly #heapAddress: bigint;
  #setupRefReleased = false;
  #disposed = false;

  constructor(
    cb: CallbackWrapper | ThreadSafeCallbackWrapper,
    signatureText: string,
    isThreadsafe = false,
    neutralize: (() => void) | null = null,
  ) {
    this.#callback = cb;
    this.#isThreadsafe = isThreadsafe;

    const { copyPtr, disposePtr } = ensureBlockHelpers();

    const sigBytes = Buffer.from(`${signatureText}\0`, "utf8");
    const sigPtr = libcMalloc(sigBytes.byteLength);
    memmove(sigPtr, sigBytes, sigBytes.byteLength);

    const descStruct = new BlockDescriptorCopyDispose({
      reserved: 0,
      size: sizeof(BlockLayout),
      copy: copyPtr,
      dispose: disposePtr,
      signature: sigPtr,
    });
    const descBuf = viewAsBuffer(descStruct);
    const descPtr = libcMalloc(descBuf.byteLength);
    memmove(descPtr, descBuf, descBuf.byteLength);

    const stackLayout = new BlockLayout({
      isa: stackBlockIsa(),
      flags: BLOCK_HAS_COPY_DISPOSE | BLOCK_HAS_SIGNATURE,
      reserved: 0,
      invoke: cb.pointer,
      descriptor: descPtr,
    });

    const heapAddr = nativeBlockCopy(addressof(stackLayout));
    if (heapAddr === 0n) {
      libcFree(descPtr);
      libcFree(sigPtr);
      throw new Error("_Block_copy returned NULL while allocating Objective-C heap block");
    }

    this.#heapAddress = heapAddr;
    if (isThreadsafe) {
      activeThreadSafeCallbacks.add(cb as ThreadSafeCallbackWrapper);
    }
    liveNativeBlocks.set(heapAddr, {
      callback: cb,
      isThreadsafe,
      descPtr,
      sigPtr,
      neutralize,
    });
    blockFinalizer.register(this, heapAddr, this);
  }

  /** Native pointer to the `_NSConcreteMallocBlock` (passable as an Objective-C `id` or block argument). */
  get address(): bigint {
    return this.#disposed ? 0n : this.#heapAddress;
  }

  /** Alias for {@link address} so `ObjCBlock` satisfies callback/pointer unwrapping uniformly. */
  get pointer(): bigint {
    return this.address;
  }

  get _as_parameter_(): bigint {
    if (this.#disposed) {
      throw new TypeError("Cannot pass a disposed ObjCBlock to native code");
    }
    return this.#heapAddress;
  }

  get released(): boolean {
    return this.#disposed;
  }

  /** Underlying `node-ctypes` callback wrapper (`CallbackWrapper` or `ThreadSafeCallbackWrapper`). */
  get callback(): CallbackWrapper | ThreadSafeCallbackWrapper {
    if (!this.#callback) {
      throw new TypeError("ObjCBlock has already been disposed");
    }
    return this.#callback;
  }

  /**
   * Drop JavaScript's initial `+1` `_Block_copy` setup reference **without** neutralizing the JS callback.
   *
   * Used by generated method/setter wrappers after passing an inline JS function to Objective-C:
   * - If the callee was synchronous (`NS_NOESCAPE`) and did not copy the block, refcount hits `0`
   *   immediately and frees the FFI trampoline slot synchronously.
   * - If the callee copied/retained the block (`[block copy]`), the block remains active until Cocoa
   *   itself calls `_Block_release` (`1 -> 0`).
   */
  releaseSetupRef(): void {
    if (this.#setupRefReleased) return;
    this.#setupRefReleased = true;
    blockFinalizer.unregister(this);
    this.#callback = null;
    nativeBlockRelease(this.#heapAddress);
  }

  /**
   * Immediately neutralize further JS invocations, unref any `ThreadSafeCallback` event-loop handle,
   * and release JavaScript's `+1` block reference (idempotent).
   *
   * If a native GCD queue still holds a retained copy of this block, the native block layout and FFI
   * closure slot remain safely valid (returning default zero/void without running user JS) until the
   * last native `_Block_release` drops the refcount to `0`.
   */
  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    const rec = liveNativeBlocks.get(this.#heapAddress);
    if (rec?.neutralize) {
      rec.neutralize();
      rec.neutralize = null;
    }
    const cb = this.#callback;
    if (this.#isThreadsafe && cb && liveNativeBlocks.has(this.#heapAddress)) {
      try {
        (cb as ThreadSafeCallbackWrapper).unref();
      } catch {
        // Already released.
      }
    }
    this.releaseSetupRef();
  }

  [Symbol.dispose](): void {
    this.dispose();
  }
}

/**
 * Create a `Disposable` Objective-C Block (`ObjCBlock`) wrapping JavaScript function `fn`.
 */
export function createObjCBlock<TFn extends (...args: any[]) => any>(
  spec: ObjCBlockSpec,
  fn: TFn,
  options: CreateObjCBlockOptions = {},
): ObjCBlock {
  const restype = spec.restype ?? c_void;
  const argtypes = spec.argtypes ?? [];
  const sig = spec.signature ?? buildBlockTypeEncoding(restype, argtypes);
  const isThreadsafe = Boolean(options.threadsafe);

  let activeFn: TFn | null = fn;
  let activeMapArgs = spec.mapArgs;
  let activeMapReturn = spec.mapReturn;

  const invokeFn = (_blockSelf: bigint | null, ...rawArgs: any[]) => {
    if (!activeFn) return undefined;
    const mapped = activeMapArgs ? activeMapArgs(rawArgs) : rawArgs;
    const res = activeFn(...mapped);
    return activeMapReturn ? activeMapReturn(res) : res;
  };

  const cb = isThreadsafe
    ? threadSafeCallback(invokeFn as any, restype, [c_void_p, ...argtypes])
    : callback(invokeFn as any, restype, [c_void_p, ...argtypes]);

  if (isThreadsafe && !options.keepAlive) {
    (cb as ThreadSafeCallbackWrapper).unref();
  }

  return new ObjCBlock(cb, sig, isThreadsafe, () => {
    activeFn = null;
    activeMapArgs = undefined;
    activeMapReturn = undefined;
  });
}

/**
 * Create a scoped synchronous Objective-C Block for the duration of `scope`
 * (e.g. `-[NSArray enumerateObjectsUsingBlock:]`), releasing its FFI trampoline immediately on exit.
 */
export function withObjCBlock<TFn extends (...args: any[]) => any, R>(
  spec: ObjCBlockSpec,
  fn: TFn,
  scope: (block: ObjCBlock) => R,
  options: CreateObjCBlockOptions = {},
): R {
  const block = createObjCBlock(spec, fn, options);
  try {
    return scope(block);
  } finally {
    block.dispose();
  }
}
