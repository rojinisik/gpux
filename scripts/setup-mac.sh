#!/usr/bin/env bash
# One-time setup on macOS: Rust, Solana CLI, Anchor 0.32.3, npm deps, a dev keypair.
#   bash scripts/setup-mac.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== Boş disk alanı =="
df -h "$HOME" | tail -1
avail_kb=$(df -k "$HOME" | tail -1 | awk '{print $4}')
if [ "$avail_kb" -lt 8000000 ]; then
  echo "UYARI: 8 GB'tan az boş alan var. Rust + Solana + derleme çıktıları ~6-8 GB tutar."
  echo "Önce yer aç (Çöp Kutusu, İndirilenler, eski Xcode/Android dosyaları), sonra tekrar çalıştır."
  exit 1
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "== Rust kuruluyor =="
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y
fi
# shellcheck disable=SC1091
source "$HOME/.cargo/env"

if ! command -v solana >/dev/null 2>&1; then
  echo "== Solana CLI kuruluyor =="
  sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
fi
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

if ! command -v avm >/dev/null 2>&1; then
  echo "== Anchor sürüm yöneticisi (avm) kuruluyor; bu birkaç dakika sürer =="
  cargo install --git https://github.com/coral-xyz/anchor avm --force
fi
avm install 0.32.3
avm use 0.32.3

echo "== npm paketleri =="
npm install

if [ ! -f "$HOME/.config/solana/id.json" ]; then
  echo "== Geliştirici cüzdanı oluşturuluyor (sadece test için) =="
  solana-keygen new --no-bip39-passphrase -s -o "$HOME/.config/solana/id.json"
fi

for f in "$HOME/.zshrc" "$HOME/.bash_profile"; do
  if [ -f "$f" ] && ! grep -q "solana/install/active_release" "$f"; then
    echo 'export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"' >> "$f"
  fi
done

echo
echo "== Sürümler =="
rustc --version; solana --version; anchor --version; node --version
echo "Cüzdan: $(solana address)"
echo
echo "Kurulum tamam. Yeni bir Terminal penceresi aç ve şunu çalıştır:  bash scripts/test-local.sh"
