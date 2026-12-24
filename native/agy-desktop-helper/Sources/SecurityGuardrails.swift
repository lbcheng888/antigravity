// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Security Guardrails Subsystem:
//   - PagePolicy / HardDenyPagePolicy / FailClosedEnforcePolicy
//   - Action safety gates (GateFacts, GateTier, GateVerdict, GateWindowOverride)
//   - Xcode companion code-signature exemption (GateXcodeCodeSignatureFacts)
//   - SecureEventInput ownership classification (SecureEventInputOwnerInfo)
//   - Code-signing & identity verification (CodeSignAuthority, IdentityFacts, IdentityVerdict)
//   - Hard-deny bundle IDs extracted verbatim from __TEXT,__cstring
//   - Passive window web-area/URL/secure-field scanning types

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import Security

// MARK: - Extracted Hard-Deny Bundle IDs & Prefixes (from __TEXT,__cstring)

public enum HardDenyBundles {
    /// Browsers where menu bar automation is disabled to preserve page and tab confinement.
    public static let browsers: Set<String> = [
        "app.zen-browser.zen",
        "com.apple.Safari",
        "com.apple.SafariTechnologyPreview",
        "com.apple.SafariViewService",
        "com.apple.safariviewservice",
        "com.brave.Browser",
        "com.brave.Browser.nightly",
        "com.google.Chrome",
        "com.google.Chrome.beta",
        "com.google.Chrome.canary",
        "com.google.Chrome.dev",
        "com.google.chrome.for.testing",
        "com.microsoft.edgemac",
        "com.microsoft.edgemac.Beta",
        "com.operasoftware.Opera",
        "com.operasoftware.OperaGX",
        "com.vivaldi.Vivaldi",
        "com.vivaldi.Vivaldi.snapshot",
        "org.mozilla.firefox",
        "org.mozilla.firefox.beta",
        "org.mozilla.firefoxdeveloperedition",
    ]

    /// Browser WebApp / PWA / helper prefixes.
    public static let browserPrefixes: [String] = [
        "com.apple.Safari.WebApp.",
        "com.apple.SafariTechnologyPreview.WebApp.",
        "com.apple.webkit.",
        "com.brave.Browser.",
        "com.google.Chrome.",
        "com.kagi.orion.WebApp.",
        "com.microsoft.edgemac.",
        "com.vivaldi.Vivaldi.",
        "org.mozilla.firefox.",
    ]

    /// Password managers & credential vaults.
    public static let passwordManagers: Set<String> = [
        "com.1password.1password",
        "com.agilebits.onepassword7",
        "com.apple.Passwords",
        "com.apple.Passwords.MenuBarExtra",
        "com.apple.keychainaccess",
        "com.apple.passwords",
        "com.bitwarden.desktop",
        "com.dashlane.Dashlane",
        "com.dashlane.dashlane",
        "com.dashlane.dashlanephonefinal",
        "com.keepersecurity.passwordmanager",
        "com.lastpass.LastPass",
        "com.lastpass.lastpass",
        "com.lastpass.lastpassmacdesktop",
        "com.siber.roboform",
        "org.keepassxc.keepassxc",
    ]

    /// System authentication, security UI, and payment authorization panels.
    public static let authPanels: Set<String> = [
        "com.apple.AuthenticationServices.AutoFillPanelService",
        "com.apple.CoreAuthUI",
        "com.apple.LocalAuthentication.UIAgent",
        "com.apple.LocalAuthenticationRemoteService",
        "com.apple.NetAuthAgent",
        "com.apple.PassKit.PaymentAuthorizationUIExtension",
        "com.apple.SecurityAgent",
        "com.apple.accessibility.universalAccessAuthWarn",
        "com.apple.accessibility.universalaccessauthwarn",
        "com.apple.authenticationservices.autofillpanelservice",
        "com.apple.authenticationservicesagent",
        "com.apple.authenticationservicescore.authenticationservicesagent",
        "com.apple.authkitui.akappssoextension",
        "com.apple.authkitui.akauthorizationremoteviewservice",
        "com.apple.authorizationhost",
        "com.apple.coreauthd",
        "com.apple.coreauthui",
        "com.apple.localauthentication",
        "com.apple.localauthentication.uiagent",
        "com.apple.localauthenticationremoteservice",
        "com.apple.localauthenticationremoteui",
        "com.apple.localauthenticationui",
        "com.apple.netauthagent",
        "com.apple.passkit.paymentauthorizationuiextension",
        "com.apple.security.keychain-circle-notification",
        "com.apple.securityagent",
        "com.apple.security.agent",
        "com.apple.universalaccessauthwarn",
    ]

