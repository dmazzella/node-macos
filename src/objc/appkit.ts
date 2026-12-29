import { c_bool, c_long, c_ulong, c_void, c_void_p, callback } from "node-ctypes";
import type { CallbackWrapper } from "node-ctypes";
import { libcMalloc, loadFramework, readExternPointer } from "../c/native.ts";
import { drainActiveThreadSafeBlocks } from "./blocks.ts";
import { defineObjCClass } from "./subclass.ts";
import {
  fromObjCBool,
  getMsgSend,
  NSIntegerCType,
  OBJC_ASSOCIATION_RETAIN_NONATOMIC,
  ObjCBoolCType,
  objcSetAssociatedObject,
  requireObjCClass,
  sel,
  toObjCBool,
  withAutoreleasePool,
} from "./native.ts";
import { ObjCObject, ObjCWeakRef } from "./object.ts";

/** `NSApplicationActivationPolicy` constants for CLI / GUI / menu-bar-extra Node.js processes. */
export const NSApplicationActivationPolicy = {
  /** Normal Dock icon + menu bar + foreground windows. */
  Regular: 0,
  /** Menu-bar extra / floating panel utility without Dock icon. */
  Accessory: 1,
  /** Background / headless CLI tool (default for `node`). */
  Prohibited: 2,
} as const;

const NSEventMaskAny = 0xffffffffffffffffn;

let cachedDefaultRunLoopMode = 0n;
let cachedDistantPastDate = 0n;
let actionTargetAssocKey = 0n;

function nsDefaultRunLoopMode(): bigint {
  if (cachedDefaultRunLoopMode !== 0n) return cachedDefaultRunLoopMode;
  const foundation = loadFramework("Foundation");
  cachedDefaultRunLoopMode = readExternPointer(foundation, "NSDefaultRunLoopMode")!;
  return cachedDefaultRunLoopMode;
}

function nsDistantPast(): bigint | null {
  if (cachedDistantPastDate !== 0n) return cachedDistantPastDate;
  const cls = requireObjCClass("NSDate", "Foundation");
  const sendId = getMsgSend("id:", c_void_p, []);
  const ptr = sendId(cls, sel("distantPast")) as bigint | null;
  if (ptr && ptr !== 0n) {
    // `+[NSDate distantPast]` is a process-wide singleton (`_NSDistantPastDate`), safe to cache.
    cachedDistantPastDate = ptr;
  }
  return ptr;
}

function getActionTargetAssocKey(): bigint {
  if (actionTargetAssocKey === 0n) {
    actionTargetAssocKey = libcMalloc(1);
  }
  return actionTargetAssocKey;
}

interface MainRunLoopObserverHandle {
  release(): void;
}

function installModalThreadSafeBlockObserver(): MainRunLoopObserverHandle | null {
  if (process.platform !== "darwin") return null;
  try {
    const cfLib = loadFramework("CoreFoundation");
    const CFRunLoopGetMain = cfLib.func("CFRunLoopGetMain", c_void_p, []) as () => bigint | null;
    const CFRunLoopObserverCreate = cfLib.func("CFRunLoopObserverCreate", c_void_p, [
      c_void_p,
      c_ulong,
      c_bool,
      c_long,
      c_void_p,
      c_void_p,
    ]) as (alloc: bigint | null, activities: bigint, repeats: boolean, order: number, callout: bigint, ctx: bigint | null) => bigint | null;
    const CFRunLoopAddObserver = cfLib.func("CFRunLoopAddObserver", c_void, [c_void_p, c_void_p, c_void_p]) as (
      rl: bigint,
      obs: bigint,
      mode: bigint,
    ) => void;
    const CFRunLoopRemoveObserver = cfLib.func("CFRunLoopRemoveObserver", c_void, [c_void_p, c_void_p, c_void_p]) as (
      rl: bigint,
      obs: bigint,
      mode: bigint,
    ) => void;
    const CFRelease = cfLib.func("CFRelease", c_void, [c_void_p]) as (cf: bigint) => void;
    const commonModes = readExternPointer(cfLib, "kCFRunLoopCommonModes");
    const mainRl = CFRunLoopGetMain();
    if (!mainRl || !commonModes) return null;

    // kCFRunLoopBeforeSources (1 << 2) | kCFRunLoopBeforeWaiting (1 << 5) | kCFRunLoopAfterWaiting (1 << 6)
    const activities = (1n << 2n) | (1n << 5n) | (1n << 6n);
    const obsCb: CallbackWrapper = callback(
      (() => {
        drainActiveThreadSafeBlocks();
      }) as any,
      c_void,
      [c_void_p, c_ulong, c_void_p],
    );
    const observer = CFRunLoopObserverCreate(null, activities, true, 0, obsCb.pointer, null);
    if (!observer) {
      obsCb.release();
      return null;
    }
    CFRunLoopAddObserver(mainRl, observer, commonModes);

    let released = false;
    return {
      release() {
        if (released) return;
        released = true;
        CFRunLoopRemoveObserver(mainRl, observer, commonModes);
        CFRelease(observer);
        obsCb.release();
      },
    };
  } catch {
    return null;
  }
}

