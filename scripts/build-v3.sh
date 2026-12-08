#!/usr/bin/env bash
# Builds the program as SBPF v3 (the only version devnet accepts for new deploys),
# then the IDL and TS types, and checks the ELF header says v3.
#   bash scripts/build-v3.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"

V=$(cargo-build-sbf --version | head -1 | awk '{print $2}')
MAJ=${V%%.*}; REST=${V#*.}; MIN=${REST%%.*}
if [ "$MAJ" -lt 4 ] || { [ "$MAJ" -eq 4 ] && [ "$MIN" -lt 3 ]; }; then
  echo "cargo-build-sbf $V çok eski; sBPF v3 için en az 4.3 gerekli."
  echo "Önce şunu çalıştır:  bash scripts/upgrade-toolchain.sh   (sonra yeni bir Terminal aç)"
  exit 1
fi

# Program: cargo build-sbf directly (anchor build passes its own --arch)
cargo build-sbf --manifest-path programs/gpu-perps/Cargo.toml --sbf-out-dir target/deploy --arch v3

# IDL + TS types for scripts, keeper and the UI
mkdir -p target/idl target/types
anchor idl build -o target/idl/gpu_perps.json -t target/types/gpu_perps.ts

FLAGS=$(od -An -tx1 -j48 -N4 target/deploy/gpu_perps.so | tr -d ' \n')
if [ "$FLAGS" != "03000000" ]; then
  echo "HATA: program sBPF v3 olarak derlenmedi (ELF flags = $FLAGS)."
  exit 1
fi
echo "Derleme tamam: sBPF v3 ($(stat -f%z target/deploy/gpu_perps.so 2>/dev/null || stat -c%s target/deploy/gpu_perps.so) bayt), cargo-build-sbf $V"
