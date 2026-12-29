import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { evaluateFrameworkHeaderMacros } from "./macro-eval.ts";
import { readMacOSSdkVersion, resolveClangBinary } from "./paths.ts";
import { MACOS_EXTRACTOR_VERSION } from "./schema.ts";
import { readFrameworkTbd } from "./tbd.ts";
import type {
  CConstantDef,
  CEnumDef,
  CEnumMemberDef,
  CFunctionDef,
  CStructDef,
  CStructFieldDef,
  CTypedefDef,
  MacOSArch,
  MacOSFrameworkDoc,
  MacOSParamDef,
  MacOSScalarKind,
  MacOSTypeRef,
  ObjCClassDef,
  ObjCMethodDef,
  ObjCPropertyDef,
  ObjCProtocolDef,
} from "./schema.ts";

interface ClangTypeObj {
  readonly qualType?: string;
  readonly desugaredQualType?: string;
}

interface ClangLoc {
  readonly file?: string;
  readonly line?: number;
  readonly includedFrom?: { readonly file?: string };
  readonly spellingLoc?: ClangLoc;
  readonly expansionLoc?: ClangLoc;
}

interface ClangDeclRef {
  readonly id?: string;
  readonly kind?: string;
  readonly name?: string;
}

interface ClangNode {
  readonly id?: string;
  readonly kind: string;
  readonly name?: string;
  readonly loc?: ClangLoc;
  readonly range?: { readonly begin?: ClangLoc; readonly end?: ClangLoc };
  readonly type?: ClangTypeObj;
  readonly returnType?: ClangTypeObj;
  readonly fixedUnderlyingType?: ClangTypeObj;
  readonly ownedTagDecl?: ClangDeclRef;
  readonly decl?: ClangDeclRef;
  readonly super?: { readonly name?: string };
  readonly interface?: { readonly name?: string };
  readonly protocols?: ReadonlyArray<{ readonly name?: string }>;
  readonly tagUsed?: string;
  readonly completeDefinition?: boolean;
  readonly isBitfield?: boolean;
  readonly instance?: boolean;
  readonly implicit?: boolean;
  readonly isImplicit?: boolean;
  readonly variadic?: boolean;
  readonly inline?: boolean;
  readonly storageClass?: string;
  readonly readwrite?: boolean;
  readonly readonly?: boolean;
  readonly getter?: { readonly name?: string };
  readonly setter?: { readonly name?: string };
  readonly value?: string | number;
  readonly importedModule?: string;
  readonly inner?: readonly ClangNode[];
}

export interface TypeLookupTables {
  readonly knownStructs: ReadonlySet<string>;
  readonly structAliasToName: ReadonlyMap<string, string>;
  readonly knownEnums: ReadonlyMap<string, MacOSScalarKind>;
  readonly cfHandleNames: ReadonlySet<string>;
  readonly knownObjCClasses?: ReadonlySet<string>;
  readonly rawTypedefs?: ReadonlyMap<string, ClangTypeObj>;
  readonly recordIdToName?: ReadonlyMap<string, string>;
}

const SCALAR_MAP: Readonly<Record<string, MacOSScalarKind>> = {
  void: "void",
  _Bool: "bool",
  bool: "bool",
  Boolean: "cf_bool",
  BOOL: "objc_bool",
  ObjCBool: "objc_bool",
  char: "int8",
  "signed char": "int8",
  int8_t: "int8",
  SInt8: "int8",
  "unsigned char": "uint8",
  uint8_t: "uint8",
  UInt8: "uint8",
  Byte: "uint8",
  short: "int16",
  "short int": "int16",
  "signed short": "int16",
  "signed short int": "int16",
  int16_t: "int16",
  SInt16: "int16",
  "unsigned short": "uint16",
  "unsigned short int": "uint16",
  uint16_t: "uint16",
  UInt16: "uint16",
  UniChar: "uint16",
  unichar: "uint16",
  int: "int32",
  signed: "int32",
  "signed int": "int32",
  int32_t: "int32",
  SInt32: "int32",
  OSStatus: "int32",
  pid_t: "int32",
  unsigned: "uint32",
  "unsigned int": "uint32",
  uint32_t: "uint32",
  UInt32: "uint32",
  FourCharCode: "uint32",
  OSType: "uint32",
  UTF32Char: "uint32",
  uid_t: "uint32",
  gid_t: "uint32",
  CGDirectDisplayID: "uint32",
  CGWindowID: "uint32",
  long: "long",
  "long int": "long",
  "signed long": "long",
  "signed long int": "long",
  NSInteger: "long",
  NSModalResponse: "long",
  NSControlStateValue: "long",
  CFIndex: "long",
  intptr_t: "ssize_t",
  ssize_t: "ssize_t",
  ptrdiff_t: "ssize_t",
  "unsigned long": "ulong",
  "unsigned long int": "ulong",
  "long unsigned int": "ulong",
  NSUInteger: "ulong",
  CFOptionFlags: "ulong",
  CFTypeID: "ulong",
  CFHashCode: "ulong",
  uintptr_t: "size_t",
  size_t: "size_t",
  "long long": "int64",
  "long long int": "int64",
  "signed long long": "int64",
  "signed long long int": "int64",
  int64_t: "int64",
  SInt64: "int64",
  "unsigned long long": "uint64",
  "unsigned long long int": "uint64",
  uint64_t: "uint64",
  UInt64: "uint64",
  mach_port_t: "uint32",
  io_object_t: "uint32",
  io_service_t: "uint32",
  io_connect_t: "uint32",
  io_iterator_t: "uint32",
  io_registry_entry_t: "uint32",
  float: "float",
  Float32: "float",
  NSLayoutPriority: "float",
  double: "double",
  Float64: "double",
  CGFloat: "double",
  NSFontWeight: "double",
  NSTimeInterval: "double",
  CFTimeInterval: "double",
  CFAbsoluteTime: "double",
  "long double": "longdouble",
  SEL: "sel",
  Class: "objc_class",
};

const WELL_KNOWN_STRUCT_ALIASES: Readonly<Record<string, string>> = {
  NSRect: "CGRect",
  NSPoint: "CGPoint",
  NSSize: "CGSize",
};

/** Legacy C opaque pointer `*Ref` typedefs that are NOT CoreFoundation `CFTypeRef` instances (`CFRelease` would trap!). */
const NON_CF_OPAQUE_REFS = new Set([
  "ATSFontRef",
  "ATSFontContainerRef",
  "ATSFontFamilyRef",
  "ATSUFontID",
  "AuthorizationRef",
  "AuthorizationEngineRef",
  "IconRef",
  "FSEventStreamRef",
  "ConstFSEventStreamRef",
  "ExtAudioFileRef",
  "AudioConverterRef",
  "AudioQueueRef",
  "AudioQueueBufferRef",
  "AudioQueueTimelineRef",
  "AudioFileID",
  "DNSServiceRef",
  "SSLContextRef",
]);

/** Verified CoreFoundation-bridged `*Ref` family prefixes (`CFRetain` / `CFRelease` compatible). */
const CF_FAMILY_REF_PREFIX_RE = /^(?:CF|CG|CT|CV|CM|CA|AX|Sec|SC|IOHID|DA|MD|SK|QL)[A-Za-z0-9_]*Ref$/;

function isImplicitNode(node: ClangNode): boolean {
  return Boolean(node.isImplicit || node.implicit);
}

function tryExtractVectorType(raw: string): { readonly elemText: string; readonly count: number } | null {
  const m = /^(.+?)\s*__attribute__\s*\(\(\s*(?:__ext_vector_type__|ext_vector_type|__neon_vector_type__|neon_vector_type)\s*\(\s*(\d+)\s*\)\s*\)\)(.*)$/.exec(
    raw.trim(),
  );
  if (!m) return null;
  const tail = (m[3] ?? "").trim();
  if (tail.includes("*") || tail.includes("[")) return null;
  return { elemText: m[1].trim(), count: Number(m[2]) };
}

function stripBalancedAttributes(raw: string): string {
  let s = raw;
  while (true) {
    const idx = s.indexOf("__attribute__");
    if (idx === -1) break;
    const open = s.indexOf("(", idx + 13);
    if (open === -1) break;
    let depth = 0;
    let close = -1;
    for (let i = open; i < s.length; i++) {
      if (s[i] === "(") depth++;
      else if (s[i] === ")") {
        depth--;
        if (depth === 0) {
          close = i;
          break;
        }
      }
    }
    if (close === -1) break;
    s = s.slice(0, idx) + " " + s.slice(close + 1);
  }
  return s;
}

const TOP_LEVEL_NULLABILITY_RE = /\b(_Nullable|__nullable|_Nonnull|__nonnull|_Null_unspecified|__null_unspecified|__kindof|__unsafe_unretained|__autoreleasing|__strong|__weak|NS_RETURNS_RETAINED|CF_RETURNS_RETAINED|CF_RETURNS_NOT_RETAINED|CF_CONSUMED)\b/g;

/**
 * Strip `__attribute__((...))` everywhere, while evaluating and stripping `_Nullable` / `_Nonnull`
 * **only at the outer declarator level** (outside `<...>` generic arguments and outside block/fn-ptr parameter lists),
 * so inner nullability on `void (^ _Nonnull)(BOOL, NSError * _Nullable)` is never stolen onto the outer type!
 */
