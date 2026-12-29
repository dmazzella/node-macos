import type { MacOSTypeRef, ObjCMethodDef } from "../sdk/schema.ts";

/** JavaScript reserved words that generated identifiers must not clobber. */
export const JS_RESERVED_WORDS = new Set([
  "break",
  "case",
  "catch",
  "class",
  "const",
  "continue",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "enum",
  "export",
  "extends",
  "false",
  "finally",
  "for",
  "function",
  "if",
  "import",
  "in",
  "instanceof",
  "new",
  "null",
  "return",
  "super",
  "switch",
  "this",
  "throw",
  "true",
  "try",
  "typeof",
  "var",
  "void",
  "while",
  "with",
  "yield",
  "let",
  "static",
  "implements",
  "interface",
  "package",
  "private",
  "protected",
  "public",
  "arguments",
  "eval",
]);

/** Protected base members on `ObjCObject` instance and static sides. */
export const OBJC_INSTANCE_RESERVED = new Set([
  "address",
  "_as_parameter_",
  "released",
  "objcClassName",
  "retainCount",
  "description",
  "isKindOfClass",
  "respondsToSelector",
  "conformsToProtocol",
  "isEqual",
  "as",
  "tryAs",
  "asWeak",
  "asCF",
  "detachNativeOwnership",
  "_markNativeDeallocated",
  "dispose",
  "constructor",
]);

export const OBJC_STATIC_RESERVED = new Set([
  "name",
  "length",
  "prototype",
  "caller",
  "arguments",
  "bind",
  "call",
  "apply",
  "_isProjectedObjCClass",
  "objcClassName",
  "objcFramework",
  "objcInstallName",
  "objcClass",
  "alloc",
  "fromAddress",
  "tryFromAddress",
  "_objcMethods_",
  "_isDynamicObjCSubclass",
  "_objcRegisteredClassAddr",
]);

/** Sanitize an arbitrary C/Objective-C identifier into a valid TypeScript identifier. */
export function safeIdent(raw: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9_$]/g, "_");
  if (!cleaned) return "_arg";
  const prefixed = /^[0-9]/.test(cleaned) ? `_${cleaned}` : cleaned;
  return JS_RESERVED_WORDS.has(prefixed) ? `${prefixed}_` : prefixed;
}

/**
 * Convert an Objective-C selector (e.g. `"evaluatePolicy:localizedReason:reply:"`) into its
 * full-segment `camelCase` TypeScript method name (`"evaluatePolicyLocalizedReasonReply"`).
 */
export function selectorToCamelCase(selector: string): string {
  const trimmed = selector.trim();
  if (!trimmed.includes(":")) {
    return safeIdent(trimmed);
  }
  const rawParts = trimmed.split(":");
  if (rawParts[rawParts.length - 1] === "") rawParts.pop();
  const parts = rawParts.map((p, idx) => (p.length > 0 ? p : `arg${idx}`));
  if (parts.length === 0) return "_method";
  const head = parts[0];
  const tail = parts
    .slice(1)
    .map((seg) => seg.charAt(0).toUpperCase() + seg.slice(1))
    .join("");
  return safeIdent(head + tail);
}

/**
 * Determine whether an Objective-C method returns a `+1` owned reference according to
 * Apple's Clang ARC / Cocoa Basic Memory Management selector-family conventions:
 * - `+alloc*`, `+new*`, `-init*`, `-copy*`, `+copy*`, `-mutableCopy*`, `+mutableCopy*`
 * - explicit `__attribute__((ns_returns_retained))` / `CF_RETURNS_RETAINED`
 */
