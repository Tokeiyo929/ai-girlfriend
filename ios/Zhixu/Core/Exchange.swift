import Foundation

struct Exchange: Identifiable, Codable, Hashable, Sendable {
    var id = UUID()
    var date = Date.now
    var question: String
    var answer: String
    var sources: [Fact]
}

struct Workspace: Codable, Sendable {
    var plans = [Plan]()
    var notes = [Fact]()
    var history = [Exchange]()
    var excluded: Set<String> = ["contactapp","friendsapp"]
    var updated: Date?
}
