import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { threadId } from "node:worker_threads";
import { extractFrameworkFromSdk } from "./clang-ast.ts";
import { defaultMacOSArch, defaultSdkCacheDir, readMacOSSdkVersion, resolveMacOSSdkPath } from "./paths.ts";
import { MACOS_EXTRACTOR_VERSION } from "./schema.ts";
import { readFrameworkTbd } from "./tbd.ts";
import type { ParsedTbdExports } from "./tbd.ts";
import type { MacOSArch, MacOSFrameworkDoc, MacOSSearchMatch } from "./schema.ts";

/** Valid macOS framework identifier pattern (prevents path traversal via CLI or untrusted metadata). */
export const SAFE_FRAMEWORK_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export function assertValidFrameworkName(framework: string): void {
  if (!SAFE_FRAMEWORK_NAME_RE.test(framework)) {
    throw new Error(`Invalid macOS framework identifier "${framework}"`);
  }
}

function uniqueTmpFile(targetPath: string): string {
  const nonce = Math.random().toString(36).slice(2, 10);
  return `${targetPath}.${process.pid}.${threadId}.${nonce}.tmp`;
}

function isValidFrameworkDoc(value: unknown, expectedFramework?: string): value is MacOSFrameworkDoc {
  if (!value || typeof value !== "object") return false;
  const doc = value as Partial<MacOSFrameworkDoc>;
  if (doc.formatVersion !== 1 || typeof doc.framework !== "string" || !SAFE_FRAMEWORK_NAME_RE.test(doc.framework)) {
    return false;
  }
  if (expectedFramework && doc.framework !== expectedFramework) return false;
  return Array.isArray(doc.classes) && Array.isArray(doc.functions) && Array.isArray(doc.structs) && Array.isArray(doc.enums);
}

/** Options for {@link MacOSSdkStore}. */
export interface MacOSSdkStoreOptions {
  /** Explicit path to `MacOSX.sdk` (auto-detected on macOS if omitted). */
  readonly sdkPath?: string;
  /** Optional directory containing pre-extracted `<Framework>.macos.json` metadata files (enables cross-platform offline codegen). */
  readonly metadataDirs?: readonly string[];
  /** Target CPU architecture (default: current Node process arch `arm64` or `x64`). */
  readonly arch?: MacOSArch;
  /** Custom directory for caching distilled `.macos.json` files and Clang `.pcm` modules. */
  readonly cacheDir?: string;
  /** Custom `clang` binary path. */
  readonly clangPath?: string;
  /** Ignore existing `.macos.json` disk cache and re-extract with Clang. */
  readonly forceRefresh?: boolean;
}

/** Options for {@link MacOSSdkStore.search}. */
export interface MacOSSearchOptions {
  /** Case-insensitive framework name substring filter (e.g. `"Auth"`, `"Graphics"`). */
  readonly frameworkFilter?: string;
  /** Maximum number of matches returned (default `200`). */
  readonly limit?: number;
}

/**
 * Metadata repository and cross-framework symbol search engine for macOS frameworks
 * (counterpart to `WinMdStore` and `Win32MdStore` in `@node-ctypes/windows`).
 *
 * Combines instant zero-Clang `.tbd` stub scanning across all 280+ SDK frameworks with
 * sub-second Clang Module AST extraction cached as compact `<Framework>.macos.json` documents.
 */
export class MacOSSdkStore {
  readonly arch: MacOSArch;
  readonly sdkPath: string | null;
  readonly sdkVersion: string;
  readonly cacheDir: string;
  readonly metadataDirs: readonly string[];
  readonly #clangPath?: string;
  readonly #forceRefresh: boolean;
  readonly #memoryDocs = new Map<string, MacOSFrameworkDoc>();
  readonly #tbdCache = new Map<string, ParsedTbdExports | null>();
  #frameworkList: string[] | null = null;

