import SwiftUI

@main @MainActor
struct ZhixuApp: App {
    @State private var model: Assistant

    init() {
        #if DEBUG
        if TestDriver.enabled {
            _model = State(initialValue: TestDriver.model())
            return
        }
        #endif
        _model = State(initialValue: Assistant())
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Style.tint)
                .task {
                    await model.start()
                    #if DEBUG
                    if TestDriver.enabled { await TestDriver.run(model) }
                    #endif
                }
        }
    }
}