export function returnsOwnedObjCReference(selector: string, isClass: boolean, returnsRetained?: boolean): boolean {
  if (returnsRetained) return true;
  const firstSeg = selector.split(":")[0] ?? "";
  const clean = firstSeg.replace(/^_+/, "");
  const matchesFamily = (prefix: string): boolean => {
    if (!clean.startsWith(prefix)) return false;
    if (clean.length === prefix.length) return true;
    const nextChar = clean.charAt(prefix.length);
    return !(nextChar >= "a" && nextChar <= "z");
  };
  if (!isClass && matchesFamily("init")) return true;
  if (isClass && (matchesFamily("alloc") || matchesFamily("new"))) return true;
  if (matchesFamily("copy") || matchesFamily("mutableCopy")) return true;
  return false;
}

/** Check whether `selector` is an Objective-C instance initializer (`-init` or `-initWith...`). */
export function isInitSelector(selector: string, isClass: boolean): boolean {
  if (isClass) return false;
  const clean = (selector.split(":")[0] ?? "").replace(/^_+/, "");
  if (!clean.startsWith("init")) return false;
  if (clean.length === 4) return true;
  const next = clean.charAt(4);
  return !(next >= "a" && next <= "z");
}

/** Check whether `method` has a trailing `NSError **` out-error parameter. */
export function hasTrailingNSErrorOut(method: ObjCMethodDef): boolean {
  if (method.params.length === 0) return false;
  return method.params[method.params.length - 1].type.kind === "objc_error_out";
}

/** Classification of an Objective-C completion-handler method eligible for an `*Async` Promise projection. */
export interface ObjCAsyncProjectionInfo {
  /** Generated `*Async` method name (e.g. `"evaluatePolicyLocalizedReasonAsync"`). */
  readonly asyncMethodName: string;
  /** Completion handler pattern (`void_error`, `bool_error`, `value_error`, `tuple_error`, `single_value`, `void_noarg`). */
  readonly pattern: "void_error" | "bool_error" | "value_error" | "tuple_error" | "single_value" | "void_noarg";
  /** Result value type inside the completion block (for `value_error` and `single_value`). */
  readonly valueType?: MacOSTypeRef;
  /** Tuple value types inside a 3-arg `(V0, V1, NSError *)` completion block (e.g. `NSURLSession`). */
  readonly tupleTypes?: readonly [MacOSTypeRef, MacOSTypeRef];
}

function isNSErrorObjectType(t: MacOSTypeRef): boolean {
  return t.kind === "objc_object" && t.className === "NSError";
}

const PURE_COMPLETION_SEGMENTS = new Set([
  "reply",
  "completion",
  "completionHandler",
  "completionBlock",
  "withCompletionHandler",
  "withCompletionBlock",
  "withCompletion",
]);

/** Selector segments / parameter names representing work blocks, scoped locks, observers, or multi-fire streaming callbacks (NOT one-shot completion handlers!). */
const NON_COMPLETION_BLOCK_RE =
  /(?:withBlock$|usingBlock$|^block$|byAccessor|accessor|reader|progress|enumerat|filter|comparator|predicate|sorter|validator|transformer|observer|monitor|applier|executionBlock|transaction|animations$|scheduledTimer)/i;

/**
 * Derive the `*Async` method name for a selector whose final parameter is a completion block:
 * - `evaluatePolicy:localizedReason:reply:` -> `evaluatePolicyLocalizedReasonAsync`
 * - `addNotificationRequest:withCompletionHandler:` -> `addNotificationRequestAsync`
 * - `requestAccessForEntityType:completion:` -> `requestAccessForEntityTypeAsync`
 */
export function deriveAsyncMethodName(selector: string): string {
  const parts = selector.split(":").filter(Boolean);
  if (parts.length <= 1) {
    const base = selectorToCamelCase(selector).replace(/(?:With)?(?:Completion(?:Handler|Block)?|Reply)$/i, "");
    return safeIdent(`${base || selectorToCamelCase(selector)}Async`);
  }
  const last = parts[parts.length - 1];
  let prefixParts = parts;
  if (PURE_COMPLETION_SEGMENTS.has(last) || last === "handler") {
    prefixParts = parts.slice(0, -1);
  } else if (/Completion(?:Handler|Block)?$/i.test(last)) {
    const stripped = last.replace(/(?:With)?Completion(?:Handler|Block)?$/i, "");
    prefixParts = stripped ? [...parts.slice(0, -1), stripped] : parts.slice(0, -1);
  }
  const head = prefixParts[0];
  const tail = prefixParts
    .slice(1)
    .map((s) => s.charAt(0).toUpperCase() + s.slice(1))
    .join("");
  return safeIdent(`${head}${tail}Async`);
}

