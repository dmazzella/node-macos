/**
 * AppKit Controls Gallery — comprehensive single-file TypeScript showcase using
 * generated `@node-ctypes/macos` projections (`./generated/*.ts`).
 *
 * Direct macOS counterpart to `@node-ctypes/windows` `examples/winui3/gallery`:
 *   - 1040x740 native AppKit window with `NSVisualEffectView` Sidebar vibrancy
 *     (the macOS counterpart to WinUI 3 `NavigationView` + `MicaBackdrop`)
 *   - Live System / Light / Dark Aqua appearance switcher + Retina backing-scale readout
 *   - 4 scrollable pages (`Basic Input`, `Text & Numbers`, `Status, Lists & Canvas`, `Date, Time & Color`):
 *       1. Accent, Standard, Toggle, Hold-Repeat, Pull-Down `NSPopUpButton` menu, `NSSegmentedControl`,
 *          async Window Sheet `NSAlert` (`beginSheetModalForWindowAsync`), CheckBoxes, RadioButtons,
 *          `NSSwitch`, `NSSlider`, `NSProgressIndicator`, 5-Star Rating & Capacity `NSLevelIndicator`s
 *       2. Live `NSTextField` (`controlTextDidChange:`), `NSSecureTextField`, `NSStepper` + Number box,
 *          `NSSearchField`, `NSComboBox`, and rich `NSMutableAttributedString` typography
 *       3. Spinning & indeterminate `NSProgressIndicator`s, Disclosure Expander, 2-column `NSTableView`
 *          backed by a TypeScript `NSTableViewDataSource` + `NSTableViewDelegate`, and a custom ES6
 *          `class WaveformView extends NSView` overriding `drawRect:` with `super.drawRect:`
 *       4. Synchronized textual & graphical Calendar/Analog-Clock `NSDatePicker`s and `NSColorWell`
 *          with a custom `ColorSwatchView extends NSView` live hex/sRGB readout
 *   - Persistent Status `InfoBar` footer with tinted SF Symbol severity badges
 *
 * Generate projections once via CLI:
 *   npm run examples:gen -- appkit/gallery
 *
 * Run interactively:
 *   node examples/appkit/gallery/index.ts
 */
import { EXTERNAL_BUFFERS } from "node-ctypes";
import {
  bindControlAction,
  ctypes,
  implementObjCProtocol,
  ObjCObject,
  startAppKitEventLoop,
} from "@node-ctypes/macos";
import {
  NSAlert,
  NSAlertStyle,
  NSAppearance,
  NSBackingStoreType,
  NSBezelStyle,
  NSBezierPath,
  NSBox,
  NSBoxType,
  NSButton,
  NSButtonType,
  NSColor,
  NSColorPanel,
  NSColorSpace,
  NSColorWell,
  NSComboBox,
  NSCellImagePosition,
  NSDatePicker,
  NSDatePickerElementFlags,
  NSDatePickerStyle,
  NSFont,
  NSImage,
  NSImageView,
  NSLayoutAttribute,
  NSLevelIndicator,
  NSLevelIndicatorStyle,
  NSMenu,
  NSMenuItem,
  NSPopUpButton,
  NSProgressIndicator,
  NSProgressIndicatorStyle,
  NSScrollView,
  NSSearchField,
  NSSecureTextField,
  NSSegmentedControl,
  NSSegmentSwitchTracking,
  NSSlider,
  NSStackView,
  NSStepper,
  NSSwitch,
  NSTableColumn,
  NSTableView,
  NSTextAlignment,
  NSTextField,
  NSTitlePosition,
  NSUserInterfaceLayoutOrientation,
  NSView,
  NSVisualEffectBlendingMode,
  NSVisualEffectMaterial,
  NSVisualEffectState,
  NSVisualEffectView,
  NSWindow,
  NSWindowStyleMask,
  NSWorkspace,
} from "./generated/AppKit.ts";
import { CGPoint, CGRect, CGSize } from "./generated/CoreGraphics.ts";
import {
  NSDateFormatter,
  NSDateFormatterStyle,
  NSMutableAttributedString,
  NSRange,
} from "./generated/Foundation.ts";

const makeRect = (x: number, y: number, width: number, height: number): CGRect =>
  new CGRect({ origin: new CGPoint({ x, y }), size: new CGSize({ width, height }) });

const makeSize = (width: number, height: number): CGSize => new CGSize({ width, height });

const NSControlStateValueOff = 0;
const NSControlStateValueOn = 1;

type StatusSeverity = "info" | "success" | "warning";

const disposables: Disposable[] = [];
function track<T extends Disposable>(d: T): T {
  disposables.push(d);
  return d;
}

function wire(control: ObjCObject, handler: () => void): void {
  track(bindControlAction(control, () => handler()));
}

function sfSymbol(name: string, accessibility = name): NSImage | null {
  return NSImage.imageWithSystemSymbolNameAccessibilityDescription(name, accessibility);
}

// ============================================================================
// Custom ES6 NSView Subclasses (Flipped Scroll Document, Waveform, Color Swatch)
// ============================================================================

class FlippedDocumentView extends NSView {
  override get flipped(): boolean {
    return true;
  }
}

class WaveformView extends NSView {
  amplitude = 0.65;
  phase = 0;
  paused = false;
  harmonics: number[] = Array.from({ length: 28 }, (_, i) => 0.55 + 0.45 * Math.cos(i * 0.45));

  randomize(): void {
    this.harmonics = this.harmonics.map(() => 0.3 + Math.random() * 0.7);
    this.needsDisplay = true;
  }

  override drawRect(dirtyRect: CGRect): void {
    super.drawRect(dirtyRect);
    const b = this.bounds;
    using bg = NSColor.colorWithSRGBRedGreenBlueAlpha(0.08, 0.11, 0.18, 1.0);
    bg.setFill();
    using card = NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(b, 8, 8);
    card.fill();

    const bars = this.harmonics.length;
    const padX = 14;
    const padY = 12;
    const availW = Math.max(60, b.size.width - padX * 2);
    const step = availW / bars;
    const barW = Math.max(3, step * 0.66);

    for (let i = 0; i < bars; i++) {
      const wave = 0.5 + 0.5 * Math.sin(this.phase + i * 0.34);
      const norm = Math.min(1, this.amplitude * this.harmonics[i] * (0.25 + 0.75 * wave));
      const h = Math.max(5, (b.size.height - padY * 2) * norm);
      using barColor = NSColor.colorWithSRGBRedGreenBlueAlpha(
        0.2 + 0.25 * norm,
        0.55 + 0.3 * (1 - i / bars),
        0.98,
        0.92,
      );
      barColor.setFill();
      using barPath = NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(
        makeRect(padX + i * step, padY, barW, h),
        2.5,
        2.5,
      );
      barPath.fill();
    }
  }
}

class ColorSwatchView extends NSView {
  rgba: [number, number, number, number] = [0.16, 0.48, 0.96, 1.0];

