import SwiftUI
import PhoneBoxKit

struct UnpairedView: View {
    @EnvironmentObject private var pairing: PairingStore
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.sizeCategory) private var sizeCategory
    @ScaledMetric private var twoColumnHeight: CGFloat = 420
    @ScaledMetric private var stackedHeight: CGFloat = 700
    @FocusState private var editingLink: Bool
    @State private var pasteInvalid = false
    @State private var pendingLink: PairLink?
    @State private var showScanner = false
    @State private var showPaste = false
    @State private var pastedLink = ""
    /// Shown from the paired computers sheet to add one more computer, with a way back.
    private let addingAnother: Bool
    private let onDone: () -> Void

    init(addingAnother: Bool = false, onDone: @escaping () -> Void = {}) {
        self.addingAnother = addingAnother
        self.onDone = onDone
    }

    var body: some View {
        Group {
            if let link = pendingLink {
                PairConfirmationView(
                    link: link,
                    busy: pairing.isPairing,
                    errorMessage: pairing.errorMessage,
                    onCancel: { pendingLink = nil },
                    onConfirm: { startPairing(link) }
                )
            } else {
                welcome
            }
        }
    }

    private var welcome: some View {
        ZStack {
            background
            GeometryReader { proxy in
                let wide = proxy.size.width >= 820 && !sizeCategory.isAccessibilityCategory
                // Balance the welcome view on a tall iPad. Use the same anchor for
                // ready and error states so the scanner and paste buttons stay put.
                let contentHeight = (wide ? twoColumnHeight : stackedHeight) + (addingAnother ? 100 : 0)
                ScrollView {
                    VStack(alignment: .leading, spacing: wide ? 28 : 18) {
                        header
                        if wide {
                            HStack(alignment: .top, spacing: 28) {
                                steps
                                connection
                            }
                        } else {
                            steps
                            connection
                        }
                    }
                    .padding(.horizontal, horizontalSizeClass == .compact ? 16 : 24)
                    .padding(.top, max(24, (proxy.size.height - contentHeight) / 2))
                    .padding(.bottom, 24)
                    .frame(maxWidth: wide ? 970 : 620, alignment: .leading)
                    .frame(maxWidth: .infinity, minHeight: proxy.size.height, alignment: .top)
                }
            }
        }
        .sheet(isPresented: $showScanner) {
            QRScannerSheet(
                onResult: { value in
                    showScanner = false
                    accept(value)
                },
                onCancel: { showScanner = false }
            )
        }
        .sheet(isPresented: $showPaste, onDismiss: {
            pastedLink = ""
            pasteInvalid = false
        }) { pasteSheet }
    }

    private var background: some View {
        LinearGradient(
            colors: [Color(red: 0.07, green: 0.08, blue: 0.10), .black],
            startPoint: .top,
            endPoint: .bottom
        )
        .ignoresSafeArea()
    }

    private var connection: some View {
        VStack(alignment: .leading, spacing: 16) {
            buttons
            // A link opened by the system presents its own confirmation sheet.
            if pairing.incomingPairLink == nil, let message = pairing.errorMessage { errorBox(message) }
            if let message = pairing.linkErrorMessage { errorBox(message) }
            footer
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var header: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Image(systemName: "square.grid.2x2.fill")
                    .font(.title.weight(.semibold))
                    .accessibilityHidden(true)
                    .foregroundStyle(Color(red: 1.0, green: 0.62, blue: 0.24))
                Text("PhoneBox")
                    .font(.system(.largeTitle, design: .rounded).bold())
                    .accessibilityAddTraits(.isHeader)
            }
            if addingAnother {
                Text("Pair another computer")
                    .font(.title3.weight(.semibold))
                Text("You can switch between paired computers from the panel.")
                    .foregroundStyle(.secondary)
            } else {
                Text("Connect a computer to see your panel here.")
                    .font(.title3.weight(.medium))
            }
        }
    }

    private var steps: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("On your computer")
                .font(.headline)
                .accessibilityAddTraits(.isHeader)
            step(1, "Open PhoneBox settings and choose Wi-Fi & Tailscale.")
            step(2, "Allow connections without a USB cable. Save and restart if prompted.")
            step(3, "Choose “Pair a phone over Wi-Fi”. Scan the pairing QR code here and compare the check codes.")
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 16).fill(Color.white.opacity(0.06)))
    }

    private func step(_ number: Int, _ text: LocalizedStringKey) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .font(.caption.bold())
                .frame(minWidth: 22, minHeight: 22)
                .background(Circle().fill(Color.white.opacity(0.12)))
            Text(text)
                .font(.subheadline)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private func errorBox(_ message: String) -> some View {
        Label {
            Text(message)
                .font(.footnote)
                .fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill")
        }
        .foregroundStyle(Color(red: 1.0, green: 0.74, blue: 0.36))
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(RoundedRectangle(cornerRadius: 12).fill(Color.orange.opacity(0.12)))
    }

    private var buttons: some View {
        VStack(spacing: 12) {
            Button {
                showScanner = true
            } label: {
                Label("Scan the pairing QR code", systemImage: "qrcode.viewfinder")
                    .font(.headline)
                    .foregroundStyle(.black)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.large)

            Button {
                showPaste = true
            } label: {
                Label("Paste a pairing link", systemImage: "link")
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 4)
            }
            .buttonStyle(.bordered)
            .controlSize(.large)

            if addingAnother {
                Button("Cancel") {
                    pairing.errorMessage = nil
                    pairing.linkErrorMessage = nil
                    onDone()
                }
                .keyboardShortcut(.cancelAction)
                .frame(minHeight: 44)
                .controlSize(.large)
            }
        }
    }

    private var footer: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Use the same Wi-Fi or Tailscale network as the computer. Allow Local Network access when asked.")
            Text("After pairing, you can also use a USB cable if the desktop app supports iOS USB.")
        }
        .font(.footnote)
        .foregroundStyle(.white.opacity(0.75))
    }

    @ViewBuilder
    private var pasteField: some View {
        if #available(iOS 16, *) {
            TextField("phonebox://pair?v=1&…", text: $pastedLink, axis: .vertical)
                .lineLimit(3...6)
        } else {
            TextEditor(text: $pastedLink)
                .frame(minHeight: 88)
        }
    }

    private var pasteSheet: some View {
        CompatNavigation {
            Form {
                Section("Pairing link") {
                    pasteField
                        .focused($editingLink)
                        .onAppear { editingLink = true }
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.system(.footnote, design: .monospaced))
                        .accessibilityLabel("Pairing link")
                        .onChange(of: pastedLink) { _ in pasteInvalid = false }
                }
                Section {
                    Button("Use this link") {
                        accept(pastedLink)
                    }
                    .disabled(pastedLink.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                } footer: {
                    if pasteInvalid {
                        Label("Paste the entire PhoneBox pairing link from your computer.", systemImage: "exclamationmark.triangle")
                            .foregroundStyle(.orange)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.bottom, 6)
                    }
                    Text("Keep this link private. It contains a one-time pairing code.")
                }
            }
            .navigationTitle("Paste pairing link")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { showPaste = false }
                        .keyboardShortcut(.cancelAction)
                }
            }
        }
        .compatMediumLargeDetents()
    }

    private func accept(_ value: String) {
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let link = PairLink(urlString: trimmed) else {
            if showPaste {
                pasteInvalid = true
                editingLink = true
                UIAccessibility.post(notification: .announcement, argument: String(localized: "Paste the entire PhoneBox pairing link from your computer."))
            } else {
                pairing.linkErrorMessage = String(localized: "Scan the pairing QR code in PhoneBox settings on your computer.")
            }
            return
        }
        pairing.linkErrorMessage = nil
        pairing.errorMessage = nil
        showPaste = false
        pastedLink = ""
        pendingLink = link
    }

    private func startPairing(_ link: PairLink) {
        Task { @MainActor in
            await pairing.pair(with: link)
            if pairing.errorMessage == nil && addingAnother {
                onDone()
            }
        }
    }
}
