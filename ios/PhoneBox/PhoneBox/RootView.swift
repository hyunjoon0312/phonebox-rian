import SwiftUI
import UIKit
import PhoneBoxKit

struct RootView: View {
    @EnvironmentObject private var pairing: PairingStore

    var body: some View {
        Group {
            if let computer = pairing.computer {
                PanelScreen(computer: computer)
            } else {
                UnpairedView()
            }
        }
        .sheet(item: $pairing.incomingPairLink) { link in
            PairConfirmationView(
                link: link,
                busy: pairing.isPairing,
                errorMessage: pairing.errorMessage,
                onCancel: { pairing.clearIncomingPairLink(link) },
                onConfirm: {
                    Task { @MainActor in
                        await pairing.pair(with: link)
                        if pairing.errorMessage == nil {
                            pairing.clearIncomingPairLink(link)
                        }
                    }
                }
            )
        }
    }
}

/// What the panel's client is built from; when any of it changes, the panel and its client are built again.
private struct PanelIdentity: Hashable {
    let shown: PairedComputer
    let pick: String?
    let paired: [PairedComputer]
}

/// The cable state of the current panel, for the options sheet, which outlives any one panel.
private final class USBStatus: ObservableObject {
    @Published var isConnected = false
}

/// Keep options outside the panel's identity so switching computers preserves the open sheet.
private struct PanelScreen: View {
    let computer: PairedComputer
    @EnvironmentObject private var pairing: PairingStore
    @State private var showingOptions = false
    @StateObject private var usbStatus = USBStatus()

    @Environment(\.scenePhase) private var scenePhase
    private var isPad: Bool { UIDevice.current.userInterfaceIdiom == .pad }

    var body: some View {
        panel
            .ignoresSafeArea(.container, edges: isPad ? .all : [])
            .onAppear { UIApplication.shared.isIdleTimerDisabled = scenePhase == .active }
            .onChange(of: scenePhase) { phase in
                UIApplication.shared.isIdleTimerDisabled = phase == .active
            }
            .onDisappear { UIApplication.shared.isIdleTimerDisabled = false }
            .sheet(isPresented: $showingOptions) {
                ComputerOptionsView(computer: computer, usb: usbStatus)
                    .environmentObject(pairing)
            }
    }

