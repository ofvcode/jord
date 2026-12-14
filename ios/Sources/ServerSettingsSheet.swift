import SwiftUI
import WebKit

struct ServerSettingsSheet: View {
    @ObservedObject var store: AppStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.dismiss) private var dismiss

    @AppStorage("jord.markdown.math") private var mathEnabled = false
    @State private var draftURL: String = ""
    @State private var code = ""
    @State private var testing: Bool = false
    @State private var testResult: (ok: Bool, detail: String)? = nil
    @State private var clearingCache: Bool = false
    @State private var cacheClearedNotice: Bool = false

    var body: some View {
        NavigationStack {
            Form {
                Section("Chat") {
                    Toggle("Render math in replies", isOn: $mathEnabled)
                }
                Section {
                    TextField("https://your-bridge.example", text: $draftURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.callout.monospaced())

                    SecureField("One-time code from ./jord pair", text: $code)
                        .textContentType(.oneTimeCode)
                    Button {
                        Task {
                            testing = true
                            testResult = await store.testConnection(urlString: draftURL)
                            testing = false
                        }
                    } label: {
                        HStack {
                            Label("Test Bridge Connection", systemImage: "antenna.radiowaves.left.and.right")
                            Spacer()
                            if testing {
                                ProgressView()
                            }
                        }
                    }
                    .disabled(testing)

                    if let res = testResult {
                        HStack(spacing: 8) {
                            Image(systemName: res.ok ? "checkmark.seal.fill" : "exclamationmark.triangle.fill")
                                .foregroundStyle(res.ok ? .green : .red)
                            Text(res.detail)
                                .font(.caption)
                                .foregroundStyle(res.ok ? Color.secondary : Color.red)
                        }
                    }
                } header: {
                    Text("Bridge URL")
                } footer: {
                    Text("Jord uses this connection for sessions, messages and live tools.")
                }

                Section {
                    Button {
                        store.triggerReload()
                        dismiss()
                    } label: {
                        Label("Reconnect to Jord", systemImage: "arrow.clockwise")
                    }

                    if let base = store.resolvedURL {
                        Button("Disconnect", role: .destructive) {
                            Task {
                                let _: [String: Bool]? = try? await JordAPI(base: base).request("logout", method: "POST", body: [:])
                                forget()
                                store.updateServerURL("")
                                dismiss()
                            }
                        }
                    }
                    Button(role: .destructive) {
                        clearingCache = true
                        let types: Set<String> = [
                            WKWebsiteDataTypeDiskCache,
                            WKWebsiteDataTypeMemoryCache,
                            WKWebsiteDataTypeFetchCache,
                        ]
                        WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast) {
                            Task { @MainActor in
                                clearingCache = false
                                cacheClearedNotice = true
                                store.triggerReload()
                            }
                        }
                    } label: {
                        HStack {
                            Label("Clear Web Asset Cache", systemImage: "trash")
                            Spacer()
                            if clearingCache {
                                ProgressView()
                            }
                        }
                    }

                    if cacheClearedNotice {
                        Text("Cache cleared — reloading fresh assets.")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                } header: {
                    Text("Maintenance")
                }
            }
            .scrollContentBackground(.hidden)
            .background(JordPalette.canvas(scheme).ignoresSafeArea())
            .navigationTitle("Jord Bridge")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Pair") { Task { await pair() } }
                    .disabled(testing || code.isEmpty)
                    .fontWeight(.semibold)
                }
            }
            .onAppear {
                draftURL = store.serverURL
            }
        }
    }

    private func forget() {
        if let cookie = Credentials.read()?.cookie { HTTPCookieStorage.shared.deleteCookie(cookie) }
        Credentials.clear()
    }

    private func pair() async {
        guard let url = URL(string: AppStore.normalizeURL(draftURL)), url.scheme == "https",
              url.host != nil, url.user == nil, url.password == nil, url.path.isEmpty,
              url.query == nil, url.fragment == nil else {
            testResult = (false, "Enter the HTTPS address of your own bridge.")
            return
        }
        testing = true
        defer { testing = false }
        do {
            struct Pairing: Decodable { let token: String }
            let result: Pairing = try await JordAPI(base: url).request("pair", method: "POST", body: ["code":code])
            let device = DeviceCredentials(token: result.token, base: url)
            forget()
            try Credentials.save(device)
            if let cookie = device.cookie { HTTPCookieStorage.shared.setCookie(cookie) }
            store.updateServerURL(url.absoluteString)
            dismiss()
        } catch { testResult = (false, error.localizedDescription) }
    }
}
