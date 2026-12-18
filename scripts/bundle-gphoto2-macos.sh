#!/usr/bin/env bash
# Collects gphoto2, libgphoto2 and all their libraries from Homebrew into one
# relocatable folder that the Electron app ships in Contents/Resources/gphoto2:
#
#   <out>/bin/gphoto2
#   <out>/lib/*.dylib      every dependency, linked via @executable_path/../lib/
#   <out>/camlibs/*.so     camera drivers  (passed to libgphoto2 as CAMLIBS)
#   <out>/iolibs/*.so      port drivers    (passed to libgphoto2 as IOLIBS)
#
# Run on a Mac with the same CPU as the kiosk (Intel -> x86_64 bundle).
# Usage: scripts/bundle-gphoto2-macos.sh [output-dir]   (default: vendor/gphoto2)
set -euo pipefail

OUT="${1:-vendor/gphoto2}"

if [[ "$(uname)" != "Darwin" ]]; then
  echo "Script ini harus dijalankan di macOS." >&2
  exit 1
fi
command -v brew >/dev/null || { echo "Homebrew diperlukan: https://brew.sh" >&2; exit 1; }

brew list --formula gphoto2 >/dev/null 2>&1 || brew install gphoto2
brew list --formula dylibbundler >/dev/null 2>&1 || brew install dylibbundler
DYLIBBUNDLER="$(brew --prefix dylibbundler)/bin/dylibbundler"

LIBGP="$(brew --prefix libgphoto2)"
GPHOTO2_BIN="$(brew --prefix gphoto2)/bin/gphoto2"

GPHOTO2_VERSION="$("$GPHOTO2_BIN" --version | head -1)"
echo "==> Bundling $GPHOTO2_VERSION for $(uname -m) into $OUT"
rm -rf "$OUT"
mkdir -p "$OUT/bin" "$OUT/lib" "$OUT/camlibs" "$OUT/iolibs"

cp "$GPHOTO2_BIN" "$OUT/bin/"
cp "$LIBGP"/lib/libgphoto2/*/*.so "$OUT/camlibs/"
cp "$LIBGP"/lib/libgphoto2_port/*/*.so "$OUT/iolibs/"
chmod -R u+w "$OUT"

# Copy every non-system dependency into lib/ and point all references at it.
FIX_ARGS=(-x "$OUT/bin/gphoto2")
for f in "$OUT"/camlibs/*.so "$OUT"/iolibs/*.so; do
  FIX_ARGS+=(-x "$f")
done
# -s: where to resolve @rpath references; stdin closed so dylibbundler can never
# sit waiting for someone to type a library path (it asks when it cannot find one).
SEARCH_ARGS=(-s "$(brew --prefix)/lib")
for formula in $(brew deps --installed gphoto2) gphoto2; do
  [[ -d "$(brew --prefix "$formula")/lib" ]] && SEARCH_ARGS+=(-s "$(brew --prefix "$formula")/lib")
done
"$DYLIBBUNDLER" -of -b -cd "${SEARCH_ARGS[@]}" "${FIX_ARGS[@]}" -d "$OUT/lib" -p "@executable_path/../lib/" </dev/null

# Nothing may still point into Homebrew, or the app breaks on a Mac without it.
LEFTOVER="$(otool -L "$OUT"/bin/* "$OUT"/lib/* "$OUT"/camlibs/* "$OUT"/iolibs/* | grep -E '^[[:space:]]+(/usr/local|/opt/homebrew)' || true)"
if [[ -n "$LEFTOVER" ]]; then
  echo "Masih ada referensi ke Homebrew:" >&2
  echo "$LEFTOVER" >&2
  exit 1
fi

# install_name_tool invalidates signatures; re-sign ad hoc.
find "$OUT" -type f \( -name '*.dylib' -o -name '*.so' -o -path '*/bin/*' \) -print0 |
  xargs -0 codesign --force --sign -

# Licenses (LGPL libgphoto2, GPL gphoto2 CLI).
mkdir -p "$OUT/licenses"
for formula in gphoto2 libgphoto2 libusb libexif jpeg-turbo libtool popt; do
  prefix="$(brew --prefix "$formula" 2>/dev/null || true)"
  [[ -d "$prefix" ]] || continue
  for lic in "$prefix"/COPYING* "$prefix"/LICENSE*; do
    [[ -f "$lic" ]] && cp "$lic" "$OUT/licenses/$formula-$(basename "$lic")"
  done
done

echo "==> Self-test"
CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --version | head -3
CANON_COUNT="$(CAMLIBS="$OUT/camlibs" IOLIBS="$OUT/iolibs" "$OUT/bin/gphoto2" --list-cameras | grep -c 'Canon EOS' || true)"
echo "Canon EOS models supported: $CANON_COUNT"
if [[ "$CANON_COUNT" -lt 50 ]]; then
  echo "Driver kamera tidak termuat dengan benar." >&2
  exit 1
fi
du -sh "$OUT"