function stripTypeAttributesAndOuterNullability(raw: string): { readonly cleaned: string; readonly nullable: boolean } {
  const s = stripBalancedAttributes(raw);
  let parenDepth = 0;
  let angleDepth = 0;
  let bracketDepth = 0;
  let outerText = "";
  const segments: Array<{ readonly isOuter: boolean; readonly text: string }> = [];
  let segStart = 0;
  let curIsOuter = true;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "<") angleDepth++;
    else if (ch === ">") angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "(") {
      parenDepth++;
    } else if (ch === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
    }

    // Inside `(^ _Nullable)` or `(* _Nullable)` declarator group (depth 1 starting with `(^` or `(*`),
    // nullability applies to the outer block/function-pointer itself!
    let nextIsOuter = parenDepth === 0 && angleDepth === 0 && bracketDepth === 0;
    if (!nextIsOuter && parenDepth === 1 && angleDepth === 0 && bracketDepth === 0) {
      // Find opening `(` of this depth-1 group
      let openPos = i;
      while (openPos > 0 && s[openPos] !== "(") openPos--;
      const afterOpen = s.slice(openPos + 1).trimStart();
      if (afterOpen.startsWith("^") || afterOpen.startsWith("*")) {
        nextIsOuter = true;
      }
    }

    if (nextIsOuter !== curIsOuter) {
      if (i > segStart) {
        const chunk = s.slice(segStart, i);
        segments.push({ isOuter: curIsOuter, text: chunk });
        if (curIsOuter) outerText += " " + chunk;
      }
      segStart = i;
      curIsOuter = nextIsOuter;
    }
  }
  if (segStart < s.length) {
    const chunk = s.slice(segStart);
    segments.push({ isOuter: curIsOuter, text: chunk });
    if (curIsOuter) outerText += " " + chunk;
  }

  const nullable = /\b(_Nullable|__nullable)\b/.test(outerText);
  const cleaned = segments
    .map((seg) => (seg.isOuter ? seg.text.replace(TOP_LEVEL_NULLABILITY_RE, "") : seg.text))
    .join("")
    .replace(/\s+/g, " ")
    .trim();

  return { cleaned, nullable };
}

function stripOuterQualifiers(raw: string): string {
  // Only strip qualifiers outside `(...)` and `<...>` so `void (*)(const char *)` keeps `const char *`!
  let parenDepth = 0;
  let angleDepth = 0;
  let splitIdx = raw.length;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "(" || raw[i] === "<" || raw[i] === "[") {
      if (parenDepth === 0 && angleDepth === 0) {
        splitIdx = i;
        break;
      }
      if (raw[i] === "(") parenDepth++;
      else angleDepth++;
    }
  }
  const head = raw.slice(0, splitIdx).replace(/\b(const|volatile|restrict|__restrict|__restrict__)\b/g, "");
  const tail = raw.slice(splitIdx).replace(/\b(const|volatile|restrict|__restrict|__restrict__)\s*$/g, "");
  return (head + tail).replace(/\s+/g, " ").trim();
}