/**
 * Inspect an `ObjCMethodDef` and determine if its trailing parameter is a one-shot asynchronous
 * completion block that should also receive a `Promise`-returning `*Async` projection.
 */
export function classifyCompletionMethod(method: ObjCMethodDef): ObjCAsyncProjectionInfo | null {
  if (method.params.length === 0) return null;
  if (isInitSelector(method.selector, method.isClass)) return null;

  const lastParam = method.params[method.params.length - 1];
  if (lastParam.noEscape || lastParam.type.kind !== "block") return null;

  const block = lastParam.type;
  if (!(block.returnType.kind === "scalar" && block.returnType.scalar === "void")) return null;

  const segments = method.selector.split(":").filter(Boolean);
  const lastSeg = segments[segments.length - 1] ?? "";

  // Never project work blocks (`addOperationWithBlock:`), scoped locks (`byAccessor:`), or streaming readers (`reader:`) as one-shot Promises.
  if (!method.hasSwiftAsync && (NON_COMPLETION_BLOCK_RE.test(lastSeg) || NON_COMPLETION_BLOCK_RE.test(lastParam.name))) {
    return null;
  }

  const hasExplicitCompletionName =
    PURE_COMPLETION_SEGMENTS.has(lastSeg) ||
    /(?:completion|reply)/i.test(lastSeg) ||
    /(?:completion|reply)/i.test(lastParam.name);

  // Return type must be `void`, OR a cancellable task/progress object (`NSURLSessionTask`, `NSProgress`) when explicitly named `completionHandler:` / `SwiftAsyncErrorAttr`.
  const retIsVoid = method.returnType.kind === "scalar" && method.returnType.scalar === "void";
  const retIsCancellableObj = method.returnType.kind === "objc_object" && /(?:Task|Progress|Operation)$/.test(method.returnType.className);
  if (!retIsVoid && !method.hasSwiftAsync && !(retIsCancellableObj && hasExplicitCompletionName)) {
    return null;
  }

  const trailingErrorInBlock = block.params.length > 0 && isNSErrorObjectType(block.params[block.params.length - 1].type);
  const lastParamHasCompletionHint =
    Boolean(method.hasSwiftAsync) ||
    hasExplicitCompletionName ||
    (lastSeg === "handler" && (trailingErrorInBlock || /(?:SheetModal|Alert|Request|Auth)/i.test(method.selector))) ||
    trailingErrorInBlock;

  if (!lastParamHasCompletionHint) return null;

  const asyncMethodName = deriveAsyncMethodName(method.selector);
  const bParams = block.params;

  if (bParams.length === 0) {
    return { asyncMethodName, pattern: "void_noarg" };
  }
  if (bParams.length === 1) {
    if (isNSErrorObjectType(bParams[0].type)) {
      return { asyncMethodName, pattern: "void_error" };
    }
    return { asyncMethodName, pattern: "single_value", valueType: bParams[0].type };
  }
  if (bParams.length === 2 && isNSErrorObjectType(bParams[1].type)) {
    const first = bParams[0].type;
    if (first.kind === "scalar" && (first.scalar === "objc_bool" || first.scalar === "bool" || first.scalar === "cf_bool")) {
      return { asyncMethodName, pattern: "bool_error" };
    }
    return { asyncMethodName, pattern: "value_error", valueType: first };
  }
  if (bParams.length === 3 && isNSErrorObjectType(bParams[2].type)) {
    return { asyncMethodName, pattern: "tuple_error", tupleTypes: [bParams[0].type, bParams[1].type] };
  }

  return null;
}
