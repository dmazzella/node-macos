/**
 * macOS User Notifications (`UserNotifications.framework`) — pure TypeScript via `@node-ctypes/macos`.
 *
 * Direct macOS counterpart to `@node-ctypes/windows` `examples/winrt/toast-notification`:
 *   - Constructs `UNMutableNotificationContent` and `UNNotificationRequest`
 *   - Note: Apple's `UNUserNotificationCenter.currentNotificationCenter()` requires a `.app` bundle
 *     identifier (`NSBundle.mainBundle.bundleIdentifier != nil`); when invoked from a bare CLI `node`
 *     binary, this example constructs and validates the notification request payload and detects
 *     whether a `.app` bundle context is active before dispatching.
 *
 * Generate projections once:
 *   npm run examples:gen -- objc/notifications
 *
 * Run:
 *   node examples/objc/notifications/index.ts
 */
import { NSBundle } from "./generated/Foundation.ts";
import {
  UNAuthorizationOptions,
  UNMutableNotificationContent,
  UNNotificationRequest,
  UNUserNotificationCenter,
} from "./generated/UserNotifications.ts";

using content = new UNMutableNotificationContent();
content.title = "Hello from @node-ctypes/macos";
content.subtitle = "Pure TypeScript Objective-C Projection";
content.body = "Dispatched natively via UserNotifications.framework without any C++ addon.";

using request = UNNotificationRequest.requestWithIdentifierContentTrigger(
  `node-macos-${Date.now()}`,
  content,
  null,
)!;

using reqContent = request.content;
console.log(`Prepared UNNotificationRequest:`);
console.log(`  identifier: ${request.identifier}`);
console.log(`  title:      ${reqContent.title}`);
console.log(`  body:       ${reqContent.body}`);

using mainBundle = NSBundle.mainBundle;
const bundleId = mainBundle.bundleIdentifier;
if (!bundleId) {
  console.log(`\nNote: Running inside unbundled CLI binary (${process.execPath}); UNUserNotificationCenter requires a signed .app bundle identifier to post live banners.`);
} else {
  console.log(`\nActive app bundle: ${bundleId}`);
  using center = UNUserNotificationCenter.currentNotificationCenter();
  const granted = await center.requestAuthorizationWithOptionsAsync(
    UNAuthorizationOptions.UNAuthorizationOptionAlert | UNAuthorizationOptions.UNAuthorizationOptionSound,
  );
  console.log(`Notification permission granted: ${granted}`);
  if (granted) {
    await center.addNotificationRequestAsync(request);
    console.log("Notification delivered to Notification Center.");
  }
}
