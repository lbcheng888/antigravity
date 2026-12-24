import CoreBluetooth
import Foundation

final class CableBleScanner: NSObject, CBCentralManagerDelegate {
    private var central: CBCentralManager?
    private var seen = Set<String>()
    private let targetUuids: [CBUUID]

    override init() {
        let uuidStrings = CommandLine.arguments.count > 1
            ? Array(CommandLine.arguments.dropFirst())
            : ["FFF9", "FDE2", "FDDE"]
        self.targetUuids = uuidStrings.map { CBUUID(string: $0) }
        super.init()
        self.central = CBCentralManager(delegate: self, queue: .main)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            fputs("READY\n", stdout)
            fflush(stdout)
            central.scanForPeripherals(
                withServices: nil,
                options: [CBCentralManagerScanOptionAllowDuplicatesKey: true]
            )
        case .poweredOff, .unauthorized, .unsupported:
            fputs("ERROR:state=\(central.state.rawValue)\n", stdout)
            fflush(stdout)
            exit(1)
        default:
            break
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        guard let serviceData = advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data] else {
            return
        }
        for uuid in targetUuids {
            guard let data = serviceData[uuid], data.count >= 20 else {
                continue
            }
            let hex = data.map { String(format: "%02x", $0) }.joined()
            if seen.contains(hex) {
                continue
            }
            seen.insert(hex)
            fputs("EID:\(hex)\n", stdout)
            fflush(stdout)
        }
    }
}

let stdinSource = DispatchSource.makeReadSource(fileDescriptor: STDIN_FILENO, queue: .main)
stdinSource.setEventHandler {
    var buf = [UInt8](repeating: 0, count: 16)
    let n = read(STDIN_FILENO, &buf, buf.count)
    if n <= 0 {
        exit(0)
    }
}
stdinSource.resume()

let scanner = CableBleScanner()
withExtendedLifetime((stdinSource, scanner)) {
    RunLoop.main.run()
}
