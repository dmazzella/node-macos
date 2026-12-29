import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/** Evaluated `#define` constant value (`bigint` for integers, `number` for floats, `string` for string literals). */
export type EvaluatedMacroValue = bigint | number | string;

interface RawMacroEntry {
  readonly name: string;
  readonly body: string;
}

const SKIPPED_MACRO_NAMES = new Set([
  "NULL",
  "nil",
  "Nil",
  "YES",
  "NO",
  "TRUE",
  "FALSE",
  "true",
  "false",
  "bool",
  "IBAction",
  "IBOutlet",
  "NS_INLINE",
  "CF_INLINE",
]);

function isExcludedMacroName(name: string): boolean {
  if (
    name.startsWith("_") ||
    name.endsWith("_H") ||
    name.endsWith("_H_") ||
    name.endsWith("_INCLUDED") ||
    SKIPPED_MACRO_NAMES.has(name)
  ) {
    return true;
  }
  // Skip compiler / availability / target conditional macros (`TARGET_OS_*`, `__DARWIN_*`, `MAC_OS_X_VERSION_*` allowed)
  if (name.startsWith("TARGET_OS_") || name.startsWith("TARGET_CPU_") || name.startsWith("TARGET_RT_")) {
    return true;
  }
  return false;
}

function stripCComments(source: string): string {
  let out = "";
  let i = 0;
  const len = source.length;
  while (i < len) {
    const ch = source[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      out += ch;
      i++;
      while (i < len && source[i] !== q) {
        if (source[i] === "\\" && i + 1 < len) {
          out += source[i] + source[i + 1];
          i += 2;
        } else {
          out += source[i++];
        }
      }
      if (i < len) out += source[i++];
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      i += 2;
      while (i < len && source[i] !== "\n") i++;
      continue;
    }
    if (ch === "/" && source[i + 1] === "*") {
      i += 2;
      while (i + 1 < len && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i += 2;
      out += " ";
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Extract object-like `#define NAME BODY` entries (excluding function-like `#define NAME(...)`
 * and dead `#if 0` / `#if TARGET_OS_IPHONE` / `#if TARGET_OS_IOS` conditional blocks) from C/ObjC header text.
 */
export function extractObjectLikeDefines(headerSource: string): RawMacroEntry[] {
  const joined = stripCComments(headerSource.replace(/\\\r?\n/g, " "));
  const lines = joined.split(/\r?\n/);
  const entries: RawMacroEntry[] = [];
  const activeStack: boolean[] = [];

  const isCurrentlyActive = (): boolean => activeStack.every(Boolean);
  const evalTrivialIfCond = (cond: string): boolean | null => {
    const c = cond.trim();
    if (c === "0") return false;
    if (c === "1") return true;
    if (/^(?:TARGET_OS_IPHONE|TARGET_OS_IOS|TARGET_OS_WATCH|TARGET_OS_TV|TARGET_OS_VISION|TARGET_OS_WIN32)$/.test(c)) {
      return false;
    }
    if (/^!(?:TARGET_OS_IPHONE|TARGET_OS_IOS|TARGET_OS_WATCH|TARGET_OS_TV|TARGET_OS_WIN32)$/.test(c)) {
      return true;
    }
    if (c === "TARGET_OS_OSX" || c === "TARGET_OS_MAC") return true;
    return null;
  };

  for (const line of lines) {
    const dirMatch = /^\s*#\s*(if|ifdef|ifndef|elif|else|endif)\b(.*)$/.exec(line);
    if (dirMatch) {
      const kw = dirMatch[1];
      const rest = (dirMatch[2] ?? "").trim();
      if (kw === "if") {
        const known = evalTrivialIfCond(rest);
        activeStack.push(isCurrentlyActive() && (known ?? true));
      } else if (kw === "ifdef") {
        const deadSym = /^(?:__cplusplus|WIN32|_WIN32|__linux__)$/.test(rest);
        activeStack.push(isCurrentlyActive() && !deadSym);
      } else if (kw === "ifndef") {
        activeStack.push(isCurrentlyActive());
      } else if (kw === "else") {
        if (activeStack.length > 0) {
          const parentActive = activeStack.slice(0, -1).every(Boolean);
          activeStack[activeStack.length - 1] = parentActive && !activeStack[activeStack.length - 1];
        }
      } else if (kw === "elif") {
        if (activeStack.length > 0) {
          const parentActive = activeStack.slice(0, -1).every(Boolean);
          const known = evalTrivialIfCond(rest);
          activeStack[activeStack.length - 1] = parentActive && (known ?? true);
        }
      } else if (kw === "endif") {
        if (activeStack.length > 0) activeStack.pop();
      }
      continue;
    }

    if (!isCurrentlyActive()) continue;

    const m = /^\s*#\s*define\s+([A-Za-z_][A-Za-z0-9_]*)(\s+(.+))?$/.exec(line);
    if (!m) continue;
    const name = m[1];
    if (isExcludedMacroName(name)) continue;
    const body = (m[3] ?? "").trim();
    if (!body) continue;
    entries.push({ name, body });
  }
  return entries;
}

type MacroToken =
  | { readonly kind: "int"; readonly value: bigint; readonly unsigned?: boolean; readonly bits?: 32 | 64 }
  | { readonly kind: "float"; readonly value: number }
  | { readonly kind: "str"; readonly value: string }
  | { readonly kind: "ident"; readonly value: string }
  | { readonly kind: "op"; readonly value: string };

const CAST_TYPE_NAMES = new Set([
  "int",
  "signed",
  "unsigned",
  "long",
  "short",
  "char",
  "float",
  "double",
  "bool",
  "Boolean",
  "BOOL",
  "int8_t",
  "uint8_t",
  "int16_t",
  "uint16_t",
  "int32_t",
  "uint32_t",
  "int64_t",
  "uint64_t",
  "SInt8",
  "UInt8",
  "Byte",
  "SInt16",
  "UInt16",
  "UniChar",
  "SInt32",
  "UInt32",
  "SInt64",
  "UInt64",
  "size_t",
  "ssize_t",
  "intptr_t",
  "uintptr_t",
  "NSInteger",
  "NSUInteger",
  "CFIndex",
  "CFOptionFlags",
  "CFTypeID",
  "CGFloat",
  "OSStatus",
  "OSErr",
  "FourCharCode",
  "OSType",
]);

function unescapeCString(raw: string): string {
  let out = "";
  let i = 0;
  const len = raw.length;
  while (i < len) {
    if (raw[i] === "\\" && i + 1 < len) {
      const esc = raw[i + 1];
      i += 2;
      if (esc === "n") out += "\n";
      else if (esc === "r") out += "\r";
      else if (esc === "t") out += "\t";
      else if (esc === "a") out += "\x07";
      else if (esc === "b") out += "\b";
      else if (esc === "f") out += "\f";
      else if (esc === "v") out += "\v";
      else if (esc === "x") {
        let hex = "";
        while (i < len && /[0-9a-fA-F]/.test(raw[i]) && hex.length < 2) {
          hex += raw[i++];
        }
        out += hex ? String.fromCharCode(parseInt(hex, 16)) : "x";
      } else if (esc === "u" || esc === "U") {
        const digits = esc === "u" ? 4 : 8;
        const hex = raw.slice(i, i + digits);
        if (hex.length === digits && /^[0-9a-fA-F]+$/.test(hex)) {
          i += digits;
          out += String.fromCodePoint(parseInt(hex, 16));
        } else {
          out += esc;
        }
      } else if (esc >= "0" && esc <= "7") {
        let oct = esc;
        while (i < len && raw[i] >= "0" && raw[i] <= "7" && oct.length < 3) {
          oct += raw[i++];
        }
        out += String.fromCharCode(parseInt(oct, 8) & 0xff);
      } else {
        out += esc;
      }
    } else {
      out += raw[i++];
    }
  }
  return out;
}

function tokenizeMacroExpr(expr: string): MacroToken[] | null {
  const cfstrMatch = /^(?:CFSTR\s*\(\s*"((?:[^"\\]|\\.)*)"\s*\)|@"((?:[^"\\]|\\.)*)")$/.exec(expr.trim());
  if (cfstrMatch) {
    return [{ kind: "str", value: unescapeCString(cfstrMatch[1] ?? cfstrMatch[2] ?? "") }];
  }

  const tokens: MacroToken[] = [];
  let i = 0;
  const len = expr.length;

  while (i < len) {
    const ch = expr[i];
    if (ch === " " || ch === "\t") {
      i++;
      continue;
    }
    if (ch === "@" && expr[i + 1] === '"') {
      i++;
      continue;
    }
    if (ch === '"') {
      i++;
      let raw = "";
      while (i < len && expr[i] !== '"') {
        if (expr[i] === "\\" && i + 1 < len) {
          raw += expr[i] + expr[i + 1];
          i += 2;
        } else {
          raw += expr[i++];
        }
      }
      if (i >= len) return null;
      i++;
      const strVal = unescapeCString(raw);
      const prev = tokens[tokens.length - 1];
      if (prev?.kind === "str") {
        tokens[tokens.length - 1] = { kind: "str", value: prev.value + strVal };
      } else {
        tokens.push({ kind: "str", value: strVal });
      }
      continue;
    }
    if (ch === "'") {
      i++;
      let raw = "";
      while (i < len && expr[i] !== "'") {
        if (expr[i] === "\\" && i + 1 < len) {
          raw += expr[i] + expr[i + 1];
          i += 2;
        } else {
          raw += expr[i++];
        }
      }
      if (i >= len) return null;
      i++;
      const chars = unescapeCString(raw);
      if (chars.length === 0 || chars.length > 8) return null;
      let val = 0n;
      for (let k = 0; k < chars.length; k++) {
        val = (val << 8n) | BigInt(chars.charCodeAt(k) & 0xff);
      }
      tokens.push({ kind: "int", value: val });
      continue;
    }
    if ((ch >= "0" && ch <= "9") || (ch === "." && expr[i + 1] >= "0" && expr[i + 1] <= "9")) {
      let j = i;
      while (j < len && /[0-9a-fA-FxXbBoO._]/.test(expr[j])) {
        j++;
      }
      if (
        j < len &&
        (expr[j - 1] === "e" || expr[j - 1] === "E") &&
        (expr[j] === "+" || expr[j] === "-") &&
        !expr.slice(i, j).startsWith("0x") &&
        !expr.slice(i, j).startsWith("0X")
      ) {
        j++;
        while (j < len && /[0-9]/.test(expr[j])) j++;
      }
      while (j < len && /[uUlLfF]/.test(expr[j])) j++;
      const rawNum = expr.slice(i, j).replace(/_/g, "");
      i = j;
      const suffixMatch = /([uUlLfF]+)$/.exec(rawNum);
      const suffix = (suffixMatch?.[1] ?? "").toLowerCase();
      const stripped = rawNum.replace(/[uUlLfF]+$/, "");
      const hasFloatSuffix = suffix.includes("f") && !/^0[xX]/.test(rawNum);
      if (stripped.includes(".") || hasFloatSuffix || (!/^0[xX]/.test(stripped) && /[eE]/.test(stripped))) {
        const f = Number(stripped);
        if (Number.isNaN(f)) return null;
        tokens.push({ kind: "float", value: f });
      } else {
        try {
          const parsedInt = /^0[0-7]+$/.test(stripped) ? BigInt(`0o${stripped.slice(1)}`) : BigInt(stripped);
          const isUnsigned = suffix.includes("u");
          const bits: 32 | 64 = suffix.includes("l") || parsedInt > 0xffffffffn ? 64 : 32;
          tokens.push({ kind: "int", value: parsedInt, unsigned: isUnsigned, bits });
        } catch {
          return null;
        }
      }
      continue;
    }
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z") || ch === "_") {
      let j = i + 1;
      while (j < len && /[A-Za-z0-9_]/.test(expr[j])) j++;
      tokens.push({ kind: "ident", value: expr.slice(i, j) });
      i = j;
      continue;
    }
    const two = expr.slice(i, i + 2);
    if (["<<", ">>", "<=", ">=", "==", "!=", "&&", "||"].includes(two)) {
      tokens.push({ kind: "op", value: two });
      i += 2;
      continue;
    }
    if ("()+-~!*%/&^|<>?:".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    return null;
  }

  return tokens;
}

interface InternalIntVal {
  readonly kind: "int";
  readonly value: bigint;
  readonly unsigned: boolean;
  readonly bits: 32 | 64;
}

type InternalVal = InternalIntVal | number | string;

function applyCastWords(castWords: readonly string[], val: InternalVal, toNum: (v: InternalVal) => number | null): InternalVal | undefined {
  if (castWords.includes("float") || castWords.includes("double") || castWords.includes("CGFloat")) {
    return toNum(val) ?? undefined;
  }
  if (typeof val === "string") return undefined;
  const rawBig = typeof val === "number" ? (Number.isInteger(val) ? BigInt(val) : BigInt(Math.trunc(val))) : val.value;
  const hasUnsignedKw = castWords.includes("unsigned");

  if (castWords.includes("bool") || castWords.includes("BOOL") || castWords.includes("Boolean")) {
    return { kind: "int", value: rawBig !== 0n ? 1n : 0n, unsigned: true, bits: 32 };
  }
  if (castWords.includes("uint8_t") || castWords.includes("UInt8") || castWords.includes("Byte") || (hasUnsignedKw && castWords.includes("char"))) {
    return { kind: "int", value: BigInt.asUintN(8, rawBig), unsigned: true, bits: 32 };
  }
  if (castWords.includes("int8_t") || castWords.includes("SInt8") || castWords.includes("char")) {
    return { kind: "int", value: BigInt.asIntN(8, rawBig), unsigned: false, bits: 32 };
  }
  if (castWords.includes("uint16_t") || castWords.includes("UInt16") || castWords.includes("UniChar") || (hasUnsignedKw && castWords.includes("short"))) {
    return { kind: "int", value: BigInt.asUintN(16, rawBig), unsigned: true, bits: 32 };
  }
  if (castWords.includes("int16_t") || castWords.includes("SInt16") || castWords.includes("OSErr") || castWords.includes("short")) {
    return { kind: "int", value: BigInt.asIntN(16, rawBig), unsigned: false, bits: 32 };
  }
  if (
    castWords.includes("uint64_t") ||
    castWords.includes("UInt64") ||
    castWords.includes("NSUInteger") ||
    castWords.includes("CFOptionFlags") ||
    castWords.includes("CFTypeID") ||
    castWords.includes("size_t") ||
    castWords.includes("uintptr_t") ||
    (hasUnsignedKw && castWords.includes("long"))
  ) {
    return { kind: "int", value: BigInt.asUintN(64, rawBig), unsigned: true, bits: 64 };
  }
  if (
    castWords.includes("int64_t") ||
    castWords.includes("SInt64") ||
    castWords.includes("NSInteger") ||
    castWords.includes("CFIndex") ||
    castWords.includes("ssize_t") ||
    castWords.includes("intptr_t") ||
    castWords.includes("long")
  ) {
    return { kind: "int", value: BigInt.asIntN(64, rawBig), unsigned: false, bits: 64 };
  }
  if (castWords.includes("uint32_t") || castWords.includes("UInt32") || castWords.includes("FourCharCode") || castWords.includes("OSType") || hasUnsignedKw) {
    return { kind: "int", value: BigInt.asUintN(32, rawBig), unsigned: true, bits: 32 };
  }
  if (castWords.includes("int32_t") || castWords.includes("SInt32") || castWords.includes("OSStatus") || castWords.includes("int") || castWords.includes("signed")) {
    return { kind: "int", value: BigInt.asIntN(32, rawBig), unsigned: false, bits: 32 };
  }
  return { kind: "int", value: rawBig, unsigned: false, bits: 64 };
}

/** Evaluate a single C constant expression without `eval()`, resolving known constants from `scope`. */
export function evaluateMacroExpression(
  expr: string,
  scope: ReadonlyMap<string, EvaluatedMacroValue>,
): EvaluatedMacroValue | undefined {
  const rawTokens = tokenizeMacroExpr(expr);
  if (!rawTokens || rawTokens.length === 0) return undefined;
  const tokens: readonly MacroToken[] = rawTokens;
  if (tokens.length === 1 && tokens[0].kind === "str") {
    return tokens[0].value;
  }

  let pos = 0;
  const peek = (): MacroToken | undefined => tokens[pos];
  const consume = (): MacroToken | undefined => tokens[pos++];

  const toInt = (v: InternalVal): InternalIntVal | null => {
    if (typeof v === "object" && v.kind === "int") return v;
    if (typeof v === "number" && Number.isInteger(v)) return { kind: "int", value: BigInt(v), unsigned: false, bits: 64 };
    return null;
  };
  const toNum = (v: InternalVal): number | null => {
    if (typeof v === "number") return v;
    if (typeof v === "object" && v.kind === "int") return Number(v.value);
    return null;
  };
  const combineMeta = (a: InternalIntVal, b: InternalIntVal): { unsigned: boolean; bits: 32 | 64 } => ({
    unsigned: a.unsigned || b.unsigned,
    bits: a.bits === 64 || b.bits === 64 ? 64 : 32,
  });

  function parseTernary(): InternalVal | undefined {
    const cond = parseLogicalOr();
    if (cond === undefined) return undefined;
    if (peek()?.kind === "op" && peek()?.value === "?") {
      consume();
      const truthy = parseTernary();
      if (truthy === undefined || peek()?.value !== ":") return undefined;
      consume();
      const falsy = parseTernary();
      if (falsy === undefined) return undefined;
      const b = typeof cond === "object" ? cond.value !== 0n : typeof cond === "number" ? cond !== 0 : Boolean(cond);
      return b ? truthy : falsy;
    }
    return cond;
  }

  function parseLogicalOr(): InternalVal | undefined {
    let left = parseLogicalAnd();
    while (left !== undefined && peek()?.kind === "op" && peek()?.value === "||") {
      consume();
      const right = parseLogicalAnd();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri) return undefined;
      left = { kind: "int", value: li.value !== 0n || ri.value !== 0n ? 1n : 0n, unsigned: false, bits: 32 };
    }
    return left;
  }

  function parseLogicalAnd(): InternalVal | undefined {
    let left = parseBitOr();
    while (left !== undefined && peek()?.kind === "op" && peek()?.value === "&&") {
      consume();
      const right = parseBitOr();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri) return undefined;
      left = { kind: "int", value: li.value !== 0n && ri.value !== 0n ? 1n : 0n, unsigned: false, bits: 32 };
    }
    return left;
  }

  function parseBitOr(): InternalVal | undefined {
    let left = parseBitXor();
    while (left !== undefined && peek()?.kind === "op" && peek()?.value === "|") {
      consume();
      const right = parseBitXor();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri) return undefined;
      left = { kind: "int", value: li.value | ri.value, ...combineMeta(li, ri) };
    }
    return left;
  }

  function parseBitXor(): InternalVal | undefined {
    let left = parseBitAnd();
    while (left !== undefined && peek()?.kind === "op" && peek()?.value === "^") {
      consume();
      const right = parseBitAnd();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri) return undefined;
      left = { kind: "int", value: li.value ^ ri.value, ...combineMeta(li, ri) };
    }
    return left;
  }

  function parseBitAnd(): InternalVal | undefined {
    let left = parseEquality();
    while (left !== undefined && peek()?.kind === "op" && peek()?.value === "&") {
      consume();
      const right = parseEquality();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri) return undefined;
      left = { kind: "int", value: li.value & ri.value, ...combineMeta(li, ri) };
    }
    return left;
  }

  function parseEquality(): InternalVal | undefined {
    let left = parseRelational();
    while (left !== undefined && peek()?.kind === "op" && (peek()?.value === "==" || peek()?.value === "!=")) {
      const op = consume()!.value;
      const right = parseRelational();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (li && ri) {
        left = { kind: "int", value: (op === "==" ? li.value === ri.value : li.value !== ri.value) ? 1n : 0n, unsigned: false, bits: 32 };
      } else {
        const ln = toNum(left);
        const rn = toNum(right);
        if (ln === null || rn === null) return undefined;
        left = { kind: "int", value: (op === "==" ? ln === rn : ln !== rn) ? 1n : 0n, unsigned: false, bits: 32 };
      }
    }
    return left;
  }

  function parseRelational(): InternalVal | undefined {
    let left = parseShift();
    while (left !== undefined && peek()?.kind === "op" && ["<", "<=", ">", ">="].includes(String(peek()!.value))) {
      const op = String(consume()!.value);
      const right = parseShift();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (li && ri && typeof left !== "number" && typeof right !== "number") {
        const res = op === "<" ? li.value < ri.value : op === "<=" ? li.value <= ri.value : op === ">" ? li.value > ri.value : li.value >= ri.value;
        left = { kind: "int", value: res ? 1n : 0n, unsigned: false, bits: 32 };
      } else {
        const ln = toNum(left);
        const rn = toNum(right);
        if (ln === null || rn === null) return undefined;
        const res = op === "<" ? ln < rn : op === "<=" ? ln <= rn : op === ">" ? ln > rn : ln >= rn;
        left = { kind: "int", value: res ? 1n : 0n, unsigned: false, bits: 32 };
      }
    }
    return left;
  }

  function parseShift(): InternalVal | undefined {
    let left = parseAdditive();
    while (left !== undefined && peek()?.kind === "op" && (peek()?.value === "<<" || peek()?.value === ">>")) {
      const op = consume()!.value;
      const right = parseAdditive();
      if (right === undefined) return undefined;
      const li = toInt(left);
      const ri = toInt(right);
      if (!li || !ri || ri.value < 0n || ri.value > 128n) return undefined;
      if (op === "<<") {
        const shifted = li.value << ri.value;
        const bits: 32 | 64 = li.bits === 64 || shifted > 0xffffffffn || shifted < -0x80000000n ? 64 : 32;
        left = { kind: "int", value: li.unsigned ? BigInt.asUintN(bits, shifted) : shifted, unsigned: li.unsigned, bits };
      } else {
        const base = li.unsigned ? BigInt.asUintN(li.bits, li.value) : li.value;
        left = { kind: "int", value: base >> ri.value, unsigned: li.unsigned, bits: li.bits };
      }
    }
    return left;
  }

  function parseAdditive(): InternalVal | undefined {
    let left = parseMultiplicative();
    while (left !== undefined && peek()?.kind === "op" && (peek()?.value === "+" || peek()?.value === "-")) {
      const op = consume()!.value;
      const right = parseMultiplicative();
      if (right === undefined) return undefined;
      if (typeof left === "number" || typeof right === "number") {
        const ln = toNum(left);
        const rn = toNum(right);
        if (ln === null || rn === null) return undefined;
        left = op === "+" ? ln + rn : ln - rn;
      } else {
        const li = toInt(left);
        const ri = toInt(right);
        if (!li || !ri) return undefined;
        left = { kind: "int", value: op === "+" ? li.value + ri.value : li.value - ri.value, ...combineMeta(li, ri) };
      }
    }
    return left;
  }

  function parseMultiplicative(): InternalVal | undefined {
    let left = parseUnary();
    while (left !== undefined && peek()?.kind === "op" && ["*", "/", "%"].includes(String(peek()!.value))) {
      const op = String(consume()!.value);
      const right = parseUnary();
      if (right === undefined) return undefined;
      if (typeof left === "number" || typeof right === "number") {
        const ln = toNum(left);
        const rn = toNum(right);
        if (ln === null || rn === null || rn === 0) return undefined;
        left = op === "*" ? ln * rn : op === "/" ? ln / rn : ln % rn;
      } else {
        const li = toInt(left);
        const ri = toInt(right);
        if (!li || !ri || ri.value === 0n) return undefined;
        left = {
          kind: "int",
          value: op === "*" ? li.value * ri.value : op === "/" ? li.value / ri.value : li.value % ri.value,
          ...combineMeta(li, ri),
        };
      }
    }
    return left;
  }

  function parseUnary(): InternalVal | undefined {
    const t = peek();
    if (!t) return undefined;
    if (t.kind === "op" && (t.value === "+" || t.value === "-" || t.value === "~" || t.value === "!")) {
      consume();
      const inner = parseUnary();
      if (inner === undefined) return undefined;
      if (t.value === "+") return inner;
      if (t.value === "-") {
        if (typeof inner === "object") return { kind: "int", value: -inner.value, unsigned: false, bits: inner.bits };
        if (typeof inner === "number") return -inner;
        return undefined;
      }
      const ii = toInt(inner);
      if (!ii) return undefined;
      if (t.value === "~") {
        const comp = ~ii.value;
        return {
          kind: "int",
          value: ii.unsigned ? BigInt.asUintN(ii.bits, comp) : comp,
          unsigned: ii.unsigned,
          bits: ii.bits,
        };
      }
      return { kind: "int", value: ii.value === 0n ? 1n : 0n, unsigned: false, bits: 32 };
    }

    // Strictly recognize C casts `(TypeName)expr` ONLY when every word inside `(...)` is in `CAST_TYPE_NAMES`!
    if (t.kind === "op" && t.value === "(") {
      let look = pos + 1;
      const castWords: string[] = [];
      while (look < tokens.length && tokens[look].kind === "ident") {
        castWords.push(tokens[look].value as string);
        look++;
      }
      if (
        castWords.length > 0 &&
        look < tokens.length &&
        tokens[look].kind === "op" &&
        tokens[look].value === ")" &&
        castWords.every((w) => CAST_TYPE_NAMES.has(w))
      ) {
        const afterClose = tokens[look + 1];
        if (
          afterClose &&
          (afterClose.kind === "int" ||
            afterClose.kind === "float" ||
            afterClose.kind === "ident" ||
            (afterClose.kind === "op" && ["(", "+", "-", "~", "!"].includes(afterClose.value)))
        ) {
          pos = look + 1;
          const casted = parseUnary();
          if (casted === undefined) return undefined;
          return applyCastWords(castWords, casted, toNum);
        }
      }
    }

    return parsePrimary();
  }

  function parsePrimary(): InternalVal | undefined {
    const t = consume();
    if (!t) return undefined;
    if (t.kind === "int") {
      return { kind: "int", value: t.value, unsigned: Boolean(t.unsigned), bits: t.bits ?? 64 };
    }
    if (t.kind === "float" || t.kind === "str") return t.value;
    if (t.kind === "ident") {
      if (t.value === "YES" || t.value === "true" || t.value === "TRUE") return { kind: "int", value: 1n, unsigned: false, bits: 32 };
      if (t.value === "NO" || t.value === "false" || t.value === "FALSE") return { kind: "int", value: 0n, unsigned: false, bits: 32 };
      const scoped = scope.get(t.value);
      if (scoped === undefined) return undefined;
      if (typeof scoped === "bigint") return { kind: "int", value: scoped, unsigned: scoped > 0x7fffffffffffffffn, bits: 64 };
      return scoped;
    }
    if (t.kind === "op" && t.value === "(") {
      const val = parseTernary();
      if (val === undefined || peek()?.kind !== "op" || peek()?.value !== ")") return undefined;
      consume();
      return val;
    }
    return undefined;
  }

  const result = parseTernary();
  if (result === undefined || pos !== tokens.length) return undefined;
  return typeof result === "object" ? result.value : result;
}

