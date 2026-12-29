import { c_void, c_void_p } from "node-ctypes";
import { createObjCBlock } from "./blocks.ts";
import { ObjCError } from "./error.ts";
import { fromObjCBool, getMsgSend, ObjCBoolCType, sel, withAutoreleasePool } from "./native.ts";
import { ObjCObject } from "./object.ts";

/** Per-call timeout and cancellation options accepted by generated Objective-C `*Async` methods. */
export interface ObjCAsyncCallOptions {
  /**
   * Optional deadline in milliseconds (`<= 0` or `undefined` waits until the completion handler fires or `signal` aborts).
   * Supports deadlines exceeding `2^31 - 1` ms via automatic timer chaining.
   */
  readonly timeoutMs?: number;
  /** Cooperative cancellation signal; aborts the returned `Promise` and invokes `-[task cancel]` when supported. */
  readonly signal?: AbortSignal;
}

/** Completion handler signature shape recognized by {@link awaitObjCAsync}. */
export type ObjCAsyncCompletionSpec<T> =
  | {
      /** `(void (^)(NSError * _Nullable error))` -> `Promise<void>` */
      readonly kind: "void_error";
    }
  | {
      /** `(void (^)(BOOL success, NSError * _Nullable error))` -> `Promise<boolean>` */
      readonly kind: "bool_error";
    }
  | {
      /** `(void (^)(ResultType result, NSError * _Nullable error))` -> `Promise<T>` */
      readonly kind: "value_error";
      readonly valueCType: any;
      readonly mapValue: (raw: any) => T;
    }
  | {
      /** Arbitrary completion block `(void (^)(A0, A1, ...))` with custom resolver `(rawArgs) => T` (may throw `ObjCError`). */
      readonly kind: "custom";
      readonly argtypes: readonly any[];
      readonly resolveArgs: (rawArgs: readonly any[]) => T;
    };

const MAX_TIMER_MS = 0x7fffffff;

function createAbortError(reason: unknown): Error {
  if (reason instanceof Error) return reason;
  const err = new Error(reason !== undefined ? String(reason) : "The Objective-C async operation was aborted");
  err.name = "AbortError";
  return err;
}

function createTimeoutError(timeoutMs: number): Error {
  const err = new Error(`Objective-C async completion handler timed out after ${timeoutMs} ms`);
  err.name = "TimeoutError";
  return err;
}

function tryCancelReturnedTask(ret: unknown): void {
  let addr = 0n;
  if (ret instanceof ObjCObject && !ret.released) {
    addr = ret.address;
  } else if (typeof ret === "bigint" && ret !== 0n) {
    addr = ret;
  }
  if (addr === 0n) return;
  try {
    const sendResp = getMsgSend("B:sel", ObjCBoolCType, [c_void_p]);
    const cancelSel = sel("cancel");
    if (fromObjCBool(sendResp(addr, sel("respondsToSelector:"), cancelSel))) {
      const sendCancel = getMsgSend("v:", c_void, []);
      sendCancel(addr, cancelSel);
    }
  } catch {
    // Best-effort cancellation.
  }
}

/**
 * Convert an Objective-C completion-handler method into an event-driven `Promise<T>`
 * backed by a thread-safe GCD-compatible `ObjCBlock` (`_NSConcreteMallocBlock` + `threadSafeCallback`).
 *
 * - Keeps the Node.js event loop alive while pending so top-level `await` scripts never exit early.
 * - Supports `timeoutMs` (including `> 2^31 - 1` ms) and `AbortSignal` cancellation.
 * - Calls `block.dispose()` immediately on settle, timeout, abort, or synchronous throw: `libclosure`'s
 *   atomic block refcount keeps the native block & FFI trampoline valid until any in-flight GCD worker
 *   thread finishes `_Block_release`, eliminating both unwind UAF races and callback slot leaks.
 */
export function awaitObjCAsync<T>(
  invoke: (completionBlockAddress: bigint) => unknown,
  spec: ObjCAsyncCompletionSpec<T>,
  options: ObjCAsyncCallOptions = {},
): Promise<T> {
  const { timeoutMs, signal } = options;

  if (signal?.aborted) {
    return Promise.reject(createAbortError(signal.reason));
  }

  const deadline = timeoutMs !== undefined && timeoutMs > 0 ? Date.now() + timeoutMs : null;

  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let returnedTask: unknown = null;

    let argtypes: readonly any[];
    if (spec.kind === "void_error") {
      argtypes = [c_void_p];
    } else if (spec.kind === "bool_error") {
      argtypes = [ObjCBoolCType, c_void_p];
    } else if (spec.kind === "value_error") {
      argtypes = [spec.valueCType, c_void_p];
    } else {
      argtypes = spec.argtypes;
    }

    const cleanupTimersAndSignal = (): void => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal && onAbort) {
        signal.removeEventListener("abort", onAbort);
      }
    };

    const block = createObjCBlock(
      { restype: c_void, argtypes },
      (...rawArgs: any[]) => {
        if (settled) {
          block.dispose();
          return;
        }
        settled = true;
        cleanupTimersAndSignal();

        try {
          withAutoreleasePool(() => {
            if (spec.kind === "void_error") {
              const errAddr = rawArgs[0] ? BigInt(rawArgs[0]) : 0n;
              if (errAddr !== 0n) {
                reject(ObjCError.fromAddress(errAddr));
              } else {
                resolve(undefined as T);
              }
            } else if (spec.kind === "bool_error") {
              const ok = fromObjCBool(rawArgs[0]);
              const errAddr = rawArgs[1] ? BigInt(rawArgs[1]) : 0n;
              if (!ok && errAddr !== 0n) {
                reject(ObjCError.fromAddress(errAddr));
              } else {
                resolve(ok as T);
              }
            } else if (spec.kind === "value_error") {
              const errAddr = rawArgs[1] ? BigInt(rawArgs[1]) : 0n;
              if (errAddr !== 0n) {
                reject(ObjCError.fromAddress(errAddr));
              } else {
                resolve(spec.mapValue(rawArgs[0]));
              }
            } else {
              resolve(spec.resolveArgs(rawArgs));
            }
          });
        } catch (err) {
          reject(err);
        } finally {
          block.dispose();
        }
      },
      { threadsafe: true, keepAlive: true },
    );

    const onAbort = signal
      ? (): void => {
          if (settled) return;
          settled = true;
          cleanupTimersAndSignal();
          block.dispose();
          tryCancelReturnedTask(returnedTask);
          reject(createAbortError(signal.reason));
        }
      : null;

    if (signal && onAbort) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    const armTimer = (): void => {
      if (deadline === null || settled) return;
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        settled = true;
        cleanupTimersAndSignal();
        block.dispose();
        tryCancelReturnedTask(returnedTask);
        reject(createTimeoutError(timeoutMs!));
        return;
      }
      timer = setTimeout(armTimer, Math.min(remaining, MAX_TIMER_MS));
    };

    if (deadline !== null) {
      armTimer();
      if (settled) return;
    }

    try {
      returnedTask = withAutoreleasePool(() => invoke(block.address));
    } catch (err) {
      if (!settled) {
        settled = true;
        cleanupTimersAndSignal();
        block.dispose();
        reject(err);
      } else {
        block.dispose();
      }
    }
  });
}