    /// Auth / security bundle prefixes.
    public static let authPrefixes: [String] = [
        "com.apple.authenticationservices.",
        "com.apple.authenticationservicescore.",
        "com.apple.authkit.",
        "com.apple.authkitui.",
        "com.apple.keychainaccess.",
        "com.apple.passwords.",
        "com.apple.safariplatformsupport.",
        "com.apple.security.",
        "com.apple.securityagent.",
        "com.keepersecurity.",
        "com.siber.roboform.",
    ]

    /// Sensitive terminal emulators observed in binary constants.
    public static let terminals: Set<String> = [
        "com.apple.Terminal",
        "com.apple.terminal",
        "com.googlecode.iterm2",
        "com.mitchellh.ghostty",
        "net.kovidgoyal.kitty",
    ]

    /// Hardened-runtime entitlements checked when auditing target code signatures.
    public static let dangerousCodeSignEntitlements: [String] = [
        "com.apple.security.cs.allow-dyld-environment-variables",
        "com.apple.security.cs.allow-unsigned-executable-memory",
        "com.apple.security.cs.debugger",
        "com.apple.security.cs.disable-executable-page-protection",
        "com.apple.security.cs.disable-library-validation",
        "com.apple.security.get-task-allow",
    ]
}

// MARK: - Page Policy & URL Verdicts

struct PageURL {
    let raw: String
    let host: String
    let origin: String
    let verified: Bool
}

enum PageVerdict: Equatable {
    case allowed
    case neutral
    case needsPermission
    case blocked
    case unreadable
    case policyBlocked
}

protocol PagePolicy {
    func verdict(_ url: PageURL?) -> PageVerdict
}

struct HardDenyPagePolicy: PagePolicy {
    let hardBlocked: [String]

    init(hardBlocked: [String]) {
        self.hardBlocked = hardBlocked
    }

    func verdict(_ url: PageURL?) -> PageVerdict {
        guard let url = url else { return .unreadable }
        let rawLower = url.raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let hostLower = url.host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let originLower = url.origin.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()

        if rawLower.isEmpty && hostLower.isEmpty {
            return .unreadable
        }

        for entry in hardBlocked {
            let pat = entry.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if pat.isEmpty { continue }
            if pat.contains("://") {
                if rawLower == pat || rawLower.hasPrefix(pat) || originLower == pat {
                    return .blocked
                }
                continue
            }
            let normalizedHost = pat.hasPrefix("*.") ? String(pat.dropFirst(2)) : pat
            if !hostLower.isEmpty && (hostLower == normalizedHost || hostLower.hasSuffix("." + normalizedHost)) {
                return .blocked
            }
            if !originLower.isEmpty && originLower.contains("://" + normalizedHost) {
                return .blocked
            }
        }

        if !url.verified {
            return .neutral
        }
        return hostLower.isEmpty ? .neutral : .allowed
    }
}

struct FailClosedEnforcePolicy: PagePolicy {
    let base: any PagePolicy

    init(base: any PagePolicy) {
        self.base = base
    }

    func verdict(_ url: PageURL?) -> PageVerdict {
        guard let url = url else { return .policyBlocked }
        let baseVerdict = base.verdict(url)
        switch baseVerdict {
        case .unreadable:
            return .policyBlocked
        case .blocked:
            return .blocked
        case .policyBlocked:
            return .policyBlocked
        case .needsPermission:
            return .needsPermission
        case .neutral:
            return url.verified ? .allowed : .policyBlocked
        case .allowed:
            return .allowed
        }
    }
}

// MARK: - Action Gate Types

enum GateTier: Equatable {
    case hard
    case standard
}

struct GateVerdict: Equatable {
    let ruleId: String
    let category: String
    let tier: GateTier
}

struct GateCGWindowEntry {
    let id: Int
    let pid: Int32
    let layer: Int
    let alpha: Double
    let onScreen: Bool
    let bounds: CGRect
    let name: String
}

struct GateContainedBundleInfo {
    var bundleId: String
    var bundleExecutable: String
    var declaresBrowser: Bool
    var fileStamp: String
}

enum GateUploadPanelDetection: Equatable {
    case matched
    case notMatched
    case truncated
}

