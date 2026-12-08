#!/usr/bin/env bash
# Deploys the program to Solana devnet (SBPF v3) and creates the H100-USD market
# with a test USDC mint.
#   bash scripts/deploy-devnet.sh
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$HOME/.cargo/bin:$PATH"
RPC=https://api.devnet.solana.com
SO=target/deploy/gpu_perps.so
KP=target/deploy/gpu_perps-keypair.json

solana config set --url devnet >/dev/null
anchor keys sync
PROGRAM_ID=$(solana address -k "$KP")

echo "== Yarım kalan buffer'lar kapatılıyor (SOL geri alınır) =="
solana program close --buffers --url devnet >/dev/null 2>&1 || true
BAL=$(solana balance --url devnet | awk '{print $1}')
echo "Bakiye: $BAL SOL"
if awk "BEGIN{exit !($BAL < 3.5)}"; then
  solana airdrop 2 --url devnet || true
  sleep 5
  BAL=$(solana balance --url devnet | awk '{print $1}')
  if awk "BEGIN{exit !($BAL < 3.5)}"; then
    echo "Yeterli devnet SOL yok (bakiyen $BAL, ~3.5 gerekli)."
    echo "https://faucet.solana.com adresinden şu adrese SOL iste: $(solana address)"
    exit 1
  fi
fi

echo "== Derleme (sBPF v3) =="
bash scripts/build-v3.sh

echo "== Devnet'e deploy: $PROGRAM_ID =="
if ! solana program deploy "$SO" --program-id "$KP" --url devnet; then
  solana program close --buffers --url devnet >/dev/null 2>&1 || true
  echo "Deploy başarısız; buffer kapatıldı. Çıktıyı Claude'a gönder."
  exit 1
fi

# a call in the same slot as the deploy fails, so give it a moment
sleep 3

echo "== H100-USD piyasası kuruluyor =="
RPC_URL=$RPC npm run -s init-market | tee devnet-market.txt

echo
echo "Bitti. Program: $PROGRAM_ID"
echo "Piyasa bilgileri devnet-market.txt dosyasında."
echo "Endeks servisi:  RPC_URL=$RPC npm run index-service"
echo "Keeper:          RPC_URL=$RPC npm run keeper"
echo "Test arayüzü:    npm run ui   (sayfada Ağ = Devnet seç)"
