#!/bin/sh
# 把暂存好的成品 App（Info.plist、Resources/index.html、app.json 已由 C2 写好）补齐、签名、装到位。
# 用法：app-install.sh <暂存的 .app> <装到哪> <外壳程序> <图标标题> <图标颜色> <成品 id> [种子 data.json]
#   外壳程序：app-host.swift 编译出来的 C2Artifact（C2 按源码哈希缓存）
#   种子 data.json：App 还没有自己的数据时，用 C2 里这个成品的数据做起点；已经有了就不动
# 输出几行 key=value 给 C2 读：seeded=0/1、running=0/1、installed=<路径>
set -eu
STAGE=$1; DEST=$2; BIN=$3; TITLE=$4; COLOR=$5; ID=$6; SEED=${7:-}
DATA="$HOME/Library/Application Support/C2Artifacts/$ID"
LSR=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister

mkdir -p "$STAGE/Contents/MacOS" "$STAGE/Contents/Resources"
cp "$BIN" "$STAGE/Contents/MacOS/C2Artifact"
chmod 755 "$STAGE/Contents/MacOS/C2Artifact"
printf 'APPL????' > "$STAGE/Contents/PkgInfo"

ICONSET="$(dirname "$STAGE")/AppIcon.iconset"
rm -rf "$ICONSET"
"$BIN" --make-iconset "$ICONSET" "$TITLE" "$COLOR"
iconutil -c icns "$ICONSET" -o "$STAGE/Contents/Resources/AppIcon.icns"
rm -rf "$ICONSET"

xattr -cr "$STAGE" 2>/dev/null || true
codesign --force --sign - --timestamp=none "$STAGE"
codesign --verify --strict "$STAGE"

mkdir -p "$DATA"
if [ -n "$SEED" ] && [ -f "$SEED" ] && [ ! -e "$DATA/data.json" ]; then
  cp "$SEED" "$DATA/data.json"
  echo "seeded=1"
else
  echo "seeded=0"
fi

if pgrep -f "$DEST/Contents/MacOS/C2Artifact" >/dev/null 2>&1; then echo "running=1"; else echo "running=0"; fi

mkdir -p "$(dirname "$DEST")"
OLD=""
if [ -e "$DEST" ]; then
  OLD="$DEST.old-$$"
  mv "$DEST" "$OLD"
fi
if ! mv "$STAGE" "$DEST"; then
  [ -n "$OLD" ] && mv "$OLD" "$DEST"
  echo "装不进 $DEST" >&2
  exit 1
fi
[ -n "$OLD" ] && rm -rf "$OLD"
touch "$DEST"
[ -x "$LSR" ] && "$LSR" -f "$DEST" >/dev/null 2>&1 || true
echo "installed=$DEST"
