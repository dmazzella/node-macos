export {
  MACOS_EXTRACTOR_VERSION,
} from "./schema.ts";
export type {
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
  MacOSSearchMatch,
  MacOSSymbolKind,
  MacOSTypeRef,
  ObjCClassDef,
  ObjCMethodDef,
  ObjCPropertyDef,
  ObjCProtocolDef,
} from "./schema.ts";

export {
  defaultMacOSArch,
  defaultSdkCacheDir,
  parseMacOSArch,
  readMacOSSdkVersion,
  resolveClangBinary,
  resolveMacOSSdkPath,
} from "./paths.ts";

export {
  parseTbdContent,
  readFrameworkTbd,
} from "./tbd.ts";
export type {
  ParsedTbdExports,
} from "./tbd.ts";

export {
  evaluateFrameworkHeaderMacros,
  evaluateMacroExpression,
  extractObjectLikeDefines,
} from "./macro-eval.ts";
export type {
  EvaluatedMacroValue,
} from "./macro-eval.ts";

export {
  extractFrameworkFromSdk,
  parseMacOSType,
} from "./clang-ast.ts";
export type {
  ExtractFrameworkOptions,
  TypeLookupTables,
} from "./clang-ast.ts";

export {
  assertValidFrameworkName,
  MacOSSdkStore,
  SAFE_FRAMEWORK_NAME_RE,
} from "./store.ts";
export type {
  MacOSSdkStoreOptions,
  MacOSSearchOptions,
} from "./store.ts";
