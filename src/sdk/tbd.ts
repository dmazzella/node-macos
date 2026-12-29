import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { MacOSArch } from "./schema.ts";

/** Parsed symbol and install-name exports from an Apple `.tbd` (`tapi-tbd` v3/v4) stub file. */
export interface ParsedTbdExports {
  readonly framework: string;
  readonly installName: string;
  /** Exported C function and global variable names (stripped of leading Mach-O `_`). */
  readonly cSymbols: ReadonlySet<string>;
  /** Exported Objective-C runtime class names. */
  readonly objcClasses: ReadonlySet<string>;
  /** Top-level framework names re-exported by this umbrella framework (e.g. `CoreGraphics`, `ImageIO`). */
  readonly reexportedFrameworks: readonly string[];
}

function targetListMatchesArch(targetsText: string, arch: MacOSArch): boolean {
  const items = targetsText
    .split(",")
    .map((s) => s.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
  for (const t of items) {
    // Strictly require `-macos` (reject `-maccatalyst`, `-ios`, `-tvos`, etc.)
    if (!t.endsWith("-macos")) continue;
    if (arch === "arm64" && (t.startsWith("arm64-") || t.startsWith("arm64e-") || t.startsWith("arm64e."))) {
      return true;
    }
    if (arch === "x64" && t.startsWith("x86_64-")) {
      return true;
    }
  }
  return false;
}

function parseBracketList(raw: string): string[] {
  const out: string[] = [];
  let i = 0;
  const len = raw.length;
  while (i < len) {
    const ch = raw[i];
    if (ch === "[" || ch === "]" || ch === "," || ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let val = "";
      while (i < len && raw[i] !== quote) {
        if (raw[i] === "\\" && i + 1 < len) {
          i++;
        }
        val += raw[i++];
      }
      if (i < len && raw[i] === quote) i++;
      if (val) out.push(val);
      continue;
    }
    let j = i;
    while (j < len && raw[j] !== "," && raw[j] !== "]" && raw[j] !== " " && raw[j] !== "\t" && raw[j] !== "\r" && raw[j] !== "\n") {
      j++;
    }
    const token = raw.slice(i, j).trim();
    if (token) out.push(token);
    i = j;
  }
  return out;
}

function extractTopLevelFrameworkFromInstallName(libPath: string, selfFramework: string): string | null {
  // Match `/System/Library/Frameworks/<Fw>.framework/...` (but NOT embedded `/Frameworks/<Sub>.framework` inside `selfFramework`)
  const m = /^\/System\/Library\/Frameworks\/([A-Za-z0-9_]+)\.framework\//.exec(libPath);
  if (!m) return null;
  const fw = m[1];
  return fw !== selfFramework ? fw : null;
}

function recordCOrObjCSymbol(rawSym: string, cSymbols: Set<string>, objcClasses: Set<string>): void {
  // Skip Swift (_$s...) and C++ Itanium (__Z... / _Z...) mangled symbols
  if (rawSym.startsWith("_$s") || rawSym.startsWith("$s") || rawSym.startsWith("_$S") || rawSym.startsWith("__Z") || rawSym.startsWith("_Z")) return;
  if (rawSym.startsWith("_OBJC_CLASS_$_")) {
    objcClasses.add(rawSym.slice("_OBJC_CLASS_$_".length));
    return;
  }
  if (rawSym.startsWith("_OBJC_METACLASS_$_") || rawSym.startsWith("_OBJC_IVAR_$_") || rawSym.startsWith("_OBJC_EHTYPE_$_")) {
    return;
  }
  if (rawSym.startsWith("$ld$")) return;
  if (rawSym.startsWith("_")) {
    const clean = rawSym.slice(1);
    if (clean && !clean.startsWith("_") && /^[A-Za-z][A-Za-z0-9_]*$/.test(clean)) {
      cSymbols.add(clean);
    } else if (clean && /^k[A-Z]|^[A-Za-z_][A-Za-z0-9_]*$/.test(clean)) {
      cSymbols.add(clean);
    }
  }
}

function parseSingleTbdDocument(
  docText: string,
  framework: string,
  arch: MacOSArch,
  cSymbols: Set<string>,
  objcClasses: Set<string>,
  reexports: Set<string>,
): string | null {
  let installName: string | null = null;
  const installMatch = /^\s*install-name:\s*(['"]?)([^\r\n'"]+)\1/m.exec(docText);
  if (installMatch) {
    installName = installMatch[2].trim();
  }

  // Check top-level targets header
  const topTargetsMatch = /^targets:\s*\[([^\]]+)\]/m.exec(docText);
  if (topTargetsMatch && !targetListMatchesArch(topTargetsMatch[1], arch)) {
    return installName;
  }

  // Walk block items (`- targets: [ ... ]` followed by `libraries:`, `symbols:`, `objc-classes:`)
  const lines = docText.split(/\r?\n/);
  let i = 0;
  let currentTargetsMatch = true;

  const collectBracketContinuation = (startLineIdx: number, firstBracketPos: number): { text: string; nextIdx: number } => {
    const firstChunk = lines[startLineIdx].slice(firstBracketPos);
    const firstClose = firstChunk.indexOf("]");
    if (firstClose >= 0) {
      return { text: firstChunk.slice(0, firstClose + 1), nextIdx: startLineIdx + 1 };
    }
    const chunks: string[] = [firstChunk];
    let idx = startLineIdx;
    while (idx + 1 < lines.length) {
      idx += 1;
      const nextLine = lines[idx];
      const closeIdx = nextLine.indexOf("]");
      if (closeIdx >= 0) {
        chunks.push(nextLine.slice(0, closeIdx + 1));
        break;
      }
      chunks.push(nextLine);
    }
    return {
      text: chunks.join("\n"),
      nextIdx: idx + 1,
    };
  };

  while (i < lines.length) {
    const line = lines[i];
    const targetMatch = /^\s*-\s*targets:\s*(\[.*)$/.exec(line);
    if (targetMatch) {
      const bracketIdx = line.indexOf("[");
      const { text, nextIdx } = collectBracketContinuation(i, bracketIdx);
      currentTargetsMatch = targetListMatchesArch(text.slice(1, -1), arch);
      i = nextIdx;
      continue;
    }

    const keyBracketMatch = /^\s*(libraries|re-exports|symbols|weak-symbols|objc-classes):\s*(\[.*)$/.exec(line);
    if (keyBracketMatch) {
      const key = keyBracketMatch[1];
      const bracketIdx = line.indexOf("[");
      const { text, nextIdx } = collectBracketContinuation(i, bracketIdx);
      if (currentTargetsMatch) {
        const items = parseBracketList(text);
        if (key === "libraries" || key === "re-exports") {
          for (const lib of items) {
            const topFw = extractTopLevelFrameworkFromInstallName(lib, framework);
            if (topFw) reexports.add(topFw);
          }
        } else if (key === "symbols" || key === "weak-symbols") {
          for (const sym of items) {
            recordCOrObjCSymbol(sym, cSymbols, objcClasses);
          }
        } else if (key === "objc-classes") {
          for (const cls of items) {
            if (cls && !cls.startsWith("_")) objcClasses.add(cls);
          }
        }
      }
      i = nextIdx;
      continue;
    }

    i += 1;
  }

  return installName;
}

/**
 * Parse a `.tbd` (`tapi-tbd` v3/v4) text string (including multi-document umbrella `.tbd` files
 * such as `ApplicationServices.tbd`) for `arch`.
 */
export function parseTbdContent(tbdText: string, framework: string, arch: MacOSArch): ParsedTbdExports {
  const cSymbols = new Set<string>();
  const objcClasses = new Set<string>();
  const reexports = new Set<string>();
  let primaryInstallName = `/System/Library/Frameworks/${framework}.framework/Versions/A/${framework}`;

  const docs = tbdText.split(/^---\s*!tapi-tbd[^\r\n]*/m).filter((chunk) => chunk.trim().length > 0 && !chunk.trim().startsWith("..."));
  const effectiveDocs = docs.length > 0 ? docs : [tbdText];

  effectiveDocs.forEach((doc, idx) => {
    const cleanDoc = doc.replace(/^\.\.\.\s*$/gm, "");
    const inst = parseSingleTbdDocument(cleanDoc, framework, arch, cSymbols, objcClasses, reexports);
    if (idx === 0 && inst) {
      primaryInstallName = inst;
    }
  });

  return {
    framework,
    installName: primaryInstallName,
    cSymbols,
    objcClasses,
    reexportedFrameworks: [...reexports].sort(),
  };
}

/** Locate and parse `<Framework>.tbd` (plus any sub-framework `.tbd`s under `Frameworks/*.framework`) inside `sdkPath`. */
export function readFrameworkTbd(sdkPath: string, framework: string, arch: MacOSArch): ParsedTbdExports | null {
  const fwDir = join(sdkPath, "System", "Library", "Frameworks", `${framework}.framework`);
  const mainTbd = join(fwDir, `${framework}.tbd`);
  if (!existsSync(mainTbd)) return null;

  const base = parseTbdContent(readFileSync(mainTbd, "utf8"), framework, arch);
  const cSymbols = new Set(base.cSymbols);
  const objcClasses = new Set(base.objcClasses);
  const reexports = new Set(base.reexportedFrameworks);

  // Also check nested umbrella `Frameworks/*.framework/<Sub>.tbd` if separate `.tbd` files exist on disk.
  const subFwRoot = join(fwDir, "Frameworks");
  const verSubFwRoot = join(fwDir, "Versions", "Current", "Frameworks");
  const subDir = existsSync(subFwRoot) ? subFwRoot : existsSync(verSubFwRoot) ? verSubFwRoot : null;
  if (subDir) {
    for (const entry of readdirSync(subDir)) {
      if (!entry.endsWith(".framework")) continue;
      const subName = basename(entry, ".framework");
      const subTbd = join(subDir, entry, `${subName}.tbd`);
      if (existsSync(subTbd)) {
        const subParsed = parseTbdContent(readFileSync(subTbd, "utf8"), framework, arch);
        for (const s of subParsed.cSymbols) cSymbols.add(s);
        for (const c of subParsed.objcClasses) objcClasses.add(c);
        for (const r of subParsed.reexportedFrameworks) {
          if (r !== framework) reexports.add(r);
        }
      }
    }
  }

  return {
    framework,
    installName: base.installName,
    cSymbols,
    objcClasses,
    reexportedFrameworks: [...reexports].sort(),
  };
}
