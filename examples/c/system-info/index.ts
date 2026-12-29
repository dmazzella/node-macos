/**
 * macOS System & Display Information — pure TypeScript via `@node-ctypes/macos`.
 *
 * Counterpart to `@node-ctypes/windows` `examples/win32/system-info`:
 *   - Lazy framework binding (`CoreGraphics.framework`, `Foundation.framework`)
 *   - Value-struct returns (`CGRect` from `CGDisplayBounds`) & `.async(...)` libuv threadpool calls
 *   - Typed `NSProcessInfo` properties
 *
 * Generate projections once:
 *   npm run examples:gen -- c/system-info
 *
 * Run:
 *   node examples/c/system-info/index.ts
 */
import { CGDisplayBounds, CGDisplayPixelsHigh, CGDisplayPixelsWide, CGMainDisplayID } from "./generated/CoreGraphics.ts";
import { NSProcessInfo } from "./generated/Foundation.ts";

function formatGiB(bytes: number): string {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

using proc = NSProcessInfo.processInfo;
const uptimeSec = Math.floor(proc.systemUptime);
const hours = Math.floor(uptimeSec / 3600);
const mins = Math.floor((uptimeSec % 3600) / 60);

console.log(`Host:            ${proc.hostName}`);
console.log(`OS version:      ${proc.operatingSystemVersionString}`);
console.log(`Process / CPUs:  PID=${proc.processIdentifier}, ${proc.activeProcessorCount}/${proc.processorCount} active cores (node ${process.version}, ${process.arch})`);
console.log(`Physical RAM:    ${formatGiB(Number(proc.physicalMemory))}`);
console.log(`System uptime:   ${hours}h ${mins}m (${uptimeSec}s)`);

const mainDisplay = await CGMainDisplayID.async();
const widthPx = CGDisplayPixelsWide(mainDisplay);
const heightPx = CGDisplayPixelsHigh(mainDisplay);
const bounds = CGDisplayBounds(mainDisplay);

console.log(`Main display ID: 0x${mainDisplay.toString(16)} (${widthPx}x${heightPx} logical pts)`);
console.log(`Display CGRect:  (${bounds.origin.x}, ${bounds.origin.y}) ${bounds.size.width}x${bounds.size.height}`);