struct GateWindowOverride {
    let id: UInt32
    let pid: Int32
    let title: String
    let bounds: CGRect
    var windowSubrole: String
}

struct GateFacts {
    var op: String
    var role: String
    var subrole: String
    var identifier: String
    var label: String
    var bundleId: String
    var inSheet: Bool
    var inSystemDialog: Bool
    var isBrowserUploadPicker: Bool
    var sheetContextTexts: [String]
    var sheetHeaderTexts: [String]
    var sheetContextTruncated: Bool
    var sheetHasSecureField: Bool
    var sheetUnresolvedCommit: Bool
    var appAllowed: Bool
    var messaging: Bool
    var alwaysConfirmApp: Bool
    var secureInputActive: Bool
    var altLabels: [String]
    var inTrashWindow: Bool
    var isDefault: Bool
    var confirm: Bool
    var combo: String
    var secure: Bool
    var browser: Bool
    var hardOnly: Bool
    var bgKey: Bool
    var hasDefaultButton: Bool
    var defaultRole: String
    var defaultLabel: String
    var defaultAltLabels: [String]
    var defaultIdentifier: String
    var defaultReadFailed: Bool
    var elementReadFailed: Bool
    var pressable: Bool
    var customAction: Bool
}

struct GateXcodeCodeSignatureFacts {
    var signatureValid: Bool
    var runtimeUntampered: Bool
    var runtimeHardened: Bool
    var appleAnchor: Bool
    var appleDevToolsTeamAnchor: Bool
    var signingId: String?
    var teamId: String?
    var canonicalCodePath: String
}

struct GateXcodeCompanionExemption {
    var verifiedOuterPath: String
    var remainingOuterPaths: [String]
    var childStartUs: Int64
}

// MARK: - Code-Signing & Identity Verification

enum CodeSignAuthority: Equatable {
    case appleTeam(String)
    case applePlatform
    case unverified
}

struct IdentityFacts {
    var bundleId: String
    var locationOK: Bool
    var signatureValid: Bool
    var signingId: String?
    var platformAnchor: Bool
    var teamId: String?
    var teamAnchor: Bool
}

struct IdentityVerdict: Equatable {
    var verified: Bool
    var platform: Bool
    var teamId: String?
    var reason: String?
}

struct InBundleChildWindow {
    let id: UInt32
    let pid: Int32
    let title: String
    let bounds: CGRect
    let layer: Int
    let onScreen: Bool
}

struct ConfirmScene {
    let value: String
    let fieldFocused: Bool
    let appFocus: Int
    let windows: Int
    let title: String
}

enum EmbeddedChromiumKind: Equatable {
    case none
    case electron
    case cef
}

// MARK: - SecureEventInput Ownership Classification

enum SecureEventInputDecisionReason: Equatable {
    case inactive
    case allowedUnaffiliatedOwner
    case symbolUnresolved
    case missingSessionDictionary
    case missingOrInvalidOwnerPid
    case unresolvedOwnerProcess
    case unscopedTarget
    case sameTargetPid
    case affiliatedPid
    case crossUidOwner
    case missingOwnerIdentity
    case systemSecurityProcess
    case remoteViewOrExtension
    case unresolvedTargetProcess
    case affiliatedAncestry
    case affiliatedBundle
    case affiliatedAppBundle
    case ambiguousFrontmostOwner
}

struct SecureEventInputOwnerInfo {
    let pid: Int32
    let uid: UInt32?
    let parentPid: Int32?
    let bundleId: String?
    let executablePath: String?
    let enclosingAppPath: String?
    let displayName: String?
    let ancestorPids: [Int32]
    let hasUnverifiedBundle: Bool
}

struct SecureEventInputClassification {
    let blocked: Bool
    let reason: SecureEventInputDecisionReason
    let ownerPid: Int32?
    let owner: SecureEventInputOwnerInfo?
    let activeClause: String
}

// MARK: - Tripwire Types

enum TripwireFgExemptionReason: Equatable {
    case activeFgSession
    case activeFgStage
    case stalePreFgRestore
}

enum TripwireWindow: Equatable {
    case active
    case reportOnly
    case expired
}

struct TripwireActivationDecision {
    let fgExemption: TripwireFgExemptionReason?
    let acceptedConsentedTarget: Bool
    let unexplained: Bool
    let window: TripwireWindow
    let skipReason: String?
    let shouldRestore: Bool
    let shouldTuck: Bool
    let updateUserFront: Bool
}

// MARK: - Passive Window Security Scanning

