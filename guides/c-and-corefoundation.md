# C Frameworks and CoreFoundation

## Lazy Framework Binding & Async Execution

Generated C functions bind lazily to their framework in the macOS dyld shared cache on first call and expose three calling modes:

- **Synchronous**: `const id = CGMainDisplayID();`
- **libuv threadpool (`Promise`)**: `const id = await CGMainDisplayID.async();`
- **Dedicated `ctypes.Executor` thread**: `const id = await CGMainDisplayID.callOn(executor);`

## CoreFoundation Ownership (`CFType` & `using`)

`CFType` implements `Disposable` (`[Symbol.dispose]`) and follows Apple's **CoreFoundation Create / Get Rule** automatically in generated bindings:

- Functions returning `+1` owned references (`*Create*`, `*Copy*`, or `CF_RETURNS_RETAINED`) wrap results via `CFType.adopt(ptr)`.
- Functions returning `+0` borrowed references (`*Get*`) wrap results via `CFType.retain(ptr)` (`CFRetain`).

Both return an owned `+1` `CFType | null` that releases deterministically via `CFRelease` at the end of a `using` scope (with a `FinalizationRegistry` fallback):

```ts
using colorSpace = CGColorSpaceCreateDeviceRGB()!;
using ctx = CGBitmapContextCreate(null, 640, 160, 8, 640 * 4, colorSpace, 1)!;
```

`CFStringRef` parameters accept plain JavaScript `string` values directly (allocating and releasing a temporary UTF-8 `CFStringRef` around the call).

## Toll-Free Bridging (`CF` ↔ `NS`)

Convert freely between `CFType` and `ObjCObject` with independent `+1` retain counts on each handle:

```ts
using cfStr = toCFString("hello");
using nsStr = cfStr.asObjC(NSString);
using cfAgain = nsStr.asCF();
```

## `MacOSStructure` GC Lifetime Pinning

Generated structures with pointer, string, or handle fields extend `MacOSStructure` (or `MacOSUnion`), automatically pinning assigned JS strings, `Buffer`s, `CFType`s, `ObjCObject`s, and callbacks in `node-ctypes`'s root-`ArrayBuffer` `keptObjects` table — including in Electron mirror mode (`NODE_CTYPES_NO_EXTERNAL_BUFFERS=1`).
