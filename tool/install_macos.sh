#!/usr/bin/env bash
set -euo pipefail

# 一键构建并打包本机 macOS 安装器（自动递增构建号 + 禁用 BundleIsRelocatable，确保覆盖 /Applications）。
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

APP_NAME="NPL Maintenance.app"
BUILT_APP="$ROOT/build/macos/Build/Products/Release/$APP_NAME"
INSTALLED_APP="/Applications/$APP_NAME"
PKG_OUT="$ROOT/build/macos/NPL-Maintenance-local.pkg"
COMPONENT_PLIST="$ROOT/build/macos/component.plist"

# 1. 从 pubspec.yaml 读取版本，并确保构建号严格大于 /Applications 已安装版本。
PUBSPEC_VERSION="$(awk '/^version:/ {print $2; exit}' "$ROOT/pubspec.yaml")"
BUILD_NAME="${PUBSPEC_VERSION%%+*}"
PUBSPEC_BUILD="${PUBSPEC_VERSION#*+}"
if [[ "$PUBSPEC_BUILD" == "$PUBSPEC_VERSION" || ! "$PUBSPEC_BUILD" =~ ^[0-9]+$ ]]; then
  PUBSPEC_BUILD=1
fi

BUILD_NUMBER="$PUBSPEC_BUILD"
if [[ -f "$INSTALLED_APP/Contents/Info.plist" ]]; then
  INSTALLED_BUILD="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$INSTALLED_APP/Contents/Info.plist" 2>/dev/null || echo 0)"
  if [[ "$INSTALLED_BUILD" =~ ^[0-9]+$ && "$INSTALLED_BUILD" -ge "$BUILD_NUMBER" ]]; then
    BUILD_NUMBER=$((INSTALLED_BUILD + 1))
  fi
fi

echo "==> 构建 $APP_NAME ($BUILD_NAME+$BUILD_NUMBER)..."
if [[ "${1:-}" != "--skip-build" ]]; then
  flutter build macos --release -t lib/main.dart \
    --build-name "$BUILD_NAME" \
    --build-number "$BUILD_NUMBER"
fi

echo "==> 校验应用签名..."
codesign --verify --deep --strict "$BUILT_APP"

# 2. 生成组件配置并禁用 BundleIsRelocatable，防止 macOS 安装器重定位到 build/ 目录。
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT
ditto "$BUILT_APP" "$STAGE_DIR/$APP_NAME"

pkgbuild --analyze --root "$STAGE_DIR" "$COMPONENT_PLIST"
/usr/libexec/PlistBuddy -c 'Set :0:BundleIsRelocatable false' "$COMPONENT_PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c 'Add :0:BundleIsRelocatable bool false' "$COMPONENT_PLIST"
/usr/libexec/PlistBuddy -c 'Set :0:BundleIsVersionChecked false' "$COMPONENT_PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c 'Add :0:BundleIsVersionChecked bool false' "$COMPONENT_PLIST"
/usr/libexec/PlistBuddy -c 'Set :0:BundleOverwriteAction upgrade' "$COMPONENT_PLIST" 2>/dev/null || \
  /usr/libexec/PlistBuddy -c 'Add :0:BundleOverwriteAction string upgrade' "$COMPONENT_PLIST"

echo "==> 打包 $PKG_OUT..."
pkgbuild \
  --root "$STAGE_DIR" \
  --component-plist "$COMPONENT_PLIST" \
  --install-location /Applications \
  --identifier cn.agilestar.nplMaintenance \
  --version "$BUILD_NAME.$BUILD_NUMBER" \
  "$PKG_OUT"

echo "==> 打包完成：${PKG_OUT}（版本 ${BUILD_NAME} (${BUILD_NUMBER})）"
if [[ "${1:-}" != "--no-open" && "${2:-}" != "--no-open" ]]; then
  open "$PKG_OUT"
fi