    @ViewBuilder private var panel: some View {
        if #available(iOS 16, *), isPad {
            content.persistentSystemOverlays(.hidden)
        } else {
            content
        }
    }

    private var content: some View {
        VStack(spacing: 0) {
            if !isPad {
                HStack {
                    Spacer(minLength: 0)
                    Button {
                        showingOptions = true
                    } label: {
                        Image(systemName: "ellipsis.circle")
                            .font(.title3)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Paired computers")
                }
                .padding(.horizontal, 4)
                .background(.bar)
            }
            // A new identity builds the panel again with a fresh client and USB link: switching computers (a page with
            // that computer's layout), pairing or forgetting one (the others to ask), pairing the same computer again
            // (new addresses or token), or a new pick (the computer to go back to, even when the pick is the computer
            // already on screen). An outstanding probe or pick check of the old client is discarded.
            PanelBody(computer: computer, others: pairing.others, preferred: pairing.pickElsewhere, status: usbStatus) {
                showingOptions = true
            }
            .id(PanelIdentity(shown: computer, pick: pairing.preferredID, paired: pairing.computers))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The part built again with each identity: the WebView, its client and the USB link.
private struct PanelBody: View {
    let computer: PairedComputer
    let others: [PairedComputer]
    let preferred: PairedComputer?
    let status: USBStatus
    let onOptions: @MainActor () -> Void
    @EnvironmentObject private var pairing: PairingStore
    @StateObject private var usb: USBLink

    init(computer: PairedComputer, others: [PairedComputer], preferred: PairedComputer?, status: USBStatus,
         onOptions: @escaping @MainActor () -> Void) {
        self.computer = computer
        self.others = others
        self.preferred = preferred
        self.status = status
        self.onOptions = onOptions
        _usb = StateObject(wrappedValue: USBLink(computer: computer))
    }

    var body: some View {
        PanelView(
            computer: computer,
            others: others,
            preferred: preferred,
            usb: usb,
            onSwitch: { from, found in pairing.follow(from: from, to: found.id) },
            onOptions: onOptions,
            onSelect: { id in pairing.choose(id, from: computer.id) }
        )
        .onReceive(usb.$isConnected) { status.isConnected = $0 }
    }
}

private struct ComputerOptionsView: View {
    let computer: PairedComputer
    @ObservedObject var usb: USBStatus
    @EnvironmentObject private var pairing: PairingStore
    @Environment(\.dismiss) private var dismiss
    @State private var addingComputer = false
    @State private var forgetID: String?

    // The active computer can change while a confirmation is open. Keep the
    // requested identity, never a row offset or the current selection.
    private var requestedComputer: PairedComputer? {
        pairing.computers.first { $0.id == forgetID }
    }

    private func computerRow(_ item: PairedComputer) -> some View {
        let selected = item.id == computer.id
        return Button {
            pairing.choose(item.id)
            dismiss()
        } label: {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(item.name)
                        .font(.body.weight(selected ? .semibold : .regular))
                    Text(item.hosts.joined(separator: ", "))
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    if item.id == pairing.preferredID, !selected {
                        Text("Preferred computer. Opens again when available.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                if selected {
                    Image(systemName: "checkmark.circle.fill")
                        .foregroundStyle(.tint)
                        .accessibilityHidden(true)
                }
            }
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            // A destructive swipe role would animate out the row even on Cancel.
            Button {
                forgetID = item.id
            } label: {
                Label("Forget this computer", systemImage: "trash")
            }
            .tint(.red)
        }
    }

    var body: some View {
        CompatNavigation {
            Form {
                if pairing.errorMessage != nil || pairing.linkErrorMessage != nil {
                    Section {
                        if let message = pairing.errorMessage {
                            Label(message, systemImage: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                        }
                        if let message = pairing.linkErrorMessage {
                            Label(message, systemImage: "exclamationmark.triangle.fill")
                                .foregroundStyle(.orange)
                        }
                    }
                }
                Section {
                    ForEach(pairing.computers, content: computerRow)
                    Button {
                        addingComputer = true
                    } label: {
                        Label("Pair another computer", systemImage: "plus.circle")
                    }
                } header: {
                    Text("Computers")
                } footer: {
                    Text("Select a computer to open its panel. If it stops responding for 30 seconds, PhoneBox switches to another available computer.")
                }
                Section {
                    InfoRow("USB cable", value: usb.isConnected ? String(localized: "Connected") : String(localized: "Not connected"))
                } footer: {
                    Text("Keep PhoneBox running on the computer to use this pairing over USB.")
                }
                Section("This computer") {
                    InfoRow("Name", value: computer.name)
                    InfoRow("Addresses", value: computer.hosts.joined(separator: ", "))
                    InfoRow("Port", value: String(computer.port))
                    InfoRow("Check code", value: computer.checkCode)
                        .font(.system(.body, design: .monospaced))
                    DisclosureGroup("Certificate fingerprint (SHA-256)") {
                        Text(computer.fingerprint)
                            .font(.system(.footnote, design: .monospaced))
                            .textSelection(.enabled)
                    }
                }
                Section {
                    Button("Forget this computer", role: .destructive) {
                        forgetID = computer.id
                    }
                } footer: {
                    Text("Forgetting this computer removes its pairing from the Keychain on this device.")
                }
            }
            .navigationTitle("Paired computers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        .alert("Forget this computer?", isPresented: Binding(
            get: { requestedComputer != nil },
            set: { if !$0 { forgetID = nil } }
        ), presenting: requestedComputer) { target in
            Button("Forget this computer", role: .destructive) {
                let wasActive = target.id == pairing.activeID
                pairing.forget(target.id)
                if wasActive, pairing.errorMessage == nil { dismiss() }
            }
            Button("Cancel", role: .cancel) {}
        } message: { target in
            let warning = String(localized: "You will need to pair again to reconnect.")
            Text(verbatim: "\(target.name)\n\(target.hosts.joined(separator: ", "))\n\n\(warning)")
        }
        .sheet(isPresented: $addingComputer) {
            UnpairedView(addingAnother: true) { addingComputer = false }
                .environmentObject(pairing)
        }
    }
}
