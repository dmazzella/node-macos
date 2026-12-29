import { c_ulong, c_void_p } from "node-ctypes";
import { marshalObjCIdArg, unboxObjCId } from "./boxing.ts";
import { getMsgSend, sel, withAutoreleasePool } from "./native.ts";
import { OBJC_RAW_PTR, ObjCObject } from "./object.ts";
import type { ObjCClassConstructor, ObjCWrapOptions } from "./object.ts";

/** Options when wrapping a native `NSArray *` or `NSDictionary *` into {@link ObjCArray} or {@link ObjCDictionary}. */
export interface WrapObjCCollectionOptions extends ObjCWrapOptions {
  /** Custom element unboxer (`(elementAddr: bigint) => T`). Defaults to {@link unboxObjCId}. */
  readonly mapElement?: (elementAddr: bigint) => any;
}

/**
 * Typed, iterable (`for (const item of arr)`) wrapper around an Objective-C `NSArray<T> *`
 * (counterpart to `WinRTVector<T>` in `@node-ctypes/windows`).
 */
export class ObjCArray<T = unknown> extends ObjCObject implements Iterable<T> {
  static override readonly _isProjectedObjCClass: boolean = true;
  static override readonly objcClassName = "NSArray";
  static override readonly objcFramework = "Foundation";

  readonly #mapElement: (elementAddr: bigint) => T;

  constructor(address: bigint, options?: WrapObjCCollectionOptions);
  /** @internal */
  constructor(token: typeof OBJC_RAW_PTR, address: bigint, retain?: boolean);
  constructor(arg0: bigint | typeof OBJC_RAW_PTR, arg1?: WrapObjCCollectionOptions | bigint, arg2?: boolean) {
    if (arg0 === OBJC_RAW_PTR) {
      super(OBJC_RAW_PTR, arg1 as bigint, Boolean(arg2));
      this.#mapElement = ((ptr: bigint) => unboxObjCId(ptr)) as (elementAddr: bigint) => T;
    } else {
      const options = (arg1 as WrapObjCCollectionOptions | undefined) ?? {};
      super(OBJC_RAW_PTR, arg0, Boolean(options.retain));
      this.#mapElement = (options.mapElement ?? ((ptr: bigint) => unboxObjCId(ptr))) as (elementAddr: bigint) => T;
    }
  }

  /** Wrap an `NSArray<Element> *` whose elements are instances of `ElementClass`. */
  static ofClass<E extends ObjCObject>(
    address: bigint | null | undefined,
    ElementClass: ObjCClassConstructor<E>,
    options: ObjCWrapOptions = {},
  ): ObjCArray<E> | null {
    if (!address || address === 0n) return null;
    return new ObjCArray<E>(address, {
      retain: options.retain,
      mapElement: (ptr) => ElementClass.fromAddress(ptr, { retain: true }),
    });
  }

  #ensureAlive(): void {
    if (this.released) {
      throw new TypeError("ObjCArray has already been disposed");
    }
  }

  /** Number of elements (`-[NSArray count]`). */
  get count(): number {
    this.#ensureAlive();
    const sendCount = getMsgSend("Q:", c_ulong, []);
    return Number(sendCount(this.address, sel("count")));
  }

  /** Alias for {@link count} matching `WinRTVector.size` / JS collections. */
  get length(): number {
    return this.count;
  }

  /** Return element at `index` (`-[NSArray objectAtIndex:]`). Throws `RangeError` if out of bounds. */
  getAt(index: number): T {
    const len = this.count;
    if (index < 0 || index >= len) {
      throw new RangeError(`NSArray index ${index} out of bounds (count=${len})`);
    }
    return withAutoreleasePool(() => {
      const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
      const ptr = sendAt(this.address, sel("objectAtIndex:"), index) as bigint | null;
      if (!ptr || ptr === 0n) return null as T;
      return this.#mapElement(ptr);
    });
  }

  /** Materialize all elements into a JavaScript `T[]` array. */
  toArray(): T[] {
    const len = this.count;
    return withAutoreleasePool(() => {
      const out: T[] = [];
      const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
      for (let i = 0; i < len; i++) {
        const ptr = sendAt(this.address, sel("objectAtIndex:"), i) as bigint | null;
        out.push(ptr && ptr !== 0n ? this.#mapElement(ptr) : (null as T));
      }
      return out;
    });
  }

  *[Symbol.iterator](): IterableIterator<T> {
    const len = this.count;
    const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
    for (let i = 0; i < len; i++) {
      this.#ensureAlive();
      const item = withAutoreleasePool(() => {
        const ptr = sendAt(this.address, sel("objectAtIndex:"), i) as bigint | null;
        return ptr && ptr !== 0n ? this.#mapElement(ptr) : (null as T);
      });
      yield item;
    }
  }
}

/** Options when wrapping a native `NSDictionary *` into {@link ObjCDictionary}. */
export interface WrapObjCDictionaryOptions<K = string, V = unknown> extends ObjCWrapOptions {
  readonly mapKey?: (keyAddr: bigint) => K;
  readonly mapValue?: (valAddr: bigint) => V;
}

/**
 * Typed, iterable (`for (const [k, v] of dict)`) wrapper around an Objective-C `NSDictionary<K, V> *`
 * (counterpart to `WinRTMap<K, V>` in `@node-ctypes/windows`).
 */