enum PassiveAddressBarCheckResult: Equatable {
    case isAddressBar(Bool)
    case axError(Int32)
}

enum PassiveAXSlotResult<T> {
    case value(T)
    case axError(Int32)
    case invalidType
}

struct PassiveOutsideWebChromeTracker<Node: Hashable> {
    var nonWebReachable: Set<Node>
    var deferredControls: [Node: (node: Node, role: String)]
    var deferredChildren: [Node: [Node]]
}

enum PassiveSecureNodeInspection<Node> {
    case ok(role: String, subrole: String, children: [Node])
    case axError(Int32)
}

enum PassiveSecureScanVerdict: Equatable {
    case secureInput(String?)
    case axError(Int32)
    case clean
    case secureField
    case truncated
    case timedOut
}

enum PassiveSiblingNodeRead<Node> {
    case slots(role: PassiveAXSlotResult<String>, children: () -> PassiveAXSlotResult<[Node]>)
    case axError(Int32)
    case invalidStructure
    case timedOut
}

enum PassiveWebAreaURLSample: Equatable {
    case url(String)
    case missing
    case unreadable
}

enum PassiveWebURLClassification: Equatable {
    case httpWeb(String)
    case malformed(isHttpScheme: Bool)
    case missing
    case localScheme
}

struct PassiveWindowCaptureOptions {
    let childWindows: Bool
    let allowAttachmentUnion: Bool
    let strictOwner: Bool
    let timeout: Double
    let restartOnTimeout: Bool
}

// MARK: - Security Policy Function Signatures

func makePagePolicy(_ raw: [String: Any]?) -> any PagePolicy {
    let blocked: [String]
    if let arr = raw?["hard_blocked"] as? [String] {
        blocked = arr
    } else if let arr = raw?["hardBlocked"] as? [String] {
        blocked = arr
    } else {
        blocked = []
    }
    let base = HardDenyPagePolicy(hardBlocked: blocked)
    let failClosed = (raw?["fail_closed"] as? Bool)
        ?? (raw?["failClosed"] as? Bool)
        ?? (raw?["enforce"] as? Bool)
        ?? false
    if failClosed {
        return FailClosedEnforcePolicy(base: base)
    }
    return base
}

func pagePolicyEnforcesRestrictions(_ policy: any PagePolicy) -> Bool {
    if let enforce = policy as? FailClosedEnforcePolicy {
        return true || pagePolicyEnforcesRestrictions(enforce.base)
    }
    if let hard = policy as? HardDenyPagePolicy {
        return !hard.hardBlocked.isEmpty
    }
    return true
}

func pagePolicySignature(_ policy: any PagePolicy) -> String {
    if let enforce = policy as? FailClosedEnforcePolicy {
        return "fail_closed(" + pagePolicySignature(enforce.base) + ")"
    }
    if let hard = policy as? HardDenyPagePolicy {
        let sorted = hard.hardBlocked.map { $0.lowercased() }.sorted().joined(separator: ",")
        return "hard_deny[\(sorted)]"
    }
    return String(describing: type(of: policy))
}

func parsePageURL(_ raw: String) -> PageURL? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let candidate: String
    if trimmed.contains("://") {
        candidate = trimmed
    } else {
        candidate = "https://" + trimmed
    }
    guard let comps = URLComponents(string: candidate),
          let scheme = comps.scheme?.lowercased(),
          !scheme.isEmpty else {
        return nil
    }
    let host = comps.host?.lowercased() ?? ""
    var origin = "\(scheme)://\(host)"
    if let port = comps.port {
        origin += ":\(port)"
    }
    let verified = !host.isEmpty || scheme == "about" || scheme == "file"
    return PageURL(raw: trimmed, host: host, origin: origin, verified: verified)
}

func isBrowserBundle(_ bundleId: String) -> Bool {
    let lower = bundleId.lowercased()
    if HardDenyBundles.browsers.contains(bundleId) ||
        HardDenyBundles.browsers.contains(where: { $0.lowercased() == lower }) {
        return true
    }
    return HardDenyBundles.browserPrefixes.contains(where: { lower.hasPrefix($0.lowercased()) })
}