  override drawRect(dirtyRect: CGRect): void {
    super.drawRect(dirtyRect);
    const b = this.bounds;
    // Draw subtle checkerboard behind alpha colors
    using light = NSColor.colorWithSRGBRedGreenBlueAlpha(0.88, 0.88, 0.9, 1.0);
    using dark = NSColor.colorWithSRGBRedGreenBlueAlpha(0.7, 0.7, 0.73, 1.0);
    light.setFill();
    using clip = NSBezierPath.bezierPathWithRoundedRectXRadiusYRadius(b, 8, 8);
    clip.fill();

    const cell = 10;
    dark.setFill();
    for (let y = 4; y < b.size.height - 4; y += cell) {
      for (let x = 4; x < b.size.width - 4; x += cell) {
        if ((Math.floor(x / cell) + Math.floor(y / cell)) % 2 === 1) {
          NSBezierPath.fillRect(makeRect(x, y, Math.min(cell, b.size.width - 4 - x), Math.min(cell, b.size.height - 4 - y)));
        }
      }
    }

    const [r, g, bl, a] = this.rgba;
    using overlay = NSColor.colorWithSRGBRedGreenBlueAlpha(r, g, bl, a);
    overlay.setFill();
    clip.fill();

    using stroke = NSColor.separatorColor;
    stroke.setStroke();
    clip.lineWidth = 1;
    clip.stroke();
  }
}

// ============================================================================
// UI Layout Builders (Auto Layout StackViews, Cards, Scrollable Pages)
// ============================================================================

function vStack(views: readonly NSView[], spacing = 10, alignment: number = NSLayoutAttribute.NSLayoutAttributeLeading): NSStackView {
  const s = NSStackView.stackViewWithViews(views);
  s.orientation = NSUserInterfaceLayoutOrientation.NSUserInterfaceLayoutOrientationVertical;
  s.alignment = alignment;
  s.spacing = spacing;
  s.translatesAutoresizingMaskIntoConstraints = false;
  return s;
}

function hStack(views: readonly NSView[], spacing = 10, alignment: number = NSLayoutAttribute.NSLayoutAttributeCenterY): NSStackView {
  const s = NSStackView.stackViewWithViews(views);
  s.orientation = NSUserInterfaceLayoutOrientation.NSUserInterfaceLayoutOrientationHorizontal;
  s.alignment = alignment;
  s.spacing = spacing;
  s.translatesAutoresizingMaskIntoConstraints = false;
  return s;
}

function sectionTitle(text: string, size = 14, weight = 0.3): NSTextField {
  const lbl = NSTextField.labelWithString(text);
  lbl.font = NSFont.systemFontOfSizeWeight(size, weight);
  lbl.textColor = NSColor.labelColor;
  return lbl;
}

function captionLabel(text: string, size = 12): NSTextField {
  const lbl = NSTextField.wrappingLabelWithString(text);
  lbl.font = NSFont.systemFontOfSize(size);
  lbl.textColor = NSColor.secondaryLabelColor;
  return lbl;
}

function createCard(title: string, children: readonly NSView[]): NSBox {
  const box = new NSBox();
  box.boxType = NSBoxType.NSBoxCustom;
  box.titlePosition = NSTitlePosition.NSNoTitle;
  box.cornerRadius = 10;
  box.borderWidth = 1;
  box.fillColor = NSColor.controlBackgroundColor;
  box.borderColor = NSColor.separatorColor;
  box.contentViewMargins = makeSize(0, 0);
  box.translatesAutoresizingMaskIntoConstraints = false;

  const header = sectionTitle(title, 15, 0.35);
  const inner = vStack([header, ...children], 11);

  box.addSubview(inner);
  inner.topAnchor.constraintEqualToAnchorConstant(box.topAnchor, 14).active = true;
  inner.bottomAnchor.constraintEqualToAnchorConstant(box.bottomAnchor, -14).active = true;
  inner.leadingAnchor.constraintEqualToAnchorConstant(box.leadingAnchor, 16).active = true;
  inner.trailingAnchor.constraintEqualToAnchorConstant(box.trailingAnchor, -16).active = true;

  return box;
}

function createScrollPage(cards: readonly NSBox[]): NSScrollView {
  const scroll = new NSScrollView();
  scroll.hasVerticalScroller = true;
  scroll.hasHorizontalScroller = false;
  scroll.drawsBackground = false;
  scroll.translatesAutoresizingMaskIntoConstraints = false;

  const doc = FlippedDocumentView.initWithFrame(makeRect(0, 0, 760, 600));
  doc.translatesAutoresizingMaskIntoConstraints = false;

  const stack = vStack(cards, 14);
  doc.addSubview(stack);

  stack.topAnchor.constraintEqualToAnchorConstant(doc.topAnchor, 4).active = true;
  stack.bottomAnchor.constraintEqualToAnchorConstant(doc.bottomAnchor, -16).active = true;
  stack.leadingAnchor.constraintEqualToAnchorConstant(doc.leadingAnchor, 2).active = true;
  stack.trailingAnchor.constraintEqualToAnchorConstant(doc.trailingAnchor, -14).active = true;

  for (const card of cards) {
    card.leadingAnchor.constraintEqualToAnchor(stack.leadingAnchor).active = true;
    card.trailingAnchor.constraintEqualToAnchor(stack.trailingAnchor).active = true;
  }

  scroll.documentView = doc;
  const clipView = scroll.contentView;
  doc.leadingAnchor.constraintEqualToAnchor(clipView.leadingAnchor).active = true;
  doc.trailingAnchor.constraintEqualToAnchor(clipView.trailingAnchor).active = true;
  doc.topAnchor.constraintEqualToAnchor(clipView.topAnchor).active = true;

  return scroll;
}

// ============================================================================
// Launch AppKit Cooperative Loop & Main Window
// ============================================================================

const loop = startAppKitEventLoop();

const windowStyle =
  NSWindowStyleMask.NSWindowStyleMaskTitled |
  NSWindowStyleMask.NSWindowStyleMaskClosable |
  NSWindowStyleMask.NSWindowStyleMaskMiniaturizable |
  NSWindowStyleMask.NSWindowStyleMaskResizable;

const window = NSWindow.initWithContentRectStyleMaskBackingDefer(
  makeRect(0, 0, 1040, 740),
  windowStyle,
  NSBackingStoreType.NSBackingStoreBuffered,
  false,
);
window.title = "AppKit Controls Gallery — @node-ctypes/macos";
window.minSize = makeSize(840, 580);
window.releasedWhenClosed = false;

const backingScale = window.backingScaleFactor || 2;

// ============================================================================
// Header & Persistent Status InfoBar Footer
// ============================================================================

const pageTitle = sectionTitle("Basic Input", 24, 0.35);
const runtimeSubtitle = captionLabel(
  `Node ${process.version} (${process.arch}) | Retina ${Math.round(backingScale * 100)}% (${backingScale}x) | EXTERNAL_BUFFERS=${EXTERNAL_BUFFERS} | Native AppKit + Vibrancy`,
  12,
);

const statusIconView = new NSImageView();
statusIconView.translatesAutoresizingMaskIntoConstraints = false;
statusIconView.widthAnchor.constraintEqualToConstant(18).active = true;
statusIconView.heightAnchor.constraintEqualToConstant(18).active = true;

const statusTitleLabel = sectionTitle("Ready", 13, 0.4);
const statusMsgLabel = NSTextField.labelWithString("Interact with any native AppKit control above.");
statusMsgLabel.font = NSFont.systemFontOfSize(13);
statusMsgLabel.textColor = NSColor.secondaryLabelColor;
statusMsgLabel.lineBreakMode = 4; // NSLineBreakByTruncatingTail

