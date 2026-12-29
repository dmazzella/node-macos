/**
 * Touch ID / Apple Watch / Passcode Biometrics (`LocalAuthentication`) — pure TypeScript.
 *
 * Direct macOS counterpart to `@node-ctypes/windows` `examples/winrt/windows-hello`:
 *   - Automatic `NSError **` unwrapping (`ObjCError` / optional `outError` box)
 *   - Completion handler block -> `Promise<boolean>` (`evaluatePolicyLocalizedReasonAsync`)
 *   - `using` (`[Symbol.dispose]`) deterministic `objc_release`
 *
 * Generate projections once:
 *   npm run examples:gen -- objc/touch-id
 *
 * Check Touch ID availability:
 *   node examples/objc/touch-id/index.ts
 *
 * Trigger interactive Touch ID verification sheet:
 *   node examples/objc/touch-id/index.ts --verify "Confirm access from Node.js"
 */
import { ObjCError } from "@node-ctypes/macos";
import type { ObjCErrorBox } from "@node-ctypes/macos";
import { LABiometryType, LAContext, LAPolicy } from "./generated/LocalAuthentication.ts";

function enumName<T extends Record<string, number>>(obj: T, value: number): string {
  return Object.entries(obj).find(([, v]) => v === value)?.[0] ?? String(value);
}

using context = new LAContext();
const errBox: ObjCErrorBox = { current: null };
const canBiometrics = context.canEvaluatePolicy(LAPolicy.LAPolicyDeviceOwnerAuthenticationWithBiometrics, errBox);

console.log(`Touch ID available: ${canBiometrics}`);
console.log(`Biometry type:      ${enumName(LABiometryType, context.biometryType)} (${context.biometryType})`);
if (errBox.current) {
  console.log(`Status detail:      ${errBox.current.localizedDescription} [${errBox.current.domain}:${errBox.current.code}]`);
  errBox.current.raw.dispose();
}

const verifyIdx = process.argv.indexOf("--verify");
if (verifyIdx !== -1) {
  const reason = process.argv[verifyIdx + 1] ?? "authenticate with Touch ID from @node-ctypes/macos";
  const policy = canBiometrics
    ? LAPolicy.LAPolicyDeviceOwnerAuthenticationWithBiometrics
    : LAPolicy.LAPolicyDeviceOwnerAuthentication;
  try {
    const verified = await context.evaluatePolicyLocalizedReasonAsync(policy, reason, { timeoutMs: 60_000 });
    console.log(`Verification result: ${verified}`);
  } catch (err) {
    if (err instanceof ObjCError) {
      console.error(`Authentication failed or cancelled: ${err.localizedDescription} [${err.domain}:${err.code}]`);
      err.raw.dispose();
      process.exitCode = 1;
    } else {
      throw err;
    }
  }
} else {
  console.log('Tip: pass --verify "Confirm action" to trigger the interactive macOS Touch ID / password prompt.');
}
