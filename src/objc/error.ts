import { byref, c_char_p, c_long, c_void_p } from "node-ctypes";
import { getMsgSend, readUtf8Ptr, sel, withAutoreleasePool } from "./native.ts";
import { ObjCObject } from "./object.ts";

function readNSStringFast(nsStrAddr: bigint | null | undefined): string | null {
  if (!nsStrAddr || nsStrAddr === 0n) return null;
  const sendUTF8 = getMsgSend("s:", c_char_p, []);
  const raw = sendUTF8(nsStrAddr, sel("UTF8String")) as string | bigint | null;
  if (typeof raw === "string") return raw;
  return readUtf8Ptr(raw);
}

/** Optional mutable box capturing a non-throwing `NSError *` out parameter. */
export interface ObjCErrorBox {
  current: ObjCError | null;
}

/**
 * Typed JavaScript `Error` representing an Objective-C `NSError *`.
 *
 * Exposes `domain` (e.g. `"NSCocoaErrorDomain"`, `"com.apple.LocalAuthentication"`),
 * `code` (`NSInteger`), `localizedDescription`, `localizedFailureReason`, and an owned
 * `raw` {@link ObjCObject} handle wrapping the `NSError` instance.
 */
export class ObjCError extends Error {
  readonly domain: string;
  readonly code: number;
  readonly localizedDescription: string;
  readonly localizedFailureReason: string | null;
  readonly raw: ObjCObject;

  constructor(options: {
    readonly domain: string;
    readonly code: number;
    readonly localizedDescription: string;
    readonly localizedFailureReason: string | null;
    readonly raw: ObjCObject;
  }) {
    super(options.localizedDescription || `${options.domain} error ${options.code}`);
    this.name = "ObjCError";
    this.domain = options.domain;
    this.code = options.code;
    this.localizedDescription = options.localizedDescription;
    this.localizedFailureReason = options.localizedFailureReason;
    this.raw = options.raw;
  }

  /** Build an {@link ObjCError} by retaining and inspecting a native `NSError *` pointer. */
  static fromAddress(errAddr: bigint): ObjCError {
    const raw = ObjCObject.fromAddress(errAddr, { retain: true });
    return withAutoreleasePool(() => {
      const sendId = getMsgSend("id:", c_void_p, []);
      const sendLong = getMsgSend("q:", c_long, []);
      const domain = readNSStringFast(sendId(errAddr, sel("domain")) as bigint | null) ?? "NSErrorDomain";
      const code = Number(sendLong(errAddr, sel("code")));
      const localizedDescription = readNSStringFast(sendId(errAddr, sel("localizedDescription")) as bigint | null) ?? `${domain} (${code})`;
      const localizedFailureReason = readNSStringFast(sendId(errAddr, sel("localizedFailureReason")) as bigint | null);
      return new ObjCError({
        domain,
        code,
        localizedDescription,
        localizedFailureReason,
        raw,
      });
    });
  }
}

export interface WithOutNSErrorOptions<T> {
  /** Optional caller box; when supplied, populates `outError.current` instead of throwing. */
  readonly outError?: ObjCErrorBox | null;
  /** Custom failure predicate inspecting the return value (default: `false`, `null`, `0`, `0n`, or non-null `NSError*` on void). */
  readonly didFail?: (result: T, errAddr: bigint) => boolean;
}

/**
 * Allocate a stack `NSError **` slot, invoke `call(errOutPtr)`, and automatically convert
 * any populated failure `NSError *` into a thrown {@link ObjCError} (or write it into `options.outError`),
 * draining any autoreleased `NSError *` temporary cleanly.
 */
export function withOutNSError<T>(call: (errOutPtr: unknown) => T, options: WithOutNSErrorOptions<T> = {}): T {
  if (options.outError) {
    options.outError.current = null;
  }
  return withAutoreleasePool(() => {
    const slot = new c_void_p(0);
    const result = call(byref(slot));
    const rawVal = slot.value;
    const errAddr = rawVal ? BigInt(rawVal) : 0n;
    const failed = options.didFail
      ? options.didFail(result, errAddr)
      : result === false || result === null || result === 0n || result === 0 || (result === undefined && errAddr !== 0n);

    if (failed && errAddr !== 0n) {
      const err = ObjCError.fromAddress(errAddr);
      if (options.outError) {
        options.outError.current = err;
        return result;
      }
      throw err;
    }
    return result;
  });
}