function splitTopLevelParams(paramListText: string): string[] {
  const trimmed = paramListText.trim();
  if (!trimmed || trimmed === "void") return [];
  const out: string[] = [];
  let depthParen = 0;
  let depthAngle = 0;
  let depthBracket = 0;
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen = Math.max(0, depthParen - 1);
    else if (ch === "<") depthAngle++;
    else if (ch === ">") depthAngle = Math.max(0, depthAngle - 1);
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket = Math.max(0, depthBracket - 1);
    else if (ch === "," && depthParen === 0 && depthAngle === 0 && depthBracket === 0) {
      out.push(trimmed.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = trimmed.slice(start).trim();
  if (tail && tail !== "...") out.push(tail);
  return out;
}

function trySplitCallablePointer(
  cleaned: string,
  sigil: "^" | "*",
): { readonly retText: string; readonly paramsText: string } | null {
  let depth = 0;
  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (ch === "<" || ch === "[") depth++;
    else if (ch === ">" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "(" && depth === 0) {
      let pDepth = 0;
      let closeFirst = -1;
      for (let j = i; j < cleaned.length; j++) {
        if (cleaned[j] === "(") pDepth++;
        else if (cleaned[j] === ")") {
          pDepth--;
          if (pDepth === 0) {
            closeFirst = j;
            break;
          }
        }
      }
      if (closeFirst === -1) return null;
      const insideFirst = cleaned.slice(i + 1, closeFirst).trim();
      // Reject arrays of function/block pointers like `(*[2])` (contains `[` inside `insideFirst`!).
      const expectedRe = sigil === "^" ? /^\^\s*(?:[A-Za-z_][A-Za-z0-9_]*)?$/ : /^\*\s*(?:[A-Za-z_][A-Za-z0-9_]*)?$/;
      if (!expectedRe.test(insideFirst)) continue;

      let k = closeFirst + 1;
      while (k < cleaned.length && cleaned[k] === " ") k++;
      if (cleaned[k] !== "(") continue;
      let p2Depth = 0;
      let closeSecond = -1;
      for (let j = k; j < cleaned.length; j++) {
        if (cleaned[j] === "(") p2Depth++;
        else if (cleaned[j] === ")") {
          p2Depth--;
          if (p2Depth === 0) {
            closeSecond = j;
            break;
          }
        }
      }
      if (closeSecond !== -1 && closeSecond === cleaned.length - 1) {
        return {
          retText: cleaned.slice(0, i).trim(),
          paramsText: cleaned.slice(k + 1, closeSecond).trim(),
        };
      }
    }
  }
  return null;
}

/**
 * Peel the **outermost** fixed-size C array dimension `M` from:
 * - `T[M]` / `T[M][N]` -> `{ length: M, elemText: "T" | "T[N]" }` (preserving C row-major `array(array(T, N), M)`!)
 * - `Ret (*[M])(Args)` -> `{ length: M, elemText: "Ret (*)(Args)" }`
 */
function trySplitOuterFixedArray(typeStr: string): { readonly elemText: string; readonly length: number } | null {
  // Case A: Array of callable pointers `Ret (*[M])(Args)` or `Ret (*[M][N])(Args)`
  const fnArrMatch = /^(.+\(\s*[\*\^])\s*\[(\d+)\](\s*(?:\[\d+\]\s*)*\)\s*\(.*\))$/.exec(typeStr);
  if (fnArrMatch) {
    return {
      elemText: `${fnArrMatch[1]}${fnArrMatch[3]}`,
      length: Number(fnArrMatch[2]),
    };
  }

  // Case B: Standard top-level fixed array `Elem[M]` or `Elem[M][N]`
  let parenDepth = 0;
  let angleDepth = 0;
  for (let i = 0; i < typeStr.length; i++) {
    const ch = typeStr[i];
    if (ch === "(") parenDepth++;
    else if (ch === ")") parenDepth = Math.max(0, parenDepth - 1);
    else if (ch === "<") angleDepth++;
    else if (ch === ">") angleDepth = Math.max(0, angleDepth - 1);
    else if (ch === "[" && parenDepth === 0 && angleDepth === 0) {
      const rest = typeStr.slice(i);
      const dimMatch = /^\[\s*(\d+)\s*\](.*)$/.exec(rest);
      if (dimMatch) {
        const tail = (dimMatch[2] ?? "").trim();
        if (tail === "" || /^(\[\s*\d+\s*\]\s*)+$/.test(tail)) {
          return {
            elemText: `${typeStr.slice(0, i).trim()}${tail}`,
            length: Number(dimMatch[1]),
          };
        }
      }
      break;
    }
  }
  return null;
}

function isVerifiedCFRefName(name: string, tables: TypeLookupTables): boolean {
  if (NON_CF_OPAQUE_REFS.has(name)) return false;
  if (name === "CFTypeRef" || tables.cfHandleNames.has(name)) return true;
  if (tables.rawTypedefs?.has(name)) {
    // If `name` was defined in this translation unit's `rawTypedefs` and wasn't added to `cfHandleNames`, it is NOT a CF handle!
    return false;
  }
  return CF_FAMILY_REF_PREFIX_RE.test(name);
}

/** Parse a Clang `(qualType, desugaredQualType)` pair into a normalized {@link MacOSTypeRef}. */
export function parseMacOSType(
  typeObj: ClangTypeObj | undefined,
  tables: TypeLookupTables,
  depth = 0,
): MacOSTypeRef {
  if (!typeObj || depth > 10) {
    return { kind: "scalar", scalar: "void_p" };
  }
  const rawQual = typeObj.qualType ?? "void *";
  const rawDesug = typeObj.desugaredQualType ?? rawQual;

  // 0. SIMD / Extended Vector types (`simd_float4`, `vector_uchar16`): preserve full vector size before stripping `__attribute__`!
  const vecInfo = tryExtractVectorType(rawDesug) ?? tryExtractVectorType(rawQual);
  if (vecInfo && vecInfo.count > 0) {
    const elemType = parseMacOSType({ qualType: vecInfo.elemText, desugaredQualType: vecInfo.elemText }, tables, depth + 1);
    return { kind: "array", element: elemType, length: vecInfo.count };
  }

  const { cleaned: qual, nullable: qualNullable } = stripTypeAttributesAndOuterNullability(rawQual);
  const { cleaned: desug, nullable: desugNullable } = stripTypeAttributesAndOuterNullability(rawDesug);
  const nullable = qualNullable || desugNullable;

  const bareQual = stripOuterQualifiers(qual);
  const bareDesug = stripOuterQualifiers(desug);

  // 1. `NSError **` out-error parameter (`NSError **`, `CFErrorRef *` stays pointer to cf_ref)
  if (/^NSError\s*\*\s*\*$/.test(bareQual) || /^NSError\s*\*\s*\*$/.test(bareDesug)) {
    return { kind: "objc_error_out" };
  }

  // 2. `instancetype`
  if (bareQual === "instancetype" || bareQual.startsWith("instancetype ")) {
    return { kind: "objc_object", className: "instancetype", instancetype: true, nullable };
  }

  // 3. `BOOL` / `Boolean` / well-known typedef scalars (check `bareQual` BEFORE desugaring!)
  const qualScalar = SCALAR_MAP[bareQual];
  if (qualScalar) {
    return { kind: "scalar", scalar: qualScalar };
  }

  // 4. Known enum name on `bareQual` or `enum Foo` on `bareDesug`
  const directEnum = tables.knownEnums.get(bareQual);
  if (directEnum) {
    return { kind: "enum", name: bareQual, underlying: directEnum };
  }
  if (bareDesug.startsWith("enum ")) {
    const enumName = bareDesug.slice(5).trim();
    const underlying = tables.knownEnums.get(enumName) ?? "int32";
    if (tables.knownEnums.has(enumName)) {
      return { kind: "enum", name: enumName, underlying };
    }
    return { kind: "scalar", scalar: underlying };
  }

  // 4b. C struct / union by value (`CGRect`, `NSRect`, untagged `NSOperatingSystemVersion`, nested anonymous records)
  const wellKnownStruct = WELL_KNOWN_STRUCT_ALIASES[bareQual];
  if (wellKnownStruct) {
    return { kind: "struct", name: wellKnownStruct };
  }
  if (tables.knownStructs.has(bareQual)) {
    return { kind: "struct", name: bareQual };
  }
  const aliasedStruct = tables.structAliasToName.get(bareQual);
  if (aliasedStruct) {
    return { kind: "struct", name: aliasedStruct };
  }

  // 4c. CoreFoundation `*Ref` opaque handle (`CFTypeRef`, `CFStringRef`, `CGContextRef`, `AXUIElementRef`, ...)
  if (
    isVerifiedCFRefName(bareQual, tables) &&
    (tables.cfHandleNames.has(bareQual) ||
      bareQual === "CFTypeRef" ||
      bareDesug === bareQual ||
      /^(?:const\s+)?(?:struct|union)\s+[A-Za-z0-9_]+\s*\*$/.test(bareDesug) ||
      bareDesug === "void *" ||
      bareDesug === "const void *")
  ) {
    return { kind: "cf_ref", name: bareQual, nullable };
  }

  // 4d. Resolve known `TypedefDecl` from Pass 1 when `rawDesug === rawQual` (e.g. inside generic `<T>`, array `T[N]`, block params, `ATSFontRef`, `CF_STRING_ENUM`)!
  const tdTarget = tables.rawTypedefs?.get(bareQual);
  if (tdTarget && (tdTarget.qualType !== bareQual || (tdTarget.desugaredQualType && tdTarget.desugaredQualType !== bareQual))) {
    const resolved = parseMacOSType(tdTarget, tables, depth + 1);
    if (nullable && (resolved.kind === "objc_object" || resolved.kind === "objc_id" || resolved.kind === "cf_ref" || resolved.kind === "pointer" || resolved.kind === "block" || resolved.kind === "fn_ptr")) {
      return { ...resolved, nullable: true };
    }
    return resolved;
  }

  // 5. Fixed-size C array `Elem[M]` / `Elem[M][N]` / `Ret (*[M])(Args)` (outermost dimension first!)
  const arrSplit = trySplitOuterFixedArray(bareDesug) ?? trySplitOuterFixedArray(bareQual);
  if (arrSplit) {
    const qualArrSplit = trySplitOuterFixedArray(bareQual);
    const elemQual = qualArrSplit && qualArrSplit.length === arrSplit.length ? qualArrSplit.elemText : arrSplit.elemText;
    const elemType = parseMacOSType({ qualType: elemQual, desugaredQualType: arrSplit.elemText }, tables, depth + 1);
    return { kind: "array", element: elemType, length: arrSplit.length };
  }

  // 6. Objective-C Block `Ret (^)(Args...)`
  const blockSplit = trySplitCallablePointer(qual, "^") ?? trySplitCallablePointer(desug, "^");
  if (blockSplit) {
    const desugBlockSplit = trySplitCallablePointer(desug, "^") ?? blockSplit;
    const retType = parseMacOSType(
      { qualType: blockSplit.retText, desugaredQualType: desugBlockSplit.retText },
      tables,
      depth + 1,
    );
    const qualParts = splitTopLevelParams(blockSplit.paramsText);
    const desugParts = splitTopLevelParams(desugBlockSplit.paramsText);
    const params: MacOSParamDef[] = qualParts.map((p, idx) => ({
      name: `arg${idx}`,
      type: parseMacOSType({ qualType: p, desugaredQualType: desugParts[idx] ?? p }, tables, depth + 1),
    }));
    return { kind: "block", returnType: retType, params, nullable };
  }

  // 7. C function pointer `Ret (*)(Args...)`
  const fnSplit = trySplitCallablePointer(qual, "*") ?? trySplitCallablePointer(desug, "*");
  if (fnSplit) {
    const desugFnSplit = trySplitCallablePointer(desug, "*") ?? fnSplit;
    const retType = parseMacOSType(
      { qualType: fnSplit.retText, desugaredQualType: desugFnSplit.retText },
      tables,
      depth + 1,
    );
    const qualParts = splitTopLevelParams(fnSplit.paramsText);
    const desugParts = splitTopLevelParams(desugFnSplit.paramsText);
    const params: MacOSParamDef[] = qualParts.map((p, idx) => ({
      name: `arg${idx}`,
      type: parseMacOSType({ qualType: p, desugaredQualType: desugParts[idx] ?? p }, tables, depth + 1),
    }));
    return { kind: "fn_ptr", returnType: retType, params, nullable };
  }

  // 9. Objective-C `id` or `id<Proto1, Proto2>`
  const idMatch = /^id(?:\s*<([^>]+)>)?$/.exec(bareQual) ?? /^id(?:\s*<([^>]+)>)?$/.exec(bareDesug);
  if (idMatch) {
    const protocols = idMatch[1]
      ? idMatch[1]
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    return { kind: "objc_id", protocols, nullable };
  }
  if (/^Class\s*<[^>]+>$/.test(bareQual) || /^Class\s*<[^>]+>$/.test(bareDesug)) {
    return { kind: "scalar", scalar: "objc_class" };
  }

  // 10. C strings (`const char *` -> `char_p`)
  if (/^const\s+char\s*\*$/.test(qual) || /^char\s+const\s*\*$/.test(qual) || /^const\s+char\s*\*$/.test(desug)) {
    return { kind: "scalar", scalar: "char_p" };
  }

  // 11. `void *` / `const void *`
  if (bareDesug === "void *" || bareQual === "void *") {
    return { kind: "scalar", scalar: "void_p" };
  }

  // 11b. Pointer to CoreFoundation `*Ref` handle (`CFTypeRef *`, `CFArrayRef *`, `CFErrorRef *` out-parameters)
  if (bareQual.endsWith("*")) {
    const qInner = stripOuterQualifiers(bareQual.slice(0, -1));
    if (isVerifiedCFRefName(qInner, tables)) {
      return { kind: "pointer", pointee: { kind: "cf_ref", name: qInner }, isConst: /\bconst\b/.test(qual), nullable };
    }
  }

  // 12. Objective-C class object pointer (`NSString *`, `NSArray<VNRecognizedText *> *`, `LAContext *`)
  // Verified against `knownObjCClasses` (when present) and excluding `knownStructs` / `knownEnums` / `rawTypedefs` / `SCALAR_MAP`
  // so untagged C struct pointers like `const CVTimeStamp *` are NEVER misclassified as Objective-C objects!
  if (bareDesug.endsWith("*") && !bareDesug.startsWith("struct ") && !bareDesug.startsWith("union ")) {
    const withoutStar = stripOuterQualifiers(bareDesug.slice(0, -1));
    if (!withoutStar.endsWith("*") && !SCALAR_MAP[withoutStar]) {
      const qualWithoutStar = bareQual.endsWith("*") ? stripOuterQualifiers(bareQual.slice(0, -1)) : withoutStar;
      const genMatch =
        /^([A-Za-z_][A-Za-z0-9_]*)\s*<(.+)>$/.exec(qualWithoutStar) ??
        /^([A-Za-z_][A-Za-z0-9_]*)\s*<(.+)>$/.exec(withoutStar);
      if (genMatch) {
        const className = genMatch[1];
        const isKnownObjC = !tables.knownObjCClasses || tables.knownObjCClasses.has(className);
        if (isKnownObjC && !tables.knownStructs.has(className)) {
          const rawArgs = splitTopLevelParams(genMatch[2]);
          const typeArgs = rawArgs.map((a) => parseMacOSType({ qualType: a, desugaredQualType: a }, tables, depth + 1));
          return { kind: "objc_object", className, typeArgs, nullable };
        }
      } else {
        const simpleClsMatch = /^([A-Za-z_][A-Za-z0-9_]*)$/.exec(withoutStar);
        if (simpleClsMatch) {
          const clsName = simpleClsMatch[1];
          const isStructOrTypedef =
            tables.knownStructs.has(clsName) ||
            tables.structAliasToName.has(clsName) ||
            tables.knownEnums.has(clsName) ||
            Boolean(tables.rawTypedefs?.has(clsName)) ||
            Boolean(SCALAR_MAP[clsName]);
          const isObjC = tables.knownObjCClasses ? tables.knownObjCClasses.has(clsName) : !isStructOrTypedef;
          if (isObjC && !isStructOrTypedef) {
            return { kind: "objc_object", className: clsName, nullable };
          }
        }
      }
    }
  }

  // 13. C struct / union by `struct Tag` / `union Tag` on `bareDesug`
  const structMatch = /^(?:struct|union)\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(bareDesug);
  if (structMatch) {
    const tag = structMatch[1];
    const mapped = WELL_KNOWN_STRUCT_ALIASES[tag] ?? tables.structAliasToName.get(tag) ?? tag;
    return { kind: "struct", name: mapped };
  }
  if (tables.knownStructs.has(bareDesug)) {
    return { kind: "struct", name: bareDesug };
  }

  // 14. Generic pointer `T *` (including untagged `const CVTimeStamp *`, `FSEventStreamContext *`, `uint32_t *`, `void **`)
  if (bareDesug.endsWith("*")) {
    const innerDesug = stripOuterQualifiers(bareDesug.slice(0, -1));
    const innerQual = bareQual.endsWith("*") ? stripOuterQualifiers(bareQual.slice(0, -1)) : innerDesug;
    const isConst = /\bconst\b/.test(qual) || /\bconst\b/.test(desug);
    if (/^(?:struct|union)\s+([A-Za-z_][A-Za-z0-9_]*)$/.test(innerDesug)) {
      const tag = innerDesug.replace(/^(?:struct|union)\s+/, "").trim();
      const resolvedStruct = tables.structAliasToName.get(tag) ?? (tables.knownStructs.has(tag) ? tag : null);
      if (!resolvedStruct) {
        return { kind: "scalar", scalar: "void_p" };
      }
      return { kind: "pointer", pointee: { kind: "struct", name: resolvedStruct }, isConst, nullable };
    }
    const pointee = parseMacOSType({ qualType: innerQual, desugaredQualType: innerDesug }, tables, depth + 1);
    return { kind: "pointer", pointee, isConst, nullable };
  }

  // 15. Desugared scalar fallback (`typedef uint32_t MyFlags` -> `uint32`)
  const desugScalar = SCALAR_MAP[bareDesug];
  if (desugScalar) {
    return { kind: "scalar", scalar: desugScalar };
  }

  // 16. Cross-module untagged `typedef struct { ... } Name;` / `typedef union { ... } Name;`
  // Clang JSON AST omits `desugaredQualType` ONLY when `T.getDesugaredType(Context) == T`.
  // After scalars, enums, CF `*Ref`, local typedefs, and ObjC classes are ruled out, a bare canonical
  // identifier (`CMTimeRange`, `CMTime`, `MTLOrigin`, `MTLSize`, `NSOperatingSystemVersion`, ...) is an untagged record.
  if (
    typeObj.desugaredQualType === undefined &&
    /^[A-Za-z_][A-Za-z0-9_]*$/.test(bareQual) &&
    bareQual !== "id" &&
    bareQual !== "Class" &&
    bareQual !== "SEL" &&
    bareQual !== "Protocol" &&
    !tables.knownObjCClasses?.has(bareQual)
  ) {
    return { kind: "struct", name: WELL_KNOWN_STRUCT_ALIASES[bareQual] ?? bareQual };
  }

  return { kind: "scalar", scalar: "void_p" };
}

function isNodeUnavailable(node: ClangNode): boolean {
  if (!node.inner) return false;
  return node.inner.some((ch) => ch.kind === "UnavailableAttr");
}

function hasAttr(node: ClangNode, kind: string): boolean {
  return Boolean(node.inner?.some((ch) => ch.kind === kind));
}

function findReferencedDeclId(node: ClangNode | undefined, allowedKinds?: readonly string[]): string | undefined {
  if (!node) return undefined;
  if (node.ownedTagDecl?.id && (!allowedKinds || !node.ownedTagDecl.kind || allowedKinds.includes(node.ownedTagDecl.kind))) {
    return node.ownedTagDecl.id;
  }
  if (node.decl?.id && (!allowedKinds || !node.decl.kind || allowedKinds.includes(node.decl.kind))) {
    return node.decl.id;
  }
  for (const ch of node.inner ?? []) {
    const found = findReferencedDeclId(ch, allowedKinds);
    if (found) return found;
  }
  return undefined;
}

function extractEnumConstantValue(node: ClangNode, nextImplicit: bigint): bigint {
  const walk = (n: ClangNode): bigint | undefined => {
    if ((n.kind === "ConstantExpr" || n.kind === "IntegerLiteral") && n.value !== undefined) {
      try {
        return BigInt(String(n.value));
      } catch {
        return undefined;
      }
    }
    if (n.inner) {
      for (const ch of n.inner) {
        const v = walk(ch);
        if (v !== undefined) return v;
      }
    }
    return undefined;
  };
  return walk(node) ?? nextImplicit;
}

function normalizeUnsignedEnumValue(val: bigint, underlying: MacOSScalarKind): bigint {
  if (val >= 0n) return val;
  switch (underlying) {
    case "uint8":
      return BigInt.asUintN(8, val);
    case "uint16":
      return BigInt.asUintN(16, val);
    case "uint32":
      return BigInt.asUintN(32, val);
    case "uint64":
    case "ulong":
    case "size_t":
      return BigInt.asUintN(64, val);
    default:
      return val;
  }
}

/** Extract return type string from a `FunctionDecl` signature (`Ret (Args)` or `Ret (* (Args))(FnPtrArgs)`). */
function extractFunctionReturnTypeString(sig: string): string {
  let depth = 0;
  for (let i = 0; i < sig.length; i++) {
    const ch = sig[i];
    if (ch === "<" || ch === "[") depth++;
    else if (ch === ">" || ch === "]") depth = Math.max(0, depth - 1);
    else if (ch === "(" && depth === 0) {
      const afterOpen = sig.slice(i + 1).trimStart();
      if (afterOpen.startsWith("*") || afterOpen.startsWith("^")) {
        // Function returning a function/block pointer: `void (*(int a))(NSException *)` -> excise `(int a)` inside `(*...)`!
        let pDepth = 0;
        let innerOpen = -1;
        let innerClose = -1;
        let outerClose = -1;
        for (let j = i; j < sig.length; j++) {
          if (sig[j] === "(") {
            pDepth++;
            if (pDepth === 2 && innerOpen === -1) innerOpen = j;
          } else if (sig[j] === ")") {
            if (pDepth === 2 && innerClose === -1) innerClose = j;
            pDepth--;
            if (pDepth === 0) {
              outerClose = j;
              break;
            }
          }
        }
        if (innerOpen !== -1 && innerClose !== -1 && outerClose !== -1) {
          return `${sig.slice(0, innerOpen).trimEnd()}${sig.slice(innerClose + 1)}`.trim();
        }
      }
      return sig.slice(0, i).trim();
    }
  }
  return "void";
}

function stripModuleMapCommentsAndCppBlocks(raw: string): string {
  // 1. Remove `/* ... */` block comments and `// ...` line comments.
  const withoutComments = raw
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "");

  // 2. Excise nested `{ ... }` module blocks declaring `requires cplusplus` or `requires !objc`.
  let src = withoutComments;
  for (let pass = 0; pass < 4; pass++) {
    let changed = false;
    let i = 0;
    let out = "";
    while (i < src.length) {
      const modIdx = src.indexOf("module ", i);
      if (modIdx === -1) {
        out += src.slice(i);
        break;
      }
      const braceOpen = src.indexOf("{", modIdx);
      if (braceOpen === -1) {
        out += src.slice(i);
        break;
      }
      let depth = 1;
      let j = braceOpen + 1;
      while (j < src.length && depth > 0) {
        if (src[j] === "{") depth++;
        else if (src[j] === "}") depth--;
        j++;
      }
      const blockBody = src.slice(braceOpen + 1, j - 1);
      // Only strip leaf/direct module blocks whose own `requires` line demands C++ or non-ObjC.
      const bodyWithoutSubmodules = blockBody.replace(/\b(?:explicit\s+)?module\s+[^\s{]+\s*\{[\s\S]*?\}/g, "");
      if (/\brequires\b[^\n]*(?:\bcplusplus\b|!\s*objc\b)/.test(bodyWithoutSubmodules)) {
        // Also drop optional leading `explicit ` prefix before `module `.
        const pre = src.slice(i, modIdx).replace(/\bexplicit\s+$/, "");
        out += pre;
        i = j;
        changed = true;
      } else {
        out += src.slice(i, braceOpen + 1);
        i = braceOpen + 1;
      }
    }
    src = out;
    if (!changed) break;
  }
  return src;
}

function buildFrameworkTranslationUnit(frameworkDir: string, framework: string): string | null {
  const headersDir = join(frameworkDir, "Headers");
  if (!existsSync(headersDir)) return null;

  const primary = join(headersDir, `${framework}.h`);
  if (existsSync(primary)) {
    return `#import <${framework}/${framework}.h>\n`;
  }

  const moduleMapPath = join(frameworkDir, "Modules", "module.modulemap");
  if (existsSync(moduleMapPath)) {
    try {
      const mm = stripModuleMapCommentsAndCppBlocks(readFileSync(moduleMapPath, "utf8"));
      const umbrellaMatch = /\bumbrella\s+header\s+"([^"]+)"/.exec(mm);
      if (umbrellaMatch && existsSync(join(headersDir, umbrellaMatch[1]))) {
        return `#import <${framework}/${umbrellaMatch[1]}>\n`;
      }
      const explicitHeaders: string[] = [];
      const seen = new Set<string>();
      const headerRe = /^\s*header\s+"([^"]+)"/gm;
      let m: RegExpExecArray | null;
      while ((m = headerRe.exec(mm)) !== null) {
        const rel = m[1];
        if (!seen.has(rel) && existsSync(join(headersDir, rel))) {
          seen.add(rel);
          explicitHeaders.push(`#import <${framework}/${rel}>`);
        }
      }
      if (explicitHeaders.length > 0) {
        return `${explicitHeaders.join("\n")}\n`;
      }
    } catch {
      // Fall through to directory header scan.
    }
  }

  const topHeaders = readdirSync(headersDir)
    .filter((f) => f.endsWith(".h"))
    .sort();
  if (topHeaders.length === 0) return null;
  return `${topHeaders.map((h) => `#import <${framework}/${h}>`).join("\n")}\n`;
}