func checkHardDenyBundle(_ bundleId: String) -> (denied: Bool, category: String, ruleId: String, tier: GateTier?) {
    let trimmed = bundleId.trimmingCharacters(in: .whitespacesAndNewlines)
    let lower = trimmed.lowercased()

    if let envBlock = ProcessInfo.processInfo.environment[HelperCLI.Env.testHardBlock], !envBlock.isEmpty {
        let envList = envBlock.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces).lowercased() }
        if envList.contains(lower) {
            return (true, "test_hard_block", "env_test_hard_block", .hard)
        }
    }

    if lower.hasPrefix("com.1password.") ||
        lower.hasPrefix("com.agilebits.") ||
        HardDenyBundles.passwordManagers.contains(where: { $0.lowercased() == lower }) {
        return (true, "password_manager", "hard_deny_password_manager", .hard)
    }

    if HardDenyBundles.authPanels.contains(where: { $0.lowercased() == lower }) ||
        HardDenyBundles.authPrefixes.contains(where: { lower.hasPrefix($0.lowercased()) }) {
        return (true, "auth_panel", "hard_deny_auth_panel", .hard)
    }

    if HardDenyBundles.terminals.contains(where: { $0.lowercased() == lower }) {
        return (true, "terminal", "hard_deny_terminal", .hard)
    }

    if isBrowserBundle(trimmed) {
        return (true, "browser", "hard_deny_browser", .hard)
    }

    return (false, "general", "allow", nil)
}

struct CodeSignInspectionResult {
    let signatureValid: Bool
    let authority: CodeSignAuthority
    let signingId: String?
    let teamId: String?
    let flags: UInt32
    let hardenedRuntime: Bool
    let dangerousEntitlements: [String]
    let status: OSStatus
    let error: String?
}

func inspectCodeSignature(bundleURL: URL) -> CodeSignInspectionResult {
    var staticCode: SecStaticCode?
    let createStatus = SecStaticCodeCreateWithPath(bundleURL as CFURL, SecCSFlags(rawValue: 0), &staticCode)
    guard createStatus == errSecSuccess, let code = staticCode else {
        return CodeSignInspectionResult(
            signatureValid: false,
            authority: .unverified,
            signingId: nil,
            teamId: nil,
            flags: 0,
            hardenedRuntime: false,
            dangerousEntitlements: [],
            status: createStatus,
            error: "SecStaticCodeCreateWithPath failed (\(createStatus))"
        )
    }

    let validStatus = SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: 0), nil)
    let isValid = (validStatus == errSecSuccess)

    var infoCF: CFDictionary?
    let infoFlags = SecCSFlags(rawValue: kSecCSSigningInformation | kSecCSRequirementInformation)
    let copyStatus = SecCodeCopySigningInformation(code, infoFlags, &infoCF)
    guard copyStatus == errSecSuccess, let info = infoCF as? [String: Any] else {
        return CodeSignInspectionResult(
            signatureValid: isValid,
            authority: .unverified,
            signingId: nil,
            teamId: nil,
            flags: 0,
            hardenedRuntime: false,
            dangerousEntitlements: [],
            status: copyStatus,
            error: "SecCodeCopySigningInformation failed (\(copyStatus))"
        )
    }

    let signingId = info[kSecCodeInfoIdentifier as String] as? String
    let teamId = info[kSecCodeInfoTeamIdentifier as String] as? String
    let flags = (info[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
    let hardenedRuntime = (flags & 0x10000) != 0

    var dangerous: [String] = []
    if let ents = info[kSecCodeInfoEntitlementsDict as String] as? [String: Any] {
        for key in HardDenyBundles.dangerousCodeSignEntitlements {
            if let v = ents[key] as? Bool, v {
                dangerous.append(key)
            }
        }
    }

    var authority: CodeSignAuthority = .unverified
    if isValid {
        if let tid = teamId, !tid.isEmpty {
            authority = .appleTeam(tid)
        } else {
            var appleReq: SecRequirement?
            if SecRequirementCreateWithString("anchor apple" as CFString, [], &appleReq) == errSecSuccess,
               let req = appleReq,
               SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: 0), req) == errSecSuccess {
                authority = .applePlatform
            }
        }
    }

    return CodeSignInspectionResult(
        signatureValid: isValid,
        authority: authority,
        signingId: signingId,
        teamId: teamId,
        flags: flags,
        hardenedRuntime: hardenedRuntime,
        dangerousEntitlements: dangerous,
        status: validStatus,
        error: isValid ? nil : "SecStaticCodeCheckValidity failed (\(validStatus))"
    )
}