function collectHeaderFilesRecursive(dir: string, out: string[]): void {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    try {
      const st = statSync(full);
      if (st.isDirectory()) {
        collectHeaderFilesRecursive(full, out);
      } else if (entry.endsWith(".h")) {
        out.push(full);
      }
    } catch {
      // Broken symlink in SDK; ignore.
    }
  }
}

function resolveRawDefines(
  rawDefines: readonly RawMacroEntry[],
  initialScope: ReadonlyMap<string, EvaluatedMacroValue>,
): Map<string, EvaluatedMacroValue> {
  // Last active `#define` wins (matching C preprocessor `#undef` / redefinition semantics).
  const deduped = new Map<string, string>();
  for (const def of rawDefines) {
    deduped.set(def.name, def.body);
  }

  const scope = new Map<string, EvaluatedMacroValue>(initialScope);
  const resolved = new Map<string, EvaluatedMacroValue>();

  for (let pass = 0; pass < 4; pass++) {
    let progress = false;
    for (const [name, body] of deduped) {
      if (resolved.has(name)) continue;
      const val = evaluateMacroExpression(body, scope);
      if (val !== undefined) {
        scope.set(name, val);
        resolved.set(name, val);
        progress = true;
      }
    }
    if (!progress) break;
  }

  return resolved;
}

