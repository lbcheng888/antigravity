// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Installed App Discovery Subsystem:
//   - Spotlight query (`com.google.antigravity.desktop-helper.spotlight-apps`)
//   - Standard / extended roots + package managers (Nix Apps, Home Manager Apps,
//     JetBrains Toolbox, Steam, Homebrew Caskroom/opt, vendor one-level)
//   - Tiered identity-safe resolution & unlaunched bundle metadata

import Foundation

// MARK: - Extracted App Discovery Constants (from __TEXT,__cstring)

public enum AppDiscoveryConstants {
    public static let spotlightQueueLabel = "com.google.antigravity.desktop-helper.spotlight-apps"
    public static let nixAppsPath = "/Applications/Nix Apps"
    public static let homeManagerAppsPath = "/Applications/Home Manager Apps"
    public static let jetbrainsToolboxRelPath = "/Library/Application Support/JetBrains/Toolbox/apps"
    public static let steamAppsRelPath = "/Library/Application Support/Steam/steamapps/common"
    public static let coreServicesSpotlightApp = "/System/Library/CoreServices/Spotlight.app"
}

// MARK: - Discovery Tier & Package Manager Types

enum InstalledAppDiscoveryTier: Equatable {
    case standardPrimary
    case standardExtended
    case packageManager
    case spotlightOrLaunchServices
}

enum PackageManagerScanKind: Equatable {
    case appDirectory(maxDepth: Int)
    case homebrewCaskroom
    case homebrewOpt
    case vendorOneLevel
}

struct PackageManagerScanRoot {
    let path: String
    let kind: PackageManagerScanKind
}

struct SpotlightAppEntry {
    let path: String
    let fsName: String?
    let displayName: String?
    let alternateNames: [String]
    let bundleId: String?
}

struct InstalledAppMatch {
    let url: URL
    let identitySafeURL: URL?
    let promptFreeSafeURL: URL?
    let bundleId: String
    let displayName: String
    let tier: InstalledAppDiscoveryTier
    let declaresWebBrowserSchemes: Bool
    let plistVerified: Bool
}

enum InstalledAppLookupResult {
    case found(InstalledAppMatch)
    case sameBundleStandard([InstalledAppMatch], maxCandidates: Int)
    case unreadableStandardBundle(URL)
    case ambiguous
    case notFound
}

struct InstalledAppDiscoveryEnvironment {
    var home: String
    var preferredLanguages: [String]?
    var primaryRoots: [String]
    var primaryNestedRoots: [String]
    var primaryDisplayGroups: [(roots: [String], nestedRoots: [String])]
    var coreServicesDirectRoots: Set<String>
    var extendedStandardRoots: [String]
    var packageManagerRoots: [PackageManagerScanRoot]
    var activeDeveloperDir: String?
    var launchServicesBundleURLs: ((String) -> (primary: URL?, all: [URL]))?
    var launchServicesIsWebBrowserURL: ((URL) -> Bool)?
    var spotlightProvider: (() -> [SpotlightAppEntry]?)?
    var spotlightTimeout: Double
}

// MARK: - Unlaunched Bundle Resolution

enum UnlaunchedAppResolution {
    case single(URL)
    case sameBundleDisplayName([URL])
    case ambiguousDisplayName
    case notFound
}

struct UnlaunchedBundleMetadata {
    let bundleId: String
    let bundleIdLower: String
    let displayName: String
    let lookupKeys: Set<String>
    let englishFallbackKeys: Set<String>
    let secondaryWordKeys: Set<String>
    let compactKeys: Set<String>
    let urlTypes: [[String: Any]]?
    let isBackgroundOnly: Bool
    let isUIElement: Bool
    let hasExecutablePayload: Bool
    let packageType: String?
}
