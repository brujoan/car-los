import SwiftUI
import CoreLocation
import Security

private enum GPSSecrets {
    static let service = "car-los.gps.bridge"
    static let account = "device-pin"
    static func get() -> String {
        let attrs: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account,
            kSecReturnData as String: true,
            kSecMatchLimit as String: kSecMatchLimitOne
        ]
        var result: CFTypeRef?
        guard SecItemCopyMatching(attrs as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return "" }
        return String(data: data, encoding: .utf8) ?? ""
    }
    static func set(_ value: String) {
        let match: [String: Any] = [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: service,
            kSecAttrAccount as String: account
        ]
        SecItemDelete(match as CFDictionary)
        guard !value.isEmpty else { return }
        var item = match
        item[kSecValueData as String] = Data(value.utf8)
        item[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(item as CFDictionary, nil)
    }
}

@MainActor
final class GPSBridge: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published var status = "Inactivo"
    @Published var count = 0
    @Published var lastCoordinate = "—"
    @Published var navigating = false
    @Published var deviceIP = UserDefaults.standard.string(forKey: "device-ip") ?? ""
    @Published var pin = GPSSecrets.get()

    private let manager = CLLocationManager()
    private var sending = false
    private var lastSentAt = Date.distantPast
    private var errorCount = 0

    override init() {
        super.init()
        manager.delegate = self
        manager.activityType = .automotiveNavigation
        manager.desiredAccuracy = kCLLocationAccuracyBestForNavigation
        manager.distanceFilter = kCLDistanceFilterNone
        manager.pausesLocationUpdatesAutomatically = false
        manager.headingFilter = 3
    }

    private func isPrivateIPv4(_ host: String) -> Bool {
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4, parts.allSatisfy({ part in
            guard let number = Int(part) else { return false }
            return String(number) == String(part)
        }) else { return false }
        let octets = parts.compactMap { Int($0) }
        guard octets.count == 4, octets.allSatisfy({ (0...255).contains($0) }) else { return false }
        return octets[0] == 10 || (octets[0] == 172 && (16...31).contains(octets[1])) ||
            (octets[0] == 192 && octets[1] == 168)
    }

    func start() {
        guard !navigating else { return }
        deviceIP = deviceIP.trimmingCharacters(in: .whitespacesAndNewlines)
        pin = pin.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !deviceIP.isEmpty, pin.count >= 12 else {
            status = "Configura la IP y el PIN del ESP32"
            return
        }
        guard deviceIP.range(of: #"^[a-zA-Z0-9.:-]+$"#, options: .regularExpression) != nil else {
            status = "Dirección IP no válida"
            return
        }
        // Never send personal GPS to an arbitrary Internet host.
        guard deviceIP == "car-los.local" || isPrivateIPv4(deviceIP) else {
            status = "La IP debe pertenecer a la red local (10.x, 172.16–31, 192.168.x)"
            return
        }
        UserDefaults.standard.set(deviceIP, forKey: "device-ip")
        GPSSecrets.set(pin)
        manager.requestWhenInUseAuthorization()
        if manager.authorizationStatus == .denied || manager.authorizationStatus == .restricted {
            status = "Permite utilizar la ubicación desde Ajustes"
            return
        }
        // Only enable this during an explicitly started journey.
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        navigating = true
        status = "GPS iniciado"
        manager.startUpdatingLocation()
        if CLLocationManager.headingAvailable() { manager.startUpdatingHeading() }
    }

    func stop() {
        navigating = false
        manager.stopUpdatingLocation()
        manager.stopUpdatingHeading()
        manager.allowsBackgroundLocationUpdates = false
        manager.showsBackgroundLocationIndicator = false
        sending = false
        status = "Detenido"
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        if manager.authorizationStatus == .denied || manager.authorizationStatus == .restricted {
            if navigating { stop() }
            status = "Permiso de ubicación denegado"
        }
    }

    func locationManager(_ manager: CLLocationManager,
                         didUpdateLocations locations: [CLLocation]) {
        guard navigating, let location = locations.last else { return }
        guard location.horizontalAccuracy >= 0, location.horizontalAccuracy <= 65 else { return }
        let age = abs(location.timestamp.timeIntervalSinceNow)
        guard age <= 6, Date().timeIntervalSince(lastSentAt) >= 0.18 else { return }
        guard !sending else { return }
        lastSentAt = Date()
        lastCoordinate = String(format: "%.6f, %.6f", location.coordinate.latitude,
                                location.coordinate.longitude)
        send(location: location, heading: manager.heading?.trueHeading ?? -1)
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        status = "GPS: \(error.localizedDescription)"
    }

    private func send(location: CLLocation, heading: CLLocationDirection) {
        guard let url = URL(string: "http://\(deviceIP)/gps") else { return }
        sending = true
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 2.5
        request.setValue("application/x-www-form-urlencoded; charset=utf-8", forHTTPHeaderField: "Content-Type")
        request.setValue(pin, forHTTPHeaderField: "X-CarLos-Token")
        let safeHeading = location.speed > 1 && location.course >= 0 ? location.course : heading
        let speed = max(0, location.speed * 3.6)
        let fields: [String: String] = [
            "lat": String(format: "%.7f", location.coordinate.latitude),
            "lon": String(format: "%.7f", location.coordinate.longitude),
            "heading": String(format: "%.1f", safeHeading),
            "speedKmh": String(format: "%.1f", speed),
            "accuracy": String(format: "%.1f", location.horizontalAccuracy),
            "fixAgeMs": String(Int(abs(location.timestamp.timeIntervalSinceNow) * 1000))
        ]
        request.httpBody = fields.sorted { $0.key < $1.key }
            .map { "\($0.key)=\($0.value)" }.joined(separator: "&").data(using: .utf8)
        URLSession.shared.dataTask(with: request) { [weak self] _, response, error in
            Task { @MainActor in
                guard let self else { return }
                guard self.navigating else { return }
                self.sending = false
                if let error {
                    self.errorCount += 1
                    if self.errorCount % 10 == 1 { self.status = "Wi-Fi: \(error.localizedDescription)" }
                } else if (response as? HTTPURLResponse)?.statusCode == 200 {
                    self.errorCount = 0
                    self.count += 1
                    self.status = "Enviando GPS · \(self.count) posiciones"
                } else {
                    self.status = "ESP32 no aceptó la ubicación"
                }
            }
        }.resume()
    }
}

