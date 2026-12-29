/** Current SDK metadata schema + AST extractor version (auto-invalidates stale disk caches). */
export const MACOS_EXTRACTOR_VERSION = 4;

/** Target macOS CPU architecture (`arm64` Apple Silicon or `x64` Intel). */
export type MacOSArch = "arm64" | "x64";

/** Primitive C / Objective-C scalar kinds in normalized macOS SDK metadata. */
export type MacOSScalarKind =
  | "void"
  | "bool"
  | "cf_bool"
  | "objc_bool"
  | "int8"
  | "uint8"
  | "int16"
  | "uint16"
  | "int32"
  | "uint32"
  | "int64"
  | "uint64"
  | "long"
  | "ulong"
  | "size_t"
  | "ssize_t"
  | "float"
  | "double"
  | "longdouble"
  | "char_p"
  | "void_p"
  | "sel"
  | "objc_class";

/** Serializable type reference in {@link MacOSFrameworkDoc}. */
export type MacOSTypeRef =
  | {
      readonly kind: "scalar";
      readonly scalar: MacOSScalarKind;
    }
  | {
      readonly kind: "objc_id";
      readonly protocols?: readonly string[];
      readonly nullable?: boolean;
    }
  | {
      readonly kind: "objc_object";
      readonly className: string;
      readonly typeArgs?: readonly MacOSTypeRef[];
      readonly nullable?: boolean;
      readonly instancetype?: boolean;
    }
  | {
      readonly kind: "objc_error_out";
    }
  | {
      readonly kind: "cf_ref";
      readonly name: string;
      readonly nullable?: boolean;
    }
  | {
      readonly kind: "struct";
      readonly name: string;
    }
  | {
      readonly kind: "enum";
      readonly name: string;
      readonly underlying: MacOSScalarKind;
    }
  | {
      readonly kind: "typedef";
      readonly name: string;
    }
  | {
      readonly kind: "pointer";
      readonly pointee: MacOSTypeRef;
      readonly isConst?: boolean;
      readonly nullable?: boolean;
    }
  | {
      readonly kind: "array";
      readonly element: MacOSTypeRef;
      readonly length: number;
    }
  | {
      readonly kind: "block";
      readonly returnType: MacOSTypeRef;
      readonly params: readonly MacOSParamDef[];
      readonly nullable?: boolean;
    }
  | {
      readonly kind: "fn_ptr";
      readonly returnType: MacOSTypeRef;
      readonly params: readonly MacOSParamDef[];
      readonly nullable?: boolean;
    };

/** Function, method, or block parameter definition. */
export interface MacOSParamDef {
  readonly name: string;
  readonly type: MacOSTypeRef;
  /** Present when Clang carries `NoEscapeAttr` (`NS_NOESCAPE`). */
  readonly noEscape?: boolean;
}

/** Objective-C `@property` definition. */
export interface ObjCPropertyDef {
  readonly name: string;
  readonly type: MacOSTypeRef;
  readonly readonly: boolean;
  readonly isClass: boolean;
  readonly getterSelector: string;
  readonly setterSelector?: string;
}

/** Objective-C instance (`-`) or class (`+`) method definition. */
export interface ObjCMethodDef {
  readonly selector: string;
  readonly isClass: boolean;
  readonly returnType: MacOSTypeRef;
  readonly params: readonly MacOSParamDef[];
  readonly returnsRetained?: boolean;
  readonly hasSwiftAsync?: boolean;
}

/** Objective-C `@interface` class (or cross-framework category) definition. */
export interface ObjCClassDef {
  readonly name: string;
  readonly superclass: string | null;
  readonly protocols: readonly string[];
  readonly typeParams: readonly string[];
  readonly initUnavailable?: boolean;
  readonly properties: readonly ObjCPropertyDef[];
  readonly methods: readonly ObjCMethodDef[];
}

