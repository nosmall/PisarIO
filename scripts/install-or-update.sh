#!/usr/bin/env bash
# Idempotent installer and updater for PisarIO Chrome Extension (Linux / macOS).
# Verifies SHA-256 checksums before applying updates from GitHub Releases.
set -euo pipefail

REPO_SLUG="${PISARIO_REPO:-nosmall/pisario}"
DEFAULT_BASE="${XDG_DATA_HOME:-$HOME/.local/share}/pisario"
INSTALL_ROOT="${PISARIO_INSTALL_ROOT:-$DEFAULT_BASE}"
HTTP_TIMEOUT_SEC="${PISARIO_HTTP_TIMEOUT_SEC:-30}"
DRY_RUN=0

for arg in "$@"; do
  case "$arg" in
    --dry-run|-n)
      DRY_RUN=1
      ;;
    --help|-h)
      printf 'Usage: %s [--dry-run]\n' "$0"
      printf 'Environment: PISARIO_REPO (default: nosmall/pisario), PISARIO_INSTALL_ROOT\n'
      exit 0
      ;;
    *)
      printf '[ERROR] Unknown argument: %s\n' "$arg" >&2
      exit 2
      ;;
  esac
done

log_info() {
  printf '[%s] [INFO] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1"
}

log_error() {
  printf '[%s] [ERROR] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" >&2
}

if [[ ! "$REPO_SLUG" =~ ^[A-Za-z0-9_.-]{1,39}/[A-Za-z0-9_.-]{1,100}$ ]] || [[ "$REPO_SLUG" == *".."* ]]; then
  log_error "Invalid repository slug: $REPO_SLUG"
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" 2>/dev/null && pwd || pwd)"
CANDIDATE_GIT_ROOT="$(dirname "$SCRIPT_DIR")"

if [[ -d "$CANDIDATE_GIT_ROOT/.git" ]] && [[ -f "$CANDIDATE_GIT_ROOT/pisario-extension/manifest.json" ]]; then
  log_info "Git clone detected at '$CANDIDATE_GIT_ROOT'."
  if [[ "$DRY_RUN" -eq 1 ]]; then
    log_info "[DRY-RUN] Would run: git -C '$CANDIDATE_GIT_ROOT' pull --ff-only"
    exit 0
  fi
  git -C "$CANDIDATE_GIT_ROOT" pull --ff-only
  log_info "Repository updated. Open chrome://extensions and click Reload on PisarIO."
  exit 0
fi

for cmd in curl unzip python3; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log_error "Required command not found: $cmd"
    exit 1
  fi
done

compute_sha256() {
  local target_file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$target_file" | awk '{print tolower($1)}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$target_file" | awk '{print tolower($1)}'
  else
    python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$target_file"
  fi
}

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

API_URL="https://api.github.com/repos/${REPO_SLUG}/releases/latest"
RELEASE_JSON="$TMP_DIR/release.json"

log_info "Checking latest GitHub Release from '$API_URL'..."
curl -fsSL --max-time "$HTTP_TIMEOUT_SEC" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  "$API_URL" -o "$RELEASE_JSON"

PARSED_META="$(python3 - "$RELEASE_JSON" <<'PY'
import json, sys
data = json.load(open(sys.argv[1], encoding="utf-8"))
if data.get("draft") or data.get("prerelease"):
    sys.exit("Latest release is draft or prerelease.")
tag = str(data.get("tag_name", "")).lstrip("vV")
zip_name = zip_url = sum_url = ""
for a in data.get("assets", []):
    name = str(a.get("name", ""))
    url = str(a.get("browser_download_url", ""))
    if not zip_url and name.endswith(".zip") and "webstore" not in name.lower():
        zip_name, zip_url = name, url
    if not sum_url and name.lower() == "sha256sums.txt":
        sum_url = url
if not zip_url or not sum_url:
    sys.exit("Missing release ZIP or SHA256SUMS.txt asset.")