class PragmaPackResolver {
  readonly #cache = new Map<string, ReadonlyArray<{ readonly line: number; readonly pack: number | undefined }>>();

  resolveAt(file: string | undefined, line: number | undefined): number | undefined {
    if (!file || !line || !existsSync(file)) return undefined;
    let table = this.#cache.get(file);
    if (!table) {
      table = this.#parseFile(file);
      this.#cache.set(file, table);
    }
    let active: number | undefined;
    for (const entry of table) {
      if (entry.line > line) break;
      active = entry.pack;
    }
    return active;
  }

  #parseFile(file: string): ReadonlyArray<{ readonly line: number; readonly pack: number | undefined }> {
    const events: Array<{ readonly line: number; readonly pack: number | undefined }> = [];
    try {
      const lines = readFileSync(file, "utf8").split(/\r?\n/);
      const stack: Array<number | undefined> = [];
      let cur: number | undefined;
      for (let idx = 0; idx < lines.length; idx++) {
        const l = lines[idx];
        if (!l.includes("pragma")) continue;
        const packMatch = /^\s*#\s*pragma\s+pack\s*\(\s*([^)]*)\s*\)/.exec(l);
        if (packMatch) {
          const arg = packMatch[1].trim();
          if (arg === "" || arg === "reset") {
            cur = undefined;
          } else if (arg === "pop") {
            cur = stack.pop();
          } else if (arg === "push") {
            stack.push(cur);
          } else {
            const pushN = /^push\s*,\s*(\d+)$/.exec(arg);
            if (pushN) {
              stack.push(cur);
              cur = Number(pushN[1]);
            } else if (/^\d+$/.test(arg)) {
              cur = Number(arg);
            }
          }
          events.push({ line: idx + 1, pack: cur });
          continue;
        }
        const mac68kMatch = /^\s*#\s*pragma\s+options\s+align\s*=\s*([A-Za-z0-9_]+)/.exec(l);
        if (mac68kMatch) {
          const mode = mac68kMatch[1];
          if (mode === "mac68k") {
            stack.push(cur);
            cur = 2;
          } else if (mode === "reset") {
            cur = stack.pop();
          } else if (mode === "power" || mode === "natural") {
            stack.push(cur);
            cur = undefined;
          }
          events.push({ line: idx + 1, pack: cur });
        }
      }
    } catch {
      // Ignore unreadable header.
    }
    return events;
  }
}

