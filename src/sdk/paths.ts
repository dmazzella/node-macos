import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { MacOSArch } from "./schema.ts";

/** Default target architecture matching the running Node.js process (`arm64` or `x64`). */
export function defaultMacOSArch(): MacOSArch {
  return process.arch === "x64" ? "x64" : "arm64";
}

/** Parse and validate a CLI `--arch` string (`arm64` | `x64` | `x86_64` | `aarch64`). */
export function parseMacOSArch(arch?: string): MacOSArch {
  if (!arch) return defaultMacOSArch();
  const norm = arch.trim().toLowerCase();
  if (norm === "arm64" || norm === "aarch64" || norm === "arm64e") return "arm64";
  if (norm === "x64" || norm === "x86_64" || norm === "amd64") return "x64";
  throw new Error(`Unsupported macOS architecture "${arch}" (expected "arm64" or "x64")`);
}

let cachedDefaultSdkPath: string | null | undefined;

/**
 * Locate the installed Apple `MacOSX.sdk` root directory.
 *
 * Checks `explicitPath`, `NODE_MACOS_SDK_PATH`, CommandLineTools `/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk`,
 * Xcode `/Applications/Xcode.app/.../MacOSX.sdk`, and `xcrun --show-sdk-path`.
 */
export function resolveMacOSSdkPath(explicitPath?: string): string | null {
  if (explicitPath) {
    const abs = resolve(explicitPath);
    return existsSync(abs) ? abs : null;
  }
  const envSdk = process.env.NODE_MACOS_SDK_PATH;
  if (envSdk) {
    const abs = resolve(envSdk);
    if (existsSync(abs)) return abs;
  }
  if (cachedDefaultSdkPath !== undefined) {
    return cachedDefaultSdkPath;
  }

  const standardCandidates = [
    "/Library/Developer/CommandLineTools/SDKs/MacOSX.sdk",
    "/Applications/Xcode.app/Contents/Developer/Platforms/MacOSX.platform/Developer/SDKs/MacOSX.sdk",
  ];
  for (const candidate of standardCandidates) {
    if (existsSync(join(candidate, "System", "Library", "Frameworks"))) {
      cachedDefaultSdkPath = candidate;
      return candidate;
    }
  }

  if (process.platform === "darwin") {
    try {
      const out = execFileSync("xcrun", ["--sdk", "macosx", "--show-sdk-path"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (out && existsSync(out)) {
        cachedDefaultSdkPath = out;
        return out;
      }
    } catch {
      // CommandLineTools / Xcode not installed.
    }
  }

  cachedDefaultSdkPath = null;
  return null;
}

/** Read the macOS SDK version string (e.g. `"15.2"`, `"26.0"`) from `<sdkPath>/SDKSettings.json`. */
export function readMacOSSdkVersion(sdkPath: string): string {
  const settingsFile = join(sdkPath, "SDKSettings.json");
  if (existsSync(settingsFile)) {
    try {
      const parsed = JSON.parse(readFileSync(settingsFile, "utf8")) as { Version?: string };
      if (typeof parsed.Version === "string" && parsed.Version.trim()) {
        return parsed.Version.trim();
      }
    } catch {
      // Fallback below.
    }
  }
  return "unknown";
}

/** Resolve the Clang binary path (`CLANG` env var or `"clang"` on `PATH`). */
export function resolveClangBinary(explicitClang?: string): string {
  return explicitClang ?? process.env.CLANG ?? "clang";
}

/** Default cache directory for distilled `.macos.json` framework metadata and Clang `.pcm` modules. */
export function defaultSdkCacheDir(sdkVersion: string, arch: MacOSArch): string {
  if (process.env.NODE_MACOS_CACHE_DIR) {
    return join(resolve(process.env.NODE_MACOS_CACHE_DIR), `${sdkVersion}-${arch}`);
  }
  return join(tmpdir(), "node-macos-sdk-cache", `${sdkVersion}-${arch}`);
}