func inspectCodeSignature(forPid pid: Int32) -> CodeSignInspectionResult? {
    var dynamicCode: SecCode?
    let attrs: [String: Any] = [kSecGuestAttributePid as String: NSNumber(value: pid)]
    let status = SecCodeCopyGuestWithAttributes(nil, attrs as CFDictionary, SecCSFlags(rawValue: 0), &dynamicCode)
    guard status == errSecSuccess, let code = dynamicCode else { return nil }
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(code, SecCSFlags(rawValue: 0), &staticCode) == errSecSuccess,
          let sc = staticCode else { return nil }
    var pathCF: CFURL?
    if SecCodeCopyPath(sc, SecCSFlags(rawValue: 0), &pathCF) == errSecSuccess, let url = pathCF as URL? {
        return inspectCodeSignature(bundleURL: url)
    }
    return nil
}

func readWindowURL(window: AXUIElement?) -> String? {
    guard let window = window else { return nil }
    var value: CFTypeRef?
    if AXUIElementCopyAttributeValue(window, kAXDocumentAttribute as CFString, &value) == .success,
       let doc = value as? String, !doc.isEmpty {
        return doc
    }
    if AXUIElementCopyAttributeValue(window, "AXURL" as CFString, &value) == .success {
        if let url = value as? URL { return url.absoluteString }
        if let str = value as? String, !str.isEmpty { return str }
    }
    return nil
}

func checkBrowserWindow(
    app: NSRunningApplication,
    window: AXUIElement?,
    policy: any PagePolicy,
    assumeBrowser: Bool
) throws {
    let bid = app.bundleIdentifier ?? ""
    guard assumeBrowser || isBrowserBundle(bid) else { return }
    let appName = app.localizedName ?? bid
    let rawURL = readWindowURL(window: window)
    let pageURL = rawURL.flatMap { parsePageURL($0) }
    let v = policy.verdict(pageURL)
    switch v {
    case .allowed, .neutral:
        return
    case .needsPermission:
        throw HelperError(
            code: HelperErrorCode.urlNeedsPermission,
            text: "URL in \(appName) requires explicit permission",
            blockedHost: pageURL?.host ?? "",
            bundleId: bid,
            reason: "url_needs_permission"
        )
    case .blocked, .policyBlocked, .unreadable:
        throw HelperError(
            code: HelperErrorCode.policyBlocked,
            text: "URL in \(appName) blocked by page policy",
            blockedHost: pageURL?.host ?? "",
            bundleId: bid,
            reason: v == .unreadable ? "url_unreadable" : "policy_blocked"
        )
    }
}

func omniboxRefusal(
    _ url: String,
    appName: String,
    policy: any PagePolicy,
    navigating: Bool
) -> HelperError? {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return nil }
    let parsed = parsePageURL(trimmed)
    let v = policy.verdict(parsed)
    switch v {
    case .allowed:
        return nil
    case .neutral:
        return navigating && pagePolicyEnforcesRestrictions(policy) ? nil : nil
    case .needsPermission:
        return HelperError(
            code: HelperErrorCode.urlNeedsPermission,
            text: "Navigation in \(appName) needs permission for \(parsed?.host ?? trimmed)",
            blockedHost: parsed?.host ?? "",
            bundleId: "",
            reason: "url_needs_permission"
        )
    case .blocked, .policyBlocked, .unreadable:
        return HelperError(
            code: HelperErrorCode.policyBlocked,
            text: "Navigation in \(appName) blocked by page policy",
            blockedHost: parsed?.host ?? "",
            bundleId: "",
            reason: v == .unreadable ? "url_unreadable" : "policy_blocked"
        )
    }
}

func bgTypeAddressFieldRefusal(
    isBrowser: Bool,
    isAddress: Bool,
    text: String,
    appName: String,
    policy: any PagePolicy
) -> HelperError? {
    guard isBrowser && isAddress else { return nil }
    return omniboxRefusal(text, appName: appName, policy: policy, navigating: true)
}

func setValueRefusal(
    _ value: String,
    ref: String,
    role: String,
    subrole: String,
    addressField: Bool,
    appName: String,
    policy: any PagePolicy
) -> HelperError? {
    if role == "AXTextField" && subrole == "AXSecureTextField" {
        return HelperError(
            code: HelperErrorCode.secureFieldRefused,
            text: "Refused set_value on secure field \(ref) in \(appName)",
            blockedHost: "",
            bundleId: "",
            reason: "secure_field"
        )
    }
    if addressField {
        return omniboxRefusal(value, appName: appName, policy: policy, navigating: true)
    }
    return nil
}
