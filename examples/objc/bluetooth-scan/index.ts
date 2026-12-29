/**
 * Bluetooth Low Energy (BLE) Scanner (`CoreBluetooth.framework`) — pure TypeScript.
 *
 * Direct macOS counterpart to `@node-ctypes/windows` `examples/winrt/bluetooth-scan`:
 *   - Dynamically implements `CBCentralManagerDelegate` in TypeScript (`implementObjCProtocol`)
 *   - Pumps `CFRunLoop` cooperatively while listening for BLE state & discovered peripherals
 *   - Note: When packaged inside a macOS `.app` bundle, include `NSBluetoothAlwaysUsageDescription` in `Info.plist`.
 *
 * Generate projections once:
 *   npm run examples:gen -- objc/bluetooth-scan
 *
 * Run (scans for 3 seconds or until Ctrl+C):
 *   node examples/objc/bluetooth-scan/index.ts [durationMs]
 */
import { ctypes, implementObjCProtocol, nsNumberToValue, pumpCFRunLoop } from "@node-ctypes/macos";
import { CBCentralManager, CBManagerState, CBPeripheral } from "./generated/CoreBluetooth.ts";

const durationMs = Number(process.argv[2] ?? 3000);

function stateName(state: number): string {
  return Object.entries(CBManagerState).find(([, v]) => v === state)?.[0] ?? `State(${state})`;
}

const seen = new Set<string>();

using delegate = implementObjCProtocol(
  ["CBCentralManagerDelegate"],
  {
    "centralManagerDidUpdateState:": {
      returns: ctypes.c_void,
      args: [ctypes.c_void_p],
      impl(centralAddr: bigint | null) {
        if (!centralAddr) return;
        using central = CBCentralManager.fromAddress(centralAddr, { retain: true });
        const st = central.state;
        console.log(`Bluetooth adapter state: ${stateName(st)} (${st})`);
        if (st === CBManagerState.CBManagerStatePoweredOn) {
          console.log(`Scanning for BLE peripherals for ${durationMs} ms...`);
          central.scanForPeripheralsWithServicesOptions(null, null);
        }
      },
    },
    "centralManager:didDiscoverPeripheral:advertisementData:RSSI:": {
      returns: ctypes.c_void,
      args: [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p],
      impl(_centralAddr: bigint | null, peripheralAddr: bigint | null, _advAddr: bigint | null, rssiAddr: bigint | null) {
        if (!peripheralAddr) return;
        using peripheral = CBPeripheral.fromAddress(peripheralAddr, { retain: true });
        using idObj = peripheral.identifier;
        const uuid = idObj.description;
        if (seen.has(uuid)) return;
        seen.add(uuid);
        const rssi = rssiAddr ? String(nsNumberToValue(rssiAddr) ?? "?") : "?";
        console.log(`  Found BLE peripheral: ${peripheral.name ?? "(unnamed)"} [${uuid}] RSSI=${rssi} dBm`);
      },
    },
  },
  "NodeMacOSBLEDelegate",
);

using manager = CBCentralManager.initWithDelegateQueue(delegate, null);
console.log(`Initial CoreBluetooth authorization: ${CBCentralManager.authorization}`);

const deadline = Date.now() + durationMs;
while (Date.now() < deadline) {
  pumpCFRunLoop(0.05, true);
  await new Promise((r) => setTimeout(r, 25));
}

if (manager.isScanning) {
  manager.stopScan();
}
console.log(`Scan finished (${seen.size} unique peripheral(s) discovered).`);