export interface ClangMacroPreprocessOptions {
  readonly clangBin: string;
  readonly clangArgs: readonly string[];
  readonly translationUnitSource: string;
  readonly allowedHeaderNames?: ReadonlySet<string>;
}

/**
 *Scan all public `.h` headers of `frameworkDir` (including nested umbrella `Frameworks/*.framework/Headers`)
 * and evaluate `#define` constants against `initialScope`.
 *
 * When `preprocessOptions` is provided, runs `clang -dM -E` with the exact target architecture triple so
 * `#if TARGET_OS_OSX` / `#if __arm64__` / `#if __x86_64__` branches are preprocessed faithfully by Clang,
 * filtered strictly to macro names declared in `frameworkDir`'s own public headers.
 */
export function evaluateFrameworkHeaderMacros(
  frameworkDir: string,
  initialScope: ReadonlyMap<string, EvaluatedMacroValue> = new Map(),
  preprocessOptions?: ClangMacroPreprocessOptions,
): Map<string, EvaluatedMacroValue> {
  const headerFiles: string[] = [];
  collectHeaderFilesRecursive(join(frameworkDir, "Headers"), headerFiles);

  const subFrameworksDir = join(frameworkDir, "Frameworks");
  try {
    for (const sub of readdirSync(subFrameworksDir)) {
      if (sub.endsWith(".framework")) {
        collectHeaderFilesRecursive(join(subFrameworksDir, sub, "Headers"), headerFiles);
      }
    }
  } catch {
    // No sub-frameworks.
  }

  const localRawDefines: RawMacroEntry[] = [];
  const localMacroNames = new Set<string>();
  for (const file of headerFiles) {
    try {
      const defs = extractObjectLikeDefines(readFileSync(file, "utf8"));
      for (const d of defs) {
        localMacroNames.add(d.name);
        localRawDefines.push(d);
      }
    } catch {
      // Ignore unreadable file.
    }
  }

  if (preprocessOptions && localMacroNames.size > 0) {
    try {
      const dmOutput = execFileSync(preprocessOptions.clangBin, [...preprocessOptions.clangArgs], {
        input: preprocessOptions.translationUnitSource,
        encoding: "utf8",
        maxBuffer: 64 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const clangDefines = extractObjectLikeDefines(dmOutput).filter((d) => localMacroNames.has(d.name));
      return resolveRawDefines(clangDefines, initialScope);
    } catch {
      // Fall back to static header scan below if `clang -dM -E` fails.
    }
  }

  return resolveRawDefines(localRawDefines, initialScope);
}
