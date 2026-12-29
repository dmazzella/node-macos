export {
  classifyCompletionMethod,
  deriveAsyncMethodName,
  hasTrailingNSErrorOut,
  isInitSelector,
  JS_RESERVED_WORDS,
  OBJC_INSTANCE_RESERVED,
  OBJC_STATIC_RESERVED,
  returnsOwnedObjCReference,
  safeIdent,
  selectorToCamelCase,
} from "./objc-names.ts";
export type {
  ObjCAsyncProjectionInfo,
} from "./objc-names.ts";

export {
  scanProjectImports,
} from "./scan.ts";
export type {
  ScannedProjectImports,
  ScanProjectOptions,
} from "./scan.ts";

export {
  generateFrameworkModule,
  writeFrameworkModules,
} from "./emit.ts";
export type {
  GenerateMacOSOptions,
} from "./emit.ts";
