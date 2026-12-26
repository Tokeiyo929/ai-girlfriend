import Foundation

actor Vault {
    let folder: URL
    private var savedRevision = -1

    init(folder: URL = .applicationSupportDirectory) {
        self.folder = folder
    }

    func load<T: Decodable & Sendable>(_ type: T.Type, from name: String) throws -> T? {
        let file = folder.appending(path: name)
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return try JSONDecoder().decode(type, from: Data(contentsOf: file))
    }

    private func write<T: Encodable>(_ object: T, to name: String) throws {
        var directory = folder
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try directory.setResourceValues(values)
        try JSONEncoder().encode(object).write(to: directory.appending(path: name),
                                               options: [.atomic, .completeFileProtection])
    }

    func save(_ workspace: Workspace, revision: Int) throws {
        guard revision > savedRevision else { return }
        try write(workspace, to: "workspace.json")
        savedRevision = revision
    }

    func removeLegacyCache() throws {
        let file = folder.appending(path: "profile.json")
        if FileManager.default.fileExists(atPath: file.path) {
            try FileManager.default.removeItem(at: file)
        }
    }
}
