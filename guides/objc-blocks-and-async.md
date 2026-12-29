# Objective-C, Blocks and Async

## ARC Ownership & `using`

Every `ObjCObject` holds a `+1` Objective-C strong reference (`objc_retain` / `objc_release`). Generated methods follow Clang ARC's selector-family rules automatically:

- `+alloc*`, `+new*`, `-init*`, `-copy*`, `-mutableCopy*`, and `NS_RETURNS_RETAINED` adopt the returned `+1` reference directly (`retain: false`).
- All other methods and property getters retain the returned autoreleased reference (`retain: true`).

Use `using obj = ...` for deterministic release, `obj.asWeak()` (`ObjCWeakRef`) for zeroing `__weak` references, and `withAutoreleasePool(() => ...)` around tight synchronous Objective-C loops.

## Auto-Boxing & Collections

- `NSString *` ↔ `string`
- `NSNumber *` ↔ `number | boolean | bigint`
- `NSData *` ↔ `Uint8Array` / `Buffer`
- `NSDate *` ↔ `Date`
- `NSURL *` accepts POSIX file paths (`"/path/to/image.png"`), URL strings, `URL` instances, or `NSURL` wrappers
- `NSArray<T> *` returns `ObjCArray<T>` (`count`, `getAt(i)`, `toArray()`, `for (const x of arr)`) and accepts plain JS arrays `T[]`
- `NSDictionary<K, V> *` returns `ObjCDictionary<K, V>` (`count`, `lookup(k)`, `hasKey(k)`, `keys()`, `toMap()`, `for (const [k, v] of dict)`) and accepts plain JS objects or `Map`s

## `NSError **` → `ObjCError`

Methods ending with `error:(NSError **)` throw `ObjCError` (`domain`, `code`, `localizedDescription`, `localizedFailureReason`, `raw`) automatically on failure, or populate an optional `ObjCErrorBox` without throwing:

```ts
const errBox: ObjCErrorBox = { current: null };
const ok = context.canEvaluatePolicy(LAPolicy.LAPolicyDeviceOwnerAuthenticationWithBiometrics, errBox);
```

## Apple Blocks ABI & `*Async` Promises

`ObjCBlock` implements Apple's Block ABI using `_NSConcreteGlobalBlock` (`BLOCK_IS_GLOBAL | BLOCK_HAS_SIGNATURE`): `_Block_copy` and `_Block_release` from background Grand Central Dispatch (GCD) threads are atomic C no-ops that never race with V8.

Completion-handler methods expose `Promise`-returning `*Async` projections backed by `node-ctypes` `threadSafeCallback` with optional `{ timeoutMs, signal }`:

```ts
const controller = new AbortController();
const verified = await context.evaluatePolicyLocalizedReasonAsync(
  LAPolicy.LAPolicyDeviceOwnerAuthentication,
  "Authenticate action",
  { timeoutMs: 15_000, signal: controller.signal },
);
```
