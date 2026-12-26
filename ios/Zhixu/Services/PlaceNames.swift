import CoreLocation
import Foundation

@MainActor
enum PlaceNames {
    // Resolve each approximate area once, sequentially. A timeout or offline
    // device still gets the complete timeline and a map link for each area.
    static func resolve(_ text: String, sources: [LibraryRecord]) async -> String {
        let geocoder = CLGeocoder()
        let deadline = ContinuousClock.now.advanced(by: .seconds(7))
        let timeout = Task {
            try await Task.sleep(until: deadline, clock: .continuous)
            geocoder.cancelGeocode()
        }
        defer { timeout.cancel() }
        return await resolve(text, sources: sources) { place in
            guard ContinuousClock.now < deadline else { return nil }
            let location = CLLocation(latitude: place.lat, longitude: place.lng)
            guard let mark = try? await geocoder.reverseGeocodeLocation(location, preferredLocale: Locale(identifier: "zh_CN")).first else { return nil }
            var parts = [String]()
            for part in [mark.locality, mark.subLocality, mark.thoroughfare ?? mark.name] {
                if let part, !part.isEmpty, !parts.contains(part) { parts.append(part) }
            }
            return parts.isEmpty ? nil : parts.joined()
        }
    }

    static func resolve(_ text: String, sources: [LibraryRecord], lookup: (TrackPlace) async -> String?) async -> String {
        var answer = text
        var seen = Set<TrackPlace>()
        for row in sources where row.source == "track" {
            if Task.isCancelled { break }
            guard let place = row.place, place.isValid, seen.insert(place).inserted else { continue }
            if let name = await lookup(place) {
                answer = answer.replacingOccurrences(of: place.label + "附近", with: name + "附近")
            }
        }
        return answer
    }
}