const statusBarBox = new NSBox();
statusBarBox.boxType = NSBoxType.NSBoxCustom;
statusBarBox.titlePosition = NSTitlePosition.NSNoTitle;
statusBarBox.cornerRadius = 8;
statusBarBox.borderWidth = 1;
statusBarBox.fillColor = NSColor.controlBackgroundColor;
statusBarBox.borderColor = NSColor.separatorColor;
statusBarBox.contentViewMargins = makeSize(0, 0);
statusBarBox.translatesAutoresizingMaskIntoConstraints = false;

{
  const barRow = hStack([statusIconView, statusTitleLabel, statusMsgLabel], 8);
  statusBarBox.addSubview(barRow);
  barRow.topAnchor.constraintEqualToAnchorConstant(statusBarBox.topAnchor, 10).active = true;
  barRow.bottomAnchor.constraintEqualToAnchorConstant(statusBarBox.bottomAnchor, -10).active = true;
  barRow.leadingAnchor.constraintEqualToAnchorConstant(statusBarBox.leadingAnchor, 14).active = true;
  barRow.trailingAnchor.constraintLessThanOrEqualToAnchorConstant(statusBarBox.trailingAnchor, -14).active = true;
}

function status(title: string, message: string, severity: StatusSeverity = "info"): void {
  const iconName =
    severity === "success"
      ? "checkmark.circle.fill"
      : severity === "warning"
        ? "exclamationmark.triangle.fill"
        : "info.circle.fill";
  using tint =
    severity === "success"
      ? NSColor.systemGreenColor
      : severity === "warning"
        ? NSColor.systemOrangeColor
        : NSColor.systemBlueColor;
  using img = sfSymbol(iconName, severity);
  if (img) statusIconView.image = img;
  statusIconView.contentTintColor = tint;
  statusTitleLabel.stringValue = `${title}:`;
  statusMsgLabel.stringValue = message;
}
status("Ready", "Interact with any native AppKit control above.", "info");

// ============================================================================
// Page 1: Basic Input
// ============================================================================

let accentClicks = 0;
let repeatTicks = 0;

const accentBtn = NSButton.buttonWithTitleTargetAction("Accent Default", null, 0n);
accentBtn.keyEquivalent = "\r";
wire(accentBtn, () => status("Accent Button", `Clicked ${++accentClicks} time(s).`, "success"));

const standardBtn = NSButton.buttonWithTitleTargetAction("Standard Button", null, 0n);
standardBtn.toolTip = "Native AppKit Push Button";
wire(standardBtn, () => status("Standard Button", "Standard push button clicked."));

const toggleBtn = NSButton.buttonWithTitleTargetAction("Toggle Button", null, 0n);
toggleBtn.setButtonType(NSButtonType.NSButtonTypePushOnPushOff);
wire(toggleBtn, () => {
  const isOn = toggleBtn.state === NSControlStateValueOn;
  status("Toggle Button", isOn ? "ON (PushOnPushOff)" : "OFF", isOn ? "success" : "info");
});

const repeatBtn = NSButton.buttonWithTitleTargetAction("Hold RepeatButton", null, 0n);
repeatBtn.continuous = true;
repeatBtn.setPeriodicDelayInterval(0.25, 0.075);
wire(repeatBtn, () => status("Repeat Button", `Continuous fire #${++repeatTicks} while held.`));

// Pull-down NSPopUpButton (counterpart to DropDownButton + MenuFlyout)
const menuObj = track(new NSMenu());
menuObj.autoenablesItems = false;

const titleItem = track(new NSMenuItem());
titleItem.title = "DropDown Menu";
menuObj.addItem(titleItem);

const itemNew = menuObj.addItemWithTitleActionKeyEquivalent("New File", 0n, "");
const itemSave = menuObj.addItemWithTitleActionKeyEquivalent("Save Project", 0n, "");
menuObj.addItem(NSMenuItem.separatorItem());
const itemAutoSave = menuObj.addItemWithTitleActionKeyEquivalent("Auto-Save", 0n, "");
itemAutoSave.state = NSControlStateValueOn;

wire(itemNew, () => status("DropDown Menu", "New File created."));
wire(itemSave, () => status("DropDown Menu", "Project saved.", "success"));
wire(itemAutoSave, () => {
  const next = itemAutoSave.state === NSControlStateValueOn ? NSControlStateValueOff : NSControlStateValueOn;
  itemAutoSave.state = next;
  status("DropDown Menu", `Auto-Save: ${next === NSControlStateValueOn}`, next === NSControlStateValueOn ? "success" : "warning");
});

const popUpBtn = NSPopUpButton.pullDownButtonWithTitleMenu("DropDown Menu", menuObj);

// SegmentedControl
const viewModeSeg = NSSegmentedControl.segmentedControlWithLabelsTrackingModeTargetAction(
  ["Overview", "Metrics", "Inspect"],
  NSSegmentSwitchTracking.NSSegmentSwitchTrackingSelectOne,
  null,
  0n,
);
viewModeSeg.selectedSegment = 0;
wire(viewModeSeg, () => {
  const names = ["Overview", "Metrics", "Inspect"];
  status("NSSegmentedControl", `Active mode: ${names[viewModeSeg.selectedSegment] ?? "?"}`);
});

// Async Window-Modal Sheet Alert (`NSAlert.beginSheetModalForWindowAsync`)
const sheetBtn = NSButton.buttonWithTitleTargetAction("Open Sheet Alert…", null, 0n);
wire(sheetBtn, () => {
  void (async () => {
    using alert = new NSAlert();
    alert.alertStyle = NSAlertStyle.NSAlertStyleInformational;
    alert.messageText = "Native AppKit Sheet Modal";
    alert.informativeText =
      "Presented via alert.beginSheetModalForWindowAsync(window) — Node.js timers and Promises continue running while this sheet is open!";
    alert.addButtonWithTitle("Confirm");
    alert.addButtonWithTitle("Cancel");
    status("NSAlert Sheet", "Sheet open — awaiting Promise response…");
    const response = Number(await alert.beginSheetModalForWindowAsync(window));
    status(
      "NSAlert Sheet",
      response === 1000 ? "Confirmed (NSAlertFirstButtonReturn = 1000)." : `Dismissed (code ${response}).`,
      response === 1000 ? "success" : "info",
    );
  })();
});

const docsLinkBtn = NSButton.buttonWithTitleTargetAction("Open node-ctypes Repo ↗", null, 0n);
docsLinkBtn.bezelStyle = NSBezelStyle.NSBezelStyleAccessoryBarAction;
wire(docsLinkBtn, () => {
  using ws = NSWorkspace.sharedWorkspace;
  ws.openURL("https://github.com/dmazzella/node-ctypes");
  status("NSWorkspace", "Opened https://github.com/dmazzella/node-ctypes in default browser.");
});

const basicButtonsCard = createCard("Buttons, PopUp Menu, Segmented & Sheet Modal", [
  hStack([accentBtn, standardBtn, toggleBtn, repeatBtn], 10),
  hStack([popUpBtn, viewModeSeg, sheetBtn, docsLinkBtn], 10),
]);

// Selection & Toggles Card
const checkLogging = NSButton.checkboxWithTitleTargetAction("Enable Logging", null, 0n);
checkLogging.state = NSControlStateValueOn;
wire(checkLogging, () => {
  const on = checkLogging.state === NSControlStateValueOn;
  status("CheckBox", on ? "Logging enabled." : "Logging disabled.", on ? "info" : "warning");
});

