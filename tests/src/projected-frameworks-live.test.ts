import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, before, describe, it } from "node:test";
import { pathToFileURL } from "node:url";
import {
  fromObjCBool,
  getMsgSend,
  MacOSSdkStore,
  ObjCBoolCType,
  ObjCObject,
  sel,
  toCFDictionary,
  toCFString,
  toCFURL,
  writeFrameworkModules,
} from "../../src/index.ts";
import type { ObjCErrorBox } from "../../src/index.ts";

describe("Generated macOS SDK projections end-to-end (Foundation, CoreGraphics, ImageIO, Vision OCR, Touch ID, AppKit)", { skip: process.platform !== "darwin" }, () => {
  let genDir = "";
  let FoundationMod: any;
  let CoreGraphicsMod: any;
  let CoreFoundationMod: any;
  let CoreTextMod: any;
  let ImageIOMod: any;
  let LocalAuthMod: any;
  let VisionMod: any;
  let AppKitMod: any;

  before(async () => {
    genDir = mkdtempSync(join(tmpdir(), "node-macos-live-proj-"));
    const runtimeUrl = pathToFileURL(resolve(import.meta.dirname, "..", "..", "src", "index.ts")).href;
    const store = new MacOSSdkStore();

    writeFrameworkModules(
      store,
      [
        "CoreFoundation",
        "CoreGraphics",
        "CoreText",
        "ImageIO",
        "Foundation",
        "LocalAuthentication",
        "Vision",
        "AppKit",
      ],
      genDir,
      {
        importFrom: runtimeUrl,
        includeTypes: {
          CoreFoundation: ["CFAttributedStringCreate"],
          CoreGraphics: [
            "CGPoint",
            "CGSize",
            "CGRect",
            "CGMainDisplayID",
            "CGDisplayBounds",
            "CGImageAlphaInfo",
            "CGColorSpaceCreateDeviceRGB",
            "CGBitmapContextCreate",
            "CGBitmapContextCreateImage",
            "CGContextSetRGBFillColor",
            "CGContextFillRect",
            "CGContextSetTextPosition",
            "CGImageGetWidth",
            "CGImageGetHeight",
          ],
          CoreText: [
            "CTFontCreateWithName",
            "CTLineCreateWithAttributedString",
            "CTLineDraw",
            "kCTFontAttributeName",
            "kCTForegroundColorFromContextAttributeName",
          ],
          ImageIO: [
            "CGImageDestinationCreateWithURL",
            "CGImageDestinationAddImage",
            "CGImageDestinationFinalize",
            "CGImageSourceCreateWithURL",
            "CGImageSourceCreateImageAtIndex",
          ],
          Foundation: ["NSProcessInfo"],
          LocalAuthentication: ["LAContext", "LAPolicy"],
          Vision: [
            "VNImageRequestHandler",
            "VNRecognizeTextRequest",
            "VNRecognizedTextObservation",
            "VNRequestTextRecognitionLevel",
          ],
          AppKit: ["NSView", "NSButton", "NSColor"],
        },
      },
    );

    CoreFoundationMod = await import(pathToFileURL(join(genDir, "CoreFoundation.ts")).href);
    CoreGraphicsMod = await import(pathToFileURL(join(genDir, "CoreGraphics.ts")).href);
    CoreTextMod = await import(pathToFileURL(join(genDir, "CoreText.ts")).href);
    ImageIOMod = await import(pathToFileURL(join(genDir, "ImageIO.ts")).href);
    FoundationMod = await import(pathToFileURL(join(genDir, "Foundation.ts")).href);
    LocalAuthMod = await import(pathToFileURL(join(genDir, "LocalAuthentication.ts")).href);
    VisionMod = await import(pathToFileURL(join(genDir, "Vision.ts")).href);
    AppKitMod = await import(pathToFileURL(join(genDir, "AppKit.ts")).href);
    // Initialize AppKit before CoreText/Vision in a mixed-framework process so AppKit registers NSFont's CTFontRef bridge.
    void AppKitMod.NSView.objcClass;
  });

  after(() => {
    if (genDir) {
      rmSync(genDir, { recursive: true, force: true });
    }
  });

  it("queries Foundation NSProcessInfo, CoreGraphics display bounds, and LocalAuthentication LAContext", () => {
    using proc = FoundationMod.NSProcessInfo.processInfo;
    assert.equal(proc.processIdentifier, process.pid);
    assert.ok(proc.hostName.length > 0);
    assert.ok(Number(proc.physicalMemory) > 0);

    const displayId = CoreGraphicsMod.CGMainDisplayID();
    const bounds = CoreGraphicsMod.CGDisplayBounds(displayId);
    assert.ok(bounds.size.width >= 0);

    using ctx = new LocalAuthMod.LAContext();
    const errBox: ObjCErrorBox = { current: null };
    const canEval = ctx.canEvaluatePolicy(LocalAuthMod.LAPolicy.LAPolicyDeviceOwnerAuthentication, errBox);
    assert.equal(typeof canEval, "boolean");
    errBox.current?.raw.dispose();
  });

  it("renders a PNG with CoreGraphics + CoreText + ImageIO and recognizes the text back via Vision OCR", () => {
    const tmp = mkdtempSync(join(tmpdir(), "node-macos-vision-ocr-"));
    try {
      const pngPath = join(tmp, "ocr-target.png");
      const w = 640;
      const h = 160;
      const { CGRect, CGPoint, CGSize, CGColorSpaceCreateDeviceRGB, CGBitmapContextCreate, CGImageAlphaInfo, CGContextSetRGBFillColor, CGContextFillRect, CGContextSetTextPosition, CGBitmapContextCreateImage } = CoreGraphicsMod;

      using cs = CGColorSpaceCreateDeviceRGB()!;
      using ctx = CGBitmapContextCreate(null, w, h, 8, w * 4, cs, CGImageAlphaInfo.kCGImageAlphaPremultipliedLast)!;

      // White background, high-contrast black bold text for 100% deterministic OCR
      CGContextSetRGBFillColor(ctx, 1, 1, 1, 1);
      CGContextFillRect(ctx, new CGRect({ origin: new CGPoint({ x: 0, y: 0 }), size: new CGSize({ width: w, height: h }) }));

      using font = CoreTextMod.CTFontCreateWithName("Helvetica-Bold", 48, null)!;
      using attrs = toCFDictionary({
        [CoreTextMod.kCTFontAttributeName.value]: font,
        [CoreTextMod.kCTForegroundColorFromContextAttributeName.value]: true,
      });
      using attrStr = CoreFoundationMod.CFAttributedStringCreate(null, "MACOS VISION 2026", attrs)!;
      using line = CoreTextMod.CTLineCreateWithAttributedString(attrStr)!;

      CGContextSetRGBFillColor(ctx, 0, 0, 0, 1);
      CGContextSetTextPosition(ctx, 40, 62);
      CoreTextMod.CTLineDraw(line, ctx);

      using img = CGBitmapContextCreateImage(ctx)!;
      using url = toCFURL(pngPath);
      using pngType = toCFString("public.png");
      using dest = ImageIOMod.CGImageDestinationCreateWithURL(url, pngType, 1, null)!;
      ImageIOMod.CGImageDestinationAddImage(dest, img, null);
      assert.equal(ImageIOMod.CGImageDestinationFinalize(dest), true);

      // Verify ImageIO decodes our rendered PNG back with exact 640x160 dimensions
      using src = ImageIOMod.CGImageSourceCreateWithURL(url, null)!;
      assert.ok(src !== null);
      using decodedImg = ImageIOMod.CGImageSourceCreateImageAtIndex(src, 0, null)!;
      assert.ok(decodedImg !== null);
      assert.equal(CoreGraphicsMod.CGImageGetWidth(decodedImg), w);
      assert.equal(CoreGraphicsMod.CGImageGetHeight(decodedImg), h);

      // Verify Vision request setup, supported recognition languages, and OCR (when Metal/Espresso compute is permitted)
      using req = new VisionMod.VNRecognizeTextRequest();
      req.recognitionLevel = VisionMod.VNRequestTextRecognitionLevel.VNRequestTextRecognitionLevelAccurate;
      req.usesLanguageCorrection = false;

      using supportedLangs = req.supportedRecognitionLanguagesAndReturn();
      assert.ok(supportedLangs.toArray().includes("en-US"));

      using handler = VisionMod.VNImageRequestHandler.initWithURLOptions(pngPath, {});
      const ocrErrBox: ObjCErrorBox = { current: null };
      const performed = handler.performRequests([req], ocrErrBox);
      ocrErrBox.current?.raw.dispose();

      if (performed) {
        using results = req.results;
        assert.ok(results && results.count >= 1);

        const recognizedLines: string[] = [];
        for (const item of results) {
          if (!item) continue;
          using obs = item.as(VisionMod.VNRecognizedTextObservation);
          using topList = obs.topCandidates(1);
          if (topList.count > 0) {
            using candidate = topList.getAt(0);
            recognizedLines.push(candidate.string);
          }
        }
        const joined = recognizedLines.join(" ").toUpperCase();
        assert.ok(joined.includes("MACOS") && joined.includes("VISION") && joined.includes("2026"), `Unexpected OCR output: ${joined}`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("subclasses AppKit NSView in ES6 with override + super and checks cross-class instanceof", () => {
    const { NSView, NSButton, NSColor } = AppKitMod;
    const { CGRect, CGPoint, CGSize } = CoreGraphicsMod;
    let drawCalls = 0;

    abstract class NSViewBase extends ObjCObject {
      get flipped(): boolean {
        return false;
      }
      drawRect(_r: any): void {}
    }
    class TestCustomView extends (NSView as unknown as typeof NSViewBase & {
      new (...args: any[]): NSViewBase;
      initWithFrame<T>(this: any, frame: any): T;
    }) {
      tagValue = 99;

      override get flipped(): boolean {
        return true;
      }

      override drawRect(dirtyRect: any): void {
        drawCalls += 1;
        super.drawRect(dirtyRect);
      }
    }

    const r = new CGRect({
      origin: new CGPoint({ x: 0, y: 0 }),
      size: new CGSize({ width: 120, height: 60 }),
    });
    using view = TestCustomView.initWithFrame<InstanceType<typeof TestCustomView>>(r);
    assert.equal(view.tagValue, 99);
    assert.equal(view instanceof TestCustomView, true);
    assert.equal(view instanceof NSView, true);
    const sendIsFlipped = getMsgSend("B:", ObjCBoolCType, []);
    assert.equal(fromObjCBool(sendIsFlipped(view.address, sel("isFlipped"))), true);

    view.drawRect(r);
    assert.equal(drawCalls, 1);

    using btn = NSButton.buttonWithTitleTargetAction("OK", null, 0n);
    assert.equal(btn instanceof NSButton, true);
    assert.equal(btn instanceof NSView, true);
    assert.equal(btn instanceof TestCustomView, false);

    using blue = NSColor.systemBlueColor;
    assert.ok(blue.address !== 0n);
  });
});