  constructor(options: MacOSSdkStoreOptions = {}) {
    this.arch = options.arch ?? defaultMacOSArch();
    this.sdkPath = resolveMacOSSdkPath(options.sdkPath);
    this.sdkVersion = this.sdkPath ? readMacOSSdkVersion(this.sdkPath) : "portable";
    this.cacheDir = options.cacheDir ? resolve(options.cacheDir) : defaultSdkCacheDir(this.sdkVersion, this.arch);
    this.metadataDirs = (options.metadataDirs ?? []).map((d) => resolve(d));
    this.#clangPath = options.clangPath;
    this.#forceRefresh = Boolean(options.forceRefresh);
  }

  /** Inject an in-memory {@link MacOSFrameworkDoc} (useful for unit tests and synthetic fixtures). */
  addFrameworkDoc(doc: MacOSFrameworkDoc): void {
    assertValidFrameworkName(doc.framework);
    this.#memoryDocs.set(doc.framework, doc);
    this.#frameworkList = null;
  }

  /** List all available framework names sorted alphabetically, with optional case-insensitive substring filter. */
  listFrameworks(filter?: string): string[] {
    if (!this.#frameworkList) {
      const names = new Set<string>(this.#memoryDocs.keys());
      for (const dir of this.metadataDirs) {
        if (!existsSync(dir)) continue;
        for (const entry of readdirSync(dir)) {
          if (entry.endsWith(".macos.json")) {
            const fw = entry.slice(0, -".macos.json".length);
            if (SAFE_FRAMEWORK_NAME_RE.test(fw)) {
              names.add(fw);
            }
          }
        }
      }
      if (this.sdkPath) {
        const fwRoot = join(this.sdkPath, "System", "Library", "Frameworks");
        if (existsSync(fwRoot)) {
          for (const entry of readdirSync(fwRoot)) {
            if (entry.endsWith(".framework") && !entry.startsWith("_")) {
              const fw = entry.slice(0, -".framework".length);
              if (SAFE_FRAMEWORK_NAME_RE.test(fw)) {
                names.add(fw);
              }
            }
          }
        }
      }
      this.#frameworkList = [...names].sort();
    }
    if (!filter) return [...this.#frameworkList];
    const needle = filter.toLowerCase();
    return this.#frameworkList.filter((name) => name.toLowerCase().includes(needle));
  }

  /** Check whether `framework` exists in memory, metadata directories, or `MacOSX.sdk`. */
  hasFramework(framework: string): boolean {
    if (!SAFE_FRAMEWORK_NAME_RE.test(framework)) return false;
    if (this.#memoryDocs.has(framework)) return true;
    for (const dir of this.metadataDirs) {
      if (existsSync(join(dir, `${framework}.macos.json`))) {
        return true;
      }
      const fallbackJson = join(dir, `${framework}.json`);
      if (existsSync(fallbackJson)) {
        try {
          const parsed = JSON.parse(readFileSync(fallbackJson, "utf8"));
          if (isValidFrameworkDoc(parsed, framework)) return true;
        } catch {
          // Not a valid framework doc.
        }
      }
    }
    if (this.sdkPath) {
      return existsSync(join(this.sdkPath, "System", "Library", "Frameworks", `${framework}.framework`));
    }
    return false;
  }

  /** Load or extract full {@link MacOSFrameworkDoc} metadata for `framework`. */
  getFramework(framework: string): MacOSFrameworkDoc {
    assertValidFrameworkName(framework);
    const inMem = this.#memoryDocs.get(framework);
    if (inMem) return inMem;

    // 1. Explicit portable `--metadata <dir>` directories
    for (const dir of this.metadataDirs) {
      for (const candidate of [join(dir, `${framework}.macos.json`), join(dir, `${framework}.json`)]) {
        if (existsSync(candidate)) {
          try {
            const parsed = JSON.parse(readFileSync(candidate, "utf8"));
            if (isValidFrameworkDoc(parsed, framework)) {
              this.#memoryDocs.set(framework, parsed);
              return parsed;
            }
          } catch {
            // Continue searching.
          }
        }
      }
    }

    // 2. Disk cache `<cacheDir>/<Framework>.macos.json`
    const cachedFile = join(this.cacheDir, `${framework}.macos.json`);
    if (!this.#forceRefresh && existsSync(cachedFile)) {
      try {
        const parsed = JSON.parse(readFileSync(cachedFile, "utf8"));
        if (
          isValidFrameworkDoc(parsed, framework) &&
          parsed.extractorVersion === MACOS_EXTRACTOR_VERSION &&
          parsed.arch === this.arch &&
          (this.sdkVersion === "portable" || parsed.sdkVersion === this.sdkVersion)
        ) {
          this.#memoryDocs.set(framework, parsed);
          return parsed;
        }
      } catch {
        // Re-extract corrupted or outdated cache entry.
      }
    }

    if (!this.sdkPath) {
      throw new Error(
        `No macOS SDK or prebuilt metadata found for framework "${framework}". Pass --metadata <dir>, set NODE_MACOS_SDK_PATH, or install Xcode Command Line Tools.`,
      );
    }

    // 3. Extract via Clang `-fmodules -fmodule-name=<Fw>` and write atomically to cache
    const doc = extractFrameworkFromSdk({
      sdkPath: this.sdkPath,
      framework,
      arch: this.arch,
      clangPath: this.#clangPath,
      moduleCacheDir: join(this.cacheDir, "clang-pcm"),
    });

    try {
      mkdirSync(this.cacheDir, { recursive: true });
      const tmpFile = uniqueTmpFile(cachedFile);
      writeFileSync(tmpFile, JSON.stringify(doc), "utf8");
      renameSync(tmpFile, cachedFile);
    } catch {
      // Cache write failure is non-fatal (read-only FS / sandbox).
    }

    this.#memoryDocs.set(framework, doc);
    return doc;
  }

  /** Persist distilled `.macos.json` metadata files for `frameworks` into `outDir`. */
  writeIndex(frameworks: readonly string[], outDir: string): string[] {
    const absOut = resolve(outDir);
    mkdirSync(absOut, { recursive: true });
    const written: string[] = [];
    for (const fw of frameworks) {
      assertValidFrameworkName(fw);
      const doc = this.getFramework(fw);
      const dest = join(absOut, `${fw}.macos.json`);
      const tmp = uniqueTmpFile(dest);
      writeFileSync(tmp, JSON.stringify(doc, null, 2), "utf8");
      renameSync(tmp, dest);
      written.push(dest);
    }
    return written;
  }

  #getTbd(framework: string): ParsedTbdExports | null {
    if (this.#tbdCache.has(framework)) return this.#tbdCache.get(framework)!;
    const parsed = this.sdkPath ? readFrameworkTbd(this.sdkPath, framework, this.arch) : null;
    this.#tbdCache.set(framework, parsed);
    return parsed;
  }

  /**
   * Search across all macOS frameworks for classes, protocols, functions, structs, enums,
   * typedefs, or constants matching `queries` (case-insensitive substring match).
   *
   * Scans all matching frameworks first, ranks exact matches -> prefix matches -> substring matches,
   * and then applies `limit` so late-alphabetical frameworks (`Vision`, `WebKit`) are never hidden.
   */
  search(queries: string | readonly string[], options: MacOSSearchOptions = {}): MacOSSearchMatch[] {
    const terms = (typeof queries === "string" ? [queries] : queries)
      .map((q) => q.trim().toLowerCase())
      .filter(Boolean);
    if (terms.length === 0) return [];

    const limit = Math.max(1, options.limit ?? 200);
    const frameworks = this.listFrameworks(options.frameworkFilter);
    const matches: MacOSSearchMatch[] = [];
    const seen = new Set<string>();

    const matchesQuery = (symbolName: string): boolean => {
      const lower = symbolName.toLowerCase();
      return terms.some((t) => lower.includes(t));
    };

    const pushMatch = (m: MacOSSearchMatch): void => {
      const key = `${m.framework}|${m.kind}|${m.name}`;
      if (seen.has(key)) return;
      seen.add(key);
      matches.push(m);
    };

    for (const fw of frameworks) {
      let richDoc: MacOSFrameworkDoc | null = this.#memoryDocs.get(fw) ?? null;
      if (!richDoc) {
        for (const dir of this.metadataDirs) {
          for (const candidate of [join(dir, `${fw}.macos.json`), join(dir, `${fw}.json`)]) {
            if (existsSync(candidate)) {
              try {
                const parsed = JSON.parse(readFileSync(candidate, "utf8"));
                if (isValidFrameworkDoc(parsed, fw)) {
                  richDoc = parsed;
                  this.#memoryDocs.set(fw, parsed);
                  break;
                }
              } catch {
                // Ignore
              }
            }
          }
          if (richDoc) break;
        }
      }
      if (!richDoc) {
        const cachedFile = join(this.cacheDir, `${fw}.macos.json`);
        if (existsSync(cachedFile)) {
          try {
            const parsed = JSON.parse(readFileSync(cachedFile, "utf8"));
            if (isValidFrameworkDoc(parsed, fw) && parsed.extractorVersion === MACOS_EXTRACTOR_VERSION && parsed.arch === this.arch) {
              richDoc = parsed;
              this.#memoryDocs.set(fw, parsed);
            }
          } catch {
            // Ignore
          }
        }
      }

      if (richDoc) {
        for (const c of richDoc.classes) {
          if (matchesQuery(c.name)) pushMatch({ framework: fw, name: c.name, kind: "class", detail: c.superclass ? `extends ${c.superclass}` : undefined });
        }
        for (const p of richDoc.protocols) {
          if (matchesQuery(p.name)) pushMatch({ framework: fw, name: p.name, kind: "protocol" });
        }
        for (const fn of richDoc.functions) {
          if (matchesQuery(fn.name)) pushMatch({ framework: fw, name: fn.name, kind: "function" });
        }
        for (const s of richDoc.structs) {
          if (matchesQuery(s.name)) pushMatch({ framework: fw, name: s.name, kind: "struct" });
        }
        for (const e of richDoc.enums) {
          if (matchesQuery(e.name)) pushMatch({ framework: fw, name: e.name, kind: "enum" });
        }
        for (const td of richDoc.typedefs) {
          if (matchesQuery(td.name)) pushMatch({ framework: fw, name: td.name, kind: "typedef" });
        }
        for (const cst of richDoc.constants) {
          if (matchesQuery(cst.name)) pushMatch({ framework: fw, name: cst.name, kind: "constant" });
        }
        continue;
      }

      // Fast `.tbd` scan without running Clang
      const tbd = this.#getTbd(fw);
      if (!tbd) continue;
      for (const clsName of tbd.objcClasses) {
        if (matchesQuery(clsName)) pushMatch({ framework: fw, name: clsName, kind: "class" });
      }
      for (const sym of tbd.cSymbols) {
        if (matchesQuery(sym)) {
          const kind = /^k[A-Z]|ErrorDomain$|Attribute$|Key$|Notification$/.test(sym) ? "constant" : "function";
          pushMatch({ framework: fw, name: sym, kind });
        }
      }
    }

    // Rank exact matches first, then prefix matches, then alphabetical
    matches.sort((a, b) => {
      const al = a.name.toLowerCase();
      const bl = b.name.toLowerCase();
      const aExact = terms.includes(al) ? 0 : terms.some((t) => al.startsWith(t)) ? 1 : 2;
      const bExact = terms.includes(bl) ? 0 : terms.some((t) => bl.startsWith(t)) ? 1 : 2;
      if (aExact !== bExact) return aExact - bExact;
      if (a.framework !== b.framework) return a.framework.localeCompare(b.framework);
      return a.name.localeCompare(b.name);
    });

    return matches.slice(0, limit);
  }
}