const checkMirror = NSButton.checkboxWithTitleTargetAction("Electron Mirror Buffers", null, 0n);
checkMirror.state = EXTERNAL_BUFFERS ? NSControlStateValueOff : NSControlStateValueOn;
wire(checkMirror, () => {
  status("CheckBox", `Mirror simulation flag: ${checkMirror.state === NSControlStateValueOn}`);
});

const radioStandard = NSButton.radioButtonWithTitleTargetAction("Standard Density", null, 0n);
const radioCompact = NSButton.radioButtonWithTitleTargetAction("Compact Density", null, 0n);
radioStandard.state = NSControlStateValueOn;
const onRadioDensity = (): void => {
  status("RadioButton", `Density: ${radioStandard.state === NSControlStateValueOn ? "Standard" : "Compact"}`);
};
wire(radioStandard, onRadioDensity);
wire(radioCompact, onRadioDensity);

const featureSwitch = new NSSwitch();
featureSwitch.state = NSControlStateValueOn;
wire(featureSwitch, () => {
  const on = featureSwitch.state === NSControlStateValueOn;
  status("NSSwitch", `Live Feature Flag: ${on ? "Enabled" : "Disabled"}`, on ? "success" : "warning");
});

const basicSelectionCard = createCard("Selection & Toggles (CheckBox, RadioButton & NSSwitch)", [
  hStack(
    [
      vStack([checkLogging, checkMirror], 8),
      vStack([radioStandard, radioCompact], 8),
      hStack([featureSwitch, sectionTitle("Live Feature Flag", 13, 0.2)], 10),
    ],
    36,
    NSLayoutAttribute.NSLayoutAttributeTop,
  ),
]);

// Slider, ProgressIndicator & LevelIndicators (5-Star Rating + Continuous Capacity)
const sliderReadout = sectionTitle("Value: 60%", 13, 0.25);
const demoSlider = NSSlider.sliderWithValueMinValueMaxValueTargetAction(60, 0, 100, null, 0n);
demoSlider.continuous = true;
demoSlider.numberOfTickMarks = 11;
demoSlider.translatesAutoresizingMaskIntoConstraints = false;
demoSlider.widthAnchor.constraintGreaterThanOrEqualToConstant(420).active = true;

const demoProgress = new NSProgressIndicator();
demoProgress.style = NSProgressIndicatorStyle.NSProgressIndicatorStyleBar;
demoProgress.indeterminate = false;
demoProgress.minValue = 0;
demoProgress.maxValue = 100;
demoProgress.doubleValue = 60;
demoProgress.translatesAutoresizingMaskIntoConstraints = false;
demoProgress.widthAnchor.constraintGreaterThanOrEqualToConstant(420).active = true;

const capacityGauge = new NSLevelIndicator();
capacityGauge.levelIndicatorStyle = NSLevelIndicatorStyle.NSLevelIndicatorStyleContinuousCapacity;
capacityGauge.minValue = 0;
capacityGauge.maxValue = 100;
capacityGauge.warningValue = 75;
capacityGauge.criticalValue = 90;
capacityGauge.doubleValue = 60;
capacityGauge.translatesAutoresizingMaskIntoConstraints = false;
capacityGauge.widthAnchor.constraintGreaterThanOrEqualToConstant(260).active = true;

wire(demoSlider, () => {
  const v = demoSlider.doubleValue;
  demoProgress.doubleValue = v;
  capacityGauge.doubleValue = v;
  sliderReadout.stringValue = `Value: ${Math.round(v)}%`;
  status(
    "NSSlider + Gauges",
    `${Math.round(v)}%${v >= 90 ? " (Critical threshold)" : v >= 75 ? " (Warning threshold)" : ""}`,
    v >= 75 ? "warning" : "info",
  );
});

const starRating = new NSLevelIndicator();
starRating.levelIndicatorStyle = NSLevelIndicatorStyle.NSLevelIndicatorStyleRating;
starRating.editable = true;
starRating.minValue = 0;
starRating.maxValue = 5;
starRating.doubleValue = 5;
starRating.translatesAutoresizingMaskIntoConstraints = false;
starRating.widthAnchor.constraintEqualToConstant(110).active = true;
wire(starRating, () => {
  status("NSLevelIndicator (Rating)", `${starRating.integerValue} / 5 stars`, "success");
});

const basicRangeCard = createCard("NSSlider, NSProgressIndicator, Capacity Gauge & 5-Star Rating", [
  hStack([demoSlider, sliderReadout], 12),
  demoProgress,
  hStack([captionLabel("Capacity Thresholds (75% / 90%):"), capacityGauge], 12),
  hStack([captionLabel("Rate AppKit on Node.js:"), starRating], 12),
]);

const basicPage = createScrollPage([basicButtonsCard, basicSelectionCard, basicRangeCard]);

// ============================================================================
// Page 2: Text & Numbers
// ============================================================================

const demoTextField = NSTextField.textFieldWithString("Hello AppKit from Node.js!");
demoTextField.placeholderString = "Type something to update the Status Bar live…";
demoTextField.translatesAutoresizingMaskIntoConstraints = false;
demoTextField.widthAnchor.constraintGreaterThanOrEqualToConstant(420).active = true;

const demoSecureField = new NSSecureTextField();
demoSecureField.placeholderString = "Enter password (NSSecureTextField)…";
demoSecureField.translatesAutoresizingMaskIntoConstraints = false;
demoSecureField.widthAnchor.constraintGreaterThanOrEqualToConstant(420).active = true;

let numericValue = 42;
const numberField = NSTextField.textFieldWithString("42");
numberField.alignment = NSTextAlignment.NSTextAlignmentRight;
numberField.translatesAutoresizingMaskIntoConstraints = false;
numberField.widthAnchor.constraintEqualToConstant(90).active = true;

const numberStepper = new NSStepper();
numberStepper.minValue = 0;
numberStepper.maxValue = 1000;
numberStepper.increment = 5;
numberStepper.valueWraps = false;
numberStepper.doubleValue = 42;

wire(numberStepper, () => {
  numericValue = Math.round(numberStepper.doubleValue);
  numberField.stringValue = String(numericValue);
  status("NSStepper + NumberBox", `Value: ${numericValue}`);
});

const SDK_SAMPLE_FRAMEWORKS = [
  "AppKit",
  "ApplicationServices",
  "AVFoundation",
  "CoreBluetooth",
  "CoreFoundation",
  "CoreGraphics",
  "CoreML",
  "CoreText",
  "Foundation",
  "ImageIO",
  "LocalAuthentication",
  "Metal",
  "Security",
  "UserNotifications",
  "Vision",
];

const searchField = new NSSearchField();
searchField.placeholderString = "Search macOS frameworks (e.g. Vision, Core, Auth)…";
searchField.translatesAutoresizingMaskIntoConstraints = false;
searchField.widthAnchor.constraintGreaterThanOrEqualToConstant(320).active = true;

const searchMatchesLabel = captionLabel(`Matches (${SDK_SAMPLE_FRAMEWORKS.length}): ${SDK_SAMPLE_FRAMEWORKS.slice(0, 6).join(", ")}…`);

