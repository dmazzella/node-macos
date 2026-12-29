# Examples

All examples use zero-config `--scan` projections generated directly from `MacOSX.sdk`.

Generate projections once (for all examples, or a single example/group):

```sh
npm run examples:gen
# Or a single example:
npm run examples:gen -- objc/touch-id
```

Then run any example directly on Node.js 24+ (native TypeScript execution):

## C & CoreFoundation (`examples/c/`)

- **[`examples/c/system-info/index.ts`](./c/system-info/index.ts)** — Host, CPU, RAM, uptime (`NSProcessInfo`) and primary display resolution & bounds (`CoreGraphics` `CGMainDisplayID.async()`, `CGDisplayBounds` `CGRect`).
- **[`examples/c/coregraphics-imageio/index.ts`](./c/coregraphics-imageio/index.ts)** — Offscreen RGBA `CGBitmapContext` vector rendering, anti-aliased `CoreText` typography (`CTFontCreateWithName`, `CTLineDraw`), and PNG file export via `ImageIO` (`CGImageDestination`).
- **[`examples/c/accessibility/index.ts`](./c/accessibility/index.ts)** — macOS Accessibility (`ApplicationServices` `AXUIElement`) frontmost app & window inspection.

## Objective-C Frameworks (`examples/objc/`)

- **[`examples/objc/touch-id/index.ts`](./objc/touch-id/index.ts)** — `LocalAuthentication` (`LAContext`) Touch ID / Apple Watch / passcode availability check and `--verify` interactive biometric sheet via `evaluatePolicyLocalizedReasonAsync`.
- **[`examples/objc/vision-ocr/index.ts`](./objc/vision-ocr/index.ts)** — Native Apple Silicon OCR (`Vision` `VNImageRequestHandler` + `VNRecognizeTextRequest`) printing recognized lines, confidence scores, and bounding boxes on any image.
- **[`examples/objc/notifications/index.ts`](./objc/notifications/index.ts)** — `UserNotifications` (`UNMutableNotificationContent`, `UNNotificationRequest`, `UNUserNotificationCenter` `*Async` projections).
- **[`examples/objc/bluetooth-scan/index.ts`](./objc/bluetooth-scan/index.ts)** — Bluetooth Low Energy peripheral scanner (`CoreBluetooth` `CBCentralManager` + dynamic `CBCentralManagerDelegate` via `implementObjCProtocol`).

## AppKit Native UI (`examples/appkit/`)

- **[`examples/appkit/hello/index.ts`](./appkit/hello/index.ts)** — Native macOS `NSWindow` with `NSStackView`, `NSTextField`, `NSButton` click handlers (`bindControlAction`), and cooperative `startAppKitEventLoop`.
- **[`examples/appkit/async/index.ts`](./appkit/async/index.ts)** — AppKit window driving an `NSProgressIndicator` from live Node.js `async/await` timers & `AbortController` cancellation without blocking UI interaction.
- **[`examples/appkit/gallery/index.ts`](./appkit/gallery/index.ts)** — Full 4-page AppKit Controls Gallery (`Basic Input`, `Text & Numbers`, `Status, Lists & Canvas`, `Date, Time & Color`) featuring an `NSVisualEffectView` Vibrancy sidebar with SF Symbols, live `Auto / Light / Dark` `NSAppearance` switching, persistent Status `InfoBar`, sheet modal `NSAlert` (`beginSheetModalForWindowAsync`), `NSLevelIndicator` star rating & capacity gauges, `NSSearchField` + `NSComboBox` + `NSMutableAttributedString`, 2-column `NSTableView` (`NSTableViewDataSource` / `NSTableViewDelegate`), synchronized `NSDatePicker` calendar/clock, `NSColorWell` alpha swatch, and custom ES6 `NSView` subclasses (`FlippedDocumentView`, `WaveformView`, `ColorSwatchView`).