function resolveNodeLoc(node: ClangNode, currentFile: string | undefined): { readonly file: string | undefined; readonly line: number | undefined } {
  const loc = node.loc?.spellingLoc ?? node.loc?.expansionLoc ?? node.loc;
  const begin = node.range?.begin?.spellingLoc ?? node.range?.begin?.expansionLoc ?? node.range?.begin;
  return {
    file: loc?.file ?? begin?.file ?? currentFile,
    line: loc?.line ?? begin?.line,
  };
}

function extractObjCMethod(node: ClangNode, tables: TypeLookupTables): ObjCMethodDef | null {
  if (!node.name || isImplicitNode(node)) return null;
  const unavailable = isNodeUnavailable(node);
  if (unavailable && node.name !== "init") return null;

  const returnType = parseMacOSType(node.returnType, tables);
  const params: MacOSParamDef[] = [];
  for (const child of node.inner ?? []) {
    if (child.kind === "ParmVarDecl") {
      const noEscape = hasAttr(child, "NoEscapeAttr");
      params.push({
        name: child.name || `arg${params.length}`,
        type: parseMacOSType(child.type, tables),
        ...(noEscape ? { noEscape: true } : {}),
      });
    }
  }
  const returnsRetained = hasAttr(node, "NSReturnsRetainedAttr") || hasAttr(node, "CFReturnsRetainedAttr");
  // Note: `NS_SWIFT_ASYNC(none)` ALSO produces `{ kind: "SwiftAsyncAttr" }` in Clang JSON AST without parameters!
  // Only trust `SwiftAsyncErrorAttr` unconditionally; `classifyCompletionMethod` handles selector/param heuristics.
  const hasSwiftAsync = hasAttr(node, "SwiftAsyncErrorAttr");

  return {
    selector: node.name,
    isClass: node.instance === false,
    returnType,
    params,
    ...(returnsRetained ? { returnsRetained: true } : {}),
    ...(hasSwiftAsync ? { hasSwiftAsync: true } : {}),
  };
}