/** Obtain `[NSApplication sharedApplication]`, loading `AppKit.framework` on demand. */
export function sharedNSApplication(): ObjCObject {
  const cls = requireObjCClass("NSApplication", "AppKit");
  const sendShared = getMsgSend("id:", c_void_p, []);
  const appAddr = sendShared(cls, sel("sharedApplication")) as bigint | null;
  if (!appAddr) throw new Error("+[NSApplication sharedApplication] returned nil");
  return ObjCObject.fromAddress(appAddr, { retain: true });
}

/**
 * Drain all pending AppKit `NSEvent`s on the main thread without blocking
 * (`nextEventMatchingMask:untilDate:[NSDate distantPast] inMode:NSDefaultRunLoopMode dequeue:YES` + `sendEvent:` + `updateWindows`),
 * wrapped in a native `@autoreleasepool` (counterpart to `pumpWin32Messages` in `@node-ctypes/windows`).
 *
 * Returns the number of dispatched AppKit events.
 */
export function pumpAppKitEvents(maxEvents = 256): number {
  if (process.platform !== "darwin") return 0;
  return withAutoreleasePool(() => {
    drainActiveThreadSafeBlocks();
    const cls = requireObjCClass("NSApplication", "AppKit");
    const sendShared = getMsgSend("id:", c_void_p, []);
    const appAddr = sendShared(cls, sel("sharedApplication")) as bigint | null;
    if (!appAddr) return 0;

    const mode = nsDefaultRunLoopMode();
    const untilDate = nsDistantPast();
    const sendNext = getMsgSend("id:QididB", c_void_p, [c_ulong, c_void_p, c_void_p, ObjCBoolCType]);
    const sendEvent = getMsgSend("v:id", c_void, [c_void_p]);
    const sendUpdate = getMsgSend("v:", c_void, []);
    const selNext = sel("nextEventMatchingMask:untilDate:inMode:dequeue:");
    const selSend = sel("sendEvent:");

    let count = 0;
    while (count < maxEvents) {
      const ev = sendNext(appAddr, selNext, NSEventMaskAny, untilDate, mode, toObjCBool(true)) as bigint | null;
      if (!ev || ev === 0n) break;
      sendEvent(appAddr, selSend, ev);
      count += 1;
    }
    // Always run `updateWindows` so UI mutations driven by Node.js Promises/timers refresh cleanly even without input events.
    sendUpdate(appAddr, sel("updateWindows"));
    return count;
  });
}

/** Options for {@link startAppKitEventLoop}. */
export interface AppKitEventLoopOptions {
  /** Active frame polling interval in milliseconds when events are flowing (default `8` ms / ~120 Hz). */
  readonly activeIntervalMs?: number;
  /** Base idle polling interval in milliseconds when no UI events are pending (default `16` ms). */
  readonly idleIntervalMs?: number;
  /** Maximum adaptive idle backoff interval in milliseconds during prolonged inactivity (default `50` ms). */
  readonly maxIdleIntervalMs?: number;
  /** Activation policy applied automatically before launching (default `NSApplicationActivationPolicy.Regular`). */
  readonly activationPolicy?: number;
  /** Bring the Node.js AppKit app to the foreground on launch (default `true`). */
  readonly activateIgnoringOtherApps?: boolean;
}

/** Handle returned by {@link startAppKitEventLoop}. */
export interface AppKitEventLoopHandle extends Disposable {
  readonly app: ObjCObject;
  stop(): void;
}

/**
 * Start a cooperative, non-blocking AppKit event loop interleaved with Node.js's libuv event loop
 * (counterpart to `startWin32MessageLoop` in `@node-ctypes/windows`).
 *
 * - Installs a `CFRunLoopObserver` on `kCFRunLoopCommonModes` so nested AppKit modal/menu-tracking loops
 *   continue draining background GCD `ThreadSafeCallback` blocks without deadlocking.
 * - Uses `try / finally` timer rescheduling and adaptive idle backoff so unhandled callback errors never
 *   kill the event loop and idle windows consume minimal CPU.
 */