const updateSearch = (): void => {
  const q = searchField.stringValue.trim().toLowerCase();
  const hits = q ? SDK_SAMPLE_FRAMEWORKS.filter((f) => f.toLowerCase().includes(q)) : SDK_SAMPLE_FRAMEWORKS;
  searchMatchesLabel.stringValue =
    hits.length > 0
      ? `Matches (${hits.length}): ${hits.slice(0, 7).join(", ")}${hits.length > 7 ? "…" : ""}`
      : `No frameworks matching "${searchField.stringValue}"`;
  status("NSSearchField", `${hits.length} framework(s) matched "${searchField.stringValue}".`);
};
wire(searchField, updateSearch);

const hasActiveEditor = (field: NSTextField): boolean => {
  using ed = field.currentEditor();
  return ed !== null;
};

// Live keystroke delegate (`NSTextFieldDelegate` -> `controlTextDidChange:`)
const textDelegate = track(
  implementObjCProtocol(["NSTextFieldDelegate"], {
    "controlTextDidChange:": {
      returns: ctypes.c_void,
      args: [ctypes.c_void_p],
      impl(notifAddr: bigint | null) {
        if (!notifAddr) return;
        if (hasActiveEditor(demoTextField)) {
          status("NSTextField", `Live text: "${demoTextField.stringValue}"`);
        } else if (hasActiveEditor(demoSecureField)) {
          status("NSSecureTextField", `Password length: ${demoSecureField.stringValue.length} character(s)`);
        } else if (hasActiveEditor(numberField)) {
          const parsed = Number(numberField.stringValue);
          if (!Number.isNaN(parsed)) {
            numericValue = Math.max(0, Math.min(1000, Math.round(parsed)));
            numberStepper.doubleValue = numericValue;
            status("NumberBox", `Parsed numeric value: ${numericValue}`);
          }
        }
      },
    },
  }),
);
demoTextField.delegate = textDelegate;
demoSecureField.delegate = textDelegate;
numberField.delegate = textDelegate;

const textInputsCard = createCard("NSTextField, NSSecureTextField, NSStepper & NSSearchField", [
  vStack([captionLabel("NSTextField (live controlTextDidChange: delegate):"), demoTextField], 4),
  vStack([captionLabel("NSSecureTextField (native masked password field):"), demoSecureField], 4),
  hStack(
    [
      vStack([captionLabel("Number Field + NSStepper (0..1000, step 5):"), hStack([numberField, numberStepper], 6)], 4),
      vStack([captionLabel("NSSearchField (live SDK filter):"), searchField], 4),
    ],
    24,
  ),
  searchMatchesLabel,
]);

// ComboBox & Rich Attributed Typography Card
const COMBO_ITEMS = [
  "AppKit.framework (Native Cocoa UI)",
  "Vision.framework (Apple Silicon OCR)",
  "LocalAuthentication.framework (Touch ID)",
  "CoreGraphics & CoreText (2D Vector / Typography)",
  "CoreBluetooth.framework (BLE Central)",
];
const demoCombo = new NSComboBox();
demoCombo.editable = false;
demoCombo.addItemsWithObjectValues(COMBO_ITEMS);
demoCombo.selectItemAtIndex(0);
demoCombo.translatesAutoresizingMaskIntoConstraints = false;
demoCombo.widthAnchor.constraintEqualToConstant(340).active = true;

const comboDelegate = track(
  implementObjCProtocol(["NSComboBoxDelegate"], {
    "comboBoxSelectionDidChange:": {
      returns: ctypes.c_void,
      args: [ctypes.c_void_p],
      impl() {
        const idx = demoCombo.indexOfSelectedItem;
        status("NSComboBox", `Selected [${idx}]: ${COMBO_ITEMS[idx] ?? ""}`, "success");
      },
    },
  }),
);
demoCombo.delegate = comboDelegate;

// Rich Attributed String (`NSMutableAttributedString`)
const richSample =
  "Native Cocoa typography with Bold System Font, Monospaced FFI Code, and semantic Aqua / DarkAqua colors.";
const richStr = track(NSMutableAttributedString.initWithString(richSample));
richStr.addAttributesRange(
  {
    NSFont: NSFont.systemFontOfSize(13.5),
    NSColor: NSColor.labelColor,
  },
  new NSRange({ location: 0, length: richSample.length }),
);
richStr.addAttributesRange(
  {
    NSFont: NSFont.boldSystemFontOfSize(14),
    NSColor: NSColor.systemBlueColor,
  },
  new NSRange({ location: richSample.indexOf("Bold System Font"), length: "Bold System Font".length }),
);
richStr.addAttributesRange(
  {
    NSFont: NSFont.monospacedSystemFontOfSizeWeight(13, 0.2),
    NSColor: NSColor.systemPurpleColor,
  },
  new NSRange({ location: richSample.indexOf("Monospaced FFI Code"), length: "Monospaced FFI Code".length }),
);

const richLabel = NSTextField.wrappingLabelWithString("");
richLabel.allowsEditingTextAttributes = true;
richLabel.selectable = true;
richLabel.attributedStringValue = richStr;

const textComboCard = createCard("NSComboBox & Rich NSMutableAttributedString Typography", [
  vStack([captionLabel("macOS Subsystem:"), demoCombo], 4),
  richLabel,
]);

const textPage = createScrollPage([textInputsCard, textComboCard]);

// ============================================================================
// Page 3: Status, Lists & Custom Canvas
// ============================================================================

const spinRing = new NSProgressIndicator();
spinRing.style = NSProgressIndicatorStyle.NSProgressIndicatorStyleSpinning;
spinRing.controlSize = 0; // NSControlSizeRegular
spinRing.startAnimation(null);

const indetBar = new NSProgressIndicator();
indetBar.style = NSProgressIndicatorStyle.NSProgressIndicatorStyleBar;
indetBar.indeterminate = true;
indetBar.startAnimation(null);
indetBar.translatesAutoresizingMaskIntoConstraints = false;
indetBar.widthAnchor.constraintGreaterThanOrEqualToConstant(360).active = true;

const spinSwitch = new NSSwitch();
spinSwitch.state = NSControlStateValueOn;
wire(spinSwitch, () => {
  const active = spinSwitch.state === NSControlStateValueOn;
  if (active) {
    spinRing.startAnimation(null);
    indetBar.startAnimation(null);
  } else {
    spinRing.stopAnimation(null);
    indetBar.stopAnimation(null);
  }
  status("NSProgressIndicator", active ? "Spinning & indeterminate animations active." : "Animations paused.");
});

// Disclosure Expander (counterpart to WinUI 3 Expander)
const disclosureTriangle = NSButton.buttonWithTitleTargetAction("", null, 0n);
disclosureTriangle.bezelStyle = NSBezelStyle.NSBezelStyleDisclosure;
disclosureTriangle.setButtonType(NSButtonType.NSButtonTypePushOnPushOff);
disclosureTriangle.state = NSControlStateValueOn;

const disclosureHeaderBtn = NSButton.buttonWithTitleTargetAction(
  "AppKit Disclosure Section (Click to collapse / expand)",
  null,
  0n,
);
disclosureHeaderBtn.bezelStyle = NSBezelStyle.NSBezelStyleAccessoryBarAction;

const expanderBody = vStack(
  [
    captionLabel("This section expands and collapses smoothly inside an Auto Layout NSStackView."),
    captionLabel("Backed by startAppKitEventLoop() interleaved with Node.js's libuv loop — zero thread blocking!"),
  ],
  4,
);