export class ObjCDictionary<K = string, V = unknown> extends ObjCObject implements Iterable<[K, V]> {
  static override readonly _isProjectedObjCClass: boolean = true;
  static override readonly objcClassName = "NSDictionary";
  static override readonly objcFramework = "Foundation";

  readonly #mapKey: (keyAddr: bigint) => K;
  readonly #mapValue: (valAddr: bigint) => V;

  constructor(address: bigint, options?: WrapObjCDictionaryOptions<K, V>);
  /** @internal */
  constructor(token: typeof OBJC_RAW_PTR, address: bigint, retain?: boolean);
  constructor(arg0: bigint | typeof OBJC_RAW_PTR, arg1?: WrapObjCDictionaryOptions<K, V> | bigint, arg2?: boolean) {
    if (arg0 === OBJC_RAW_PTR) {
      super(OBJC_RAW_PTR, arg1 as bigint, Boolean(arg2));
      this.#mapKey = ((ptr: bigint) => unboxObjCId(ptr)) as (keyAddr: bigint) => K;
      this.#mapValue = ((ptr: bigint) => unboxObjCId(ptr)) as (valAddr: bigint) => V;
    } else {
      const options = (arg1 as WrapObjCDictionaryOptions<K, V> | undefined) ?? {};
      super(OBJC_RAW_PTR, arg0, Boolean(options.retain));
      this.#mapKey = (options.mapKey ?? ((ptr: bigint) => unboxObjCId(ptr))) as (keyAddr: bigint) => K;
      this.#mapValue = (options.mapValue ?? ((ptr: bigint) => unboxObjCId(ptr))) as (valAddr: bigint) => V;
    }
  }

  #ensureAlive(): void {
    if (this.released) {
      throw new TypeError("ObjCDictionary has already been disposed");
    }
  }

  /** Number of key-value pairs (`-[NSDictionary count]`). */
  get count(): number {
    this.#ensureAlive();
    const sendCount = getMsgSend("Q:", c_ulong, []);
    return Number(sendCount(this.address, sel("count")));
  }

  /** Look up value for `key` (`-[NSDictionary objectForKey:]`), returning `undefined` when absent. */
  lookup(key: K): V | undefined {
    this.#ensureAlive();
    return withAutoreleasePool(() => {
      const m = marshalObjCIdArg(key);
      try {
        if (!m.address) return undefined;
        const sendForKey = getMsgSend("id:id", c_void_p, [c_void_p]);
        const ptr = sendForKey(this.address, sel("objectForKey:"), m.param) as bigint | null;
        if (!ptr || ptr === 0n) return undefined;
        return this.#mapValue(ptr);
      } finally {
        m.tempOwned?.dispose();
      }
    });
  }

  /** Check whether `key` exists in this dictionary. */
  hasKey(key: K): boolean {
    this.#ensureAlive();
    return withAutoreleasePool(() => {
      const m = marshalObjCIdArg(key);
      try {
        if (!m.address) return false;
        const sendForKey = getMsgSend("id:id", c_void_p, [c_void_p]);
        const ptr = sendForKey(this.address, sel("objectForKey:"), m.param) as bigint | null;
        return Boolean(ptr && ptr !== 0n);
      } finally {
        m.tempOwned?.dispose();
      }
    });
  }

  /** Return all keys as a JavaScript `K[]` array. */
  keys(): K[] {
    this.#ensureAlive();
    return withAutoreleasePool(() => {
      const sendAllKeys = getMsgSend("id:", c_void_p, []);
      const keysAddr = sendAllKeys(this.address, sel("allKeys")) as bigint | null;
      if (!keysAddr || keysAddr === 0n) return [];
      using arr = new ObjCArray<K>(keysAddr, { retain: true, mapElement: this.#mapKey });
      return arr.toArray();
    });
  }

  /** Materialize all entries into a JavaScript `Map<K, V>`. */
  toMap(): Map<K, V> {
    this.#ensureAlive();
    const out = new Map<K, V>();
    for (const [k, v] of this) {
      out.set(k, v);
    }
    return out;
  }

  *[Symbol.iterator](): IterableIterator<[K, V]> {
    this.#ensureAlive();
    const keyPtrs = withAutoreleasePool(() => {
      const sendAllKeys = getMsgSend("id:", c_void_p, []);
      const sendCount = getMsgSend("Q:", c_ulong, []);
      const sendAt = getMsgSend("id:Q", c_void_p, [c_ulong]);
      const keysAddr = sendAllKeys(this.address, sel("allKeys")) as bigint | null;
      if (!keysAddr || keysAddr === 0n) return [] as Array<readonly [K, V]>;
      const sendForKey = getMsgSend("id:id", c_void_p, [c_void_p]);
      const len = Number(sendCount(keysAddr, sel("count")));
      const pairs: Array<readonly [K, V]> = [];
      for (let i = 0; i < len; i++) {
        const kPtr = sendAt(keysAddr, sel("objectAtIndex:"), i) as bigint | null;
        if (!kPtr || kPtr === 0n) continue;
        const vPtr = sendForKey(this.address, sel("objectForKey:"), kPtr) as bigint | null;
        pairs.push([this.#mapKey(kPtr), vPtr && vPtr !== 0n ? this.#mapValue(vPtr) : (null as V)] as const);
      }
      return pairs;
    });
    for (const pair of keyPtrs) {
      yield [pair[0], pair[1]];
    }
  }
}
