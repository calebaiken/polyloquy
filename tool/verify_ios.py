"""Check what a Windows source handoff can prove without an Apple SDK."""
import json
from pathlib import Path
import plistlib
import re
import struct
import xml.etree.ElementTree as ET

CLIENT = Path(__file__).resolve().parents[1]
IOS = CLIENT / "ios"
RUNNER = IOS / "Runner"


def require(condition, field):
    if not condition:
        raise ValueError(field)


def verify():
    info = plistlib.loads((RUNNER / "Info.plist").read_bytes())
    require(info["CFBundleDisplayName"] == "Polyloquy", "Incorrect app label")
    require(info["CFBundleIdentifier"] == "$(PRODUCT_BUNDLE_IDENTIFIER)", "Bundle override")
    require(info["CFBundleVersion"] == "$(FLUTTER_BUILD_NUMBER)", "Build number")
    require(info["CFBundleShortVersionString"] == "$(FLUTTER_BUILD_NAME)", "Version")
    require("NSAppTransportSecurity" not in info, "Unexpected transport override")
    require(info["UILaunchStoryboardName"] == "LaunchScreen", "Launch screen")
    for name in ["LaunchScreen", "Main"]:
        ET.parse(RUNNER / "Base.lproj" / f"{name}.storyboard")
    ET.parse(IOS / "Runner.xcworkspace/contents.xcworkspacedata")
    scheme = ET.parse(IOS / "Runner.xcodeproj/xcshareddata/xcschemes/Runner.xcscheme")
    require(scheme.find(".//TestableReference/BuildableReference[@BlueprintName='RunnerTests']") is not None,
            "Runner tests absent from shared scheme")
    project = (IOS / "Runner.xcodeproj/project.pbxproj").read_text()
    for setting in ["PRODUCT_BUNDLE_IDENTIFIER = dev.polyloquy.polyloquy;",
                    "IPHONEOS_DEPLOYMENT_TARGET = 15.0;",
                    "ASSETCATALOG_COMPILER_APPICON_NAME = AppIcon;"]:
        require(project.count(setting) == 3, setting)
    require("FlutterGeneratedPluginSwiftPackage in Frameworks" in project, "Flutter package")
    for swift in ["AppDelegate", "SceneDelegate", "RunnerTests"]:
        require(f"{swift}.swift in Sources" in project, swift)
    sizes = set()
    for asset in ["AppIcon.appiconset", "LaunchImage.imageset"]:
        folder = RUNNER / "Assets.xcassets" / asset
        images = json.loads((folder / "Contents.json").read_text())["images"]
        advertised = set()
        for image in images:
            path = folder / image["filename"]
            require(path.parent == folder, "Unexpected asset path")
            advertised.add(path.name)
            png = path.read_bytes()
            require(png[:8] == b"\x89PNG\r\n\x1a\n" and png[12:16] == b"IHDR", path)
            width, height, depth, color = struct.unpack(">IIBB", png[16:26])
            edge = float(image.get("size", "92x92").split("x")[0]) * int(image["scale"][0])
            require(width == height == edge and depth == 8, path)
            if asset.startswith("AppIcon"):
                require(color == 2, f"Icon must be opaque RGB: {path}")
                sizes.add((image["idiom"], width))
        require(advertised == {p.name for p in folder.glob("*.png")}, asset)
    require(("ios-marketing", 1024) in sizes and ("iphone", 180) in sizes, "Missing icons")
    version = re.search(r"^version: (.+)$", (CLIENT / "pubspec.yaml").read_text(), re.M)[1]
    print(f"Polyloquy {version} iOS source checks passed. Apple compilation and signing untested.")


if __name__ == "__main__":
    verify()
