#!/usr/bin/env bash
# Builds the program (SBPF v3) and runs every test, including the on-chain integration
# tests against a throwaway local validator.
#   bash scripts/test-local.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"

echo "== Program ID senin anahtarınla eşitleniyor =="
anchor keys sync

echo "== Derleme (sBPF v3) =="
bash scripts/build-v3.sh

echo "== Birim testleri =="
cargo test -p gpu-perps --lib
npm run -s test:unit

echo "== Zincir üstü testler (yerel validator) =="
anchor test --skip-build

echo
echo "Hepsi geçtiyse devnet'e geçebilirsin:  bash scripts/deploy-devnet.sh"