@main
struct CarLosGPSBridgeApp: App {
    @StateObject private var bridge = GPSBridge()
    var body: some Scene {
        WindowGroup {
            NavigationStack {
                Form {
                    Section("Conexión Wi-Fi local") {
                        TextField("IP del ESP32 (ej. 192.168.1.50)", text: $bridge.deviceIP)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        SecureField("PIN del dispositivo", text: $bridge.pin)
                    }
                    .disabled(bridge.navigating)
                    Section("Navegación") {
                        HStack {
                            Text("Estado")
                            Spacer()
                            Text(bridge.status).font(.caption).foregroundStyle(.secondary)
                        }
                        Text("Ubicación: \(bridge.lastCoordinate)")
                            .font(.system(.caption, design: .monospaced))
                        Text("Posiciones enviadas: \(bridge.count)")
                            .font(.caption)
                        if bridge.navigating {
                            if let page = URL(string: "http://\(bridge.deviceIP)/app") {
                                Link("Abrir navegador en Safari", destination: page)
                            }
                            Button("Detener envío GPS", role: .destructive) { bridge.stop() }
                        } else {
                            Button("Iniciar navegación y GPS") { bridge.start() }
                                .fontWeight(.semibold)
                        }
                    }
                    Section {
                        Text("Inicia el GPS y abre el navegador para cargar la ruta. Cuando el ESP32 la confirme, puedes bloquear el iPhone. Mantén esta app abierta en segundo plano. Para finalizar, detén el envío GPS.")
                            .font(.footnote)
                    }
                }
                .navigationTitle("car-los GPS")
            }
        }
    }
}
