/**
 * Minimal AppKit Hello World window — pure TypeScript counterpart to
 * `@node-ctypes/windows` `examples/winui3/hello`.
 *
 * Demonstrates:
 *   - Generated `AppKit` & `CoreGraphics` projections (`NSWindow`, `NSStackView`, `NSButton`, `NSTextField`)
 *   - JavaScript click handlers via `bindControlAction`
 *   - Cooperative non-blocking `startAppKitEventLoop` + clean exit on `windowWillClose:`
 *
 * Generate projections once:
 *   npm run examples:gen -- appkit/hello
 *
 * Run:
 *   node examples/appkit/hello/index.ts
 */
import { bindControlAction, ctypes, implementObjCProtocol, startAppKitEventLoop } from "@node-ctypes/macos";
import {
  NSBackingStoreType,
  NSButton,
  NSLayoutAttribute,
  NSStackView,
  NSTextField,
  NSUserInterfaceLayoutOrientation,
  NSWindow,
  NSWindowStyleMask,
} from "./generated/AppKit.ts";
import { CGPoint, CGRect, CGSize } from "./generated/CoreGraphics.ts";

const loop = startAppKitEventLoop();

const style =
  NSWindowStyleMask.NSWindowStyleMaskTitled |
  NSWindowStyleMask.NSWindowStyleMaskClosable |
  NSWindowStyleMask.NSWindowStyleMaskMiniaturizable |
  NSWindowStyleMask.NSWindowStyleMaskResizable;

const frame = new CGRect({
  origin: new CGPoint({ x: 0, y: 0 }),
  size: new CGSize({ width: 420, height: 220 }),
});

const window = NSWindow.initWithContentRectStyleMaskBackingDefer(
  frame,
  style,
  NSBackingStoreType.NSBackingStoreBuffered,
  false,
);
window.title = "Hello AppKit — @node-ctypes/macos";
window.releasedWhenClosed = false;

let clicks = 0;
const label = NSTextField.labelWithString("Welcome to pure-TypeScript AppKit on Node.js!");
const clickBtn = NSButton.buttonWithTitleTargetAction("Click me", null, 0n);
const exitBtn = NSButton.buttonWithTitleTargetAction("Exit", null, 0n);

const act1 = bindControlAction(clickBtn, () => {
  clicks += 1;
  label.stringValue = `Hello, world! Clicked ${clicks} time${clicks === 1 ? "" : "s"}.`;
  console.log(label.stringValue);
});

const act2 = bindControlAction(exitBtn, () => {
  window.close();
});

const stack = NSStackView.stackViewWithViews([label, clickBtn, exitBtn]);
stack.orientation = NSUserInterfaceLayoutOrientation.NSUserInterfaceLayoutOrientationVertical;
stack.alignment = NSLayoutAttribute.NSLayoutAttributeCenterX;
stack.spacing = 14;

window.contentView = stack;
window.center();

const winDelegate = implementObjCProtocol(["NSWindowDelegate"], {
  "windowWillClose:": {
    returns: ctypes.c_void,
    args: [ctypes.c_void_p],
    impl() {
      loop.stop();
      setImmediate(() => {
        act1[Symbol.dispose]();
        act2[Symbol.dispose]();
        window.delegate = null;
        winDelegate.dispose();
        window.dispose();
      });
    },
  },
});
window.delegate = winDelegate;
window.makeKeyAndOrderFront(null);
