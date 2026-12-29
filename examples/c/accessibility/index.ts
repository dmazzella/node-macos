/**
 * macOS Accessibility UI Automation (`AXUIElement`) — pure TypeScript via `@node-ctypes/macos`.
 *
 * Counterpart to `@node-ctypes/windows` `examples/win32/uiautomation`:
 *   - Inspects process Accessibility trust (`AXIsProcessTrusted`)
 *   - Reads menu-bar / focused application attributes through `ApplicationServices`
 *
 * Generate projections once:
 *   npm run examples:gen -- c/accessibility
 *
 * Run:
 *   node examples/c/accessibility/index.ts
 */
import { ctypes } from "@node-ctypes/macos";
import { CFType } from "@node-ctypes/macos/cf";
import {
  AXError,
  AXIsProcessTrusted,
  AXUIElementCopyAttributeNames,
  AXUIElementCopyAttributeValue,
  AXUIElementCreateApplication,
  AXUIElementCreateSystemWide,
  kAXFocusedApplicationAttribute,
  kAXRoleAttribute,
  kAXTitleAttribute,
} from "./generated/ApplicationServices.ts";
import { NSWorkspace } from "./generated/AppKit.ts";

const trusted = AXIsProcessTrusted();
console.log(`Accessibility permission trusted: ${trusted}`);

using sysWide = AXUIElementCreateSystemWide();
if (!sysWide) throw new Error("AXUIElementCreateSystemWide returned NULL");

// List running foreground GUI apps from NSWorkspace and query AX attributes on frontmost app
using workspace = NSWorkspace.sharedWorkspace!;
using frontApp = workspace.frontmostApplication;
if (frontApp) {
  const pid = frontApp.processIdentifier;
  console.log(`Frontmost app: ${frontApp.localizedName} (bundle: ${frontApp.bundleIdentifier}, PID=${pid})`);

  using appEl = AXUIElementCreateApplication(pid);
  if (appEl) {
    const namesOut = new ctypes.c_void_p(0);
    const rc = AXUIElementCopyAttributeNames(appEl, ctypes.byref(namesOut));
    if (rc === AXError.kAXErrorSuccess && namesOut.value) {
      using namesArr = CFType.adopt(BigInt(namesOut.value))!;
      console.log(`AX attributes (${(namesArr.toJS() as string[]).length}):`, (namesArr.toJS() as string[]).slice(0, 10).join(", "));
    } else {
      console.log(`AXUIElementCopyAttributeNames returned AXError=${rc} (grant Accessibility permission in System Settings to inspect live windows)`);
    }

    for (const [label, attr] of [
      ["AXRole", kAXRoleAttribute],
      ["AXTitle", kAXTitleAttribute],
    ] as const) {
      const valOut = new ctypes.c_void_p(0);
      if (AXUIElementCopyAttributeValue(appEl, attr, ctypes.byref(valOut)) === AXError.kAXErrorSuccess && valOut.value) {
        using val = CFType.adopt(BigInt(valOut.value))!;
        console.log(`  ${label}: ${String(val.toJS())}`);
      }
    }
  }
}

const focusedOut = new ctypes.c_void_p(0);
if (AXUIElementCopyAttributeValue(sysWide, kAXFocusedApplicationAttribute, ctypes.byref(focusedOut)) === AXError.kAXErrorSuccess && focusedOut.value) {
  using focused = CFType.adopt(BigInt(focusedOut.value))!;
  console.log(`System-wide focused AX element: ${focused.description}`);
}