/** Objective-C `@protocol` definition. */
export interface ObjCProtocolDef {
  readonly name: string;
  readonly protocols: readonly string[];
  readonly properties: readonly ObjCPropertyDef[];
  readonly methods: readonly ObjCMethodDef[];
  readonly optionalMethods?: readonly ObjCMethodDef[];
}

/** Exported C function definition. */
export interface CFunctionDef {
  readonly name: string;
  readonly symbol: string;
  readonly returnType: MacOSTypeRef;
  readonly params: readonly MacOSParamDef[];
  readonly variadic?: boolean;
  readonly returnsRetained?: boolean;
}

/** Field inside a C `struct` or `union`. */
export interface CStructFieldDef {
  readonly name: string;
  readonly type: MacOSTypeRef;
  readonly bitWidth?: number;
  /** C11 unnamed nested `struct` or `union` member flattened via `Structure._anonymous_`. */
  readonly anonymous?: boolean;
}

/** C `struct` or `union` definition. */
export interface CStructDef {
  readonly name: string;
  readonly isUnion: boolean;
  readonly fields: readonly CStructFieldDef[];
  readonly pack?: number;
  readonly align?: number;
}

/** Single enumerator constant (`number` when within safe integer range, decimal `string` for 64-bit `BigInt`). */
export interface CEnumMemberDef {
  readonly name: string;
  readonly value: number | string;
}

/** C / `NS_ENUM` / `NS_OPTIONS` enumeration definition. */
export interface CEnumDef {
  readonly name: string;
  readonly underlying: MacOSScalarKind;
  readonly members: readonly CEnumMemberDef[];
  readonly isAnonymous?: boolean;
}

/** Evaluated `#define` constant or `.tbd`-verified `extern` global variable. */
export interface CConstantDef {
  readonly name: string;
  readonly kind:
    | "number"
    | "bigint"
    | "string"
    | "extern_objc_string"
    | "extern_cf_string"
    | "extern_ptr"
    | "extern_value";
  /** Literal value (`number`, decimal `BigInt` string, or string literal). */
  readonly value?: number | string;
  /** Exported Mach-O symbol name (without leading `_`) for `extern_*` constants. */
  readonly symbol?: string;
  /** Underlying C type for `extern_value` globals (e.g. `CGRectZero`, `kCFCoreFoundationVersionNumber`). */
  readonly valueType?: MacOSTypeRef;
}

/** C `typedef` alias or nominal CoreFoundation opaque handle (`CFStringRef`, `CGContextRef`, `AXUIElementRef`, ...). */
export interface CTypedefDef {
  readonly name: string;
  readonly target: MacOSTypeRef;
  readonly isCFHandle?: boolean;
}

/** Normalized, portable metadata document for a single macOS `.framework`. */
export interface MacOSFrameworkDoc {
  readonly formatVersion: 1;
  readonly extractorVersion?: number;
  readonly framework: string;
  readonly installName: string;
  readonly arch: MacOSArch;
  readonly sdkVersion: string;
  readonly dependencies: readonly string[];
  readonly classes: readonly ObjCClassDef[];
  readonly categories: readonly ObjCClassDef[];
  readonly protocols: readonly ObjCProtocolDef[];
  readonly functions: readonly CFunctionDef[];
  readonly structs: readonly CStructDef[];
  readonly enums: readonly CEnumDef[];
  readonly constants: readonly CConstantDef[];
  readonly typedefs: readonly CTypedefDef[];
}

/** Kind of symbol returned by {@link MacOSSearchMatch}. */
export type MacOSSymbolKind =
  | "class"
  | "protocol"
  | "function"
  | "struct"
  | "enum"
  | "constant"
  | "typedef";

/** Cross-framework symbol search match (`node-macos search`). */
export interface MacOSSearchMatch {
  readonly framework: string;
  readonly name: string;
  readonly kind: MacOSSymbolKind;
  readonly detail?: string;
}
