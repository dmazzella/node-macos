export {
  ctypes,
  flushMirror,
  isMacOS,
  libcCalloc,
  libcFree,
  libcMalloc,
  loadFramework,
  loadMacOSLibrary,
  MACOS_NATIVE_HANDLE,
  POINTER_SIZE,
  readExternPointer,
  readExternValue,
  refreshMirror,
  tryReadExternPointer,
  viewAsBuffer,
} from "./native.ts";

export {
  createLazyExternPointer,
  createLazyExternString,
  MacOSStructure,
  MacOSUnion,
  unwrapMacOSOutUtf8String,
  unwrapMacOSPointer,
  unwrapMacOSUtf8String,
} from "./runtime.ts";
export type {
  LazyExternPointerConstant,
  LazyExternStringConstant,
  MacOSBoundFunction,
  MacOSCallbackArg,
  MacOSNativeHandle,
  MacOSPointerScalar,
  MacOSPtrFieldKind,
  MacOSStringArg,
} from "./runtime.ts";