const toggleDisclosure = (fromTriangle: boolean): void => {
  if (!fromTriangle) {
    disclosureTriangle.state =
      disclosureTriangle.state === NSControlStateValueOn ? NSControlStateValueOff : NSControlStateValueOn;
  }
  const expanded = disclosureTriangle.state === NSControlStateValueOn;
  expanderBody.hidden = !expanded;
  status("Disclosure Expander", expanded ? "Expanded" : "Collapsed");
};
wire(disclosureTriangle, () => toggleDisclosure(true));
wire(disclosureHeaderBtn, () => toggleDisclosure(false));

const statusIndicatorsCard = createCard("Spinning ProgressRing, Indeterminate Bar & Disclosure Expander", [
  hStack([spinRing, indetBar, spinSwitch, captionLabel("Active")], 14),
  hStack([disclosureTriangle, disclosureHeaderBtn], 6),
  expanderBody,
]);

// 2-Column NSTableView backed by TypeScript NSTableViewDataSource + NSTableViewDelegate
const TABLE_ROWS: ReadonlyArray<{ readonly pkg: string; readonly role: string }> = [
  { pkg: "node-ctypes", role: "Zero-dependency LibFFI & AOT fast-dispatch core for Node.js" },
  { pkg: "@node-ctypes/macos", role: "MacOSX.sdk Clang Modules + Objective-C, Blocks, CF & AppKit" },
  { pkg: "@node-ctypes/windows", role: "ECMA-335 .winmd projections for Win32, COM, WinRT & WinUI 3" },
  { pkg: "@node-ctypes/comtypes", role: "Typed Windows COM clients, servers & OLE Automation" },
  { pkg: "@node-ctypes/ctypesgen", role: "Clang-AST C header binding generator for node-ctypes" },
];

const tableView = new NSTableView();
tableView.usesAlternatingRowBackgroundColors = true;
tableView.rowHeight = 24;

const colPkg = NSTableColumn.initWithIdentifier("pkg");
colPkg.title = "Package";
colPkg.width = 190;
colPkg.minWidth = 140;
tableView.addTableColumn(colPkg);

const colRole = NSTableColumn.initWithIdentifier("role");
colRole.title = "Architecture & Role";
colRole.width = 470;
colRole.minWidth = 240;
tableView.addTableColumn(colRole);

// Retain reusable cell views & fonts created for table rows
const retainedTableCells: NSTextField[] = [];
const tablePkgFont = track(NSFont.monospacedSystemFontOfSizeWeight(12.5, 0.3));
const tableRoleFont = track(NSFont.systemFontOfSize(12.5));

const tableDataSourceAndDelegate = track(
  implementObjCProtocol(["NSTableViewDataSource", "NSTableViewDelegate"], {
    "numberOfRowsInTableView:": {
      returns: ctypes.c_long,
      args: [ctypes.c_void_p],
      impl() {
        return TABLE_ROWS.length;
      },
    },
    "tableView:viewForTableColumn:row:": {
      returns: ctypes.c_void_p,
      args: [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long],
      impl(_tvAddr: bigint | null, colAddr: bigint | null, rowIdx: number | bigint) {
        const row = TABLE_ROWS[Number(rowIdx)];
        if (!row || !colAddr) return null;
        using col = NSTableColumn.fromAddress(colAddr, { retain: true });
        const colId = col.identifier;
        const text = colId === "pkg" ? row.pkg : row.role;
        using reused = tableView.makeViewWithIdentifierOwner(colId, null);
        if (reused) {
          using tf = reused.as(NSTextField);
          tf.stringValue = text;
          return tf.address;
        }
        const cell = NSTextField.labelWithString(text);
        cell.identifier = colId;
        cell.font = colId === "pkg" ? tablePkgFont : tableRoleFont;
        retainedTableCells.push(cell);
        return cell.address;
      },
    },
    "tableViewSelectionDidChange:": {
      returns: ctypes.c_void,
      args: [ctypes.c_void_p],
      impl() {
        const idx = tableView.selectedRow;
        if (idx >= 0 && idx < TABLE_ROWS.length) {
          status("NSTableView", `Selected row #${idx}: ${TABLE_ROWS[idx].pkg} — ${TABLE_ROWS[idx].role}`, "success");
        }
      },
    },
  }),
);
tableView.dataSource = tableDataSourceAndDelegate;
tableView.delegate = tableDataSourceAndDelegate;
tableView.reloadData();

const tableScroll = new NSScrollView();
tableScroll.hasVerticalScroller = true;
tableScroll.borderType = 2; // NSBezelBorder
tableScroll.documentView = tableView;
tableScroll.translatesAutoresizingMaskIntoConstraints = false;
tableScroll.heightAnchor.constraintEqualToConstant(148).active = true;
tableScroll.widthAnchor.constraintGreaterThanOrEqualToConstant(640).active = true;

// Custom ES6 WaveformView Canvas
const waveform = track(WaveformView.initWithFrame(makeRect(0, 0, 640, 128)));
waveform.translatesAutoresizingMaskIntoConstraints = false;
waveform.heightAnchor.constraintEqualToConstant(128).active = true;
waveform.widthAnchor.constraintGreaterThanOrEqualToConstant(640).active = true;

const pauseWaveBtn = NSButton.buttonWithTitleTargetAction("Pause Spectrum", null, 0n);
pauseWaveBtn.setButtonType(NSButtonType.NSButtonTypePushOnPushOff);
wire(pauseWaveBtn, () => {
  waveform.paused = pauseWaveBtn.state === NSControlStateValueOn;
  pauseWaveBtn.title = waveform.paused ? "Resume Spectrum" : "Pause Spectrum";
  status("WaveformView (ES6 NSView)", waveform.paused ? "Canvas animation paused." : "Canvas animation running.");
});

const randWaveBtn = NSButton.buttonWithTitleTargetAction("Randomize Harmonics", null, 0n);
wire(randWaveBtn, () => {
  waveform.randomize();
  status("WaveformView (ES6 NSView)", "Generated new 28-band harmonic profile.", "success");
});

const waveTimer = setInterval(() => {
  if (!waveform.paused) {
    waveform.phase += 0.16;
    waveform.needsDisplay = true;
  }
}, 33);

const statusListsCanvasCard = createCard("NSTableView (TypeScript DataSource) & Custom ES6 NSView Canvas", [
  tableScroll,
  hStack([sectionTitle("Custom class WaveformView extends NSView (override drawRect + super):", 13, 0.3), pauseWaveBtn, randWaveBtn], 10),
  waveform,
]);

const statusPage = createScrollPage([statusIndicatorsCard, statusListsCanvasCard]);

// ============================================================================
// Page 4: Date, Time & Color
// ============================================================================

const dateFormatter = track(new NSDateFormatter());
dateFormatter.dateStyle = NSDateFormatterStyle.NSDateFormatterFullStyle;
dateFormatter.timeStyle = NSDateFormatterStyle.NSDateFormatterMediumStyle;

const now = new Date();

const textDatePicker = new NSDatePicker();
textDatePicker.datePickerStyle = NSDatePickerStyle.NSDatePickerStyleTextFieldAndStepper;
textDatePicker.datePickerElements = NSDatePickerElementFlags.NSDatePickerElementFlagYearMonthDay;
textDatePicker.dateValue = now;

