/**
 * CoreGraphics + CoreText + ImageIO Vector & Typography PNG Renderer — pure TypeScript.
 *
 * Counterpart to `@node-ctypes/windows` `examples/win32/direct2d-wic`:
 *   - Offscreen RGBA `CGBitmapContext` rendering with `using` (`CFRelease` deterministic disposal)
 *   - Anti-aliased vector shapes + `CoreText` `CTLineDraw` typography
 *   - Native PNG encoding via `ImageIO` `CGImageDestination`
 *
 * Generate projections once:
 *   npm run examples:gen -- c/coregraphics-imageio
 *
 * Run:
 *   node examples/c/coregraphics-imageio/index.ts [output.png]
 */
import { resolve } from "node:path";
import { toCFDictionary, toCFString, toCFURL } from "@node-ctypes/macos/cf";
import {
  CGBitmapContextCreate,
  CGBitmapContextCreateImage,
  CGColorSpaceCreateDeviceRGB,
  CGContextFillRect,
  CGContextSetRGBFillColor,
  CGContextSetRGBStrokeColor,
  CGContextSetTextPosition,
  CGContextStrokeRectWithWidth,
  CGImageAlphaInfo,
  CGPoint,
  CGRect,
  CGSize,
} from "./generated/CoreGraphics.ts";
import {
  CFAttributedStringCreate,
} from "./generated/CoreFoundation.ts";
import {
  CTFontCreateWithName,
  CTLineCreateWithAttributedString,
  CTLineDraw,
  kCTFontAttributeName,
  kCTForegroundColorFromContextAttributeName,
} from "./generated/CoreText.ts";
import {
  CGImageDestinationAddImage,
  CGImageDestinationCreateWithURL,
  CGImageDestinationFinalize,
} from "./generated/ImageIO.ts";

const outPath = resolve(process.argv[2] ?? "coregraphics-demo.png");
const width = 720;
const height = 240;

const rect = (x: number, y: number, w: number, h: number): CGRect =>
  new CGRect({ origin: new CGPoint({ x, y }), size: new CGSize({ width: w, height: h }) });

using colorSpace = CGColorSpaceCreateDeviceRGB();
if (!colorSpace) throw new Error("CGColorSpaceCreateDeviceRGB failed");

// kCGImageAlphaPremultipliedLast = 1
using ctx = CGBitmapContextCreate(null, width, height, 8, width * 4, colorSpace, CGImageAlphaInfo.kCGImageAlphaPremultipliedLast);
if (!ctx) throw new Error("CGBitmapContextCreate failed");

// Background card + accent border
CGContextSetRGBFillColor(ctx, 0.08, 0.11, 0.18, 1.0);
CGContextFillRect(ctx, rect(0, 0, width, height));

CGContextSetRGBFillColor(ctx, 0.16, 0.48, 0.96, 1.0);
CGContextFillRect(ctx, rect(24, 24, 14, height - 48));

CGContextSetRGBStrokeColor(ctx, 0.28, 0.62, 1.0, 0.85);
CGContextStrokeRectWithWidth(ctx, rect(12, 12, width - 24, height - 24), 2);

// Draw crisp typography with CoreText
function drawLabel(text: string, fontName: string, size: number, x: number, y: number, r: number, g: number, b: number): void {
  using cfFontName = toCFString(fontName);
  using font = CTFontCreateWithName(cfFontName, size, null);
  using attrs = toCFDictionary({
    [kCTFontAttributeName.value]: font,
    [kCTForegroundColorFromContextAttributeName.value]: true,
  });
  using cfText = toCFString(text);
  using attrStr = CFAttributedStringCreate(null, cfText, attrs);
  using line = CTLineCreateWithAttributedString(attrStr);

  CGContextSetRGBFillColor(ctx!, r, g, b, 1.0);
  CGContextSetTextPosition(ctx!, x, y);
  CTLineDraw(line, ctx!);
}

drawLabel("NODE-MACOS COREGRAPHICS", "Helvetica-Bold", 36, 58, 140, 1.0, 1.0, 1.0);
drawLabel("Pure TypeScript FFI on Apple Silicon (Zero C++)", "Helvetica", 22, 58, 82, 0.72, 0.86, 1.0);

// Export to PNG via ImageIO
using image = CGBitmapContextCreateImage(ctx);
if (!image) throw new Error("CGBitmapContextCreateImage failed");

using outUrl = toCFURL(outPath);
using pngUti = toCFString("public.png");
using dest = CGImageDestinationCreateWithURL(outUrl, pngUti, 1, null);
if (!dest) throw new Error("CGImageDestinationCreateWithURL failed");

CGImageDestinationAddImage(dest, image, null);
if (!CGImageDestinationFinalize(dest)) {
  throw new Error("CGImageDestinationFinalize failed");
}

console.log(`Rendered ${width}x${height} PNG to ${outPath}`);