print(f"{tag}\t{zip_name}\t{zip_url}\t{sum_url}")
PY
)"

IFS=$'\t' read -r LATEST_VER ZIP_NAME ZIP_URL SUM_URL <<<"$PARSED_META"

TARGET_EXT_DIR="${INSTALL_ROOT}/pisario-extension"
CURRENT_VER=""
if [[ -f "$TARGET_EXT_DIR/manifest.json" ]]; then
  CURRENT_VER="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1],encoding="utf-8")).get("version",""))' "$TARGET_EXT_DIR/manifest.json" || true)"
fi

if [[ -n "$CURRENT_VER" ]] && [[ "$CURRENT_VER" == "$LATEST_VER" ]]; then
  log_info "PisarIO is already up to date (v${CURRENT_VER}) at '$TARGET_EXT_DIR'."
  exit 0
fi

if [[ "$DRY_RUN" -eq 1 ]]; then
  log_info "[DRY-RUN] Would download '$ZIP_NAME' (v${LATEST_VER}) and install to '$TARGET_EXT_DIR'."
  exit 0
fi

ZIP_FILE="$TMP_DIR/$ZIP_NAME"
SUM_FILE="$TMP_DIR/SHA256SUMS.txt"

log_info "Downloading '$ZIP_NAME'..."
curl -fsSL --max-time "$HTTP_TIMEOUT_SEC" "$ZIP_URL" -o "$ZIP_FILE"
curl -fsSL --max-time "$HTTP_TIMEOUT_SEC" "$SUM_URL" -o "$SUM_FILE"

EXPECTED_HASH="$(python3 - "$SUM_FILE" "$ZIP_NAME" <<'PY'
import re, sys
sum_path, target = sys.argv[1], sys.argv[2]
for line in open(sum_path, encoding="utf-8"):
    m = re.match(r"^([0-9a-fA-F]{64})\s+\*?(.+?)\s*$", line)
    if m and m.group(2) == target:
        print(m.group(1).lower())
        sys.exit(0)
sys.exit(1)
PY
)"

ACTUAL_HASH="$(compute_sha256 "$ZIP_FILE")"
if [[ "$ACTUAL_HASH" != "$EXPECTED_HASH" ]]; then
  log_error "SHA-256 mismatch! Expected $EXPECTED_HASH, got $ACTUAL_HASH."
  exit 1
fi
log_info "SHA-256 checksum verified ($ACTUAL_HASH)."

EXTRACT_DIR="$TMP_DIR/extracted"
mkdir -p "$EXTRACT_DIR"
unzip -q "$ZIP_FILE" -d "$EXTRACT_DIR"

SRC_DIR="$EXTRACT_DIR/pisario-extension"
if [[ ! -f "$SRC_DIR/manifest.json" ]]; then
  if [[ -f "$EXTRACT_DIR/manifest.json" ]]; then
    SRC_DIR="$EXTRACT_DIR"
  else
    log_error "Archive does not contain manifest.json."
    exit 1
  fi
fi

mkdir -p "$INSTALL_ROOT"
STAGING_DIR="${INSTALL_ROOT}/pisario-extension.new"
BACKUP_DIR="${INSTALL_ROOT}/pisario-extension.old"
rm -rf "$STAGING_DIR" "$BACKUP_DIR"
cp -R "$SRC_DIR" "$STAGING_DIR"

if [[ -d "$TARGET_EXT_DIR" ]]; then
  mv "$TARGET_EXT_DIR" "$BACKUP_DIR"
fi
mv "$STAGING_DIR" "$TARGET_EXT_DIR"
rm -rf "$BACKUP_DIR"

log_info "SUCCESS: PisarIO v${LATEST_VER} installed at '$TARGET_EXT_DIR'."
log_info "Open chrome://extensions -> Load unpacked (or click Reload if already loaded)."
exit 0