const textTimePicker = new NSDatePicker();
textTimePicker.datePickerStyle = NSDatePickerStyle.NSDatePickerStyleTextFieldAndStepper;
textTimePicker.datePickerElements = NSDatePickerElementFlags.NSDatePickerElementFlagHourMinuteSecond;
textTimePicker.dateValue = now;

const graphicalCalendar = new NSDatePicker();
graphicalCalendar.datePickerStyle = NSDatePickerStyle.NSDatePickerStyleClockAndCalendar;
graphicalCalendar.datePickerElements = NSDatePickerElementFlags.NSDatePickerElementFlagYearMonthDay;
graphicalCalendar.dateValue = now;

const graphicalClock = new NSDatePicker();
graphicalClock.datePickerStyle = NSDatePickerStyle.NSDatePickerStyleClockAndCalendar;
graphicalClock.datePickerElements = NSDatePickerElementFlags.NSDatePickerElementFlagHourMinuteSecond;
graphicalClock.dateValue = now;

const formattedDateLabel = sectionTitle(`Selected: ${dateFormatter.stringFromDate(now)}`, 13, 0.3);

let syncingDates = false;
const syncDatesFrom = (source: NSDatePicker, label: string): void => {
  if (syncingDates) return;
  const d = source.dateValue;
  if (!d) return;
  syncingDates = true;
  try {
    for (const picker of [textDatePicker, textTimePicker, graphicalCalendar, graphicalClock]) {
      if (picker !== source) picker.dateValue = d;
    }
    const formatted = dateFormatter.stringFromDate(d);
    formattedDateLabel.stringValue = `Selected: ${formatted}`;
    status(label, formatted, "success");
  } finally {
    syncingDates = false;
  }
};

wire(textDatePicker, () => syncDatesFrom(textDatePicker, "DatePicker"));
wire(textTimePicker, () => syncDatesFrom(textTimePicker, "TimePicker"));
wire(graphicalCalendar, () => syncDatesFrom(graphicalCalendar, "Graphical Calendar"));
wire(graphicalClock, () => syncDatesFrom(graphicalClock, "Analog Clock"));

const dateTimeCard = createCard("NSDatePicker — Textual Steppers, Graphical Calendar & Analog Clock", [
  hStack(
    [
      vStack(
        [
          captionLabel("DatePicker (Year-Month-Day):"),
          textDatePicker,
          captionLabel("TimePicker (Hour-Minute-Second):"),
          textTimePicker,
        ],
        8,
      ),
      graphicalCalendar,
      graphicalClock,
    ],
    28,
    NSLayoutAttribute.NSLayoutAttributeTop,
  ),
  formattedDateLabel,
]);

// NSColorWell & Live ColorSwatchView
{
  using colorPanel = NSColorPanel.sharedColorPanel;
  colorPanel.showsAlpha = true;
  colorPanel.center();
}

const colorWell = new NSColorWell();
colorWell.color = NSColor.colorWithSRGBRedGreenBlueAlpha(0.16, 0.48, 0.96, 1.0);
colorWell.translatesAutoresizingMaskIntoConstraints = false;
colorWell.widthAnchor.constraintEqualToConstant(72).active = true;
colorWell.heightAnchor.constraintEqualToConstant(38).active = true;

const swatchView = track(ColorSwatchView.initWithFrame(makeRect(0, 0, 200, 38)));
swatchView.translatesAutoresizingMaskIntoConstraints = false;
swatchView.widthAnchor.constraintEqualToConstant(200).active = true;
swatchView.heightAnchor.constraintEqualToConstant(38).active = true;

const colorReadout = sectionTitle("#297AF5FF  —  sRGB(0.16, 0.48, 0.96, 1.00)", 13, 0.3);
colorReadout.font = NSFont.monospacedSystemFontOfSizeWeight(13, 0.3);

wire(colorWell, () => {
  using rawColor = colorWell.color;
  using srgbSpace = NSColorSpace.sRGBColorSpace;
  using srgb = rawColor.colorUsingColorSpace(srgbSpace);
  const c = srgb ?? rawColor;
  const r = c.redComponent;
  const g = c.greenComponent;
  const b = c.blueComponent;
  const a = c.alphaComponent;
  swatchView.rgba = [r, g, b, a];
  swatchView.needsDisplay = true;

  const toHex = (v: number): string =>
    Math.max(0, Math.min(255, Math.round(v * 255)))
      .toString(16)
      .toUpperCase()
      .padStart(2, "0");
  const hex = `#${toHex(r)}${toHex(g)}${toHex(b)}${toHex(a)}`;
  const summary = `${hex}  —  sRGB(${r.toFixed(2)}, ${g.toFixed(2)}, ${b.toFixed(2)}, ${a.toFixed(2)})`;
  colorReadout.stringValue = summary;
  status("NSColorWell", summary, "success");
});

const colorCard = createCard("NSColorWell (Native Color Panel + Alpha) & Live Swatch", [
  hStack([colorWell, swatchView, colorReadout], 16),
  captionLabel("Click the color well to open macOS NSColorPanel (Color Wheel, Sliders, Palettes, Eyedropper & Opacity)."),
]);

const dateColorPage = createScrollPage([dateTimeCard, colorCard]);

// ============================================================================
// Vibrancy Navigation Sidebar & Page Switching
// ============================================================================

interface NavEntry {
  readonly title: string;
  readonly icon: string;
  readonly page: NSScrollView;
  readonly button: NSButton;
}

const sidebar = new NSVisualEffectView();
sidebar.material = NSVisualEffectMaterial.NSVisualEffectMaterialSidebar;
sidebar.blendingMode = NSVisualEffectBlendingMode.NSVisualEffectBlendingModeBehindWindow;
sidebar.state = NSVisualEffectState.NSVisualEffectStateFollowsWindowActiveState;
sidebar.translatesAutoresizingMaskIntoConstraints = false;
sidebar.widthAnchor.constraintEqualToConstant(224).active = true;

const brandIcon = new NSImageView();
const appSym = sfSymbol("macwindow.on.rectangle", "Gallery");
if (appSym) brandIcon.image = appSym;
brandIcon.contentTintColor = NSColor.systemBlueColor;

const brandHeader = hStack(
  [
    brandIcon,
    vStack([sectionTitle("AppKit Gallery", 15, 0.45), captionLabel("@node-ctypes/macos", 11)], 1),
  ],
  10,
);

const NAV_SPECS: ReadonlyArray<{ readonly title: string; readonly icon: string; readonly page: NSScrollView }> = [
  { title: "Basic Input", icon: "cursorarrow.click.2", page: basicPage },
  { title: "Text & Numbers", icon: "character.cursor.ibeam", page: textPage },
  { title: "Status, Lists & Canvas", icon: "square.grid.2x2", page: statusPage },
  { title: "Date, Time & Color", icon: "calendar.badge.clock", page: dateColorPage },
];

