// Reconstructed from /Applications/Antigravity.app/Contents/Resources/bin/agy-desktop-helper
// Binary SHA-256: 78e06b141431e81ba5d5ee5f669787d09d95bed2270ac5938117cb06aec02c70
//
// Installed App Discovery Subsystem:
//   - Spotlight query (`com.google.antigravity.desktop-helper.spotlight-apps`)
//   - Standard / extended roots + package managers (Nix Apps, Home Manager Apps,
//     JetBrains Toolbox, Steam, Homebrew Caskroom/opt, vendor one-level)
//   - Tiered identity-safe resolution & unlaunched bundle metadata

import CoreServices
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

// MARK: - Live Installed App Discovery Implementation

func defaultInstalledAppDiscoveryEnvironment() -> InstalledAppDiscoveryEnvironment {
    let home = NSHomeDirectory()
    return InstalledAppDiscoveryEnvironment(
        home: home,
        preferredLanguages: Locale.preferredLanguages,
        primaryRoots: ["/Applications", "/System/Applications"],
        primaryNestedRoots: ["/System/Applications/Utilities", home + "/Applications"],
        primaryDisplayGroups: [
            (roots: ["/Applications", "/System/Applications"], nestedRoots: ["/System/Applications/Utilities", home + "/Applications"])
        ],
        coreServicesDirectRoots: ["/System/Library/CoreServices"],
        extendedStandardRoots: ["/Applications/Utilities", "/System/Library/CoreServices/Applications"],
        packageManagerRoots: [
            PackageManagerScanRoot(path: AppDiscoveryConstants.nixAppsPath, kind: .appDirectory(maxDepth: 2)),
            PackageManagerScanRoot(path: AppDiscoveryConstants.homeManagerAppsPath, kind: .appDirectory(maxDepth: 2)),
            PackageManagerScanRoot(path: home + AppDiscoveryConstants.jetbrainsToolboxRelPath, kind: .appDirectory(maxDepth: 4)),
            PackageManagerScanRoot(path: home + AppDiscoveryConstants.steamAppsRelPath, kind: .appDirectory(maxDepth: 3)),
            PackageManagerScanRoot(path: "/opt/homebrew/Caskroom", kind: .homebrewCaskroom),
            PackageManagerScanRoot(path: "/usr/local/Caskroom", kind: .homebrewCaskroom),
            PackageManagerScanRoot(path: "/opt/homebrew/opt", kind: .homebrewOpt),
        ],
        activeDeveloperDir: nil,
        launchServicesBundleURLs: nil,
        launchServicesIsWebBrowserURL: nil,
        spotlightProvider: nil,
        spotlightTimeout: 1.5
    )
}

private func bundleDeclaresWebBrowserSchemes(_ plist: [String: Any]) -> Bool {
    guard let urlTypes = plist["CFBundleURLTypes"] as? [[String: Any]] else { return false }
    let webSchemes: Set<String> = ["http", "https"]
    for t in urlTypes {
        if let schemes = t["CFBundleURLSchemes"] as? [String] {
            if schemes.contains(where: { webSchemes.contains($0.lowercased()) }) {
                return true
            }
        }
    }
    return false
}

private func readAppMatch(at appURL: URL, tier: InstalledAppDiscoveryTier) -> InstalledAppMatch? {
    let plistURL = appURL.appendingPathComponent("Contents/Info.plist")
    guard let data = try? Data(contentsOf: plistURL),
          let raw = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil),
          let plist = raw as? [String: Any],
          let bundleId = plist["CFBundleIdentifier"] as? String,
          !bundleId.isEmpty else {
        return nil
    }
    let displayName = (plist["CFBundleDisplayName"] as? String)
        ?? (plist["CFBundleName"] as? String)
        ?? appURL.deletingPathExtension().lastPathComponent
    let resolved = appURL.resolvingSymlinksInPath()
    return InstalledAppMatch(
        url: appURL,
        identitySafeURL: resolved,
        promptFreeSafeURL: resolved,
        bundleId: bundleId,
        displayName: displayName,
        tier: tier,
        declaresWebBrowserSchemes: bundleDeclaresWebBrowserSchemes(plist),
        plistVerified: true
    )
}

private func scanAppDirectory(
    _ root: String,
    maxDepth: Int,
    tier: InstalledAppDiscoveryTier,
    into out: inout [InstalledAppMatch],
    seen: inout Set<String>,
    maxTotal: Int
) {
    let fm = FileManager.default
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: root, isDirectory: &isDir), isDir.boolValue else { return }

    func walk(_ dir: URL, depth: Int) {
        if out.count >= maxTotal || depth > maxDepth { return }
        guard let children = try? fm.contentsOfDirectory(
            at: dir,
            includingPropertiesForKeys: [.isDirectoryKey, .isSymbolicLinkKey],
            options: [.skipsHiddenFiles]
        ) else { return }
        for child in children {
            if out.count >= maxTotal { return }
            let ext = child.pathExtension.lowercased()
            if ext == "app" {
                let key = child.resolvingSymlinksInPath().path
                if seen.insert(key).inserted, let match = readAppMatch(at: child, tier: tier) {
                    out.append(match)
                }
                continue
            }
            if depth < maxDepth {
                let vals = try? child.resourceValues(forKeys: [.isDirectoryKey])
                if vals?.isDirectory == true {
                    walk(child, depth: depth + 1)
                }
            }
        }
    }
    walk(URL(fileURLWithPath: root), depth: 1)
}