export function startAppKitEventLoop(options: AppKitEventLoopOptions = {}): AppKitEventLoopHandle {
  const activeMs = Math.max(1, options.activeIntervalMs ?? 8);
  const baseIdleMs = Math.max(activeMs, options.idleIntervalMs ?? 16);
  const maxIdleMs = Math.max(baseIdleMs, options.maxIdleIntervalMs ?? 50);
  const policy = options.activationPolicy ?? NSApplicationActivationPolicy.Regular;
  const shouldActivate = options.activateIgnoringOtherApps ?? true;

  const app = sharedNSApplication();
  withAutoreleasePool(() => {
    const sendPolicy = getMsgSend("B:l", ObjCBoolCType, [NSIntegerCType]);
    sendPolicy(app.address, sel("setActivationPolicy:"), policy);

    const sendBool = getMsgSend("B:", ObjCBoolCType, []);
    if (!fromObjCBool(sendBool(app.address, sel("isRunning")))) {
      const sendFinish = getMsgSend("v:", c_void, []);
      sendFinish(app.address, sel("finishLaunching"));
    }

    if (shouldActivate) {
      const sendAct = getMsgSend("v:B", c_void, [ObjCBoolCType]);
      sendAct(app.address, sel("activateIgnoringOtherApps:"), toObjCBool(true));
    }
  });

  const modalObserver = installModalThreadSafeBlockObserver();
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let idleStreak = 0;

  const tick = (): void => {
    if (stopped) return;
    let dispatched = 0;
    try {
      dispatched = pumpAppKitEvents();
    } finally {
      if (!stopped) {
        if (dispatched > 0) {
          idleStreak = 0;
          timer = setTimeout(tick, activeMs);
        } else {
          idleStreak = Math.min(8, idleStreak + 1);
          const nextDelay = Math.min(maxIdleMs, baseIdleMs + idleStreak * 4);
          timer = setTimeout(tick, nextDelay);
        }
      }
    }
  };

  timer = setTimeout(tick, activeMs);

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    modalObserver?.release();
    app.dispose();
  };

  return {
    app,
    stop,
    [Symbol.dispose]: stop,
  };
}

let ActionTargetClass: (new () => ObjCObject) | null = null;
const actionHandlers = new Map<bigint, (sender: ObjCObject | null) => void>();

function getActionTargetClass(): new () => ObjCObject {
  if (ActionTargetClass) return ActionTargetClass;
  ActionTargetClass = defineObjCClass({
    name: "NodeMacOSActionTarget",
    methods: {
      "invokeAction:": {
        returns: c_void,
        args: [c_void_p],
        impl(this: ObjCObject, senderAddr: bigint | null) {
          const fn = actionHandlers.get(this.address);
          if (fn) {
            const sender = senderAddr && senderAddr !== 0n ? ObjCObject.fromAddress(senderAddr, { retain: true }) : null;
            try {
              fn(sender);
            } finally {
              sender?.dispose();
            }
          }
        },
      },
      dealloc: {
        returns: c_void,
        args: [],
        impl(this: ObjCObject) {
          actionHandlers.delete(this.address);
        },
      },
    },
  }) as unknown as new () => ObjCObject;
  return ActionTargetClass!;
}

/**
 * Wire a JavaScript callback as the Cocoa Target-Action handler (`target` + `action = sel("invokeAction:")`)
 * on an `NSControl` / `NSButton` / `NSMenuItem`.
 *
 * - Attaches the action target to `controlOrItem` via `objc_setAssociatedObject`, so re-binding the same
 *   control or deallocating the control automatically releases the previous target with zero leaks.
 * - Clears `setTarget:nil` and `setAction:NULL` on `[Symbol.dispose]()` if the control is still alive,
 *   preventing dangling `assign` target pointers.
 * - Note: The `sender` wrapper passed to `handler(sender)` is scoped to the synchronous callback invocation
 *   and disposed on return; call `sender.as(TargetClass)` if you need to retain it across an `await`.
 */
export function bindControlAction(
  controlOrItem: ObjCObject | bigint,
  handler: (sender: ObjCObject | null) => void,
): Disposable {
  const ctrlAddr = controlOrItem instanceof ObjCObject ? controlOrItem.address : controlOrItem;
  if (!ctrlAddr || ctrlAddr === 0n) {
    throw new TypeError("bindControlAction requires a live non-null Objective-C control or menu item");
  }

  const Cls = getActionTargetClass();
  const target = new Cls();
  const targetAddr = target.address;
  actionHandlers.set(targetAddr, handler);

  const assocKey = getActionTargetAssocKey();
  objcSetAssociatedObject(ctrlAddr, assocKey, targetAddr, OBJC_ASSOCIATION_RETAIN_NONATOMIC);

  const sendSetTarget = getMsgSend("v:id", c_void, [c_void_p]);
  const sendSetAction = getMsgSend("v:sel", c_void, [c_void_p]);
  sendSetTarget(ctrlAddr, sel("setTarget:"), targetAddr);
  sendSetAction(ctrlAddr, sel("setAction:"), sel("invokeAction:"));

  // Transfer sole retain ownership of `target` to the control's associated object slot so control dealloc frees it!
  target.dispose();

  const weakCtrl = new ObjCWeakRef(ctrlAddr, ObjCObject);
  let disposed = false;
  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    actionHandlers.delete(targetAddr);
    using liveCtrl = weakCtrl.resolve();
    weakCtrl.dispose();
    if (liveCtrl) {
      const sendGetTarget = getMsgSend("id:", c_void_p, []);
      const curTarget = sendGetTarget(liveCtrl.address, sel("target")) as bigint | null;
      if (curTarget === targetAddr) {
        sendSetTarget(liveCtrl.address, sel("setTarget:"), null);
        sendSetAction(liveCtrl.address, sel("setAction:"), null);
        objcSetAssociatedObject(liveCtrl.address, assocKey, null, OBJC_ASSOCIATION_RETAIN_NONATOMIC);
      }
    }
  };
  return { [Symbol.dispose]: dispose };
}