const navEntries: NavEntry[] = NAV_SPECS.map((spec) => {
  const btn = NSButton.buttonWithTitleTargetAction(`  ${spec.title}`, null, 0n);
  btn.bezelStyle = NSBezelStyle.NSBezelStyleRecessed;
  btn.setButtonType(NSButtonType.NSButtonTypePushOnPushOff);
  btn.alignment = NSTextAlignment.NSTextAlignmentLeft;
  btn.imagePosition = NSCellImagePosition.NSImageLeft;
  const img = sfSymbol(spec.icon, spec.title);
  if (img) btn.image = img;
  btn.translatesAutoresizingMaskIntoConstraints = false;
  btn.widthAnchor.constraintEqualToConstant(196).active = true;
  btn.heightAnchor.constraintEqualToConstant(30).active = true;
  return { ...spec, button: btn };
});

function selectPage(activeIdx: number): void {
  navEntries.forEach((entry, idx) => {
    const active = idx === activeIdx;
    entry.button.state = active ? NSControlStateValueOn : NSControlStateValueOff;
    entry.page.hidden = !active;
    if (active) {
      pageTitle.stringValue = entry.title;
    }
  });
}

navEntries.forEach((entry, idx) => {
  wire(entry.button, () => {
    selectPage(idx);
    status("Navigation", `Switched to "${entry.title}"`);
  });
});

// Theme Switcher (System / Light / Dark) at bottom of Vibrancy Sidebar
const themeSeg = NSSegmentedControl.segmentedControlWithLabelsTrackingModeTargetAction(
  ["Auto", "Light", "Dark"],
  NSSegmentSwitchTracking.NSSegmentSwitchTrackingSelectOne,
  null,
  0n,
);
themeSeg.selectedSegment = 0;
const themeIcons = ["circle.lefthalf.filled", "sun.max.fill", "moon.fill"];
themeIcons.forEach((ic, idx) => {
  const img = sfSymbol(ic);
  if (img) themeSeg.setImageForSegment(img, idx);
});
wire(themeSeg, () => {
  const idx = themeSeg.selectedSegment;
  if (idx === 0) {
    window.appearance = null;
    status("NSAppearance", "Following macOS System appearance (Auto).");
  } else if (idx === 1) {
    using aqua = NSAppearance.appearanceNamed("NSAppearanceNameAqua");
    window.appearance = aqua;
    status("NSAppearance", "Switched to Aqua (Light).");
  } else {
    using darkAqua = NSAppearance.appearanceNamed("NSAppearanceNameDarkAqua");
    window.appearance = darkAqua;
    status("NSAppearance", "Switched to DarkAqua (Dark).");
  }
});

const navStack = vStack([brandHeader, ...navEntries.map((e) => e.button)], 6);
const themeFooter = vStack([captionLabel("Appearance", 11), themeSeg], 6);
sidebar.addSubview(navStack);
sidebar.addSubview(themeFooter);

navStack.topAnchor.constraintEqualToAnchorConstant(sidebar.topAnchor, 18).active = true;
navStack.leadingAnchor.constraintEqualToAnchorConstant(sidebar.leadingAnchor, 14).active = true;
navStack.trailingAnchor.constraintEqualToAnchorConstant(sidebar.trailingAnchor, -14).active = true;

themeFooter.bottomAnchor.constraintEqualToAnchorConstant(sidebar.bottomAnchor, -16).active = true;
themeFooter.leadingAnchor.constraintEqualToAnchorConstant(sidebar.leadingAnchor, 14).active = true;

// Assemble Main Content Area + Root Container
const divider = new NSBox();
divider.boxType = NSBoxType.NSBoxSeparator;
divider.translatesAutoresizingMaskIntoConstraints = false;
divider.widthAnchor.constraintEqualToConstant(1).active = true;

const pageHost = new NSView();
pageHost.translatesAutoresizingMaskIntoConstraints = false;
for (const entry of navEntries) {
  pageHost.addSubview(entry.page);
  entry.page.topAnchor.constraintEqualToAnchor(pageHost.topAnchor).active = true;
  entry.page.bottomAnchor.constraintEqualToAnchor(pageHost.bottomAnchor).active = true;
  entry.page.leadingAnchor.constraintEqualToAnchor(pageHost.leadingAnchor).active = true;
  entry.page.trailingAnchor.constraintEqualToAnchor(pageHost.trailingAnchor).active = true;
}

const mainPane = new NSView();
mainPane.translatesAutoresizingMaskIntoConstraints = false;
const headerStack = vStack([pageTitle, runtimeSubtitle], 3);
mainPane.addSubview(headerStack);
mainPane.addSubview(pageHost);
mainPane.addSubview(statusBarBox);

headerStack.topAnchor.constraintEqualToAnchorConstant(mainPane.topAnchor, 16).active = true;
headerStack.leadingAnchor.constraintEqualToAnchorConstant(mainPane.leadingAnchor, 22).active = true;
headerStack.trailingAnchor.constraintEqualToAnchorConstant(mainPane.trailingAnchor, -22).active = true;

pageHost.topAnchor.constraintEqualToAnchorConstant(headerStack.bottomAnchor, 14).active = true;
pageHost.leadingAnchor.constraintEqualToAnchorConstant(mainPane.leadingAnchor, 20).active = true;
pageHost.trailingAnchor.constraintEqualToAnchorConstant(mainPane.trailingAnchor, -12).active = true;
pageHost.bottomAnchor.constraintEqualToAnchorConstant(statusBarBox.topAnchor, -12).active = true;

statusBarBox.leadingAnchor.constraintEqualToAnchorConstant(mainPane.leadingAnchor, 20).active = true;
statusBarBox.trailingAnchor.constraintEqualToAnchorConstant(mainPane.trailingAnchor, -20).active = true;
statusBarBox.bottomAnchor.constraintEqualToAnchorConstant(mainPane.bottomAnchor, -14).active = true;

const rootView = new NSView();
rootView.addSubview(sidebar);
rootView.addSubview(divider);
rootView.addSubview(mainPane);

sidebar.topAnchor.constraintEqualToAnchor(rootView.topAnchor).active = true;
sidebar.bottomAnchor.constraintEqualToAnchor(rootView.bottomAnchor).active = true;
sidebar.leadingAnchor.constraintEqualToAnchor(rootView.leadingAnchor).active = true;

divider.topAnchor.constraintEqualToAnchor(rootView.topAnchor).active = true;
divider.bottomAnchor.constraintEqualToAnchor(rootView.bottomAnchor).active = true;
divider.leadingAnchor.constraintEqualToAnchor(sidebar.trailingAnchor).active = true;

mainPane.topAnchor.constraintEqualToAnchor(rootView.topAnchor).active = true;
mainPane.bottomAnchor.constraintEqualToAnchor(rootView.bottomAnchor).active = true;
mainPane.leadingAnchor.constraintEqualToAnchor(divider.trailingAnchor).active = true;
mainPane.trailingAnchor.constraintEqualToAnchor(rootView.trailingAnchor).active = true;

selectPage(0);

window.contentView = rootView;
window.center();

const winDelegate = implementObjCProtocol(["NSWindowDelegate"], {
  "windowWillClose:": {
    returns: ctypes.c_void,
    args: [ctypes.c_void_p],
    impl() {
      clearInterval(waveTimer);
      loop.stop();
      setImmediate(() => {
        for (const d of disposables.splice(0)) {
          d[Symbol.dispose]();
        }
        for (const cell of retainedTableCells.splice(0)) {
          cell.dispose();
        }
        window.delegate = null;
        winDelegate.dispose();
        window.dispose();
      });
    },
  },
});
window.delegate = winDelegate;
window.makeKeyAndOrderFront(null);