function extractObjCProperties(
  children: readonly ClangNode[],
  tables: TypeLookupTables,
): ObjCPropertyDef[] {
  const instanceSelectors = new Set<string>();
  const classSelectors = new Set<string>();
  for (const ch of children) {
    if (ch.kind === "ObjCMethodDecl" && ch.name) {
      if (ch.instance === false) classSelectors.add(ch.name);
      else instanceSelectors.add(ch.name);
    }
  }

  const out: ObjCPropertyDef[] = [];
  const seen = new Set<string>();
  for (const ch of children) {
    if (ch.kind !== "ObjCPropertyDecl" || !ch.name || isImplicitNode(ch) || isNodeUnavailable(ch)) continue;
    const propName = ch.name;
    const getterSel = ch.getter?.name ?? propName;
    const isClass =
      (ch as { class?: boolean }).class === true ||
      (!instanceSelectors.has(getterSel) && classSelectors.has(getterSel));
    const key = `${isClass ? "+" : "-"}${propName}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const isReadonly = ch.readonly === true || ch.readwrite !== true;
    const defaultSetter = `set${propName.charAt(0).toUpperCase()}${propName.slice(1)}:`;
    const setterSel = isReadonly ? undefined : (ch.setter?.name ?? defaultSetter);

    out.push({
      name: propName,
      type: parseMacOSType(ch.type, tables),
      readonly: isReadonly,
      isClass,
      getterSelector: getterSel,
      ...(setterSel ? { setterSelector: setterSel } : {}),
    });
  }
  return out;
}

function collectReferencedFrameworksFromTypes(doc: {
  readonly classes: readonly ObjCClassDef[];
  readonly structs: readonly CStructDef[];
  readonly functions: readonly CFunctionDef[];
}): Set<string> {
  const deps = new Set<string>();
  const CORE_GRAPHIC_STRUCTS = new Set(["CGRect", "CGPoint", "CGSize", "CGAffineTransform", "CGVector"]);
  const checkType = (t: MacOSTypeRef): void => {
    if (t.kind === "struct" && CORE_GRAPHIC_STRUCTS.has(t.name)) {
      deps.add("CoreGraphics");
    } else if (t.kind === "objc_object") {
      if (t.className.startsWith("NS")) deps.add("Foundation");
      t.typeArgs?.forEach(checkType);
    } else if (t.kind === "cf_ref" && t.name.startsWith("CF")) {
      deps.add("CoreFoundation");
    } else if (t.kind === "cf_ref" && t.name.startsWith("CG")) {
      deps.add("CoreGraphics");
    } else if (t.kind === "pointer") {
      checkType(t.pointee);
    } else if (t.kind === "array") {
      checkType(t.element);
    } else if (t.kind === "block" || t.kind === "fn_ptr") {
      checkType(t.returnType);
      t.params.forEach((p) => checkType(p.type));
    }
  };
  for (const cls of doc.classes) {
    if (cls.superclass?.startsWith("NS")) deps.add("Foundation");
    cls.properties.forEach((p) => checkType(p.type));
    cls.methods.forEach((m) => {
      checkType(m.returnType);
      m.params.forEach((p) => checkType(p.type));
    });
  }
  for (const fn of doc.functions) {
    checkType(fn.returnType);
    fn.params.forEach((p) => checkType(p.type));
  }
  for (const st of doc.structs) {
    st.fields.forEach((f) => checkType(f.type));
  }
  return deps;
}

export interface ExtractFrameworkOptions {
  readonly sdkPath: string;
  readonly framework: string;
  readonly arch: MacOSArch;
  readonly clangPath?: string;
  readonly moduleCacheDir: string;
}

/**
 * Extract normalized, ABI-complete {@link MacOSFrameworkDoc} metadata for `framework` from `MacOSX.sdk`
 * using Clang Modules (`-fmodules -fmodule-name=<Fw>`), `.tbd` symbol tables, and target-preprocessed macros.
 */
export function extractFrameworkFromSdk(options: ExtractFrameworkOptions): MacOSFrameworkDoc {
  const { sdkPath, framework, arch, moduleCacheDir } = options;
  const clangBin = resolveClangBinary(options.clangPath);
  const sdkVersion = readMacOSSdkVersion(sdkPath);

  const fwDir = join(sdkPath, "System", "Library", "Frameworks", `${framework}.framework`);
  if (!existsSync(fwDir)) {
    throw new Error(`Framework "${framework}" not found in SDK at ${fwDir}`);
  }

  const tbd = readFrameworkTbd(sdkPath, framework, arch);
  const installName = tbd?.installName ?? `/System/Library/Frameworks/${framework}.framework/Versions/A/${framework}`;
  const translationUnit = buildFrameworkTranslationUnit(fwDir, framework);

  if (!translationUnit) {
    return {
      formatVersion: 1,
      extractorVersion: MACOS_EXTRACTOR_VERSION,
      framework,
      installName,
      arch,
      sdkVersion,
      dependencies: tbd?.reexportedFrameworks ?? [],
      classes: [],
      categories: [],
      protocols: [],
      functions: [],
      structs: [],
      enums: [],
      constants: [],
      typedefs: [],
    };
  }

  mkdirSync(moduleCacheDir, { recursive: true });
  const hasModuleMap = existsSync(join(fwDir, "Modules", "module.modulemap"));
  const targetTriple = arch === "x64" ? "x86_64-apple-macos11.0" : "arm64-apple-macos11.0";

  const baseClangFlags = [
    "-x",
    "objective-c",
    `--target=${targetTriple}`,
    "-fmodules",
    ...(hasModuleMap ? [`-fmodule-name=${framework}`] : []),
    `-fmodules-cache-path=${moduleCacheDir}`,
    "-fblocks",
    "-isysroot",
    sdkPath,
    `-F${join(sdkPath, "System", "Library", "Frameworks")}`,
    "-Wno-everything",
  ];

  const clangAstArgs = [...baseClangFlags, "-Xclang", "-ast-dump=json", "-fsyntax-only", "-"];

  let activeTu = translationUnit;
  let rawAstJson = "";
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      rawAstJson = execFileSync(clangBin, clangAstArgs, {
        input: activeTu,
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });
      break;
    } catch (err) {
      // Some multi-header frameworks (e.g. `IOKit` on older macOS SDKs) ship C++-only kernel driver headers
      // inside `Headers/` (`class OSArray;`, `#include <IOKit/IOService.h>`). Prune failing `<stdin>:LINE:` imports and retry.
      const stderr = String((err as { stderr?: unknown })?.stderr ?? "");
      const tuLines = activeTu.split("\n").filter((l) => l.trim().length > 0);
      if (tuLines.length <= 1 || attempt === 3) {
        throw err;
      }
      const badLines = new Set<number>();
      const stdinLineRe = /<stdin>:(\d+):/g;
      let match: RegExpExecArray | null;
      while ((match = stdinLineRe.exec(stderr)) !== null) {
        badLines.add(Number(match[1]));
      }
      if (badLines.size === 0 || badLines.size >= tuLines.length) {
        throw err;
      }
      activeTu = `${tuLines.filter((_, idx) => !badLines.has(idx + 1)).join("\n")}\n`;
    }
  }

  const ast = JSON.parse(rawAstJson) as ClangNode;
  const topNodes: ClangNode[] = [];
  const flatten = (nodes: readonly ClangNode[] | undefined): void => {
    if (!nodes) return;
    for (const n of nodes) {
      if (n.kind === "LinkageSpecDecl") flatten(n.inner);
      else topNodes.push(n);
    }
  };
  flatten(ast.inner);

  // Pass 1: Index enums, complete struct/union definitions (including untagged `typedef struct/enum`),
  // `TypedefDecl` targets, verified CF `*Ref` handles, and all `ObjCInterfaceDecl` names.
  const knownEnums = new Map<string, MacOSScalarKind>();
  const enumById = new Map<string, { readonly node: ClangNode; readonly underlying: MacOSScalarKind }>();
  const enumIdToTypedefName = new Map<string, string>();
  const recordById = new Map<string, ClangNode>();
  const recordIdToTypedefName = new Map<string, string>();
  const structAliasToName = new Map<string, string>();
  const knownStructs = new Set<string>([
    "CGRect",
    "CGPoint",
    "CGSize",
    "CGAffineTransform",
    "CGVector",
    "CFRange",
    "NSRange",
    "NSEdgeInsets",
    "NSDirectionalEdgeInsets",
  ]);
  const cfHandleNames = new Set<string>(["CFTypeRef"]);
  const knownObjCClasses = new Set<string>(["NSObject", "NSProxy", "NSString", "NSArray", "NSDictionary", "NSNumber", "NSData", "NSDate", "NSURL", "NSError"]);
  const rawTypedefs = new Map<string, ClangTypeObj>();
  const importedModules = new Set<string>(tbd?.reexportedFrameworks ?? []);

  for (const n of topNodes) {
    if (isImplicitNode(n)) continue;
    if (n.kind === "ImportDecl" && typeof n.importedModule === "string") {
      const topMod = n.importedModule.split(".")[0];
      if (topMod && topMod !== framework && topMod !== "Darwin" && topMod !== "ObjectiveC" && topMod !== "_Builtin_stddef") {
        importedModules.add(topMod);
      }
    } else if (n.kind === "ObjCInterfaceDecl" && n.name) {
      knownObjCClasses.add(n.name);
    } else if (n.kind === "RecordDecl" && n.completeDefinition) {
      if (n.id) recordById.set(n.id, n);
      if (n.name && !n.name.startsWith("_")) {
        knownStructs.add(n.name);
      }
    } else if (n.kind === "EnumDecl") {
      const underlyingRaw = stripOuterQualifiers(
        stripTypeAttributesAndOuterNullability(n.fixedUnderlyingType?.qualType ?? n.fixedUnderlyingType?.desugaredQualType ?? "int").cleaned,
      );
      const underlying = SCALAR_MAP[underlyingRaw] ?? "int32";
      if (n.id) enumById.set(n.id, { node: n, underlying });
      if (n.name) {
        knownEnums.set(n.name, underlying);
      }
    }
  }

  // Seed `knownObjCClasses` with `.tbd`-exported Objective-C classes from this framework, `Foundation`,
  // and all imported module frameworks so cross-module classes (e.g. `NSUUID *` in `CoreBluetooth`)
  // are recognized as Objective-C objects while untagged C structs (`CVTimeStamp *`) never are!
  if (tbd) {
    for (const cls of tbd.objcClasses) knownObjCClasses.add(cls);
  }
  for (const depFw of new Set(["Foundation", "CoreFoundation", ...importedModules])) {
    if (depFw === framework) continue;
    const depTbd = readFrameworkTbd(sdkPath, depFw, arch);
    if (depTbd) {
      for (const cls of depTbd.objcClasses) knownObjCClasses.add(cls);
    }
  }

  for (const n of topNodes) {
    if (n.kind !== "TypedefDecl" || !n.name || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    const tdName = n.name;
    if (n.type) {
      rawTypedefs.set(tdName, n.type);
    }
    const desug = stripOuterQualifiers(
      stripTypeAttributesAndOuterNullability(n.type?.desugaredQualType ?? n.type?.qualType ?? "").cleaned,
    );

    // Bind untagged or tagged `typedef struct { ... } Foo;` / `typedef union { ... } Foo;` via `ownedTagDecl.id` or `RecordType.decl.id`!
    const refRecId = findReferencedDeclId(n, ["RecordDecl", "Record"]);
    if (refRecId && recordById.has(refRecId)) {
      if (!recordIdToTypedefName.has(refRecId)) {
        recordIdToTypedefName.set(refRecId, tdName);
      }
      knownStructs.add(tdName);
    }

    // Bind untagged `typedef enum { ... } Bar;` via `ownedTagDecl.id` or `EnumType.decl.id`!
    const refEnumId = findReferencedDeclId(n, ["EnumDecl", "Enum"]);
    if (refEnumId && enumById.has(refEnumId)) {
      if (!enumIdToTypedefName.has(refEnumId)) {
        enumIdToTypedefName.set(refEnumId, tdName);
      }
      knownEnums.set(tdName, enumById.get(refEnumId)!.underlying);
    }

    const structMatch = /^(?:struct|union)\s+([A-Za-z_][A-Za-z0-9_]*)$/.exec(desug);
    if (structMatch) {
      const rawTag = structMatch[1];
      if (WELL_KNOWN_STRUCT_ALIASES[tdName]) {
        structAliasToName.set(tdName, WELL_KNOWN_STRUCT_ALIASES[tdName]);
      } else {
        knownStructs.add(tdName);
        structAliasToName.set(rawTag, tdName);
      }
    }

    // Classify genuine CoreFoundation `CFTypeRef` pointer handles (NEVER integer `*Ref` IDs like `ATSFontRef` or non-CF `FSEventStreamRef`!)
    if (
      /^[A-Z][A-Za-z0-9_]*Ref$/.test(tdName) &&
      desug.endsWith("*") &&
      !NON_CF_OPAQUE_REFS.has(tdName) &&
      (tdName === "CFTypeRef" ||
        desug === "void *" ||
        hasAttr(n, "CFBridgedTypedefAttr") ||
        hasAttr(n, "ObjCBridgeAttr") ||
        hasAttr(n, "ObjCBridgeMutableAttr") ||
        hasAttr(n, "ObjCBridgeRelatedAttr") ||
        hasAttr(n, "CFAuditedTransferAttr") ||
        CF_FAMILY_REF_PREFIX_RE.test(tdName))
    ) {
      cfHandleNames.add(tdName);
    }
  }

  const tables: TypeLookupTables = {
    knownStructs,
    structAliasToName,
    knownEnums,
    cfHandleNames,
    knownObjCClasses,
    rawTypedefs,
    recordIdToName: recordIdToTypedefName,
  };

  // Pass 2: Extract Enums (including untagged `typedef enum { ... } Name;`).
  const enumsByName = new Map<string, CEnumDef>();
  const anonEnumConstants: CConstantDef[] = [];
  const enumValueScope = new Map<string, bigint>();

  for (const n of topNodes) {
    if (n.kind !== "EnumDecl" || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    const constNodes = (n.inner ?? []).filter((ch) => ch.kind === "EnumConstantDecl" && ch.name && !isNodeUnavailable(ch));
    if (constNodes.length === 0) continue;

    const underlyingRaw = stripOuterQualifiers(
      stripTypeAttributesAndOuterNullability(n.fixedUnderlyingType?.qualType ?? n.fixedUnderlyingType?.desugaredQualType ?? "int").cleaned,
    );
    const underlying = SCALAR_MAP[underlyingRaw] ?? "int32";
    const enumName = (n.id ? enumIdToTypedefName.get(n.id) : undefined) ?? n.name;

    const members: CEnumMemberDef[] = [];
    let nextVal = 0n;
    for (const c of constNodes) {
      const cName = c.name!;
      const rawVal = extractEnumConstantValue(c, nextVal);
      const val = normalizeUnsignedEnumValue(rawVal, underlying);
      nextVal = rawVal + 1n;
      enumValueScope.set(cName, val);
      const serialized =
        val >= BigInt(Number.MIN_SAFE_INTEGER) && val <= BigInt(Number.MAX_SAFE_INTEGER)
          ? Number(val)
          : val.toString();
      members.push({ name: cName, value: serialized });
    }

    if (enumName && !enumName.startsWith("_")) {
      enumsByName.set(enumName, {
        name: enumName,
        underlying,
        members,
      });
    } else {
      for (const m of members) {
        if (m.name.startsWith("_")) continue;
        anonEnumConstants.push({
          name: m.name,
          kind: typeof m.value === "number" ? "number" : "bigint",
          value: m.value,
        });
      }
    }
  }

  // Pass 3: Extract Structs & Unions (including untagged `typedef struct`, `#pragma pack(N)`, `PackedAttr`, and C11 anonymous nested records).
  const structsByName = new Map<string, CStructDef>();
  const pragmaPackResolver = new PragmaPackResolver();
  let currentSourceFile: string | undefined;

  const extractRecordFields = (
    recNode: ClangNode,
    publicName: string,
    fileHint: string | undefined,
  ): CStructDef | null => {
    const nestedIdToName = new Map<string, string>();
    const nestedOrder: Array<{ readonly id: string; readonly name: string }> = [];
    let nestedCounter = 0;

    for (const ch of recNode.inner ?? []) {
      if (ch.kind === "RecordDecl" && ch.completeDefinition && ch.id) {
        const subName = ch.name && !ch.name.startsWith("_") ? `${publicName}_${ch.name}` : `${publicName}_Anon${++nestedCounter}`;
        const subDef = extractRecordFields(ch, subName, fileHint);
        if (subDef) {
          knownStructs.add(subName);
          structsByName.set(subName, subDef);
          nestedIdToName.set(ch.id, subName);
          nestedOrder.push({ id: ch.id, name: subName });
        }
      }
    }

    const usedNestedIds = new Set<string>();
    const fields: CStructFieldDef[] = [];
    let anonFieldIdx = 0;

    for (const ch of recNode.inner ?? []) {
      if (ch.kind !== "FieldDecl") continue;

      const refNestedId = findReferencedDeclId(ch, ["RecordDecl", "Record"]);
      let fType: MacOSTypeRef;
      if (refNestedId && nestedIdToName.has(refNestedId)) {
        usedNestedIds.add(refNestedId);
        fType = { kind: "struct", name: nestedIdToName.get(refNestedId)! };
      } else {
        fType = parseMacOSType(ch.type, tables);
      }

      let bitWidth: number | undefined;
      if (ch.isBitfield) {
        const bwVal = extractEnumConstantValue(ch, -1n);
        // Zero-width unnamed bitfields (`uint32_t : 0;`) cannot be passed as 0-bit fields to `node-ctypes`.
        if (bwVal === 0n) continue;
        if (bwVal > 0n) bitWidth = Number(bwVal);
      }

      const isAnonRecordField = !ch.name && fType.kind === "struct";
      const fName = ch.name || `_anon_${++anonFieldIdx}`;
      fields.push({
        name: fName,
        type: fType,
        ...(bitWidth !== undefined ? { bitWidth } : {}),
        ...(isAnonRecordField ? { anonymous: true } : {}),
      });
    }

    // Any nested `RecordDecl` that had NO corresponding `FieldDecl` is a C11 anonymous `union { ... };` / `struct { ... };`
    // whose fields Clang represents via `IndirectFieldDecl`!
    for (const nested of nestedOrder) {
      if (!usedNestedIds.has(nested.id)) {
        fields.push({
          name: `_anon_${++anonFieldIdx}`,
          type: { kind: "struct", name: nested.name },
          anonymous: true,
        });
      }
    }

    if (fields.length === 0) return null;

    let pack: number | undefined;
    if (hasAttr(recNode, "PackedAttr")) {
      pack = 1;
    } else if (hasAttr(recNode, "MaxFieldAlignmentAttr")) {
      const loc = resolveNodeLoc(recNode, fileHint);
      pack = pragmaPackResolver.resolveAt(loc.file, loc.line);
    }

    return {
      name: publicName,
      isUnion: recNode.tagUsed === "union",
      fields,
      ...(pack !== undefined && pack > 0 ? { pack } : {}),
    };
  };

  for (const n of topNodes) {
    const locFile = n.loc?.file ?? n.loc?.spellingLoc?.file ?? n.range?.begin?.file;
    if (locFile) currentSourceFile = locFile;
    if (n.kind !== "RecordDecl" || !n.completeDefinition || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    const publicName =
      (n.id ? recordIdToTypedefName.get(n.id) : undefined) ??
      (n.name ? (structAliasToName.get(n.name) ?? n.name) : undefined);
    if (!publicName || publicName.startsWith("_") || WELL_KNOWN_STRUCT_ALIASES[publicName]) continue;
    if (structsByName.has(publicName)) continue;

    const def = extractRecordFields(n, publicName, currentSourceFile);
    if (def) {
      structsByName.set(publicName, def);
    }
  }

  // Pass 4: Extract Typedefs (including nominal CF handles, non-CF opaque pointers, and struct/scalar aliases).
  const typedefsByName = new Map<string, CTypedefDef>();
  for (const n of topNodes) {
    if (n.kind !== "TypedefDecl" || !n.name || n.name.startsWith("_") || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    const tdName = n.name;
    if (enumsByName.has(tdName) || structsByName.has(tdName)) continue;
    if (cfHandleNames.has(tdName)) {
      typedefsByName.set(tdName, {
        name: tdName,
        target: { kind: "cf_ref", name: tdName },
        isCFHandle: true,
      });
      continue;
    }
    const target = parseMacOSType(n.type, tables);
    typedefsByName.set(tdName, { name: tdName, target });
  }

  // Pass 5: Extract Exported C Functions (strictly verified against `.tbd` when `.tbd` exists, excluding `inline`/`static`).
  const functionsByName = new Map<string, CFunctionDef>();
  for (const n of topNodes) {
    if (n.kind !== "FunctionDecl" || !n.name || n.name.startsWith("_") || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    if (n.inline || n.storageClass === "static") continue;
    if (tbd && !tbd.cSymbols.has(n.name)) continue;
    if (functionsByName.has(n.name)) continue;

    const fnQualClean = stripTypeAttributesAndOuterNullability(n.type?.qualType ?? "void ()").cleaned;
    const fnDesugClean = stripTypeAttributesAndOuterNullability(n.type?.desugaredQualType ?? fnQualClean).cleaned;
    const retQual = extractFunctionReturnTypeString(fnQualClean);
    const retDesug = extractFunctionReturnTypeString(fnDesugClean);

    const returnType = parseMacOSType({ qualType: retQual, desugaredQualType: retDesug }, tables);
    const params: MacOSParamDef[] = [];
    for (const ch of n.inner ?? []) {
      if (ch.kind === "ParmVarDecl") {
        const noEscape = hasAttr(ch, "NoEscapeAttr");
        params.push({
          name: ch.name || `arg${params.length}`,
          type: parseMacOSType(ch.type, tables),
          ...(noEscape ? { noEscape: true } : {}),
        });
      }
    }
    const returnsRetained =
      hasAttr(n, "CFReturnsRetainedAttr") ||
      hasAttr(n, "NSReturnsRetainedAttr") ||
      (returnType.kind === "cf_ref" && /(?:Create|Copy)/.test(n.name));

    functionsByName.set(n.name, {
      name: n.name,
      symbol: n.name,
      returnType,
      params,
      ...(n.variadic ? { variadic: true } : {}),
      ...(returnsRetained ? { returnsRetained: true } : {}),
    });
  }

  // Pass 6: Extract Objective-C Classes, Categories, and Protocols (filtering out foreign forward `@class` declarations!).
  const mutableClasses = new Map<
    string,
    {
      name: string;
      superclass: string | null;
      protocols: Set<string>;
      typeParams: string[];
      initUnavailable: boolean;
      properties: Map<string, ObjCPropertyDef>;
      methods: Map<string, ObjCMethodDef>;
    }
  >();

  let curInterfaceFile: string | undefined;
  for (const n of topNodes) {
    const locFile = n.loc?.file ?? n.loc?.spellingLoc?.file ?? n.range?.begin?.file;
    if (locFile) curInterfaceFile = locFile;
    if (n.kind !== "ObjCInterfaceDecl" || !n.name || n.name.startsWith("_") || isImplicitNode(n) || isNodeUnavailable(n)) continue;

    // A genuine `@interface` definition (not a forward `@class Foo;`) ALWAYS has either:
    // - a superclass (`n.super.name`), OR
    // - root class status (`NSObject` / `NSProxy`) with actual `ObjCMethodDecl` / `ObjCPropertyDecl` members!
    const hasRealMembers = Boolean(
      n.inner?.some((ch) => ch.kind === "ObjCMethodDecl" || ch.kind === "ObjCPropertyDecl" || ch.kind === "ObjCIvarDecl"),
    );
    if (!n.super && !hasRealMembers) continue;

    // Exclude `@interface` definitions pulled in from unrelated top-level frameworks unless re-exported or inside `<framework>.framework`.
    if (curInterfaceFile && curInterfaceFile.includes(".framework/")) {
      const belongsHere =
        curInterfaceFile.includes(`/${framework}.framework/`) ||
        Boolean(tbd?.objcClasses.has(n.name)) ||
        (framework === "AppKit" && curInterfaceFile.includes("/UIFoundation.framework/")) ||
        (framework === "Foundation" && curInterfaceFile.includes("/CoreFoundation.framework/"));
      if (!belongsHere) continue;
    }

    let entry = mutableClasses.get(n.name);
    if (!entry) {
      entry = {
        name: n.name,
        superclass: n.super?.name ?? null,
        protocols: new Set<string>(),
        typeParams: [],
        initUnavailable: false,
        properties: new Map(),
        methods: new Map(),
      };
      mutableClasses.set(n.name, entry);
    }
    if (n.super?.name && !entry.superclass) {
      entry.superclass = n.super.name;
    }
    for (const p of n.protocols ?? []) {
      if (p.name) entry.protocols.add(p.name);
    }
    for (const ch of n.inner ?? []) {
      if (ch.kind === "ObjCTypeParamDecl" && ch.name && !entry.typeParams.includes(ch.name)) {
        entry.typeParams.push(ch.name);
      } else if (ch.kind === "ObjCMethodDecl") {
        if (ch.name === "init" && ch.instance !== false && isNodeUnavailable(ch)) {
          entry.initUnavailable = true;
          continue;
        }
        const m = extractObjCMethod(ch, tables);
        if (m) {
          entry.methods.set(`${m.isClass ? "+" : "-"}${m.selector}`, m);
        }
      }
    }
    for (const prop of extractObjCProperties(n.inner ?? [], tables)) {
      entry.properties.set(`${prop.isClass ? "+" : "-"}${prop.name}`, prop);
    }
  }

  // Merge Objective-C Categories (`ObjCCategoryDecl`): intra-framework categories merge directly into `mutableClasses`;
  // cross-framework categories (e.g. `AppKit` category on `NSString`) go into `externalCategories`.
  const externalCategories = new Map<
    string,
    {
      name: string;
      protocols: Set<string>;
      properties: Map<string, ObjCPropertyDef>;
      methods: Map<string, ObjCMethodDef>;
    }
  >();

  for (const n of topNodes) {
    if (n.kind !== "ObjCCategoryDecl" || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    const targetClsName = n.interface?.name;
    if (!targetClsName || targetClsName.startsWith("_")) continue;

    const localTarget = mutableClasses.get(targetClsName);
    const dest =
      localTarget ??
      (() => {
        let ext = externalCategories.get(targetClsName);
        if (!ext) {
          ext = {
            name: targetClsName,
            protocols: new Set(),
            properties: new Map(),
            methods: new Map(),
          };
          externalCategories.set(targetClsName, ext);
        }
        return ext;
      })();

    for (const p of n.protocols ?? []) {
      if (p.name) dest.protocols.add(p.name);
    }
    for (const ch of n.inner ?? []) {
      if (ch.kind === "ObjCMethodDecl") {
        const m = extractObjCMethod(ch, tables);
        if (m && !dest.methods.has(`${m.isClass ? "+" : "-"}${m.selector}`)) {
          dest.methods.set(`${m.isClass ? "+" : "-"}${m.selector}`, m);
        }
      }
    }
    for (const prop of extractObjCProperties(n.inner ?? [], tables)) {
      const k = `${prop.isClass ? "+" : "-"}${prop.name}`;
      if (!dest.properties.has(k)) {
        dest.properties.set(k, prop);
      }
    }
  }

  // Protocols (`ObjCProtocolDecl`)
  const protocolsByName = new Map<string, ObjCProtocolDef>();
  for (const n of topNodes) {
    if (n.kind !== "ObjCProtocolDecl" || !n.name || n.name.startsWith("_") || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    if (!n.inner || n.inner.length === 0) continue;
    const methods: ObjCMethodDef[] = [];
    for (const ch of n.inner) {
      if (ch.kind === "ObjCMethodDecl") {
        const m = extractObjCMethod(ch, tables);
        if (m) methods.push(m);
      }
    }
    const properties = extractObjCProperties(n.inner, tables);
    const baseProtos = (n.protocols ?? []).map((p) => p.name).filter((s): s is string => Boolean(s));
    protocolsByName.set(n.name, {
      name: n.name,
      protocols: baseProtos,
      properties,
      methods,
    });
  }

  // Propagate both properties AND methods from adopted intra-framework protocols onto conforming classes.
  for (const cls of mutableClasses.values()) {
    const visitedProtos = new Set<string>();
    const mergeProto = (pName: string): void => {
      if (visitedProtos.has(pName)) return;
      visitedProtos.add(pName);
      const proto = protocolsByName.get(pName);
      if (!proto) return;
      for (const parentProto of proto.protocols) mergeProto(parentProto);
      for (const prop of proto.properties) {
        const k = `${prop.isClass ? "+" : "-"}${prop.name}`;
        if (!cls.properties.has(k)) {
          cls.properties.set(k, prop);
        }
      }
      for (const m of proto.methods) {
        const k = `${m.isClass ? "+" : "-"}${m.selector}`;
        if (!cls.methods.has(k)) {
          cls.methods.set(k, m);
        }
      }
    };
    for (const pName of cls.protocols) mergeProto(pName);
  }

  // Pass 7: Constants (`extern` VarDecls verified in `.tbd` + target-preprocessed `#define` macros + anonymous enum constants).
  const constantsByName = new Map<string, CConstantDef>();
  for (const c of anonEnumConstants) {
    constantsByName.set(c.name, c);
  }

  for (const n of topNodes) {
    if (n.kind !== "VarDecl" || !n.name || n.name.startsWith("_") || isImplicitNode(n) || isNodeUnavailable(n)) continue;
    if (n.storageClass !== "extern") continue;
    if (tbd && !tbd.cSymbols.has(n.name)) continue;
    if (constantsByName.has(n.name)) continue;

    const parsedType = parseMacOSType(n.type, tables);
    if (parsedType.kind === "objc_object" && parsedType.className === "NSString") {
      constantsByName.set(n.name, { name: n.name, kind: "extern_objc_string", symbol: n.name });
    } else if (parsedType.kind === "cf_ref" && parsedType.name === "CFStringRef") {
      constantsByName.set(n.name, { name: n.name, kind: "extern_cf_string", symbol: n.name });
    } else if (parsedType.kind === "cf_ref" || parsedType.kind === "objc_object" || parsedType.kind === "objc_id") {
      constantsByName.set(n.name, { name: n.name, kind: "extern_ptr", symbol: n.name });
    } else if (parsedType.kind === "scalar" || parsedType.kind === "struct") {
      constantsByName.set(n.name, { name: n.name, kind: "extern_value", symbol: n.name, valueType: parsedType });
    }
  }

  const evaluatedMacros = evaluateFrameworkHeaderMacros(fwDir, enumValueScope, {
    clangBin,
    clangArgs: [...baseClangFlags, "-dM", "-E", "-"],
    translationUnitSource: activeTu,
  });
  for (const [mName, mVal] of evaluatedMacros) {
    if (constantsByName.has(mName) || enumsByName.has(mName) || functionsByName.has(mName) || structsByName.has(mName)) {
      continue;
    }
    if (typeof mVal === "string") {
      constantsByName.set(mName, { name: mName, kind: "string", value: mVal });
    } else if (typeof mVal === "number") {
      constantsByName.set(mName, { name: mName, kind: "number", value: mVal });
    } else if (typeof mVal === "bigint") {
      if (mVal >= BigInt(Number.MIN_SAFE_INTEGER) && mVal <= BigInt(Number.MAX_SAFE_INTEGER)) {
        constantsByName.set(mName, { name: mName, kind: "number", value: Number(mVal) });
      } else {
        constantsByName.set(mName, { name: mName, kind: "bigint", value: mVal.toString() });
      }
    }
  }

  const classes: ObjCClassDef[] = [...mutableClasses.values()].map((c) => ({
    name: c.name,
    superclass: c.superclass,
    protocols: [...c.protocols],
    typeParams: c.typeParams,
    ...(c.initUnavailable ? { initUnavailable: true } : {}),
    properties: [...c.properties.values()],
    methods: [...c.methods.values()],
  }));

  const categories: ObjCClassDef[] = [...externalCategories.values()].map((c) => ({
    name: c.name,
    superclass: null,
    protocols: [...c.protocols],
    typeParams: [],
    properties: [...c.properties.values()],
    methods: [...c.methods.values()],
  }));

  const structs = [...structsByName.values()];
  const functions = [...functionsByName.values()];
  for (const dep of collectReferencedFrameworksFromTypes({ classes, structs, functions })) {
    if (dep !== framework) importedModules.add(dep);
  }

  return {
    formatVersion: 1,
    extractorVersion: MACOS_EXTRACTOR_VERSION,
    framework,
    installName,
    arch,
    sdkVersion,
    dependencies: [...importedModules].sort(),
    classes,
    categories,
    protocols: [...protocolsByName.values()],
    functions,
    structs,
    enums: [...enumsByName.values()],
    constants: [...constantsByName.values()],
    typedefs: [...typedefsByName.values()],
  };
}
