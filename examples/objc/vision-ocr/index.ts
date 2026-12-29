/**
 * macOS Native Vision OCR on any image file (PNG, JPG, HEIC, TIFF, PDF, WebP) — 100% pure Objective-C FFI.
 *
 * Direct macOS counterpart to `@node-ctypes/windows` `examples/winrt/ocr-image`:
 *   - Zero Tesseract, zero Swift/C++ compilation: uses `VNImageRequestHandler` + `VNRecognizeTextRequest`
 *   - Automatic `NSURL` boxing from plain file path string, `NSArray` marshaling, and `NSError **` -> `ObjCError`
 *
 * Generate projections once:
 *   npm run examples:gen -- objc/vision-ocr
 *
 * Run on any image:
 *   node examples/objc/vision-ocr/index.ts path/to/image.png
 */
import { resolve } from "node:path";
import {
  VNImageRequestHandler,
  VNRecognizedTextObservation,
  VNRecognizeTextRequest,
  VNRequestTextRecognitionLevel,
} from "./generated/Vision.ts";

const inputPath = process.argv[2];
if (!inputPath) {
  console.error("Usage: node examples/objc/vision-ocr/index.ts <path-to-image.png|jpg|heic>");
  process.exit(1);
}

const absPath = resolve(inputPath);
const t0 = performance.now();

using request = new VNRecognizeTextRequest();
request.recognitionLevel = VNRequestTextRecognitionLevel.VNRequestTextRecognitionLevelAccurate;
request.usesLanguageCorrection = true;

using handler = VNImageRequestHandler.initWithURLOptions(absPath, {});
handler.performRequests([request]);

const elapsedMs = Math.round(performance.now() - t0);
using results = request.results;
const count = results?.count ?? 0;

console.log(`File:         ${absPath}`);
console.log(`Observations: ${count} line(s) recognized in ${elapsedMs} ms\n`);

if (results) {
  let lineIdx = 0;
  for (const rawObs of results) {
    if (!rawObs) continue;
    using rawHandle = rawObs;
    using obs = rawHandle.as(VNRecognizedTextObservation);
    using candidates = obs.topCandidates(1);
    if (candidates.count === 0) continue;
    using top = candidates.getAt(0);
    const box = obs.boundingBox;
    lineIdx += 1;
    console.log(
      `Line ${lineIdx} [${(top.confidence * 100).toFixed(1)}% @ (${box.origin.x.toFixed(2)}, ${box.origin.y.toFixed(2)}, ${box.size.width.toFixed(2)}x${box.size.height.toFixed(2)})]: ${top.string}`,
    );
  }
}
