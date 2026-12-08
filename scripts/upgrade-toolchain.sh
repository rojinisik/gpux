#!/usr/bin/env bash
# Upgrades to a toolchain that can build and deploy SBPF v3 programs
# (required on devnet since SIMD-0500): Solana/Agave CLI >= 4.3 and Anchor 0.32.3.
#   bash scripts/upgrade-toolchain.sh
set -euo pipefail
cd "$(dirname "$0")/.."
source "$HOME/.cargo/env" 2>/dev/null || true

echo "== Solana CLI güncelleniyor (stable) =="
sh -c "$(curl -sSfL https://release.anza.xyz/stable/install)"
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

V=$(solana --version | awk '{print $2}')
MAJ=${V%%.*}; REST=${V#*.}; MIN=${REST%%.*}
echo "Solana CLI: $V"
if [ "$MAJ" -lt 4 ] || { [ "$MAJ" -eq 4 ] && [ "$MIN" -lt 3 ]; }; then
  echo "Stable sürüm 4.3'ten eski geldi; 4.3.0 kuruluyor."
  sh -c "$(curl -sSfL https://release.anza.xyz/v4.3.0/install)"
fi
cargo-build-sbf --version

echo "== Anchor 0.32.3 =="
avm install 0.32.3
avm use 0.32.3
anchor --version

echo
echo "Araçlar hazır. Şimdi:  bash scripts/test-local.sh"