private func spotlightQueryApps(timeout: Double, maxResults: Int) -> [SpotlightAppEntry] {
    let q = DispatchQueue(label: AppDiscoveryConstants.spotlightQueueLabel)
    let sem = DispatchSemaphore(value: 0)
    var results: [SpotlightAppEntry] = []
    q.async {
        let queryString = "kMDItemContentType == 'com.apple.application-bundle'" as CFString
        if let mdq = MDQueryCreate(kCFAllocatorDefault, queryString, nil, nil) {
            MDQuerySetMaxCount(mdq, maxResults)
            if MDQueryExecute(mdq, CFOptionFlags(kMDQuerySynchronous.rawValue)) {
                let count = MDQueryGetResultCount(mdq)
                for i in 0..<min(count, maxResults) {
                    guard let ptr = MDQueryGetResultAtIndex(mdq, i) else { continue }
                    let item = Unmanaged<MDItem>.fromOpaque(ptr).takeUnretainedValue()
                    guard let path = MDItemCopyAttribute(item, kMDItemPath) as? String else { continue }
                    let fsName = MDItemCopyAttribute(item, kMDItemFSName) as? String
                    let displayName = MDItemCopyAttribute(item, kMDItemDisplayName) as? String
                    let bundleId = MDItemCopyAttribute(item, kMDItemCFBundleIdentifier) as? String
                    let alts = (MDItemCopyAttribute(item, "kMDItemAlternateNames" as CFString) as? [String]) ?? []
                    results.append(SpotlightAppEntry(
                        path: path,
                        fsName: fsName,
                        displayName: displayName,
                        alternateNames: alts,
                        bundleId: bundleId
                    ))
                }
            }
        }
        sem.signal()
    }
    _ = sem.wait(timeout: .now() + max(0.2, timeout))
    return results
}

func discoverInstalledApps(
    env: InstalledAppDiscoveryEnvironment = defaultInstalledAppDiscoveryEnvironment(),
    query: String? = nil,
    includeSpotlight: Bool = false,
    maxResults: Int = 500
) -> [InstalledAppMatch] {
    var out: [InstalledAppMatch] = []
    var seen: Set<String> = []
    let resultCap = max(1, min(maxResults, 2000))
    let q = query?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() ?? ""
    let scanCap = q.isEmpty ? resultCap : 2000

    for root in env.primaryRoots {
        scanAppDirectory(root, maxDepth: 2, tier: .standardPrimary, into: &out, seen: &seen, maxTotal: scanCap)
    }
    for root in env.primaryNestedRoots {
        scanAppDirectory(root, maxDepth: 2, tier: .standardPrimary, into: &out, seen: &seen, maxTotal: scanCap)
    }
    for root in env.extendedStandardRoots {
        scanAppDirectory(root, maxDepth: 2, tier: .standardExtended, into: &out, seen: &seen, maxTotal: scanCap)
    }
    for root in env.coreServicesDirectRoots {
        scanAppDirectory(root, maxDepth: 1, tier: .standardExtended, into: &out, seen: &seen, maxTotal: scanCap)
    }
    for pm in env.packageManagerRoots {
        let depth: Int
        switch pm.kind {
        case .appDirectory(let d): depth = d
        case .homebrewCaskroom: depth = 3
        case .homebrewOpt: depth = 2
        case .vendorOneLevel: depth = 2
        }
        scanAppDirectory(pm.path, maxDepth: depth, tier: .packageManager, into: &out, seen: &seen, maxTotal: scanCap)
    }

    if includeSpotlight && out.count < scanCap {
        let entries = env.spotlightProvider?() ?? spotlightQueryApps(timeout: env.spotlightTimeout, maxResults: scanCap)
        for entry in entries {
            if out.count >= scanCap { break }
            let url = URL(fileURLWithPath: entry.path)
            let key = url.resolvingSymlinksInPath().path
            if seen.insert(key).inserted, let match = readAppMatch(at: url, tier: .spotlightOrLaunchServices) {
                out.append(match)
            }
        }
    }

    if !q.isEmpty {
        out = out.filter {
            $0.bundleId.lowercased().contains(q) ||
            $0.displayName.lowercased().contains(q) ||
            $0.url.lastPathComponent.lowercased().contains(q)
        }
    }

    if out.count > resultCap {
        out = Array(out.prefix(resultCap))
    }
    return out
}

func discoverAppsJSON(
    query: String? = nil,
    includeSpotlight: Bool = false,
    maxResults: Int = 500
) -> [[String: Any]] {
    discoverInstalledApps(query: query, includeSpotlight: includeSpotlight, maxResults: maxResults).map { m in
        let tierName: String
        switch m.tier {
        case .standardPrimary: tierName = "standard_primary"
        case .standardExtended: tierName = "standard_extended"
        case .packageManager: tierName = "package_manager"
        case .spotlightOrLaunchServices: tierName = "spotlight"
        }
        return [
            "bundle_id": m.bundleId,
            "name": m.displayName,
            "path": m.url.path,
            "tier": tierName,
            "is_browser": m.declaresWebBrowserSchemes,
            "plist_verified": m.plistVerified,
        ]
    }
}
