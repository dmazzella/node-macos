import { spawnSync } from "node:child_process";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";

interface ExampleSpec {
  readonly id: string;
}

const EXAMPLES: readonly ExampleSpec[] = [
  // ── C & CoreFoundation Frameworks ────────────────────────────────────
  { id: "c/system-info" },
  { id: "c/coregraphics-imageio" },
  { id: "c/accessibility" },

  // ── Objective-C Frameworks (Foundation, Touch ID, Vision, BLE, ...) ──
  { id: "objc/touch-id" },
  { id: "objc/vision-ocr" },
  { id: "objc/notifications" },
  { id: "objc/bluetooth-scan" },

  // ── AppKit Native macOS UI ───────────────────────────────────────────
  { id: "appkit/hello" },
  { id: "appkit/async" },
  { id: "appkit/gallery" },
];

const rawArgs = process.argv.slice(2);
const forceRefresh = rawArgs.includes("--force");
const filters = rawArgs
  .filter((a) => a !== "--force")
  .map((arg) => arg.replace(/\\/g, "/").replace(/\/+$/, ""));
const selected =
  filters.length === 0
    ? EXAMPLES
    : EXAMPLES.filter((ex) => filters.some((f) => ex.id === f || ex.id.startsWith(`${f}/`)));

if (selected.length === 0) {
  console.error(`No examples matched: ${filters.join(", ")}`);
  console.error(`Available: ${EXAMPLES.map((e) => e.id).join(", ")}`);
  process.exit(1);
}

const root = resolve(import.meta.dirname, "..");
const cliPath = join(root, "dist", "cli", "index.js");

for (const ex of selected) {
  const exampleDir = join(root, "examples", ...ex.id.split("/"));
  const outDir = join(exampleDir, "generated");
  rmSync(outDir, { recursive: true, force: true });

  const args = [cliPath, "generate", "--scan", exampleDir, "--out", outDir, ...(forceRefresh ? ["--force"] : [])];

  console.log(`\n==> Scanning & generating examples/${ex.id}/generated`);
  const res = spawnSync(process.execPath, args, { cwd: root, stdio: "inherit" });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}
