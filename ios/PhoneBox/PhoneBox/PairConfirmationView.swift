import SwiftUI
import PhoneBoxKit

/// Shown before anything is sent to the computer. The check code is the short value the settings page shows
/// next to the QR code, so a link that came from someone else is easy to spot.
struct PairConfirmationView: View {
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.sizeCategory) private var sizeCategory
    let link: PairLink
    let busy: Bool
    let errorMessage: String?
    var onCancel: () -> Void
    var onConfirm: () -> Void

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text("Pair with this computer?")
                        .font(.largeTitle.bold())
                        .accessibilityAddTraits(.isHeader)
                    Text(link.computerName)
                        .font(.title2.weight(.semibold))

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Check code")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(link.checkCode)
                            .font(.system(.largeTitle, design: .monospaced).bold())
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                        Text("Only pair if this code matches the one next to the QR code on your computer. Otherwise, cancel.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: 14).fill(Color.white.opacity(0.06)))

                    Group {
                        InfoRow("Addresses", value: link.hosts.joined(separator: ", "))
                        InfoRow("Port", value: String(link.port))
                    }
                    .font(.subheadline)

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Certificate fingerprint (SHA-256)")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Text(link.fingerprint)
                            .font(.system(.caption, design: .monospaced))
                            .textSelection(.enabled)
                    }

                    if let errorMessage {
                        Label(errorMessage, systemImage: "exclamationmark.triangle.fill")
                            .font(.callout)
                            .foregroundStyle(Color(red: 1.0, green: 0.74, blue: 0.36))
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if sizeCategory.isAccessibilityCategory {
                        VStack(spacing: 12) { actions }
                    } else {
                        HStack(spacing: 12) { actions }
                    }
                }
                .padding(.horizontal, horizontalSizeClass == .compact ? 16 : 24)
                .padding(.vertical, 24)
                .frame(maxWidth: 620, alignment: .leading)
                .frame(maxWidth: .infinity)
            }

            .accessibilityHidden(busy)
            .onChange(of: errorMessage) { message in
                if let message { UIAccessibility.post(notification: .announcement, argument: message) }
            }
            if busy {
                Color.black.opacity(0.55).ignoresSafeArea()
                VStack(spacing: 12) {
                    ProgressView().tint(.white)
                    Text("Checking the certificate and pairing…")
                        .font(.footnote)
                }
                .padding(20)
                .background(RoundedRectangle(cornerRadius: 14).fill(Color.white.opacity(0.1)))
            }
        }
    }

    @ViewBuilder private var actions: some View {
        Button("Cancel", role: .cancel, action: onCancel)
            .buttonStyle(.bordered)
            .controlSize(.large)
            .disabled(busy)
        Button(action: onConfirm) {
            Text(busy ? LocalizedStringKey("Pairing…") : LocalizedStringKey("Pair"))
                .foregroundStyle(.black)
                .font(.headline)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.large)
        .disabled(busy)
    }
}
