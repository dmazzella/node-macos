import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
  CConstantDef,
  CEnumDef,
  CFunctionDef,
  CStructDef,
  CTypedefDef,
  MacOSFrameworkDoc,
  MacOSParamDef,
  MacOSScalarKind,
  MacOSTypeRef,
  ObjCClassDef,
  ObjCMethodDef,
  ObjCPropertyDef,
  ObjCProtocolDef,
} from "../sdk/schema.ts";
import { assertValidFrameworkName } from "../sdk/store.ts";
import type { MacOSSdkStore } from "../sdk/store.ts";
import {
  classifyCompletionMethod,
  hasTrailingNSErrorOut,
  isInitSelector,
  OBJC_INSTANCE_RESERVED,
  OBJC_STATIC_RESERVED,
  returnsOwnedObjCReference,
  safeIdent,
  selectorToCamelCase,
} from "./objc-names.ts";

/** Options for {@link generateFrameworkModule} and {@link writeFrameworkModules}. */
export interface GenerateMacOSOptions {
  /** Runtime import specifier (default `"@node-ctypes/macos"`). */
  readonly importFrom?: string;
  /** Set of sibling framework names generated into the same directory (enables cross-file imports). */
  readonly siblingFrameworks?: ReadonlySet<string>;
  /** Optional per-framework allowlist of symbol names to emit (`--only` / `--scan`). */
  readonly includeTypes?: Readonly<Record<string, readonly string[]>>;
  /** Retain transitive superclasses, return types, struct fields, and enums referenced by selected symbols (default `true`). */
  readonly transitiveSignatures?: boolean;
}

const SAFE_BIGINT_LITERAL_RE = /^-?\d+$/;

