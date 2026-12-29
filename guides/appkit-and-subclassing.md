# AppKit UI and ES6 Subclassing

## Cooperative Non-Blocking Event Loop

Calling `-[NSApplication run]` directly blocks the main thread and freezes Node.js timers, `fetch`, file I/O, and Promises. Instead, `startAppKitEventLoop()` pumps pending AppKit `NSEvent`s (`nextEventMatchingMask:untilDate:nil inMode:NSDefaultRunLoopMode dequeue:YES` → `sendEvent:` → `updateWindows`) inside `@autoreleasepool` frames interleaved with Node.js's libuv event loop:

```ts
import { bindControlAction, startAppKitEventLoop } from "@node-ctypes/macos";

const loop = startAppKitEventLoop();
// Create NSWindow, controls, async timers, fetch calls...
```

Use `bindControlAction(button, (sender) => { ... })` to attach a JavaScript callback to any `NSControl`, `NSButton`, `NSSlider`, or `NSMenuItem`.

> **Note:** The `sender` wrapper passed to `bindControlAction`'s callback is scoped to the synchronous invocation and disposed when the callback returns. If an `async` handler needs `sender` after an `await`, retain an independent typed handle first (e.g. `using btn = sender?.as(NSButton)`).

## Direct ES6 Subclassing & `super`

Subclass any projected Objective-C class (`NSView`, `NSControl`, `NSWindowController`, ...) using standard TypeScript ES6 `class ... extends ...` syntax. Overridden methods matching the projected base class are registered automatically with `objc_allocateClassPair` + `class_addMethod`, and `super.<method>(...)` dispatches through `objc_msgSendSuper`:

```ts
class WaveformView extends NSView {
  amplitude = 0.75;

  override drawRect(dirtyRect: CGRect): void {
    super.drawRect(dirtyRect);
    // Custom AppKit / CoreGraphics drawing...
  }
}

const view = WaveformView.initWithFrame(rect);
```

## Implementing Delegates & Protocols

Use `implementObjCProtocol` or `defineObjCClass` for Cocoa delegates (`NSWindowDelegate`, `NSApplicationDelegate`, `CBCentralManagerDelegate`, ...):

```ts
const winDelegate = implementObjCProtocol(["NSWindowDelegate"], {
  "windowWillClose:": {
    returns: ctypes.c_void,
    args: [ctypes.c_void_p],
    impl() {
      loop.stop();
    },
  },
});
window.delegate = winDelegate;
```
