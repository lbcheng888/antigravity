# `cable_ble_scanner` (Antigravity 2.43.1)

Reconstructed Swift source for `/Applications/Antigravity.app/Contents/Resources/bin/cable_ble_scanner` (Mach-O 64-bit arm64 executable, 114,624 bytes).

## Behavior (verified from disassembly)

- **Target service UUIDs**: Original binary hardcodes the 3 16-bit FIDO/caBLE service UUIDs `["FFF9", "FDE2", "FDDE"]` inside `CableBleScanner.init()`. Reconstructed `main.swift` preserves these exact defaults while also allowing optional CLI UUID overrides when arguments are supplied.
- **State machine (`centralManagerDidUpdateState`)**:
  - `.poweredOn` (`5`): writes `READY\n` to stdout, flushes, and calls `scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: true])`.
  - `.unsupported` (`2`), `.unauthorized` (`3`), `.poweredOff` (`4`): writes `ERROR:state=<rawValue>\n` to stdout, flushes, and exits `1`.
  - Other states (`.unknown`, `.resetting`): wait silently.
- **Discovery (`centralManager(_:didDiscover:advertisementData:rssi:)`)**:
  - Reads `advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data]`.
  - Checks each UUID in `targetUuids`; skips payloads shorter than 20 bytes (`data.count >= 20`, caBLE v2 EID advertisement length).
  - Encodes payload bytes as lowercase hex (`String(format: "%02x", byte)` joined with `""`).
  - Deduplicates via `seen: Set<String>`.
  - Writes `EID:<hex>\n` to stdout and flushes.
- **Parent-EOF watchdog**: Registers a `DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)`; reads up to 16 bytes on wake and exits `0` when `read()` returns `<= 0`.
- **Event loop**: Runs `RunLoop.main.run()`.

> Note: In the original binary, output is line-oriented plain text (`READY\n`, `EID:<hex>\n`, `ERROR:state=<n>\n`), not JSON.

## Build

```sh
make
```