const BUILTIN_GEOMETRY_STRUCTS: Readonly<Record<string, CStructDef>> = {
  CGPoint: {
    name: "CGPoint",
    isUnion: false,
    fields: [
      { name: "x", type: { kind: "scalar", scalar: "double" } },
      { name: "y", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  CGSize: {
    name: "CGSize",
    isUnion: false,
    fields: [
      { name: "width", type: { kind: "scalar", scalar: "double" } },
      { name: "height", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  CGRect: {
    name: "CGRect",
    isUnion: false,
    fields: [
      { name: "origin", type: { kind: "struct", name: "CGPoint" } },
      { name: "size", type: { kind: "struct", name: "CGSize" } },
    ],
  },
  CGVector: {
    name: "CGVector",
    isUnion: false,
    fields: [
      { name: "dx", type: { kind: "scalar", scalar: "double" } },
      { name: "dy", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  CGAffineTransform: {
    name: "CGAffineTransform",
    isUnion: false,
    fields: [
      { name: "a", type: { kind: "scalar", scalar: "double" } },
      { name: "b", type: { kind: "scalar", scalar: "double" } },
      { name: "c", type: { kind: "scalar", scalar: "double" } },
      { name: "d", type: { kind: "scalar", scalar: "double" } },
      { name: "tx", type: { kind: "scalar", scalar: "double" } },
      { name: "ty", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  CFRange: {
    name: "CFRange",
    isUnion: false,
    fields: [
      { name: "location", type: { kind: "scalar", scalar: "long" } },
      { name: "length", type: { kind: "scalar", scalar: "long" } },
    ],
  },
  NSRange: {
    name: "NSRange",
    isUnion: false,
    fields: [
      { name: "location", type: { kind: "scalar", scalar: "ulong" } },
      { name: "length", type: { kind: "scalar", scalar: "ulong" } },
    ],
  },
  NSEdgeInsets: {
    name: "NSEdgeInsets",
    isUnion: false,
    fields: [
      { name: "top", type: { kind: "scalar", scalar: "double" } },
      { name: "left", type: { kind: "scalar", scalar: "double" } },
      { name: "bottom", type: { kind: "scalar", scalar: "double" } },
      { name: "right", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  NSDirectionalEdgeInsets: {
    name: "NSDirectionalEdgeInsets",
    isUnion: false,
    fields: [
      { name: "top", type: { kind: "scalar", scalar: "double" } },
      { name: "leading", type: { kind: "scalar", scalar: "double" } },
      { name: "bottom", type: { kind: "scalar", scalar: "double" } },
      { name: "trailing", type: { kind: "scalar", scalar: "double" } },
    ],
  },
  NSOperatingSystemVersion: {
    name: "NSOperatingSystemVersion",
    isUnion: false,
    fields: [
      { name: "majorVersion", type: { kind: "scalar", scalar: "long" } },
      { name: "minorVersion", type: { kind: "scalar", scalar: "long" } },
      { name: "patchVersion", type: { kind: "scalar", scalar: "long" } },
    ],
  },
  CMTime: {
    name: "CMTime",
    isUnion: false,
    fields: [
      { name: "value", type: { kind: "scalar", scalar: "int64" } },
      { name: "timescale", type: { kind: "scalar", scalar: "int32" } },
      { name: "flags", type: { kind: "scalar", scalar: "uint32" } },
      { name: "epoch", type: { kind: "scalar", scalar: "int64" } },
    ],
  },
  CMTimeRange: {
    name: "CMTimeRange",
    isUnion: false,
    fields: [
      { name: "start", type: { kind: "struct", name: "CMTime" } },
      { name: "duration", type: { kind: "struct", name: "CMTime" } },
    ],
  },
  CMTimeMapping: {
    name: "CMTimeMapping",
    isUnion: false,
    fields: [
      { name: "source", type: { kind: "struct", name: "CMTimeRange" } },
      { name: "target", type: { kind: "struct", name: "CMTimeRange" } },
    ],
  },
};

const NS_TO_CG_GEOMETRY: Readonly<Record<string, string>> = {
  NSPoint: "CGPoint",
  NSSize: "CGSize",
  NSRect: "CGRect",
};

interface ModuleIndex {
  readonly doc: MacOSFrameworkDoc;
  readonly classesByName: ReadonlyMap<string, ObjCClassDef>;
  readonly protocolsByName: ReadonlyMap<string, ObjCProtocolDef>;
  readonly structsByName: ReadonlyMap<string, CStructDef>;
  readonly enumsByName: ReadonlyMap<string, CEnumDef>;
  readonly bigIntEnums: ReadonlySet<string>;
  readonly typedefsByName: ReadonlyMap<string, CTypedefDef>;
  readonly functionsByName: ReadonlyMap<string, CFunctionDef>;
  readonly constantsByName: ReadonlyMap<string, CConstantDef>;
}

function mergeCategoryIntoClass(cls: ObjCClassDef, cat: ObjCClassDef): ObjCClassDef {
  const propKeys = new Set(cls.properties.map((p) => `${p.isClass ? "+" : "-"}${p.name}`));
  const methodKeys = new Set(cls.methods.map((m) => `${m.isClass ? "+" : "-"}${m.selector}`));
  const extraProps = cat.properties.filter((p) => !propKeys.has(`${p.isClass ? "+" : "-"}${p.name}`));
  const extraMethods = cat.methods.filter((m) => !methodKeys.has(`${m.isClass ? "+" : "-"}${m.selector}`));
  if (extraProps.length === 0 && extraMethods.length === 0) return cls;
  return {
    ...cls,
    protocols: [...new Set([...cls.protocols, ...cat.protocols])],
    properties: [...cls.properties, ...extraProps],
    methods: [...cls.methods, ...extraMethods],
  };
}

function buildModuleIndex(doc: MacOSFrameworkDoc): ModuleIndex {
  const structs = new Map(doc.structs.map((s) => [s.name, s]));
  if (doc.framework === "CoreGraphics" || doc.framework === "CoreFoundation") {
    for (const [k, v] of Object.entries(BUILTIN_GEOMETRY_STRUCTS)) {
      if (k !== "NSRange" && k !== "NSEdgeInsets" && k !== "NSDirectionalEdgeInsets" && !structs.has(k)) {
        structs.set(k, v);
      }
    }
  }
  if (doc.framework === "Foundation") {
    if (!structs.has("NSRange")) structs.set("NSRange", BUILTIN_GEOMETRY_STRUCTS.NSRange);
    if (!structs.has("NSEdgeInsets")) structs.set("NSEdgeInsets", BUILTIN_GEOMETRY_STRUCTS.NSEdgeInsets);
  }
  if (doc.framework === "AppKit" && !structs.has("NSDirectionalEdgeInsets")) {
    structs.set("NSDirectionalEdgeInsets", BUILTIN_GEOMETRY_STRUCTS.NSDirectionalEdgeInsets);
  }

  const classesMap = new Map(doc.classes.map((c) => [c.name, c]));
  for (const cat of doc.categories ?? []) {
    const target = classesMap.get(cat.name);
    if (target) {
      classesMap.set(cat.name, mergeCategoryIntoClass(target, cat));
    }
  }

  const bigIntEnums = new Set<string>();
  for (const e of doc.enums) {
    if (e.members.some((m) => typeof m.value === "string")) {
      bigIntEnums.add(e.name);
    }
  }

  return {
    doc,
    classesByName: classesMap,
    protocolsByName: new Map((doc.protocols ?? []).map((p) => [p.name, p])),
    structsByName: structs,
    enumsByName: new Map(doc.enums.map((e) => [e.name, e])),
    bigIntEnums,
    typedefsByName: new Map(doc.typedefs.map((t) => [t.name, t])),
    functionsByName: new Map(doc.functions.map((f) => [f.name, f])),
    constantsByName: new Map(doc.constants.map((c) => [c.name, c])),
  };
}

interface GlobalSymbolOwner {
  readonly classOwner: ReadonlyMap<string, string>;
  readonly structOwner: ReadonlyMap<string, string>;
  readonly enumOwner: ReadonlyMap<string, string>;
  readonly typedefOwner: ReadonlyMap<string, string>;
}

function buildGlobalSymbolOwners(indices: ReadonlyMap<string, ModuleIndex>): GlobalSymbolOwner {
  const classOwner = new Map<string, string>();
  const structOwner = new Map<string, string>();
  const enumOwner = new Map<string, string>();
  const typedefOwner = new Map<string, string>();

  const priorityOrder = [...indices.keys()].sort((a, b) => {
    const rank = (fw: string): number =>
      fw === "CoreFoundation" ? 0 : fw === "CoreGraphics" ? 1 : fw === "Foundation" ? 2 : 3;
    return rank(a) - rank(b) || a.localeCompare(b);
  });

  for (const fw of priorityOrder) {
    const idx = indices.get(fw)!;
    for (const [name, cls] of idx.classesByName) {
      // Prefer non-empty class definitions over empty forward stubs if any exist in custom metadata.
      const prevOwner = classOwner.get(name);
      if (!prevOwner) {
        classOwner.set(name, fw);
      } else {
        const prevCls = indices.get(prevOwner)?.classesByName.get(name);
        if (prevCls && prevCls.methods.length === 0 && prevCls.properties.length === 0 && (cls.methods.length > 0 || cls.properties.length > 0)) {
          classOwner.set(name, fw);
        }
      }
    }
    for (const name of idx.structsByName.keys()) {
      if (!structOwner.has(name)) structOwner.set(name, fw);
    }
    for (const name of idx.enumsByName.keys()) {
      if (!enumOwner.has(name)) enumOwner.set(name, fw);
    }
    for (const name of idx.typedefsByName.keys()) {
      if (!typedefOwner.has(name)) typedefOwner.set(name, fw);
    }
  }
  if (indices.has("CoreGraphics")) {
    for (const g of ["CGPoint", "CGSize", "CGRect", "CGVector", "CGAffineTransform"]) {
      structOwner.set(g, "CoreGraphics");
    }
  }
  return { classOwner, structOwner, enumOwner, typedefOwner };
}

function collectReferencedTypeNames(
  typeRef: MacOSTypeRef,
  out: { classes: Set<string>; structs: Set<string>; enums: Set<string>; typedefs: Set<string> },
): void {
  switch (typeRef.kind) {
    case "objc_object":
      if (!typeRef.instancetype && typeRef.className !== "instancetype") {
        out.classes.add(typeRef.className);
      }
      typeRef.typeArgs?.forEach((a) => collectReferencedTypeNames(a, out));
      break;
    case "struct":
      out.structs.add(typeRef.name);
      if (typeRef.name === "CGRect") {
        out.structs.add("CGPoint");
        out.structs.add("CGSize");
      } else if (typeRef.name === "CMTimeRange") {
        out.structs.add("CMTime");
      } else if (typeRef.name === "CMTimeMapping") {
        out.structs.add("CMTimeRange");
        out.structs.add("CMTime");
      }
      break;
    case "enum":
      out.enums.add(typeRef.name);
      break;
    case "cf_ref":
      out.typedefs.add(typeRef.name);
      break;
    case "typedef":
      out.typedefs.add(typeRef.name);
      break;
    case "pointer":
      collectReferencedTypeNames(typeRef.pointee, out);
      break;
    case "array":
      collectReferencedTypeNames(typeRef.element, out);
      break;
    case "block":
    case "fn_ptr":
      collectReferencedTypeNames(typeRef.returnType, out);
      typeRef.params.forEach((p) => collectReferencedTypeNames(p.type, out));
      break;
    default:
      break;
  }
}

const AUTO_BOXED_FOUNDATION_CLASSES = new Set([
  "NSString",
  "NSMutableString",
  "NSNumber",
  "NSData",
  "NSMutableData",
  "NSDate",
  "NSURL",
  "NSArray",
  "NSMutableArray",
  "NSDictionary",
  "NSMutableDictionary",
  "NSError",
]);

function computeFilteredAllowlists(
  store: MacOSSdkStore,
  indices: ReadonlyMap<string, ModuleIndex>,
  owners: GlobalSymbolOwner,
  includeTypes: Readonly<Record<string, readonly string[]>> | undefined,
  transitive: boolean,
): Map<string, Set<string> | null> {
  const result = new Map<string, Set<string> | null>();
  for (const fw of indices.keys()) {
    const explicit = includeTypes?.[fw];
    result.set(fw, explicit ? new Set(explicit) : null);
  }
  if (!includeTypes) return result;

  const ensureSymbol = (fw: string, sym: string): boolean => {
    const set = result.get(fw);
    if (set === null || set === undefined) return false;
    if (set.has(sym)) return false;
    set.add(sym);
    return true;
  };

  const addTypeDeps = (t: MacOSTypeRef, currentFw: string, includeClasses: boolean): void => {
    const refs = { classes: new Set<string>(), structs: new Set<string>(), enums: new Set<string>(), typedefs: new Set<string>() };
    collectReferencedTypeNames(t, refs);
    for (const sName of refs.structs) {
      const owner = owners.structOwner.get(sName) ?? currentFw;
      if (indices.has(owner)) ensureSymbol(owner, sName);
    }
    for (const eName of refs.enums) {
      const owner = owners.enumOwner.get(eName) ?? currentFw;
      if (indices.has(owner)) ensureSymbol(owner, eName);
    }
    for (const tdName of refs.typedefs) {
      const owner = owners.typedefOwner.get(tdName) ?? currentFw;
      if (indices.has(owner)) ensureSymbol(owner, tdName);
    }
    if (includeClasses) {
      for (const cName of refs.classes) {
        if (AUTO_BOXED_FOUNDATION_CLASSES.has(cName)) continue;
        const owner = owners.classOwner.get(cName);
        if (owner && indices.has(owner)) ensureSymbol(owner, cName);
      }
    }
  };

  for (const [fw, set] of result) {
    if (!set) continue;
    for (const sym of [...set]) {
      const cg = NS_TO_CG_GEOMETRY[sym];
      if (cg) {
        const cgOwner = owners.structOwner.get(cg) ?? fw;
        ensureSymbol(cgOwner, cg);
        if (cg === "CGRect") {
          ensureSymbol(cgOwner, "CGPoint");
          ensureSymbol(cgOwner, "CGSize");
        }
      }
    }
  }

  if (!transitive) return result;

  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (const [fw, set] of result) {
      const idx = indices.get(fw)!;
      const activeNames = set
        ? [...set]
        : [
            ...idx.classesByName.keys(),
            ...idx.protocolsByName.keys(),
            ...idx.structsByName.keys(),
            ...idx.functionsByName.keys(),
          ];

      for (const sym of activeNames) {
        const cls = idx.classesByName.get(sym);
        if (cls) {
          if (cls.superclass) {
            const supOwner = owners.classOwner.get(cls.superclass);
            if (
              supOwner &&
              indices.has(supOwner) &&
              !(supOwner === "Foundation" && cls.superclass === "NSObject" && supOwner !== fw && result.get("Foundation") === undefined)
            ) {
              if (ensureSymbol(supOwner, cls.superclass)) changed = true;
            }
          }
          for (const prop of cls.properties) {
            addTypeDeps(prop.type, fw, true);
          }
          for (const m of cls.methods) {
            addTypeDeps(m.returnType, fw, true);
            for (const p of m.params) {
              addTypeDeps(p.type, fw, pass === 0);
            }
          }
        }

        const proto = idx.protocolsByName.get(sym);
        if (proto) {
          for (const prop of proto.properties) addTypeDeps(prop.type, fw, pass === 0);
          for (const m of proto.methods) {
            addTypeDeps(m.returnType, fw, pass === 0);
            for (const p of m.params) addTypeDeps(p.type, fw, pass === 0);
          }
        }

        const st = idx.structsByName.get(sym) ?? BUILTIN_GEOMETRY_STRUCTS[sym];
        if (st) {
          for (const f of st.fields) {
            const before = set?.size ?? 0;
            addTypeDeps(f.type, fw, false);
            if ((set?.size ?? 0) !== before) changed = true;
          }
        }

        const fn = idx.functionsByName.get(sym);
        if (fn) {
          addTypeDeps(fn.returnType, fw, false);
          for (const p of fn.params) addTypeDeps(p.type, fw, false);
        }

        const cst = idx.constantsByName.get(sym);
        if (cst?.valueType) {
          addTypeDeps(cst.valueType, fw, false);
        }
      }
    }
    if (!changed) break;
  }

  void store;
  return result;
}

function scalarCTypeExpr(scalar: MacOSScalarKind): string {
  switch (scalar) {
    case "void":
      return "macos$.ctypes.c_void";
    case "bool":
      return "macos$.ctypes.c_bool";
    case "cf_bool":
      return "macos$.ctypes.c_uint8";
    case "objc_bool":
      return "macos$.ObjCBoolCType";
    case "int8":
      return "macos$.ctypes.c_int8";
    case "uint8":
      return "macos$.ctypes.c_uint8";
    case "int16":
      return "macos$.ctypes.c_int16";
    case "uint16":
      return "macos$.ctypes.c_uint16";
    case "int32":
      return "macos$.ctypes.c_int32";
    case "uint32":
      return "macos$.ctypes.c_uint32";
    case "int64":
      return "macos$.ctypes.c_int64";
    case "uint64":
      return "macos$.ctypes.c_uint64";
    case "long":
      return "macos$.ctypes.c_long";
    case "ulong":
      return "macos$.ctypes.c_ulong";
    case "size_t":
      return "macos$.ctypes.c_size_t";
    case "ssize_t":
      return "macos$.ctypes.c_ssize_t";
    case "float":
      return "macos$.ctypes.c_float";
    case "double":
      return "macos$.ctypes.c_double";
    case "longdouble":
      return "macos$.ctypes.c_longdouble";
    case "char_p":
      return "macos$.ctypes.c_char_p";
    case "void_p":
    case "sel":
    case "objc_class":
      return "macos$.ctypes.c_void_p";
  }
}

function scalarSigToken(scalar: MacOSScalarKind): string {
  switch (scalar) {
    case "void":
      return "v";
    case "bool":
      return "b";
    case "cf_bool":
      return "u1";
    case "objc_bool":
      return "B";
    case "int8":
      return "i1";
    case "uint8":
      return "u1";
    case "int16":
      return "i2";
    case "uint16":
      return "u2";
    case "int32":
      return "i4";
    case "uint32":
      return "u4";
    case "int64":
      return "i8";
    case "uint64":
      return "u8";
    case "long":
      return "l";
    case "ulong":
      return "L";
    case "size_t":
      return "z";
    case "ssize_t":
      return "Z";
    case "float":
      return "f";
    case "double":
      return "d";
    case "longdouble":
      return "D";
    case "char_p":
      return "s";
    case "void_p":
    case "sel":
    case "objc_class":
      return "p";
  }
}

function scalarTsType(scalar: MacOSScalarKind, role: "param" | "return" | "field"): string {
  switch (scalar) {
    case "void":
      return "void";
    case "bool":
    case "objc_bool":
      return "boolean";
    case "cf_bool":
      return role === "param" ? "boolean | number" : role === "field" ? "number" : "boolean";
    case "int8":
    case "uint8":
    case "int16":
    case "uint16":
    case "int32":
    case "uint32":
    case "float":
    case "double":
    case "longdouble":
      return "number";
    case "long":
    case "ulong":
    case "size_t":
    case "ssize_t":
      // On 64-bit LP64 macOS, `c_long`/`c_ulong`/`c_size_t`/`c_ssize_t` Structure field getters in `node-ctypes` return `bigint`!
      return role === "param" ? "number | bigint" : role === "field" ? "bigint" : "number";
    case "int64":
    case "uint64":
      return role === "param" ? "bigint | number" : "bigint";
    case "char_p":
      return role === "param" ? "macos$.MacOSStringArg" : "string | null";
    case "sel":
      return role === "param" ? "string | bigint" : "bigint";
    case "objc_class":
      return "bigint";
    case "void_p":
      return role === "param"
        ? "Buffer | ArrayBufferView | macos$.CFType | macos$.ObjCObject | macos$.MacOSPointerScalar | { readonly _as_parameter_: unknown } | bigint | null"
        : "bigint | null";
  }
}

interface EmitContext {
  readonly store: MacOSSdkStore;
  readonly framework: string;
  readonly doc: MacOSFrameworkDoc;
  readonly index: ModuleIndex;
  readonly siblingIndices: ReadonlyMap<string, ModuleIndex>;
  readonly allowlists: ReadonlyMap<string, Set<string> | null>;
  readonly owners: GlobalSymbolOwner;
  readonly localStructsMap: ReadonlyMap<string, CStructDef>;
  readonly localStructs: Set<string>;
  readonly localEnums: Set<string>;
  readonly localProtocols: Set<string>;
  readonly localTypedefs: Set<string>;
  readonly localClasses: Set<string>;
  readonly runtimeSiblings: Set<string>;
  readonly typeSiblings: Set<string>;
  needsFwLib: boolean;
}

function isExportedIn(ctx: EmitContext, fw: string, sym: string): boolean {
  if (fw === ctx.framework) {
    return (
      ctx.localClasses.has(sym) ||
      ctx.localProtocols.has(sym) ||
      ctx.localStructs.has(sym) ||
      ctx.localEnums.has(sym) ||
      ctx.localTypedefs.has(sym)
    );
  }
  const sibIdx = ctx.siblingIndices.get(fw);
  if (!sibIdx) return false;
  const allow = ctx.allowlists.get(fw);
  if (allow && !allow.has(sym)) return false;
  return (
    sibIdx.classesByName.has(sym) ||
    sibIdx.protocolsByName.has(sym) ||
    sibIdx.structsByName.has(sym) ||
    sibIdx.enumsByName.has(sym) ||
    sibIdx.typedefsByName.has(sym)
  );
}

function resolveStructRef(ctx: EmitContext, structName: string, forRuntimeValue: boolean): string | null {
  const canonical = NS_TO_CG_GEOMETRY[structName] ?? structName;
  if (ctx.localStructs.has(canonical)) return safeIdent(canonical);
  const owner = ctx.owners.structOwner.get(canonical);
  if (owner && owner !== ctx.framework && isExportedIn(ctx, owner, canonical)) {
    if (forRuntimeValue) ctx.runtimeSiblings.add(owner);
    else ctx.typeSiblings.add(owner);
    return `${safeIdent(owner)}$.${safeIdent(canonical)}`;
  }
  return null;
}

/**
 * Check whether `t` requires a by-value C struct whose definition could NOT be resolved
 * (neither locally, nor in a sibling module, nor inlined from `store`).
 * Note: pointers (`t.kind === "pointer"`) to opaque structs are safe 8-byte `c_void_p` values;
 * only **by-value** structs must NEVER fall back to `c_void_p`!
 */
function hasUnresolvableValueStruct(ctx: EmitContext, t: MacOSTypeRef): boolean {
  switch (t.kind) {
    case "struct": {
      const canonical = NS_TO_CG_GEOMETRY[t.name] ?? t.name;
      if (ctx.localStructs.has(canonical)) return false;
      const owner = ctx.owners.structOwner.get(canonical);
      return !(owner && owner !== ctx.framework && isExportedIn(ctx, owner, canonical));
    }
    case "array":
      return hasUnresolvableValueStruct(ctx, t.element);
    case "block":
    case "fn_ptr":
      return hasUnresolvableValueStruct(ctx, t.returnType) || t.params.some((p) => hasUnresolvableValueStruct(ctx, p.type));
    default:
      return false;
  }
}

function resolveEnumRef(ctx: EmitContext, enumName: string): string | null {
  if (ctx.localEnums.has(enumName)) return safeIdent(enumName);
  const owner = ctx.owners.enumOwner.get(enumName);
  if (owner && owner !== ctx.framework && isExportedIn(ctx, owner, enumName)) {
    ctx.typeSiblings.add(owner);
    return `${safeIdent(owner)}$.${safeIdent(enumName)}`;
  }
  return null;
}

function isEnumBigIntCapable(ctx: EmitContext, enumName: string): boolean {
  if (ctx.index.bigIntEnums.has(enumName)) return true;
  const owner = ctx.owners.enumOwner.get(enumName);
  if (owner) {
    return Boolean(ctx.siblingIndices.get(owner)?.bigIntEnums.has(enumName));
  }
  return false;
}

function resolveClassRef(ctx: EmitContext, className: string, forRuntimeValue: boolean): string | null {
  if (ctx.localClasses.has(className)) return safeIdent(className);
  const owner = ctx.owners.classOwner.get(className);
  if (owner && owner !== ctx.framework && isExportedIn(ctx, owner, className)) {
    if (forRuntimeValue) ctx.runtimeSiblings.add(owner);
    else ctx.typeSiblings.add(owner);
    return `${safeIdent(owner)}$.${safeIdent(className)}`;
  }
  return null;
}

function resolveTypedefRef(ctx: EmitContext, tdName: string): string | null {
  if (ctx.localTypedefs.has(tdName)) return safeIdent(tdName);
  const owner = ctx.owners.typedefOwner.get(tdName);
  if (owner && owner !== ctx.framework && isExportedIn(ctx, owner, tdName)) {
    ctx.typeSiblings.add(owner);
    return `${safeIdent(owner)}$.${safeIdent(tdName)}`;
  }
  return null;
}

function ffiCTypeExpr(ctx: EmitContext, t: MacOSTypeRef): string {
  switch (t.kind) {
    case "scalar":
      return scalarCTypeExpr(t.scalar);
    case "enum":
      return scalarCTypeExpr(t.underlying);
    case "struct": {
      const ref = resolveStructRef(ctx, t.name, true);
      if (!ref) {
        throw new Error(`Internal codegen invariant violated: unresolved by-value struct "${t.name}" in ${ctx.framework}`);
      }
      return ref;
    }
    case "array":
      return `macos$.ctypes.array(${ffiCTypeExpr(ctx, t.element)}, ${t.length})`;
    case "objc_id":
    case "objc_object":
    case "objc_error_out":
    case "cf_ref":
    case "pointer":
    case "block":
    case "fn_ptr":
    case "typedef":
      return "macos$.ctypes.c_void_p";
  }
}

function sigKeyToken(ctx: EmitContext, t: MacOSTypeRef): string {
  switch (t.kind) {
    case "scalar":
      return scalarSigToken(t.scalar);
    case "enum":
      return scalarSigToken(t.underlying);
    case "struct":
      return `S(${NS_TO_CG_GEOMETRY[t.name] ?? t.name})`;
    case "array":
      return `A(${t.length}:${sigKeyToken(ctx, t.element)})`;
    default:
      return "p";
  }
}

function cleanCollectionElementOutTs(rawOutTs: string, elemType: MacOSTypeRef | undefined): string {
  if (rawOutTs.endsWith(" | null") && elemType?.kind === "objc_object" && !elemType.nullable) {
    return rawOutTs.slice(0, -7);
  }
  return rawOutTs;
}

function tsTypeExpr(
  ctx: EmitContext,
  t: MacOSTypeRef,
  role: "objc_param" | "objc_return" | "c_param" | "c_return" | "field",
  selfClassIdent?: string,
): string {
  const isParam = role === "objc_param" || role === "c_param";
  switch (t.kind) {
    case "scalar":
      return scalarTsType(t.scalar, isParam ? "param" : role === "field" ? "field" : "return");
    case "enum": {
      const ref = resolveEnumRef(ctx, t.name);
      if (ref) return ref;
      if (isEnumBigIntCapable(ctx, t.name)) return "number | bigint";
      return scalarTsType(t.underlying, isParam ? "param" : role === "field" ? "field" : "return");
    }
    case "struct": {
      const ref = resolveStructRef(ctx, t.name, false);
      return ref ?? "never";
    }
    case "cf_ref": {
      const tdRef = resolveTypedefRef(ctx, t.name) ?? "macos$.CFType";
      if (isParam) {
        if (t.name === "CFStringRef") {
          return `string | ${tdRef} | macos$.LazyExternStringConstant | macos$.ObjCObject | bigint | null`;
        }
        return `${tdRef} | macos$.LazyExternPointerConstant | macos$.ObjCObject | bigint | null`;
      }
      if (role === "field") return "bigint | null";
      return `${tdRef} | null`;
    }
    case "objc_error_out":
      return "macos$.ObjCErrorBox | null";
    case "objc_id":
      if (isParam) return "macos$.ObjCBoxableInput";
      if (role === "field") return "bigint | null";
      return "unknown";
    case "objc_object": {
      if (role === "field") return "bigint | null";
      if (t.instancetype || t.className === "instancetype") {
        if (selfClassIdent) return t.nullable ? `${selfClassIdent} | null` : selfClassIdent;
        return t.nullable ? "macos$.ObjCObject | null" : "macos$.ObjCObject";
      }
      const nullSuffix = t.nullable ? " | null" : "";
      if (t.className === "NSString" || t.className === "NSMutableString") {
        if (isParam) return `string | macos$.ObjCObject | macos$.LazyExternStringConstant${t.nullable ? " | null" : ""}`;
        return t.nullable ? "string | null" : "string";
      }
      if (t.className === "NSNumber") {
        if (isParam) return `number | boolean | bigint | macos$.ObjCObject${t.nullable ? " | null" : ""}`;
        return "number | boolean | bigint | null";
      }
      if (t.className === "NSData" || t.className === "NSMutableData") {
        if (isParam) return `Uint8Array | macos$.ObjCObject${t.nullable ? " | null" : ""}`;
        return "Buffer | null";
      }
      if (t.className === "NSDate") {
        if (isParam) return `Date | macos$.ObjCObject${t.nullable ? " | null" : ""}`;
        return "Date | null";
      }
      if (t.className === "NSURL") {
        const clsRef = resolveClassRef(ctx, "NSURL", false);
        if (isParam) return `string | globalThis.URL | ${clsRef ?? "macos$.ObjCObject"}${t.nullable ? " | null" : ""}`;
        if (clsRef) return `${clsRef}${nullSuffix}`;
        return "string | null";
      }
      if (t.className === "NSArray" || t.className === "NSMutableArray") {
        const elemType = t.typeArgs?.[0];
        const elemOutTs = elemType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, elemType, "objc_return"), elemType) : "unknown";
        const elemInTs = elemType ? tsTypeExpr(ctx, elemType, "objc_param") : "macos$.ObjCBoxableInput";
        if (isParam) return `readonly (${elemInTs})[] | macos$.ObjCObject${t.nullable ? " | null" : ""}`;
        return `macos$.ObjCArray<${elemOutCleanOrUnknown(elemOutTs)}>${t.nullable ? " | null" : ""}`;
      }
      if (t.className === "NSDictionary" || t.className === "NSMutableDictionary") {
        const keyType = t.typeArgs?.[0];
        const valType = t.typeArgs?.[1];
        const keyOutTs = keyType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, keyType, "objc_return"), keyType) : "string";
        const valOutTs = valType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, valType, "objc_return"), valType) : "unknown";
        if (isParam) {
          return `Readonly<Record<string, macos$.ObjCBoxableInput>> | ReadonlyMap<unknown, macos$.ObjCBoxableInput> | macos$.ObjCObject${t.nullable ? " | null" : ""}`;
        }
        return `macos$.ObjCDictionary<${keyOutTs}, ${valOutTs}>${t.nullable ? " | null" : ""}`;
      }
      const clsRef = resolveClassRef(ctx, t.className, false);
      if (isParam) {
        return `${clsRef ?? "macos$.ObjCObject"} | null`;
      }
      return `${clsRef ?? "macos$.ObjCObject"}${nullSuffix}`;
    }
    case "block": {
      if (!isParam) return "macos$.ObjCBlock | bigint | null";
      const bParams = t.params
        .map((p, idx) => `${safeIdent(p.name || `arg${idx}`)}: ${tsTypeExpr(ctx, p.type, "objc_return")}`)
        .join(", ");
      const bRet = tsTypeExpr(ctx, t.returnType, "objc_return");
      return `((${bParams}) => ${bRet}) | macos$.ObjCBlock | bigint | null`;
    }
    case "fn_ptr":
      return isParam ? "macos$.MacOSCallbackArg" : "bigint | null";
    case "array": {
      const elemCExpr = t.element.kind === "struct" ? resolveStructRef(ctx, t.element.name, false) : ffiCTypeExpr(ctx, t.element);
      const isValidTypeQuery = elemCExpr !== null && /^[A-Za-z_$][A-Za-z0-9_$.]*$/.test(elemCExpr);
      const arrInstTs = isValidTypeQuery ? `macos$.ctypes.ArrayInstance<typeof ${elemCExpr}>` : "macos$.ctypes.ArrayInstance<any>";
      if (isParam) {
        const elemParamTs = tsTypeExpr(ctx, t.element, "c_param");
        return `${arrInstTs} | readonly (${elemParamTs})[] | ArrayBufferView`;
      }
      return arrInstTs;
    }
    case "pointer":
      if (isParam) {
        if (t.pointee.kind === "struct") {
          const sRef = resolveStructRef(ctx, t.pointee.name, false);
          if (sRef) {
            return `${sRef} | Buffer | ArrayBufferView | macos$.MacOSPointerScalar | { readonly _as_parameter_: unknown } | bigint | null`;
          }
        }
        // Only untyped `void *` pointers accept `CFType | ObjCObject` directly; typed `T *` out-parameters (`CFTypeRef *`, `int *`)
        // require a pointer buffer / `byref(...)` / `PointerInstance` so callers never overwrite an object's `isa` header!
        if (t.pointee.kind === "scalar" && (t.pointee.scalar === "void" || t.pointee.scalar === "void_p")) {
          return "Buffer | ArrayBufferView | macos$.CFType | macos$.ObjCObject | macos$.MacOSPointerScalar | { readonly _as_parameter_: unknown } | bigint | null";
        }
        return "Buffer | ArrayBufferView | macos$.MacOSPointerScalar | { readonly _as_parameter_: unknown } | bigint | null";
      }
      return "bigint | null";
    case "typedef": {
      const tdRef = resolveTypedefRef(ctx, t.name);
      return tdRef ?? (isParam ? "bigint | number | null" : "bigint | null");
    }
  }
}

function elemOutCleanOrUnknown(s: string): string {
  return s || "unknown";
}

function topologicallySortStructs(structs: readonly CStructDef[]): CStructDef[] {
  const byName = new Map(structs.map((s) => [s.name, s]));
  const visited = new Set<string>();
  const out: CStructDef[] = [];

  const visitType = (t: MacOSTypeRef): void => {
    if (t.kind === "struct") {
      const dep = byName.get(NS_TO_CG_GEOMETRY[t.name] ?? t.name);
      if (dep) visit(dep);
    } else if (t.kind === "array") {
      visitType(t.element);
    }
  };

  const visit = (s: CStructDef): void => {
    if (visited.has(s.name)) return;
    visited.add(s.name);
    for (const f of s.fields) {
      visitType(f.type);
    }
    out.push(s);
  };

  for (const s of structs) visit(s);
  return out;
}

function topologicallySortClasses(classes: readonly ObjCClassDef[]): ObjCClassDef[] {
  const byName = new Map(classes.map((c) => [c.name, c]));
  const visited = new Set<string>();
  const out: ObjCClassDef[] = [];

  const visit = (c: ObjCClassDef): void => {
    if (visited.has(c.name)) return;
    visited.add(c.name);
    if (c.superclass) {
      const sup = byName.get(c.superclass);
      if (sup) visit(sup);
    }
    out.push(c);
  };

  for (const c of classes) visit(c);
  return out;
}

function emitEnum(def: CEnumDef, usedTopNames: Set<string>): string[] {
  const ident = safeIdent(def.name);
  if (usedTopNames.has(ident) || def.members.length === 0) return [];
  usedTopNames.add(ident);

  const seenMembers = new Set<string>();
  const entries: Array<{ readonly mName: string; readonly literal: string; readonly typeStr: string }> = [];
  let hasBigInt = false;

  for (const m of def.members) {
    const mName = safeIdent(m.name);
    if (seenMembers.has(mName)) continue;
    if (typeof m.value === "string") {
      if (!SAFE_BIGINT_LITERAL_RE.test(m.value)) continue;
      seenMembers.add(mName);
      hasBigInt = true;
      entries.push({ mName, literal: `${m.value}n`, typeStr: `${m.value}n` });
    } else if (typeof m.value === "number" && Number.isFinite(m.value)) {
      seenMembers.add(mName);
      entries.push({ mName, literal: String(m.value), typeStr: String(m.value) });
    }
  }
  if (entries.length === 0) return [];

  const annot = `: { ${entries.map((e) => `readonly ${e.mName}: ${e.typeStr}`).join("; ")} }`;
  const lines: string[] = [];
  lines.push(`export const ${ident}${annot} = /* @__PURE__ */ Object.freeze({`);
  for (const e of entries) {
    lines.push(`  ${e.mName}: ${e.literal},`);
  }
  lines.push(`} as const);`);
  lines.push(`export type ${ident} = ${hasBigInt ? "number | bigint" : "number"};`);
  return lines;
}

function emitTypedef(ctx: EmitContext, def: CTypedefDef, usedTopNames: Set<string>): string[] {
  const ident = safeIdent(def.name);
  if (usedTopNames.has(ident)) return [];
  if (NS_TO_CG_GEOMETRY[def.name]) {
    const cgName = NS_TO_CG_GEOMETRY[def.name];
    const cgRef = resolveStructRef(ctx, cgName, true);
    if (cgRef) {
      usedTopNames.add(ident);
      return [
        `export type ${ident}Fields = ${cgRef}Fields;`,
        `export type ${ident} = ${cgRef};`,
        `export const ${ident}: typeof ${cgRef} = ${cgRef};`,
      ];
    }
  }
  if (hasUnresolvableValueStruct(ctx, def.target)) return [];
  usedTopNames.add(ident);
  if (def.isCFHandle) {
    return [`export type ${ident} = macos$.CFType;`];
  }
  const ts = tsTypeExpr(ctx, def.target, "c_return");
  return [`export type ${ident} = ${ts};`];
}

function emitStruct(ctx: EmitContext, def: CStructDef, usedTopNames: Set<string>): string[] {
  const ident = safeIdent(def.name);
  if (usedTopNames.has(ident)) return [];
  if (def.fields.some((f) => hasUnresolvableValueStruct(ctx, f.type))) return [];
  usedTopNames.add(ident);

  const seenFields = new Set<string>();
  const fields: Array<{
    readonly jsName: string;
    readonly ffiExpr: string;
    readonly fieldTs: string;
    readonly paramTs: string;
    readonly ptrKind: "utf8" | "ptr" | null;
    readonly bitWidth?: number;
    readonly anonymous?: boolean;
    readonly rawType: MacOSTypeRef;
  }> = [];

  for (const f of def.fields) {
    let jsName = safeIdent(f.name);
    let suffix = 2;
    while (seenFields.has(jsName)) jsName = `${safeIdent(f.name)}_${suffix++}`;
    seenFields.add(jsName);

    const ptrKind: "utf8" | "ptr" | null =
      f.type.kind === "scalar" && f.type.scalar === "char_p"
        ? "utf8"
        : f.type.kind === "pointer" ||
            f.type.kind === "cf_ref" ||
            f.type.kind === "objc_object" ||
            f.type.kind === "objc_id" ||
            (f.type.kind === "scalar" && f.type.scalar === "void_p")
          ? "ptr"
          : null;

    const ffiExpr = ptrKind === "utf8" ? "macos$.ctypes.c_void_p" : ffiCTypeExpr(ctx, f.type);
    const fieldTs = ptrKind ? "bigint | null" : tsTypeExpr(ctx, f.type, "field");
    const paramTs =
      ptrKind === "utf8"
        ? "macos$.MacOSStringArg"
        : ptrKind === "ptr"
          ? "Buffer | ArrayBufferView | macos$.CFType | macos$.ObjCObject | macos$.MacOSPointerScalar | bigint | null"
          : f.type.kind === "struct"
            ? (() => {
                const sRef = resolveStructRef(ctx, f.type.name, false);
                return sRef ? `${sRef} | ${sRef}Fields` : fieldTs;
              })()
            : tsTypeExpr(ctx, f.type, "c_param");

    fields.push({
      jsName,
      ffiExpr,
      fieldTs,
      paramTs,
      ptrKind,
      rawType: f.type,
      ...(f.bitWidth !== undefined ? { bitWidth: f.bitWidth } : {}),
      ...(f.anonymous ? { anonymous: true } : {}),
    });
  }

  const ptrFields = fields.filter((f) => f.ptrKind !== null);
  const anonFields = fields.filter((f) => f.anonymous);
  const diffFields = [...fields.filter((f) => f.fieldTs !== f.paramTs)];

  // Expose flattened fields of C11 `_anonymous_` nested structs/unions in TypeScript types too!
  const flattenedAnonProps: Array<{ readonly jsName: string; readonly fieldTs: string; readonly paramTs: string }> = [];
  for (const af of anonFields) {
    if (af.rawType.kind === "struct") {
      const subDef = ctx.localStructsMap.get(af.rawType.name);
      if (subDef) {
        for (const sf of subDef.fields) {
          const sfName = safeIdent(sf.name);
          if (!seenFields.has(sfName)) {
            seenFields.add(sfName);
            flattenedAnonProps.push({
              jsName: sfName,
              fieldTs: tsTypeExpr(ctx, sf.type, "field"),
              paramTs: tsTypeExpr(ctx, sf.type, "c_param"),
            });
          }
        }
      }
    }
  }

  const baseClass =
    ptrFields.length > 0
      ? def.isUnion
        ? `macos$.MacOSUnion<${ident}Fields>`
        : `macos$.MacOSStructure<${ident}Fields>`
      : def.isUnion
        ? "macos$.ctypes.Union"
        : "macos$.ctypes.Structure";

  const lines: string[] = [];
  lines.push(`export interface ${ident}Fields {`);
  for (const f of fields) {
    lines.push(`  ${f.jsName}?: ${f.paramTs};`);
  }
  for (const fp of flattenedAnonProps) {
    lines.push(`  ${fp.jsName}?: ${fp.paramTs};`);
  }
  lines.push(`}`);
  if (diffFields.length > 0 || flattenedAnonProps.length > 0) {
    lines.push(`export interface ${ident} {`);
    for (const f of diffFields) {
      lines.push(`  get ${f.jsName}(): ${f.fieldTs};`);
      lines.push(`  set ${f.jsName}(value: ${f.paramTs});`);
    }
    for (const fp of flattenedAnonProps) {
      lines.push(`  get ${fp.jsName}(): ${fp.fieldTs};`);
      lines.push(`  set ${fp.jsName}(value: ${fp.paramTs});`);
    }
    lines.push(`}`);
  }
  lines.push(`export class ${ident} extends ${baseClass} {`);
  if (def.pack !== undefined && def.pack > 0) {
    lines.push(`  static override _pack_: number = ${def.pack};`);
  }
  if (anonFields.length > 0) {
    lines.push(`  static override _anonymous_: readonly string[] = [${anonFields.map((f) => JSON.stringify(f.jsName)).join(", ")}];`);
  }
  if (ptrFields.length > 0) {
    lines.push(
      `  static override _ptrFields_: Readonly<Record<string, macos$.MacOSPtrFieldKind>> = { ${ptrFields
        .map((f) => `${JSON.stringify(f.jsName)}: ${JSON.stringify(f.ptrKind)}`)
        .join(", ")} };`,
    );
  }
  lines.push(`  static override _fields_: ReadonlyArray<macos$.ctypes.FieldEntry> = [`);
  for (const f of fields) {
    if (f.bitWidth !== undefined) {
      lines.push(`    [${JSON.stringify(f.jsName)}, ${f.ffiExpr}, ${f.bitWidth}],`);
    } else {
      lines.push(`    [${JSON.stringify(f.jsName)}, ${f.ffiExpr}],`);
    }
  }
  lines.push(`  ];`);
  if (ptrFields.length === 0) {
    lines.push(`  constructor(init?: ${ident}Fields);`);
    lines.push(`  constructor(...args: unknown[]);`);
    lines.push(`  constructor(...args: unknown[]) {`);
    lines.push(`    super(...(args as []));`);
    lines.push(`  }`);
  }
  for (const f of fields) {
    if (f.fieldTs === f.paramTs) {
      lines.push(`  declare ${f.jsName}: ${f.fieldTs};`);
    }
  }
  lines.push(`}`);
  return lines;
}

interface PreparedArgMarshal {
  readonly setupLines: string[];
  readonly cleanupLines: string[];
  readonly callExpr: string;
}

function buildCallbackReturnMarshalExpr(retType: MacOSTypeRef, returnsOwned = false): string | null {
  if (retType.kind === "scalar") {
    if (retType.scalar === "objc_bool") {
      return `(r$: unknown) => macos$.toObjCBool(Boolean(r$))`;
    }
    if (retType.scalar === "cf_bool") {
      return `(r$: unknown) => (r$ ? 1 : 0)`;
    }
    return null;
  }
  if (retType.kind === "objc_object" || retType.kind === "objc_id" || retType.kind === "cf_ref") {
    return `(r$: unknown) => macos$.marshalObjCCallbackReturn(r$, ${returnsOwned})`;
  }
  return null;
}

function buildObjCArgMarshal(
  ctx: EmitContext,
  paramName: string,
  paramType: MacOSTypeRef,
  idx: number,
  noEscape = false,
): PreparedArgMarshal {
  const setupLines: string[] = [];
  const cleanupLines: string[] = [];

  if (paramType.kind === "scalar") {
    if (paramType.scalar === "objc_bool") {
      return { setupLines, cleanupLines, callExpr: `macos$.toObjCBool(Boolean(${paramName}))` };
    }
    if (paramType.scalar === "cf_bool") {
      return { setupLines, cleanupLines, callExpr: `(${paramName} ? 1 : 0)` };
    }
    if (paramType.scalar === "sel") {
      return { setupLines, cleanupLines, callExpr: `typeof ${paramName} === "string" ? macos$.sel(${paramName}) : ${paramName}` };
    }
    if (paramType.scalar === "char_p") {
      return { setupLines, cleanupLines, callExpr: `macos$.unwrapMacOSUtf8String(${paramName})` };
    }
    if (paramType.scalar === "void_p") {
      return { setupLines, cleanupLines, callExpr: `macos$.unwrapMacOSPointer(${paramName})` };
    }
    return { setupLines, cleanupLines, callExpr: paramName };
  }

  if (paramType.kind === "enum" || paramType.kind === "struct") {
    return { setupLines, cleanupLines, callExpr: paramName };
  }

  if (paramType.kind === "cf_ref") {
    if (paramType.name === "CFStringRef") {
      const tmp = `cfStr_${idx}$`;
      setupLines.push(`const ${tmp} = typeof ${paramName} === "string" ? macos$.toCFString(${paramName}) : null;`);
      cleanupLines.push(`${tmp}?.dispose();`);
      return {
        setupLines,
        cleanupLines,
        callExpr: `${tmp} ? ${tmp}._as_parameter_ : macos$.unwrapMacOSPointer(${paramName})`,
      };
    }
    return { setupLines, cleanupLines, callExpr: `macos$.unwrapMacOSPointer(${paramName})` };
  }

  if (paramType.kind === "objc_object") {
    if (paramType.className === "NSURL") {
      const tmp = `m${idx}$`;
      setupLines.push(
        `const ${tmp} = typeof ${paramName} === "string" || ${paramName} instanceof globalThis.URL ? macos$.urlToNSURL(${paramName}) : null;`,
      );
      cleanupLines.push(`${tmp}?.dispose();`);
      return {
        setupLines,
        cleanupLines,
        callExpr: `${tmp} ? ${tmp}._as_parameter_ : macos$.unwrapMacOSPointer(${paramName})`,
      };
    }
    if (AUTO_BOXED_FOUNDATION_CLASSES.has(paramType.className)) {
      const tmp = `m${idx}$`;
      setupLines.push(`const ${tmp} = macos$.marshalObjCIdArg(${paramName});`);
      cleanupLines.push(`${tmp}.tempOwned?.dispose();`);
      return { setupLines, cleanupLines, callExpr: `${tmp}.param` };
    }
    return { setupLines, cleanupLines, callExpr: `macos$.unwrapMacOSPointer(${paramName})` };
  }

  if (paramType.kind === "objc_id") {
    const tmp = `m${idx}$`;
    setupLines.push(`const ${tmp} = macos$.marshalObjCIdArg(${paramName});`);
    cleanupLines.push(`${tmp}.tempOwned?.dispose();`);
    return { setupLines, cleanupLines, callExpr: `${tmp}.param` };
  }

  if (paramType.kind === "block") {
    const tmp = `blk${idx}$`;
    const bRestype = ffiCTypeExpr(ctx, paramType.returnType);
    const bArgtypes = paramType.params.map((bp) => ffiCTypeExpr(ctx, bp.type)).join(", ");
    const mapInExprs = paramType.params.map((bp, bIdx) => buildObjCReturnConvertExpr(ctx, `rawArgs$[${bIdx}]`, bp.type, false));
    const mapArgsProp = paramType.params.length > 0 ? `, mapArgs: (rawArgs$) => [${mapInExprs.join(", ")}]` : "";
    const retMar = buildCallbackReturnMarshalExpr(paramType.returnType, false);
    const mapRetProp = retMar ? `, mapReturn: ${retMar}` : "";
    const threadsafeFlag = !noEscape;
    setupLines.push(
      `const ${tmp} = typeof ${paramName} === "function" ? macos$.createObjCBlock({ restype: ${bRestype}, argtypes: [${bArgtypes}]${mapArgsProp}${mapRetProp} }, ${paramName}, { threadsafe: ${threadsafeFlag}, keepAlive: false }) : null;`,
    );
    // Drop JS's initial `+1` setup reference: frees immediately if callee did not `_Block_copy`, or lives until Cocoa `_Block_release`s!
    cleanupLines.push(`${tmp}?.releaseSetupRef();`);
    return {
      setupLines,
      cleanupLines,
      callExpr: `${tmp} ? ${tmp}.address : macos$.unwrapMacOSPointer(${paramName})`,
    };
  }

  return { setupLines, cleanupLines, callExpr: `macos$.unwrapMacOSPointer(${paramName})` };
}

function buildObjCReturnConvertExpr(
  ctx: EmitContext,
  rawExpr: string,
  retType: MacOSTypeRef,
  owned: boolean,
  selfClassRuntimeExpr?: string,
  selfClassTsExpr?: string,
): string {
  switch (retType.kind) {
    case "scalar":
      if (retType.scalar === "void") return rawExpr;
      if (retType.scalar === "objc_bool" || retType.scalar === "bool" || retType.scalar === "cf_bool") {
        return `macos$.fromObjCBool(${rawExpr})`;
      }
      if (retType.scalar === "long" || retType.scalar === "ulong" || retType.scalar === "size_t" || retType.scalar === "ssize_t") {
        return `Number(${rawExpr})`;
      }
      if (retType.scalar === "int64" || retType.scalar === "uint64") {
        return `BigInt((${rawExpr} as bigint | number | null) ?? 0n)`;
      }
      if (retType.scalar === "char_p") {
        return `(typeof ${rawExpr} === "string" ? ${rawExpr} : macos$.readUtf8Ptr(${rawExpr} as bigint | null))`;
      }
      if (retType.scalar === "sel" || retType.scalar === "objc_class") {
        return `BigInt((${rawExpr} as bigint | number | null) ?? 0n)`;
      }
      return `${rawExpr} as ${scalarTsType(retType.scalar, "return")}`;
    case "enum": {
      if (isEnumBigIntCapable(ctx, retType.name)) {
        return `(() => { const v$ = BigInt((${rawExpr} as bigint | number | null) ?? 0); return v$ >= -9007199254740991n && v$ <= 9007199254740991n ? Number(v$) : v$; })()`;
      }
      return `Number(${rawExpr})`;
    }
    case "struct":
      return `${rawExpr} as ${tsTypeExpr(ctx, retType, "objc_return")}`;
    case "cf_ref":
      return owned
        ? `macos$.CFType.adopt(${rawExpr} as bigint | null)`
        : `macos$.CFType.retain(${rawExpr} as bigint | null)`;
    case "objc_id":
      if (owned) {
        return `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.unboxObjCId(p$); } finally { macos$.objcRelease(p$); } })()`;
      }
      return `macos$.unboxObjCId(${rawExpr} as bigint | null)`;
    case "objc_object": {
      const retainFlag = !owned;
      if (retType.instancetype || retType.className === "instancetype") {
        if (selfClassRuntimeExpr && selfClassTsExpr) {
          return retType.nullable
            ? `${selfClassRuntimeExpr}.tryFromAddress(${rawExpr} as bigint | null, { retain: ${retainFlag} }) as ${selfClassTsExpr} | null`
            : `(${rawExpr} ? ${selfClassRuntimeExpr}.fromAddress(${rawExpr} as bigint, { retain: ${retainFlag} }) : null) as unknown as ${selfClassTsExpr}`;
        }
        return `macos$.ObjCObject.tryFromAddress(${rawExpr} as bigint | null, { retain: ${retainFlag} })`;
      }
      if (retType.className === "NSString" || retType.className === "NSMutableString") {
        const read = `macos$.nsStringToString(${rawExpr} as bigint | null)`;
        const finalExpr = owned
          ? `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.nsStringToString(p$); } finally { macos$.objcRelease(p$); } })()`
          : read;
        return retType.nullable ? finalExpr : `(${finalExpr} ?? "")`;
      }
      if (retType.className === "NSNumber") {
        return owned
          ? `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.nsNumberToValue(p$); } finally { macos$.objcRelease(p$); } })()`
          : `macos$.nsNumberToValue(${rawExpr} as bigint | null)`;
      }
      if (retType.className === "NSData" || retType.className === "NSMutableData") {
        return owned
          ? `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.nsDataToBuffer(p$); } finally { macos$.objcRelease(p$); } })()`
          : `macos$.nsDataToBuffer(${rawExpr} as bigint | null)`;
      }
      if (retType.className === "NSDate") {
        return owned
          ? `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.nsDateToDate(p$); } finally { macos$.objcRelease(p$); } })()`
          : `macos$.nsDateToDate(${rawExpr} as bigint | null)`;
      }
      if (retType.className === "NSURL") {
        const clsRef = resolveClassRef(ctx, "NSURL", true);
        if (clsRef) {
          const expr = `${clsRef}.tryFromAddress(${rawExpr} as bigint | null, { retain: ${retainFlag} })`;
          return retType.nullable ? expr : `(${expr})!`;
        }
        return owned
          ? `(() => { const p$ = ${rawExpr} as bigint | null; if (!p$) return null; try { return macos$.nsURLToString(p$); } finally { macos$.objcRelease(p$); } })()`
          : `macos$.nsURLToString(${rawExpr} as bigint | null)`;
      }
      if (retType.className === "NSArray" || retType.className === "NSMutableArray") {
        const elemType = retType.typeArgs?.[0];
        const elemOutClean = elemType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, elemType, "objc_return"), elemType) : "unknown";
        const mapElem = elemType ? `(elPtr$: bigint) => ${buildObjCReturnConvertExpr(ctx, "elPtr$", elemType, false)} as ${elemOutClean}` : undefined;
        const ctorCall = mapElem
          ? `new macos$.ObjCArray<${elemOutClean}>(p$, { retain: ${retainFlag}, mapElement: ${mapElem} })`
          : `new macos$.ObjCArray<${elemOutClean}>(p$, { retain: ${retainFlag} })`;
        const wrapped = `(() => { const p$ = ${rawExpr} as bigint | null; return p$ ? ${ctorCall} : null; })()`;
        return retType.nullable ? wrapped : `(${wrapped})!`;
      }
      if (retType.className === "NSDictionary" || retType.className === "NSMutableDictionary") {
        const keyType = retType.typeArgs?.[0];
        const valType = retType.typeArgs?.[1];
        const keyOutClean = keyType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, keyType, "objc_return"), keyType) : "string";
        const valOutClean = valType ? cleanCollectionElementOutTs(tsTypeExpr(ctx, valType, "objc_return"), valType) : "unknown";
        const optParts = [`retain: ${retainFlag}`];
        if (keyType) {
          optParts.push(`mapKey: (kPtr$: bigint) => ${buildObjCReturnConvertExpr(ctx, "kPtr$", keyType, false)} as ${keyOutClean}`);
        }
        if (valType) {
          optParts.push(`mapValue: (vPtr$: bigint) => ${buildObjCReturnConvertExpr(ctx, "vPtr$", valType, false)} as ${valOutClean}`);
        }
        const wrapped = `(() => { const p$ = ${rawExpr} as bigint | null; return p$ ? new macos$.ObjCDictionary<${keyOutClean}, ${valOutClean}>(p$, { ${optParts.join(", ")} }) : null; })()`;
        return retType.nullable ? wrapped : `(${wrapped})!`;
      }
      const clsRef = resolveClassRef(ctx, retType.className, true) ?? "macos$.ObjCObject";
      const tryExpr = `${clsRef}.tryFromAddress(${rawExpr} as bigint | null, { retain: ${retainFlag} })`;
      return retType.nullable ? tryExpr : `(${tryExpr})!`;
    }
    default:
      return `${rawExpr} as ${tsTypeExpr(ctx, retType, "objc_return")}`;
  }
}

function emitCFunction(ctx: EmitContext, fn: CFunctionDef, usedTopNames: Set<string>): string[] {
  if (fn.variadic) return [];
  if (hasUnresolvableValueStruct(ctx, fn.returnType) || fn.params.some((p) => hasUnresolvableValueStruct(ctx, p.type))) {
    return [];
  }
  const fnIdent = safeIdent(fn.name);
  if (usedTopNames.has(fnIdent)) return [];
  usedTopNames.add(fnIdent);
  ctx.needsFwLib = true;

  const restype = ffiCTypeExpr(ctx, fn.returnType);
  const argTypes = fn.params.map((p) => ffiCTypeExpr(ctx, p.type));
  const returnTs = tsTypeExpr(ctx, fn.returnType, "c_return");

  const seenParams = new Set<string>();
  const marshals: PreparedArgMarshal[] = [];
  const paramDecls: string[] = [];

  fn.params.forEach((p, idx) => {
    let pName = safeIdent(p.name || `arg${idx}`);
    let n = 2;
    while (seenParams.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
    seenParams.add(pName);
    paramDecls.push(`${pName}: ${tsTypeExpr(ctx, p.type, "c_param")}`);
    marshals.push(buildObjCArgMarshal(ctx, pName, p.type, idx, Boolean(p.noEscape)));
  });

  const setupLines = marshals.flatMap((m) => m.setupLines);
  const cleanupLines = marshals.flatMap((m) => m.cleanupLines);
  const hasCleanup = cleanupLines.length > 0;

  const targetParam = seenParams.has("target") ? "target$" : "target";
  const paramList = paramDecls.join(", ");
  const callOnParamList = paramList
    ? `${targetParam}: macos$.ctypes.ExecutorTarget, ${paramList}`
    : `${targetParam}: macos$.ctypes.ExecutorTarget`;
  const callArgs = marshals.map((m) => m.callExpr).join(", ");
  const callOnArgs = callArgs ? `${targetParam}, ${callArgs}` : targetParam;

  const wrapReturnExpr = (rawExpr: string): string => {
    return buildObjCReturnConvertExpr(ctx, rawExpr, fn.returnType, Boolean(fn.returnsRetained));
  };

  const cacheVar = `fn_${fnIdent}$`;
  const bindFn = `bind_${fnIdent}$`;
  const lines: string[] = [];
  lines.push(`let ${cacheVar}: macos$.MacOSBoundFunction | null = null;`);
  lines.push(`function ${bindFn}(): macos$.MacOSBoundFunction {`);
  lines.push(`  return (${cacheVar} ??= fwLib$().func(${JSON.stringify(fn.symbol)}, ${restype}, [${argTypes.join(", ")}]) as macos$.MacOSBoundFunction);`);
  lines.push(`}`);
  lines.push(`export const ${fnIdent}: {`);
  lines.push(`  (${paramList}): ${returnTs};`);
  lines.push(`  async(${paramList}): Promise<${returnTs}>;`);
  lines.push(`  callOn(${callOnParamList}): Promise<${returnTs}>;`);
  lines.push(`} = /* @__PURE__ */ Object.assign(`);
  lines.push(`  function ${fnIdent}(${paramList}): ${returnTs} {`);
  for (const s of setupLines) lines.push(`    ${s}`);
  if (hasCleanup) lines.push(`    try {`);
  if (fn.returnType.kind === "scalar" && fn.returnType.scalar === "void") {
    lines.push(`    ${hasCleanup ? "  " : ""}${bindFn}()(${callArgs});`);
  } else {
    lines.push(`    ${hasCleanup ? "  " : ""}const raw$ = ${bindFn}()(${callArgs});`);
    lines.push(`    ${hasCleanup ? "  " : ""}return ${wrapReturnExpr("raw$")};`);
  }
  if (hasCleanup) {
    lines.push(`    } finally {`);
    for (const c of cleanupLines) lines.push(`      ${c}`);
    lines.push(`    }`);
  }
  lines.push(`  },`);
  lines.push(`  {`);
  lines.push(`    async async(${paramList}): Promise<${returnTs}> {`);
  for (const s of setupLines) lines.push(`      ${s}`);
  if (hasCleanup) lines.push(`      try {`);
  if (fn.returnType.kind === "scalar" && fn.returnType.scalar === "void") {
    lines.push(`      ${hasCleanup ? "  " : ""}await ${bindFn}().callAsync(${callArgs});`);
  } else {
    lines.push(`      ${hasCleanup ? "  " : ""}const raw$ = await ${bindFn}().callAsync(${callArgs});`);
    lines.push(`      ${hasCleanup ? "  " : ""}return ${wrapReturnExpr("raw$")};`);
  }
  if (hasCleanup) {
    lines.push(`      } finally {`);
    for (const c of cleanupLines) lines.push(`        ${c}`);
    lines.push(`      }`);
  }
  lines.push(`    },`);
  lines.push(`    async callOn(${callOnParamList}): Promise<${returnTs}> {`);
  for (const s of setupLines) lines.push(`      ${s}`);
  if (hasCleanup) lines.push(`      try {`);
  if (fn.returnType.kind === "scalar" && fn.returnType.scalar === "void") {
    lines.push(`      ${hasCleanup ? "  " : ""}await ${bindFn}().callOn(${callOnArgs});`);
  } else {
    lines.push(`      ${hasCleanup ? "  " : ""}const raw$ = await ${bindFn}().callOn(${callOnArgs});`);
    lines.push(`      ${hasCleanup ? "  " : ""}return ${wrapReturnExpr("raw$")};`);
  }
  if (hasCleanup) {
    lines.push(`      } finally {`);
    for (const c of cleanupLines) lines.push(`        ${c}`);
    lines.push(`      }`);
  }
  lines.push(`    },`);
  lines.push(`  },`);
  lines.push(`);`);
  return lines;
}

function emitConstant(ctx: EmitContext, cst: CConstantDef, usedTopNames: Set<string>): string[] {
  const ident = safeIdent(cst.name);
  if (usedTopNames.has(ident)) return [];

  if (cst.kind === "number" && typeof cst.value === "number" && Number.isFinite(cst.value)) {
    usedTopNames.add(ident);
    return [`export const ${ident}: number = ${cst.value};`];
  }
  if (cst.kind === "bigint" && cst.value !== undefined) {
    const strVal = String(cst.value);
    if (!SAFE_BIGINT_LITERAL_RE.test(strVal)) return [];
    usedTopNames.add(ident);
    return [`export const ${ident}: bigint = ${strVal}n;`];
  }
  if (cst.kind === "string" && typeof cst.value === "string") {
    usedTopNames.add(ident);
    return [`export const ${ident}: string = ${JSON.stringify(cst.value)};`];
  }
  if (cst.kind === "extern_cf_string" && cst.symbol) {
    usedTopNames.add(ident);
    ctx.needsFwLib = true;
    return [
      `export const ${ident}: macos$.LazyExternStringConstant = /* @__PURE__ */ macos$.createLazyExternString(fwLib$, ${JSON.stringify(cst.symbol)}, macos$.readCFString);`,
    ];
  }
  if (cst.kind === "extern_objc_string" && cst.symbol) {
    usedTopNames.add(ident);
    ctx.needsFwLib = true;
    return [
      `export const ${ident}: macos$.LazyExternStringConstant = /* @__PURE__ */ macos$.createLazyExternString(fwLib$, ${JSON.stringify(cst.symbol)}, macos$.nsStringToString);`,
    ];
  }
  if (cst.kind === "extern_ptr" && cst.symbol) {
    usedTopNames.add(ident);
    ctx.needsFwLib = true;
    return [
      `export const ${ident}: macos$.LazyExternPointerConstant = /* @__PURE__ */ macos$.createLazyExternPointer(fwLib$, ${JSON.stringify(cst.symbol)});`,
    ];
  }
  if (cst.kind === "extern_value" && cst.symbol && cst.valueType) {
    const getterIdent = `get_${ident}`;
    if (usedTopNames.has(getterIdent)) return [];
    if (cst.valueType.kind === "struct") {
      const sRef = resolveStructRef(ctx, cst.valueType.name, true);
      if (!sRef) return [];
      usedTopNames.add(getterIdent);
      ctx.needsFwLib = true;
      return [`export function ${getterIdent}(): ${sRef} { return macos$.readExternValue<${sRef}>(fwLib$(), ${JSON.stringify(cst.symbol)}, ${sRef}); }`];
    }
    if (cst.valueType.kind === "scalar" && cst.valueType.scalar !== "void") {
      const retTs = scalarTsType(cst.valueType.scalar, "return");
      const cExpr = scalarCTypeExpr(cst.valueType.scalar);
      usedTopNames.add(getterIdent);
      ctx.needsFwLib = true;
      return [`export function ${getterIdent}(): ${retTs} { return macos$.readExternValue<${retTs}>(fwLib$(), ${JSON.stringify(cst.symbol)}, ${cExpr}); }`];
    }
  }
  return [];
}

function emitObjCProtocolInterface(ctx: EmitContext, proto: ObjCProtocolDef, usedTopNames: Set<string>): string[] {
  const baseIdent = safeIdent(proto.name);
  const ifaceIdent = usedTopNames.has(baseIdent) ? `${baseIdent}Protocol` : baseIdent;
  if (usedTopNames.has(ifaceIdent)) return [];
  usedTopNames.add(ifaceIdent);

  const lines: string[] = [];
  lines.push(`export interface ${ifaceIdent} {`);
  const seen = new Set<string>();

  for (const prop of proto.properties) {
    if (prop.isClass || hasUnresolvableValueStruct(ctx, prop.type)) continue;
    const pIdent = safeIdent(prop.name);
    if (seen.has(pIdent)) continue;
    seen.add(pIdent);
    const ro = prop.readonly ? "readonly " : "";
    lines.push(`  ${ro}${pIdent}?: ${tsTypeExpr(ctx, prop.type, "objc_return")};`);
  }

  for (const m of proto.methods) {
    if (m.isClass || hasUnresolvableValueStruct(ctx, m.returnType) || m.params.some((p) => hasUnresolvableValueStruct(ctx, p.type))) {
      continue;
    }
    const mIdent = selectorToCamelCase(m.selector);
    if (seen.has(mIdent)) continue;
    seen.add(mIdent);
    const hasErr = hasTrailingNSErrorOut(m);
    const effectiveParams = hasErr ? m.params.slice(0, -1) : m.params;
    const seenP = new Set<string>();
    const pDecls = effectiveParams.map((p, idx) => {
      let pName = safeIdent(p.name || `arg${idx}`);
      let n = 2;
      while (seenP.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
      seenP.add(pName);
      return `${pName}: ${tsTypeExpr(ctx, p.type, "objc_param")}`;
    });
    if (hasErr) {
      pDecls.push(`${seenP.has("outError") ? "outError$" : "outError"}?: macos$.ObjCErrorBox | null`);
    }
    lines.push(`  ${mIdent}?(${pDecls.join(", ")}): ${tsTypeExpr(ctx, m.returnType, "objc_return")};`);
  }

  lines.push(`}`);
  if (ifaceIdent === baseIdent && !usedTopNames.has(`${baseIdent}Protocol`)) {
    usedTopNames.add(`${baseIdent}Protocol`);
    lines.push(`export type ${baseIdent}Protocol = ${ifaceIdent};`);
  }
  return lines;
}

function resolvePropertyIdent(rawName: string, isClass: boolean, ancestorNames: ReadonlySet<string>): string {
  const base = safeIdent(rawName);
  const reserved = isClass ? OBJC_STATIC_RESERVED : OBJC_INSTANCE_RESERVED;
  if (reserved.has(base) && !ancestorNames.has(base)) {
    return `${base}_`;
  }
  return base;
}

function disambiguateMethodIdent(
  baseIdent: string,
  m: ObjCMethodDef,
  usedNames: ReadonlySet<string>,
  reservedSet: ReadonlySet<string>,
): string {
  if (!usedNames.has(baseIdent)) return baseIdent;
  if (reservedSet.has(baseIdent)) {
    const suffixed = `${baseIdent}_`;
    if (!usedNames.has(suffixed)) return suffixed;
  }
  // Disambiguate 1-arg `-open:` colliding with 0-arg `-open` or `@property titleWidth` colliding with `-titleWidth:`
  if (m.params.length > 0 && m.selector.includes(":")) {
    const firstParam = m.params[0].name;
    if (firstParam && firstParam !== "arg0") {
      const cap = firstParam.charAt(0).toUpperCase() + firstParam.slice(1);
      const withParam = safeIdent(`${baseIdent}With${cap}`);
      if (!usedNames.has(withParam)) return withParam;
    }
    const underscored = `${baseIdent}_`;
    if (!usedNames.has(underscored)) return underscored;
  }
  return baseIdent;
}

function collectInheritedMembersFromUnemittedAncestors(
  ctx: EmitContext,
  cls: ObjCClassDef,
  hasProjectedParent: boolean,
): { readonly properties: readonly ObjCPropertyDef[]; readonly methods: readonly ObjCMethodDef[] } {
  if (hasProjectedParent || !cls.superclass || cls.superclass === "NSObject") {
    return { properties: cls.properties, methods: cls.methods };
  }
  const chain: ObjCClassDef[] = [cls];
  let supName: string | null = cls.superclass;
  const visited = new Set<string>([cls.name]);

  while (supName && supName !== "NSObject" && !visited.has(supName)) {
    visited.add(supName);
    const localSup = ctx.index.classesByName.get(supName);
    if (localSup) {
      chain.push(localSup);
      supName = localSup.superclass;
      continue;
    }
    const extFw = ctx.owners.classOwner.get(supName);
    if (extFw && ctx.store.hasFramework(extFw)) {
      const extDoc = ctx.store.getFramework(extFw);
      const extSup = extDoc.classes.find((c) => c.name === supName);
      if (extSup) {
        chain.push(extSup);
        supName = extSup.superclass;
        continue;
      }
    }
    break;
  }

  chain.reverse();
  const props = new Map<string, ObjCPropertyDef>();
  const methods = new Map<string, ObjCMethodDef>();
  for (const c of chain) {
    for (const p of c.properties) props.set(`${p.isClass ? "+" : "-"}${p.name}`, p);
    for (const m of c.methods) methods.set(`${m.isClass ? "+" : "-"}${m.selector}`, m);
  }
  return { properties: [...props.values()], methods: [...methods.values()] };
}

function collectProjectedAncestorMemberNames(
  ctx: EmitContext,
  cls: ObjCClassDef,
): {
  readonly instanceNames: Set<string>;
  readonly staticNames: Set<string>;
  readonly selectors: Set<string>;
  readonly readonlyInstanceProps: Map<string, ObjCPropertyDef>;
  readonly readonlyStaticProps: Map<string, ObjCPropertyDef>;
} {
  const instanceNames = new Set<string>();
  const staticNames = new Set<string>();
  const selectors = new Set<string>();
  const readonlyInstanceProps = new Map<string, ObjCPropertyDef>();
  const readonlyStaticProps = new Map<string, ObjCPropertyDef>();
  const readwriteInstanceProps = new Set<string>();
  const readwriteStaticProps = new Set<string>();
  let supName = cls.superclass;
  const visited = new Set<string>([cls.name]);

  while (supName && !visited.has(supName)) {
    visited.add(supName);
    let supDef: ObjCClassDef | undefined;
    if (ctx.localClasses.has(supName)) {
      supDef = ctx.index.classesByName.get(supName);
    } else {
      const owner = ctx.owners.classOwner.get(supName);
      if (owner && isExportedIn(ctx, owner, supName)) {
        supDef = ctx.siblingIndices.get(owner)?.classesByName.get(supName);
      } else {
        break;
      }
    }
    if (!supDef) break;

    for (const p of supDef.properties) {
      if (hasUnresolvableValueStruct(ctx, p.type)) continue;
      selectors.add(`${p.isClass ? "+" : "-"}${p.getterSelector}`);
      if (p.setterSelector) selectors.add(`${p.isClass ? "+" : "-"}${p.setterSelector}`);
      const ident = resolvePropertyIdent(p.name, p.isClass, new Set());
      const target = p.isClass ? staticNames : instanceNames;
      target.add(ident);
      if (p.readonly) {
        const roMap = p.isClass ? readonlyStaticProps : readonlyInstanceProps;
        const rwSet = p.isClass ? readwriteStaticProps : readwriteInstanceProps;
        if (!rwSet.has(ident) && !roMap.has(ident)) roMap.set(ident, p);
      } else {
        const roMap = p.isClass ? readonlyStaticProps : readonlyInstanceProps;
        const rwSet = p.isClass ? readwriteStaticProps : readwriteInstanceProps;
        rwSet.add(ident);
        roMap.delete(ident);
      }
    }
    for (const m of supDef.methods) {
      if (hasUnresolvableValueStruct(ctx, m.returnType) || m.params.some((p) => hasUnresolvableValueStruct(ctx, p.type))) {
        continue;
      }
      selectors.add(`${m.isClass ? "+" : "-"}${m.selector}`);
      if (isInitSelector(m.selector, m.isClass)) {
        if (m.selector !== "init") staticNames.add(selectorToCamelCase(m.selector));
      } else {
        const target = m.isClass ? staticNames : instanceNames;
        const baseM = selectorToCamelCase(m.selector);
        const mIdent = disambiguateMethodIdent(baseM, m, target, m.isClass ? OBJC_STATIC_RESERVED : OBJC_INSTANCE_RESERVED);
        target.add(mIdent);
        const asyncInfo = classifyCompletionMethod(m);
        if (asyncInfo) target.add(asyncInfo.asyncMethodName);
      }
    }
    supName = supDef.superclass;
  }

  return { instanceNames, staticNames, selectors, readonlyInstanceProps, readonlyStaticProps };
}

function emitObjCClass(ctx: EmitContext, cls: ObjCClassDef, usedTopNames: Set<string>): string[] {
  const clsIdent = safeIdent(cls.name);
  if (usedTopNames.has(clsIdent)) return [];
  usedTopNames.add(clsIdent);

  const lines: string[] = [];

  let baseExpr = "macos$.ObjCObject";
  let hasProjectedParent = false;
  let deferredRegisterVar: string | null = null;

  if (cls.superclass) {
    if (ctx.localClasses.has(cls.superclass)) {
      baseExpr = safeIdent(cls.superclass);
      hasProjectedParent = true;
    } else {
      const supOwner = ctx.owners.classOwner.get(cls.superclass);
      if (supOwner && supOwner !== ctx.framework && isExportedIn(ctx, supOwner, cls.superclass)) {
        ctx.runtimeSiblings.add(supOwner);
        const supRef = `${safeIdent(supOwner)}$.${safeIdent(cls.superclass)}`;
        const baseVar = `Base_${clsIdent}$`;
        deferredRegisterVar = `reg_${clsIdent}$`;
        lines.push(`let ${deferredRegisterVar}: ((sub: Function) => void) | undefined;`);
        lines.push(
          `const ${baseVar}: typeof ${supRef} = /* @__PURE__ */ macos$.resolveProjectedObjCBase(() => ${supRef}, (reg) => { ${deferredRegisterVar} = reg; });`,
        );
        baseExpr = baseVar;
        hasProjectedParent = true;
      }
    }
  }

  const merged = collectInheritedMembersFromUnemittedAncestors(ctx, cls, hasProjectedParent);
  const ancestorMembers = hasProjectedParent
    ? collectProjectedAncestorMemberNames(ctx, cls)
    : {
        instanceNames: new Set<string>(),
        staticNames: new Set<string>(),
        selectors: new Set<string>(),
        readonlyInstanceProps: new Map<string, ObjCPropertyDef>(),
        readonlyStaticProps: new Map<string, ObjCPropertyDef>(),
      };

  const usedInstanceNames = new Set<string>([...OBJC_INSTANCE_RESERVED, ...ancestorMembers.instanceNames]);
  const usedStaticNames = new Set<string>([...OBJC_STATIC_RESERVED, ...ancestorMembers.staticNames]);
  const propertySelectors = new Set<string>();

  lines.push(`export class ${clsIdent} extends ${baseExpr} {`);
  lines.push(`  static override readonly _isProjectedObjCClass: boolean = true;`);
  lines.push(`  static override readonly objcClassName: string = ${JSON.stringify(cls.name)};`);
  lines.push(`  static override readonly objcFramework: string = ${JSON.stringify(ctx.framework)};`);
  lines.push(`  static override readonly objcInstallName: string = ${JSON.stringify(ctx.doc.installName)};`);

  if (cls.initUnavailable) {
    lines.push(`  constructor(...args: unknown[]) {`);
    lines.push(`    if (args.length === 0) {`);
    lines.push(`      throw new TypeError(${JSON.stringify(`-[${cls.name} init] is unavailable; use a static initializer or factory method on ${cls.name}`)});`);
    lines.push(`    }`);
    lines.push(`    super(...(args as []));`);
    lines.push(`  }`);
  }

  const objcMethodEntries: string[] = [];

  // 1. Emit Properties (`get` / `set`)
  for (const prop of merged.properties) {
    if (hasUnresolvableValueStruct(ctx, prop.type)) continue;
    const ancestorSet = prop.isClass ? ancestorMembers.staticNames : ancestorMembers.instanceNames;
    const propIdent = resolvePropertyIdent(prop.name, prop.isClass, ancestorSet);
    const nameSet = prop.isClass ? usedStaticNames : usedInstanceNames;
    const roAncestorMap = prop.isClass ? ancestorMembers.readonlyStaticProps : ancestorMembers.readonlyInstanceProps;
    const roAncestorProp = roAncestorMap.get(propIdent);
    const upgradesReadonlyToReadwrite = !prop.readonly && roAncestorProp !== undefined;
    if (nameSet.has(propIdent) && !upgradesReadonlyToReadwrite) continue;
    nameSet.add(propIdent);
    if (upgradesReadonlyToReadwrite) roAncestorMap.delete(propIdent);

    propertySelectors.add(`${prop.isClass ? "+" : "-"}${prop.getterSelector}`);
    if (prop.setterSelector) {
      propertySelectors.add(`${prop.isClass ? "+" : "-"}${prop.setterSelector}`);
    }

    const effectiveGetType = upgradesReadonlyToReadwrite && roAncestorProp ? roAncestorProp.type : prop.type;

    const staticKw = prop.isClass ? "static " : "";
    const overrideKw = upgradesReadonlyToReadwrite ? "override " : "";
    const receiverExpr = prop.isClass ? `${clsIdent}.objcClass` : "this.address";
    const getRetTs = tsTypeExpr(ctx, effectiveGetType, "objc_return", clsIdent);
    const getFfiRet = ffiCTypeExpr(ctx, effectiveGetType);
    const getSig = `${sigKeyToken(ctx, effectiveGetType)}:`;
    const getOwned = returnsOwnedObjCReference(prop.getterSelector, prop.isClass);
    const getConvert = buildObjCReturnConvertExpr(
      ctx,
      "raw$",
      effectiveGetType,
      getOwned,
      prop.isClass ? clsIdent : "(this.constructor as typeof " + clsIdent + ")",
      prop.isClass ? clsIdent : "this",
    );

    const directGetExpr = `macos$.getMsgSend(${JSON.stringify(getSig)}, ${getFfiRet}, [])(${receiverExpr}, macos$.sel(${JSON.stringify(prop.getterSelector)}))`;
    const getCallExpr = prop.isClass
      ? directGetExpr
      : `(macos$.shouldDispatchSuperFromProjectedMethod(this, ${clsIdent}.prototype, ${JSON.stringify(propIdent)}, "get") ? macos$.callMsgSendSuper(this.address, macos$.resolveSuperClassForInstance(this, ${clsIdent}.objcClass), ${JSON.stringify(prop.getterSelector)}, ${JSON.stringify(getSig)}, ${getFfiRet}, []) : ${directGetExpr})`;

    lines.push(`  ${staticKw}${overrideKw}get ${propIdent}(): ${getRetTs} {`);
    lines.push(`    const raw$ = ${getCallExpr};`);
    lines.push(`    return ${getConvert};`);
    lines.push(`  }`);

    if (!prop.isClass && !upgradesReadonlyToReadwrite) {
      const cbRetMar = buildCallbackReturnMarshalExpr(effectiveGetType, getOwned);
      const propRetMarshal = cbRetMar ? `, marshalCallbackReturn: ${cbRetMar}` : "";
      objcMethodEntries.push(
        `    ${JSON.stringify(`get:${propIdent}`)}: { selector: ${JSON.stringify(prop.getterSelector)}, encoding: "", sigKey: ${JSON.stringify(getSig)}, restype: ${getFfiRet}, argtypes: [], definingClass: () => ${clsIdent}.objcClass${propRetMarshal} }`,
      );
    }

    if (!prop.readonly && prop.setterSelector) {
      const setInTs = tsTypeExpr(ctx, prop.type, "objc_param", clsIdent);
      const setFfiArg = ffiCTypeExpr(ctx, prop.type);
      const setSig = `v:${sigKeyToken(ctx, prop.type)}`;
      const m = buildObjCArgMarshal(ctx, "value", prop.type, 0, false);

      const directSetStmt = `macos$.getMsgSend(${JSON.stringify(setSig)}, macos$.ctypes.c_void, [${setFfiArg}])(${receiverExpr}, macos$.sel(${JSON.stringify(prop.setterSelector)}), ${m.callExpr});`;
      const setStmt = prop.isClass
        ? directSetStmt
        : `if (macos$.shouldDispatchSuperFromProjectedMethod(this, ${clsIdent}.prototype, ${JSON.stringify(propIdent)}, "set")) { macos$.callMsgSendSuper(this.address, macos$.resolveSuperClassForInstance(this, ${clsIdent}.objcClass), ${JSON.stringify(prop.setterSelector)}, ${JSON.stringify(setSig)}, macos$.ctypes.c_void, [${setFfiArg}], ${m.callExpr}); } else { ${directSetStmt} }`;

      lines.push(`  ${staticKw}${overrideKw}set ${propIdent}(value: ${setInTs}) {`);
      for (const s of m.setupLines) lines.push(`    ${s}`);
      if (m.cleanupLines.length > 0) {
        lines.push(`    try {`);
        lines.push(`      ${setStmt}`);
        lines.push(`    } finally {`);
        for (const c of m.cleanupLines) lines.push(`      ${c}`);
        lines.push(`    }`);
      } else {
        lines.push(`    ${setStmt}`);
      }
      lines.push(`  }`);

      if (!prop.isClass) {
        const setArgConv = buildObjCReturnConvertExpr(ctx, "a$[0]", prop.type, false);
        objcMethodEntries.push(
          `    ${JSON.stringify(`set:${propIdent}`)}: { selector: ${JSON.stringify(prop.setterSelector)}, encoding: "", sigKey: ${JSON.stringify(setSig)}, restype: macos$.ctypes.c_void, argtypes: [${setFfiArg}], definingClass: () => ${clsIdent}.objcClass, marshalCallbackArgs: (a$: readonly unknown[]) => [${setArgConv}] }`,
        );
      }
    }
  }

  const allMethodCamelNames = new Set(merged.methods.map((m) => selectorToCamelCase(m.selector)));

  // 2. Emit Methods
  for (const m of merged.methods) {
    if (m.selector === "init" && !m.isClass) continue;
    if (
      m.selector === "alloc" ||
      m.selector === "new" ||
      m.selector === "retain" ||
      m.selector === "release" ||
      m.selector === "autorelease" ||
      m.selector === "dealloc"
    ) {
      continue;
    }
    if (propertySelectors.has(`${m.isClass ? "+" : "-"}${m.selector}`)) continue;
    if (ancestorMembers.selectors.has(`${m.isClass ? "+" : "-"}${m.selector}`)) continue;
    if (hasUnresolvableValueStruct(ctx, m.returnType) || m.params.some((p) => hasUnresolvableValueStruct(ctx, p.type))) {
      continue;
    }

    // 2a. Named Initializers (`-initWith...:`) -> polymorphic static factory methods returning owned `+1` instance
    if (isInitSelector(m.selector, m.isClass)) {
      const initIdent = selectorToCamelCase(m.selector);
      if (usedStaticNames.has(initIdent)) continue;
      usedStaticNames.add(initIdent);

      const hasErr = hasTrailingNSErrorOut(m);
      const effectiveParams = hasErr ? m.params.slice(0, -1) : m.params;
      const seenP = new Set<string>();
      const baseParamDecls: string[] = [];
      const marshals: PreparedArgMarshal[] = [];

      effectiveParams.forEach((p, idx) => {
        let pName = safeIdent(p.name || `arg${idx}`);
        let n = 2;
        while (seenP.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
        seenP.add(pName);
        baseParamDecls.push(`${pName}: ${tsTypeExpr(ctx, p.type, "objc_param", clsIdent)}`);
        marshals.push(buildObjCArgMarshal(ctx, pName, p.type, idx, Boolean(p.noEscape)));
      });

      const errParamName = seenP.has("outError") ? "outError$" : "outError";
      const ffiArgs = m.params.map((p) => ffiCTypeExpr(ctx, p.type));
      const sig = `id:${m.params.map((p) => sigKeyToken(ctx, p.type)).join("")}`;
      const retNullable = m.returnType.kind === "objc_object" && Boolean(m.returnType.nullable) && !hasErr;
      const thisParamDecl = `this: macos$.ObjCClassConstructor<T$>`;

      if (hasErr) {
        const noErrParams = [thisParamDecl, ...baseParamDecls].join(", ");
        const withBoxParams = [thisParamDecl, ...baseParamDecls, `${errParamName}: macos$.ObjCErrorBox`].join(", ");
        const implParams = [thisParamDecl, ...baseParamDecls, `${errParamName}?: macos$.ObjCErrorBox | null`].join(", ");
        lines.push(`  static ${initIdent}<T$ extends ${clsIdent} = ${clsIdent}>(${noErrParams}): T$;`);
        lines.push(`  static ${initIdent}<T$ extends ${clsIdent} = ${clsIdent}>(${withBoxParams}): T$ | null;`);
        lines.push(`  static ${initIdent}<T$ extends ${clsIdent} = ${clsIdent}>(${implParams}): T$ | null {`);
      } else {
        const fullParamList = [thisParamDecl, ...baseParamDecls].join(", ");
        const retTs = retNullable ? `T$ | null` : `T$`;
        lines.push(`  static ${initIdent}<T$ extends ${clsIdent} = ${clsIdent}>(${fullParamList}): ${retTs} {`);
      }

      for (const mar of marshals) {
        for (const s of mar.setupLines) lines.push(`    ${s}`);
      }
      const hasCleanup = marshals.some((mar) => mar.cleanupLines.length > 0);
      const indent = hasCleanup ? "      " : "    ";
      if (hasCleanup) lines.push(`    try {`);

      if (hasErr) {
        const callArgsList = [...marshals.map((mar) => mar.callExpr), "errPtr$"].join(", ");
        lines.push(`${indent}return macos$.withOutNSError((errPtr$) => {`);
        lines.push(`${indent}  if (!macos$.isProjectedObjCClassCtor(this as unknown as Function)) {`);
        lines.push(`${indent}    try {`);
        lines.push(
          `${indent}      return new (this as unknown as new (tok: typeof macos$.OBJC_INIT_WITH, fn: (raw: bigint) => bigint | null) => T$)(macos$.OBJC_INIT_WITH, (raw$) => macos$.getMsgSend(${JSON.stringify(sig)}, macos$.ctypes.c_void_p, [${ffiArgs.join(", ")}])(raw$, macos$.sel(${JSON.stringify(m.selector)}), ${callArgsList}) as bigint | null);`,
        );
        lines.push(`${indent}    } catch {`);
        lines.push(`${indent}      return null;`);
        lines.push(`${indent}    }`);
        lines.push(`${indent}  }`);
        lines.push(`${indent}  const raw$ = macos$.allocObjCInstance(this.objcClass);`);
        lines.push(
          `${indent}  const init$ = macos$.getMsgSend(${JSON.stringify(sig)}, macos$.ctypes.c_void_p, [${ffiArgs.join(", ")}])(raw$, macos$.sel(${JSON.stringify(m.selector)}), ${callArgsList}) as bigint | null;`,
        );
        lines.push(`${indent}  return init$ ? (this as unknown as { fromAddress(a: bigint, o: macos$.ObjCWrapOptions): T$ }).fromAddress(init$, { retain: false }) : null;`);
        lines.push(`${indent}}, { outError: ${errParamName}, didFail: (res$) => !res$ });`);
      } else if (retNullable) {
        const callArgsList = marshals.map((mar) => mar.callExpr);
        const trailing = callArgsList.length > 0 ? `, ${callArgsList.join(", ")}` : "";
        lines.push(`${indent}if (!macos$.isProjectedObjCClassCtor(this as unknown as Function)) {`);
        lines.push(`${indent}  try {`);
        lines.push(
          `${indent}    return new (this as unknown as new (tok: typeof macos$.OBJC_INIT_WITH, fn: (raw: bigint) => bigint | null) => T$)(macos$.OBJC_INIT_WITH, (raw$) => macos$.getMsgSend(${JSON.stringify(sig)}, macos$.ctypes.c_void_p, [${ffiArgs.join(", ")}])(raw$, macos$.sel(${JSON.stringify(m.selector)})${trailing}) as bigint | null);`,
        );
        lines.push(`${indent}  } catch {`);
        lines.push(`${indent}    return null;`);
        lines.push(`${indent}  }`);
        lines.push(`${indent}}`);
        lines.push(`${indent}const raw$ = macos$.allocObjCInstance(this.objcClass);`);
        lines.push(
          `${indent}const init$ = macos$.getMsgSend(${JSON.stringify(sig)}, macos$.ctypes.c_void_p, [${ffiArgs.join(", ")}])(raw$, macos$.sel(${JSON.stringify(m.selector)})${trailing}) as bigint | null;`,
        );
        lines.push(`${indent}return (this as unknown as { tryFromAddress(a: bigint | null, o: macos$.ObjCWrapOptions): T$ | null }).tryFromAddress(init$, { retain: false });`);
      } else {
        const callArgsList = marshals.map((mar) => mar.callExpr);
        const trailing = callArgsList.length > 0 ? `, ${callArgsList.join(", ")}` : "";
        lines.push(
          `${indent}return new (this as unknown as new (tok: typeof macos$.OBJC_INIT_WITH, fn: (raw: bigint) => bigint | null) => T$)(macos$.OBJC_INIT_WITH, (raw$) => macos$.getMsgSend(${JSON.stringify(sig)}, macos$.ctypes.c_void_p, [${ffiArgs.join(", ")}])(raw$, macos$.sel(${JSON.stringify(m.selector)})${trailing}) as bigint | null);`,
        );
      }

      if (hasCleanup) {
        lines.push(`    } finally {`);
        for (const mar of marshals) {
          for (const c of mar.cleanupLines) lines.push(`      ${c}`);
        }
        lines.push(`    }`);
      }
      lines.push(`  }`);
      continue;
    }

    // 2b. Regular class (`static`) or instance method
    const rawCamelIdent = selectorToCamelCase(m.selector);
    const nameSet = m.isClass ? usedStaticNames : usedInstanceNames;
    const ancNameSet = m.isClass ? ancestorMembers.staticNames : ancestorMembers.instanceNames;
    if (ancNameSet.has(rawCamelIdent)) continue;
    const reservedSet = m.isClass ? OBJC_STATIC_RESERVED : OBJC_INSTANCE_RESERVED;
    const baseMethodIdent = disambiguateMethodIdent(rawCamelIdent, m, nameSet, reservedSet);
    if (nameSet.has(baseMethodIdent)) continue;
    nameSet.add(baseMethodIdent);

    const staticKw = m.isClass ? "static " : "";
    const receiverExpr = m.isClass ? `${clsIdent}.objcClass` : "this.address";
    const hasErr = hasTrailingNSErrorOut(m);
    const effectiveParams = hasErr ? m.params.slice(0, -1) : m.params;

    const seenP = new Set<string>();
    const paramDecls: string[] = [];
    const paramNamesOnly: string[] = [];
    const marshals: PreparedArgMarshal[] = [];

    effectiveParams.forEach((p, idx) => {
      let pName = safeIdent(p.name || `arg${idx}`);
      let n = 2;
      while (seenP.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
      seenP.add(pName);
      paramNamesOnly.push(pName);
      paramDecls.push(`${pName}: ${tsTypeExpr(ctx, p.type, "objc_param", clsIdent)}`);
      marshals.push(buildObjCArgMarshal(ctx, pName, p.type, idx, Boolean(p.noEscape)));
    });

    const errParamName = seenP.has("outError") ? "outError$" : "outError";
    if (hasErr) {
      paramDecls.push(`${errParamName}?: macos$.ObjCErrorBox | null`);
      paramNamesOnly.push(errParamName);
    }

    const ffiRet = ffiCTypeExpr(ctx, m.returnType);
    const ffiArgs = m.params.map((p) => ffiCTypeExpr(ctx, p.type));
    const sig = `${sigKeyToken(ctx, m.returnType)}:${m.params.map((p) => sigKeyToken(ctx, p.type)).join("")}`;
    const owned = returnsOwnedObjCReference(m.selector, m.isClass, m.returnsRetained);
    const isInstancetype = m.returnType.kind === "objc_object" && Boolean(m.returnType.instancetype);
    const retTs =
      isInstancetype && !m.isClass
        ? m.returnType.kind === "objc_object" && m.returnType.nullable
          ? "this | null"
          : "this"
        : tsTypeExpr(ctx, m.returnType, "objc_return", clsIdent);
    const retIsVoid = m.returnType.kind === "scalar" && m.returnType.scalar === "void";

    const emitSendExpr = (extraErrArg?: string): string => {
      const argExprs = [...marshals.map((mar) => mar.callExpr), ...(extraErrArg ? [extraErrArg] : [])];
      const trailing = argExprs.length > 0 ? `, ${argExprs.join(", ")}` : "";
      const directCall = `macos$.getMsgSend(${JSON.stringify(sig)}, ${ffiRet}, [${ffiArgs.join(", ")}])(${receiverExpr}, macos$.sel(${JSON.stringify(m.selector)})${trailing})`;
      if (m.isClass) return directCall;
      const superCall = `macos$.callMsgSendSuper(this.address, macos$.resolveSuperClassForInstance(this, ${clsIdent}.objcClass), ${JSON.stringify(m.selector)}, ${JSON.stringify(sig)}, ${ffiRet}, [${ffiArgs.join(", ")}]${trailing})`;
      return `(macos$.shouldDispatchSuperFromProjectedMethod(this, ${clsIdent}.prototype, ${JSON.stringify(baseMethodIdent)}) ? ${superCall} : ${directCall})`;
    };

    lines.push(`  ${staticKw}${baseMethodIdent}(${paramDecls.join(", ")}): ${retTs} {`);
    for (const mar of marshals) {
      for (const s of mar.setupLines) lines.push(`    ${s}`);
    }
    const hasCleanup = marshals.some((mar) => mar.cleanupLines.length > 0);
    const indent = hasCleanup ? "      " : "    ";
    if (hasCleanup) lines.push(`    try {`);

    if (hasErr) {
      // Check raw pointer/scalar failure BEFORE `buildObjCReturnConvertExpr` coerces `null -> ""` on non-nullable `NSString *`!
      const isPtrReturn =
        m.returnType.kind === "objc_object" || m.returnType.kind === "objc_id" || m.returnType.kind === "cf_ref" || m.returnType.kind === "pointer";
      if (retIsVoid) {
        lines.push(`${indent}return macos$.withOutNSError((errPtr$) => {`);
        lines.push(`${indent}  ${emitSendExpr("errPtr$")};`);
        lines.push(`${indent}  return undefined;`);
        lines.push(`${indent}}, { outError: ${errParamName} });`);
      } else if (isPtrReturn) {
        lines.push(`${indent}let rawFailed$ = false;`);
        lines.push(`${indent}return macos$.withOutNSError((errPtr$) => {`);
        lines.push(`${indent}  const raw$ = ${emitSendExpr("errPtr$")};`);
        lines.push(`${indent}  rawFailed$ = !raw$ || raw$ === 0n;`);
        const conv = buildObjCReturnConvertExpr(
          ctx,
          "raw$",
          m.returnType,
          owned,
          m.isClass ? clsIdent : "(this.constructor as typeof " + clsIdent + ")",
          m.isClass ? clsIdent : "this",
        );
        lines.push(`${indent}  return ${conv};`);
        lines.push(`${indent}}, { outError: ${errParamName}, didFail: () => rawFailed$ });`);
      } else {
        lines.push(`${indent}return macos$.withOutNSError((errPtr$) => {`);
        lines.push(`${indent}  const raw$ = ${emitSendExpr("errPtr$")};`);
        const conv = buildObjCReturnConvertExpr(
          ctx,
          "raw$",
          m.returnType,
          owned,
          m.isClass ? clsIdent : "(this.constructor as typeof " + clsIdent + ")",
          m.isClass ? clsIdent : "this",
        );
        lines.push(`${indent}  return ${conv};`);
        lines.push(`${indent}}, { outError: ${errParamName} });`);
      }
    } else if (retIsVoid) {
      lines.push(`${indent}${emitSendExpr()};`);
    } else {
      lines.push(`${indent}const raw$ = ${emitSendExpr()};`);
      const conv = buildObjCReturnConvertExpr(
        ctx,
        "raw$",
        m.returnType,
        owned,
        m.isClass ? clsIdent : "(this.constructor as typeof " + clsIdent + ")",
        m.isClass ? clsIdent : "this",
      );
      lines.push(`${indent}return ${conv};`);
    }

    if (hasCleanup) {
      lines.push(`    } finally {`);
      for (const mar of marshals) {
        for (const c of mar.cleanupLines) lines.push(`      ${c}`);
      }
      lines.push(`    }`);
    }
    lines.push(`  }`);

    if (hasErr && baseMethodIdent.endsWith("Error") && baseMethodIdent.length > 5) {
      const shortIdent = safeIdent(baseMethodIdent.slice(0, -5));
      if (!nameSet.has(shortIdent) && !allMethodCamelNames.has(shortIdent)) {
        nameSet.add(shortIdent);
        const callTarget = m.isClass ? clsIdent : "this";
        lines.push(`  ${staticKw}${shortIdent}(${paramDecls.join(", ")}): ${retTs} {`);
        lines.push(`    return ${callTarget}.${baseMethodIdent}(${paramNamesOnly.join(", ")});`);
        lines.push(`  }`);
      }
    }

    // Record instance method descriptor for automatic ES6 subclassing (`_objcMethods_`)
    if (!m.isClass && !hasErr) {
      const cbArgConvs = m.params.map((p, pIdx) => buildObjCReturnConvertExpr(ctx, `a$[${pIdx}]`, p.type, false));
      const argsMarshal = m.params.length > 0 ? `, marshalCallbackArgs: (a$: readonly unknown[]) => [${cbArgConvs.join(", ")}]` : "";
      const cbRetMar = buildCallbackReturnMarshalExpr(m.returnType, owned);
      const retMarshal = cbRetMar ? `, marshalCallbackReturn: ${cbRetMar}` : "";
      objcMethodEntries.push(
        `    ${JSON.stringify(baseMethodIdent)}: { selector: ${JSON.stringify(m.selector)}, encoding: "", sigKey: ${JSON.stringify(sig)}, restype: ${ffiRet}, argtypes: [${ffiArgs.join(", ")}], definingClass: () => ${clsIdent}.objcClass${argsMarshal}${retMarshal} }`,
      );
    }

    // 2c. Automatic `*Async` Promise projection for trailing one-shot completion-handler methods
    const asyncInfo = classifyCompletionMethod(m);
    if (asyncInfo && !nameSet.has(asyncInfo.asyncMethodName)) {
      nameSet.add(asyncInfo.asyncMethodName);

      const prefixParams = m.params.slice(0, -1);
      const asyncSeen = new Set<string>();
      const asyncDecls: string[] = [];
      const asyncMarshals: PreparedArgMarshal[] = [];

      prefixParams.forEach((p, idx) => {
        let pName = safeIdent(p.name || `arg${idx}`);
        let n = 2;
        while (asyncSeen.has(pName)) pName = `${safeIdent(p.name || `arg${idx}`)}_${n++}`;
        asyncSeen.add(pName);
        asyncDecls.push(`${pName}: ${tsTypeExpr(ctx, p.type, "objc_param", clsIdent)}`);
        asyncMarshals.push(buildObjCArgMarshal(ctx, pName, p.type, idx, Boolean(p.noEscape)));
      });
      const optsName = asyncSeen.has("options") ? "options$" : "options";
      asyncDecls.push(`${optsName}?: macos$.ObjCAsyncCallOptions`);

      let promiseValTs = "void";
      let specExpr = `{ kind: "void_error" as const }`;

      if (asyncInfo.pattern === "void_noarg") {
        promiseValTs = "void";
        specExpr = `{ kind: "custom" as const, argtypes: [], resolveArgs: (): void => undefined }`;
      } else if (asyncInfo.pattern === "void_error") {
        promiseValTs = "void";
        specExpr = `{ kind: "void_error" as const }`;
      } else if (asyncInfo.pattern === "bool_error") {
        promiseValTs = "boolean";
        specExpr = `{ kind: "bool_error" as const }`;
      } else if (asyncInfo.pattern === "value_error" && asyncInfo.valueType) {
        promiseValTs = tsTypeExpr(ctx, asyncInfo.valueType, "objc_return", clsIdent);
        const valCType = ffiCTypeExpr(ctx, asyncInfo.valueType);
        const valConv = buildObjCReturnConvertExpr(ctx, "v$", asyncInfo.valueType, false);
        specExpr = `{ kind: "value_error" as const, valueCType: ${valCType}, mapValue: (v$: unknown): ${promiseValTs} => ${valConv} }`;
      } else if (asyncInfo.pattern === "single_value" && asyncInfo.valueType) {
        promiseValTs = tsTypeExpr(ctx, asyncInfo.valueType, "objc_return", clsIdent);
        const valCType = ffiCTypeExpr(ctx, asyncInfo.valueType);
        const valConv = buildObjCReturnConvertExpr(ctx, "a$[0]", asyncInfo.valueType, false);
        specExpr = `{ kind: "custom" as const, argtypes: [${valCType}], resolveArgs: (a$: readonly unknown[]): ${promiseValTs} => ${valConv} }`;
      } else if (asyncInfo.pattern === "tuple_error" && asyncInfo.tupleTypes) {
        const [t0, t1] = asyncInfo.tupleTypes;
        const ts0 = tsTypeExpr(ctx, t0, "objc_return", clsIdent);
        const ts1 = tsTypeExpr(ctx, t1, "objc_return", clsIdent);
        promiseValTs = `[${ts0}, ${ts1}]`;
        const ct0 = ffiCTypeExpr(ctx, t0);
        const ct1 = ffiCTypeExpr(ctx, t1);
        const conv0 = buildObjCReturnConvertExpr(ctx, "a$[0]", t0, false);
        const conv1 = buildObjCReturnConvertExpr(ctx, "a$[1]", t1, false);
        specExpr = `{ kind: "custom" as const, argtypes: [${ct0}, ${ct1}, macos$.ctypes.c_void_p], resolveArgs: (a$: readonly unknown[]): ${promiseValTs} => { const e$ = a$[2] ? BigInt(a$[2] as bigint | number) : 0n; if (e$ !== 0n) throw macos$.ObjCError.fromAddress(e$); return [${conv0}, ${conv1}]; } }`;
      }

      const sendArgs = [...asyncMarshals.map((mar) => mar.callExpr), "blockAddr$"].join(", ");
      const hasAsyncCleanup = asyncMarshals.some((mar) => mar.cleanupLines.length > 0);
      const rawInvokeExpr = `macos$.getMsgSend(${JSON.stringify(sig)}, ${ffiRet}, [${ffiArgs.join(", ")}])(${receiverExpr}, macos$.sel(${JSON.stringify(m.selector)}), ${sendArgs})`;
      const wrappedTaskExpr =
        owned && m.returnType.kind === "objc_object"
          ? `macos$.ObjCObject.tryFromAddress(${rawInvokeExpr} as bigint | null, { retain: false })`
          : rawInvokeExpr;

      lines.push(`  ${staticKw}${asyncInfo.asyncMethodName}(${asyncDecls.join(", ")}): Promise<${promiseValTs}> {`);
      lines.push(`    return macos$.awaitObjCAsync<${promiseValTs}>((blockAddr$) => {`);
      for (const mar of asyncMarshals) {
        for (const s of mar.setupLines) lines.push(`      ${s}`);
      }
      if (hasAsyncCleanup) {
        lines.push(`      try {`);
        lines.push(`        return ${wrappedTaskExpr};`);
        lines.push(`      } finally {`);
        for (const mar of asyncMarshals) {
          for (const c of mar.cleanupLines) lines.push(`        ${c}`);
        }
        lines.push(`      }`);
      } else {
        lines.push(`      return ${wrappedTaskExpr};`);
      }
      lines.push(`    }, ${specExpr}, ${optsName});`);
      lines.push(`  }`);
    }
  }

  if (objcMethodEntries.length > 0) {
    const methodsCacheVar = `_objcMethods_${clsIdent}$`;
    lines.unshift(`let ${methodsCacheVar}: Readonly<Record<string, macos$.ObjCMethodDescriptor>> | undefined;`);
    lines.push(`  static override get _objcMethods_(): Readonly<Record<string, macos$.ObjCMethodDescriptor>> {`);
    lines.push(`    return (${methodsCacheVar} ??= Object.freeze({`);
    lines.push(objcMethodEntries.map((e) => `  ${e}`).join(",\n"));
    lines.push(`    }));`);
    lines.push(`  }`);
  }

  lines.push(`}`);
  if (deferredRegisterVar) {
    lines.push(`${deferredRegisterVar}?.(${clsIdent});`);
  }
  return lines;
}

function lookupExternalStructDef(
  store: MacOSSdkStore,
  indices: ReadonlyMap<string, ModuleIndex>,
  doc: MacOSFrameworkDoc,
  structName: string,
): CStructDef | null {
  if (BUILTIN_GEOMETRY_STRUCTS[structName]) {
    return BUILTIN_GEOMETRY_STRUCTS[structName];
  }
  for (const idx of indices.values()) {
    const st = idx.structsByName.get(structName);
    if (st) return st;
  }
  for (const depFw of doc.dependencies ?? []) {
    if (store.hasFramework(depFw)) {
      try {
        const depDoc = store.getFramework(depFw);
        const st = depDoc.structs.find((s) => s.name === structName);
        if (st) return st;
      } catch {
        // Ignore unavailable dependency in offline mode.
      }
    }
  }
  return null;
}

function generateSingleModuleWithContext(
  store: MacOSSdkStore,
  framework: string,
  indices: ReadonlyMap<string, ModuleIndex>,
  owners: GlobalSymbolOwner,
  allowlists: ReadonlyMap<string, Set<string> | null>,
  importFrom: string,
): string {
  const index = indices.get(framework)!;
  const doc = index.doc;
  const allow = allowlists.get(framework) ?? null;

  const isSelected = (name: string): boolean => !allow || allow.has(name);

  const localStructsMap = new Map<string, CStructDef>();
  for (const [name, st] of index.structsByName) {
    if (isSelected(name)) localStructsMap.set(name, st);
  }

  const localEnums = new Set<string>();
  for (const name of index.enumsByName.keys()) {
    if (isSelected(name)) localEnums.add(name);
  }

  const localProtocols = new Set<string>();
  for (const name of index.protocolsByName.keys()) {
    if (isSelected(name)) localProtocols.add(name);
  }

  const localTypedefs = new Set<string>();
  for (const name of index.typedefsByName.keys()) {
    if (isSelected(name)) localTypedefs.add(name);
  }

  const localClasses = new Set<string>();
  for (const name of index.classesByName.keys()) {
    if (isSelected(name)) localClasses.add(name);
  }

  // Ensure intra-framework ancestor classes of selected classes are always emitted locally!
  let addedParent = true;
  while (addedParent) {
    addedParent = false;
    for (const clsName of [...localClasses]) {
      const sup = index.classesByName.get(clsName)?.superclass;
      if (sup && index.classesByName.has(sup) && !localClasses.has(sup)) {
        localClasses.add(sup);
        addedParent = true;
      }
    }
  }

  // Collect all by-value structs referenced across selected classes, protocols, functions, typedefs, and constants.
  // If a referenced struct is not exported by a co-generated sibling module, inline its definition locally from
  // `BUILTIN_GEOMETRY_STRUCTS` or `store` (`doc.dependencies`) so we NEVER degrade by-value structs to `c_void_p`!
  const referencedValueStructs = new Set<string>();
  const scanValueStructs = (t: MacOSTypeRef): void => {
    if (t.kind === "struct") {
      const canonical = NS_TO_CG_GEOMETRY[t.name] ?? t.name;
      referencedValueStructs.add(canonical);
      if (canonical === "CGRect") {
        referencedValueStructs.add("CGPoint");
        referencedValueStructs.add("CGSize");
      }
    } else if (t.kind === "pointer") {
      // Pointers to structs only need the struct type if we want typed pointer params when available
      if (t.pointee.kind === "struct") {
        const canonical = NS_TO_CG_GEOMETRY[t.pointee.name] ?? t.pointee.name;
        if (BUILTIN_GEOMETRY_STRUCTS[canonical] || index.structsByName.has(canonical)) {
          referencedValueStructs.add(canonical);
        }
      }
    } else if (t.kind === "array") {
      scanValueStructs(t.element);
    } else if (t.kind === "block" || t.kind === "fn_ptr") {
      scanValueStructs(t.returnType);
      t.params.forEach((p) => scanValueStructs(p.type));
    } else if (t.kind === "objc_object") {
      t.typeArgs?.forEach(scanValueStructs);
    }
  };

  for (const tdName of localTypedefs) {
    const cg = NS_TO_CG_GEOMETRY[tdName];
    if (cg) {
      referencedValueStructs.add(cg);
      if (cg === "CGRect") {
        referencedValueStructs.add("CGPoint");
        referencedValueStructs.add("CGSize");
      }
    }
    const td = index.typedefsByName.get(tdName);
    if (td) scanValueStructs(td.target);
  }
  for (const clsName of localClasses) {
    const cls = index.classesByName.get(clsName)!;
    cls.properties.forEach((p) => scanValueStructs(p.type));
    cls.methods.forEach((m) => {
      scanValueStructs(m.returnType);
      m.params.forEach((p) => scanValueStructs(p.type));
    });
  }
  for (const protoName of localProtocols) {
    const proto = index.protocolsByName.get(protoName)!;
    proto.properties.forEach((p) => scanValueStructs(p.type));
    proto.methods.forEach((m) => {
      scanValueStructs(m.returnType);
      m.params.forEach((p) => scanValueStructs(p.type));
    });
  }
  for (const fn of doc.functions) {
    if (!isSelected(fn.name)) continue;
    scanValueStructs(fn.returnType);
    fn.params.forEach((p) => scanValueStructs(p.type));
  }
  for (const cst of doc.constants) {
    if (!isSelected(cst.name)) continue;
    if (cst.valueType) scanValueStructs(cst.valueType);
  }
  if (allow) {
    for (const sym of allow) {
      const cg = NS_TO_CG_GEOMETRY[sym] ?? (BUILTIN_GEOMETRY_STRUCTS[sym] ? sym : null);
      if (cg) {
        referencedValueStructs.add(cg);
        if (cg === "CGRect") {
          referencedValueStructs.add("CGPoint");
          referencedValueStructs.add("CGSize");
        }
      }
      if (NS_TO_CG_GEOMETRY[sym] && !index.typedefsByName.has(sym)) {
        localTypedefs.add(sym);
      }
    }
  }

  const isOwnedAndExportedByOtherSibling = (sName: string): boolean => {
    const owner = owners.structOwner.get(sName);
    if (!owner || owner === framework || !indices.has(owner)) return false;
    const sibAllow = allowlists.get(owner);
    return !sibAllow || sibAllow.has(sName);
  };

  for (const sName of referencedValueStructs) {
    if (localStructsMap.has(sName) || isOwnedAndExportedByOtherSibling(sName)) continue;
    const found = index.structsByName.get(sName) ?? lookupExternalStructDef(store, indices, doc, sName);
    if (found) {
      localStructsMap.set(sName, found);
    }
  }

  // Transitive closure of struct field dependencies (both intra-framework and inlined cross-framework structs!)
  let addedStruct = true;
  while (addedStruct) {
    addedStruct = false;
    for (const st of [...localStructsMap.values()]) {
      for (const f of st.fields) {
        let cur: MacOSTypeRef = f.type;
        while (cur.kind === "array") cur = cur.element;
        if (cur.kind === "struct") {
          const depName = NS_TO_CG_GEOMETRY[cur.name] ?? cur.name;
          if (!localStructsMap.has(depName) && !isOwnedAndExportedByOtherSibling(depName)) {
            const depDef = index.structsByName.get(depName) ?? lookupExternalStructDef(store, indices, doc, depName);
            if (depDef) {
              localStructsMap.set(depName, depDef);
              addedStruct = true;
            }
          }
        }
      }
    }
  }

  const ctx: EmitContext = {
    store,
    framework,
    doc,
    index,
    siblingIndices: indices,
    allowlists,
    owners,
    localStructsMap,
    localStructs: new Set(localStructsMap.keys()),
    localEnums,
    localProtocols,
    localTypedefs,
    localClasses,
    runtimeSiblings: new Set(),
    typeSiblings: new Set(),
    needsFwLib: false,
  };

  const usedTopNames = new Set<string>();
  const bodyChunks: string[] = [];

  // 1. Enums
  for (const enumName of localEnums) {
    const def = index.enumsByName.get(enumName);
    if (def) {
      const chunk = emitEnum(def, usedTopNames);
      if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
    }
  }

  // 2. Structs (topologically ordered)
  const sortedStructs = topologicallySortStructs([...localStructsMap.values()]);
  for (const st of sortedStructs) {
    const chunk = emitStruct(ctx, st, usedTopNames);
    if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
  }

  // 3. Typedefs
  for (const tdName of localTypedefs) {
    const def =
      index.typedefsByName.get(tdName) ??
      (NS_TO_CG_GEOMETRY[tdName] ? { name: tdName, target: { kind: "struct", name: NS_TO_CG_GEOMETRY[tdName] } } : undefined);
    if (def) {
      const chunk = emitTypedef(ctx, def, usedTopNames);
      if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
    }
  }

  // 4. Constants
  for (const cst of doc.constants) {
    if (!isSelected(cst.name)) continue;
    const chunk = emitConstant(ctx, cst, usedTopNames);
    if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
  }

  // 5. Exported C Functions
  for (const fn of doc.functions) {
    if (!isSelected(fn.name)) continue;
    const chunk = emitCFunction(ctx, fn, usedTopNames);
    if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
  }

  // 6. Objective-C Classes (topologically ordered)
  const selectedClassDefs = [...localClasses].map((n) => index.classesByName.get(n)!).filter(Boolean);
  const sortedClasses = topologicallySortClasses(selectedClassDefs);
  for (const cls of sortedClasses) {
    const chunk = emitObjCClass(ctx, cls, usedTopNames);
    if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
  }

  // 7. Objective-C Protocol TypeScript Interfaces
  for (const protoName of localProtocols) {
    const proto = index.protocolsByName.get(protoName);
    if (proto) {
      const chunk = emitObjCProtocolInterface(ctx, proto, usedTopNames);
      if (chunk.length > 0) bodyChunks.push(chunk.join("\n"));
    }
  }

  if (sortedClasses.length > 0 && ctx.runtimeSiblings.size > 0) {
    bodyChunks.push(`macos$.flushProjectedObjCBases();`);
  }

  const headerLines: string[] = [
    `// Generated by @node-ctypes/macos for ${framework} (${doc.arch}, SDK ${doc.sdkVersion}). Do not edit.`,
    `import * as macos$ from ${JSON.stringify(importFrom)};`,
  ];

  const allSibs = new Set<string>([...ctx.runtimeSiblings, ...ctx.typeSiblings]);
  for (const sib of [...allSibs].sort()) {
    if (ctx.runtimeSiblings.has(sib)) {
      headerLines.push(`import * as ${safeIdent(sib)}$ from "./${sib}.ts";`);
    } else {
      headerLines.push(`import type * as ${safeIdent(sib)}$ from "./${sib}.ts";`);
    }
  }

  if (ctx.needsFwLib) {
    headerLines.push(``);
    headerLines.push(`let fwLibCache$: macos$.ctypes.CDLL | null = null;`);
    headerLines.push(`function fwLib$(): macos$.ctypes.CDLL {`);
    headerLines.push(
      `  return (fwLibCache$ ??= macos$.loadFramework(${JSON.stringify(framework)}, ${JSON.stringify(doc.installName)}));`,
    );
    headerLines.push(`}`);
  }

  if (bodyChunks.length === 0) {
    headerLines.push(
      `export const FRAMEWORK_NAME: string = macos$.isMacOS ? ${JSON.stringify(framework)} : ${JSON.stringify(framework)};`,
    );
    return `${headerLines.join("\n")}\n`;
  }

  return `${headerLines.join("\n")}\n\n${bodyChunks.join("\n\n")}\n`;
}

/** Generate a single strictly-typed TypeScript projection module for `framework`. */
export function generateFrameworkModule(
  store: MacOSSdkStore,
  framework: string,
  options: GenerateMacOSOptions = {},
): string {
  assertValidFrameworkName(framework);
  const siblings = options.siblingFrameworks ? [...new Set([framework, ...options.siblingFrameworks])] : [framework];
  for (const fw of siblings) assertValidFrameworkName(fw);
  const docs = siblings.map((fw) => store.getFramework(fw));
  const indices = new Map<string, ModuleIndex>();
  for (const doc of docs) {
    indices.set(doc.framework, buildModuleIndex(doc));
  }
  const owners = buildGlobalSymbolOwners(indices);
  const allowlists = computeFilteredAllowlists(
    store,
    indices,
    owners,
    options.includeTypes,
    options.transitiveSignatures !== false,
  );
  return generateSingleModuleWithContext(
    store,
    framework,
    indices,
    owners,
    allowlists,
    options.importFrom ?? "@node-ctypes/macos",
  );
}

/**
 * Generate and write `<Framework>.ts` projection modules for `frameworks` into `outDir`,
 * resolving cross-framework base classes, shared C structs (`CGRect`), and transitive `--only` dependencies.
 */
export function writeFrameworkModules(
  store: MacOSSdkStore,
  frameworks: readonly string[],
  outDir: string,
  options: GenerateMacOSOptions = {},
): string[] {
  const uniqueFrameworks = [...new Set(frameworks)];
  for (const fw of uniqueFrameworks) assertValidFrameworkName(fw);
  const absOut = resolve(outDir);
  mkdirSync(absOut, { recursive: true });

  const docs = uniqueFrameworks.map((fw) => store.getFramework(fw));
  const indices = new Map<string, ModuleIndex>();
  for (const doc of docs) {
    indices.set(doc.framework, buildModuleIndex(doc));
  }
  const owners = buildGlobalSymbolOwners(indices);
  const allowlists = computeFilteredAllowlists(
    store,
    indices,
    owners,
    options.includeTypes,
    options.transitiveSignatures !== false,
  );

  const importFrom = options.importFrom ?? "@node-ctypes/macos";
  const written: string[] = [];
  for (const fw of uniqueFrameworks) {
    const code = generateSingleModuleWithContext(store, fw, indices, owners, allowlists, importFrom);
    const outPath = join(absOut, `${fw}.ts`);
    writeFileSync(outPath, code, "utf8");
    written.push(outPath);
  }
  return written;
}

export type { MacOSParamDef };
