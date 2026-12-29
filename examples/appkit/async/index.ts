/**
 * Cooperative Async AppKit + Node.js Event Loop — counterpart to
 * `@node-ctypes/windows` `examples/winui3/async`.
 *
 * Runs genuine Node.js `async/await` jobs (timers, Promises, `AbortController`)
 * updating an AppKit `NSProgressIndicator` and `NSTextField` live at 60 fps
 * without ever blocking the macOS UI thread.
 *
 * Generate projections once:
 *   npm run examples:gen -- appkit/async
 *
 * Run:
 *   node examples/appkit/async/index.ts
 */
import { setTimeout as delay } from "node:timers/promises";
import { bindControlAction, ctypes, implementObjCProtocol, startAppKitEventLoop } from "@node-ctypes/macos";
import {
  NSBackingStoreType,
  NSButton,
  NSLayoutAttribute,
  NSProgressIndicator,
  NSProgressIndicatorStyle,
  NSStackView,
  NSTextField,
  NSUserInterfaceLayoutOrientation,
  NSWindow,
  NSWindowStyleMask,
} from "./generated/AppKit.ts";
import { CGPoint, CGRect, CGSize } from "./generated/CoreGraphics.ts";

const loop = startAppKitEventLoop();

const window = NSWindow.initWithContentRectStyleMaskBackingDefer(
  new CGRect({ origin: new CGPoint({ x: 0, y: 0 }), size: new CGSize({ width: 460, height: 240 }) }),
  NSWindowStyleMask.NSWindowStyleMaskTitled |
    NSWindowStyleMask.NSWindowStyleMaskClosable |
    NSWindowStyleMask.NSWindowStyleMaskResizable,
  NSBackingStoreType.NSBackingStoreBuffered,
  false,
);
window.title = "Async AppKit + Node.js Promises";
window.releasedWhenClosed = false;

const statusLabel = NSTextField.labelWithString("Idle — click Start Async Job to run a Node.js Promise workflow.");
const progress = new NSProgressIndicator();
progress.style = NSProgressIndicatorStyle.NSProgressIndicatorStyleBar;
progress.indeterminate = false;
progress.minValue = 0;
progress.maxValue = 100;
progress.doubleValue = 0;

const startBtn = NSButton.buttonWithTitleTargetAction("Start Async Job", null, 0n);
const cancelBtn = NSButton.buttonWithTitleTargetAction("Cancel", null, 0n);
cancelBtn.enabled = false;

let abortCtrl: AbortController | null = null;

const startAction = bindControlAction(startBtn, () => {
  if (abortCtrl) return;
  abortCtrl = new AbortController();
  const { signal } = abortCtrl;
  startBtn.enabled = false;
  cancelBtn.enabled = true;

  void (async () => {
    try {
      for (let pct = 0; pct <= 100; pct += 5) {
        statusLabel.stringValue = `Running async Node.js step… ${pct}%`;
        progress.doubleValue = pct;
        await delay(60, undefined, { signal });
      }
      statusLabel.stringValue = "Completed 100% asynchronously on Node.js!";
    } catch {
      statusLabel.stringValue = `Cancelled at ${Math.round(progress.doubleValue)}%.`;
    } finally {
      abortCtrl = null;
      startBtn.enabled = true;
      cancelBtn.enabled = false;
    }
  })();
});

const cancelAction = bindControlAction(cancelBtn, () => {
  abortCtrl?.abort();
});

const row = NSStackView.stackViewWithViews([startBtn, cancelBtn]);
row.orientation = NSUserInterfaceLayoutOrientation.NSUserInterfaceLayoutOrientationHorizontal;
row.spacing = 12;

const root = NSStackView.stackViewWithViews([statusLabel, progress, row]);
root.orientation = NSUserInterfaceLayoutOrientation.NSUserInterfaceLayoutOrientationVertical;
root.alignment = NSLayoutAttribute.NSLayoutAttributeCenterX;
root.spacing = 16;

window.contentView = root;
window.center();

const winDelegate = implementObjCProtocol(["NSWindowDelegate"], {
  "windowWillClose:": {
    returns: ctypes.c_void,
    args: [ctypes.c_void_p],
    impl() {
      abortCtrl?.abort();
      loop.stop();
      setImmediate(() => {
        startAction[Symbol.dispose]();
        cancelAction[Symbol.dispose]();
        window.delegate = null;
        winDelegate.dispose();
        window.dispose();
      });
    },
  },
});
window.delegate = winDelegate;
window.makeKeyAndOrderFront(null);
