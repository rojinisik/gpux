# GPU Compute Perps — Backend Tasarım Dokümanı (ekip içi)

Bu doküman backend'in nasıl çalıştığını ve hangi parametreleri neden seçtiğimizi anlatır.
Tüm parametreler `initialize_market` sırasında verilir ve `update_params` ile değiştirilebilir;
aşağıdaki değerler sadece varsayılanlardır.

---

## 1. Ürün tek cümleyle

Kullanıcılar, bir GPU'nun **1 saatlik kira fiyatına** (USD / GPU-saat) long veya short açar.
Teslimat yok, her şey USDC ile nakit kapanır. Karşı taraf bir likidite havuzudur (LP).

MVP: tek market → **H100** (`H100-USD`). Program birden fazla marketi destekleyecek şekilde yazıldı.

---

## 2. Bileşenler

```
index-service (TS)  ──update_index──►  ┌──────────────────────────────┐
                                        │  gpu_perps (Anchor programı)  │
kullanıcı / frontend ─open/close/LP──►  │  Market · PriceIndex · Pozisyon│
                                        │  Vault (USDC) · LP mint        │
keeper (TS) ──crank_funding/liquidate─► └──────────────────────────────┘
```

---

## 3. Fiyat endeksi (bizim yöntemimiz)

Endeks zincir dışında hesaplanır, zincire sadece sonuç yazılır.

### 3.1 Hesaplama adımları (her 5 dakikada bir)

1. **Topla:** Her kaynak adaptöründen H100 için saatlik kira teklifleri alınır.
2. **Normalize et:** Hepsi "1 adet GPU, 1 saat, USD" birimine çevrilir
   (ör. 8'li node fiyatı ÷ 8). Birim çevrilemeyen teklif atılır.
3. **Aykırı değerleri at (MAD filtresi):**
   `med = medyan(fiyatlar)`, `MAD = medyan(|x − med|)`;
   `|x − med| > 3 × 1.4826 × MAD` olan teklifler atılır.
4. **Ağırlıklı medyan:** Kalan tekliflerin, kaynak ağırlıklarıyla ağırlıklı medyanı → `raw`.
   (Ağırlık varsayılanı 1; güvenilir/hacimli kaynağa daha yüksek verilebilir.)
5. **Yumuşatma (EMA):** `index = index_prev + α·(raw − index_prev)`,
   `α = 1 − 2^(−Δt / yarı_ömür)`, yarı ömür varsayılan **2 saat**.
6. **Adım sınırı:** Tek güncellemede endeks en fazla **%2** değişebilir
   (ani manipülasyona karşı ikinci savunma hattı).
7. **Dağılım (dispersion):** `(P75 − P25) / medyan` → baz puan olarak yayınlanır.
   Kaynaklar birbiriyle çok çelişiyorsa zincir bunu görür.

### 3.2 Zincire yazılan veri (`PriceIndex` hesabı)

| Alan | Anlamı |
|---|---|
| `price` | USD/GPU-saat × 10^6 (ör. 2,15 $ → 2_150_000) |
| `dispersion_bps` | Kaynaklar arası dağılım |
| `num_sources` | Filtreden geçen kaynak sayısı |
| `publish_ts` | Yayın zamanı (unix) |

### 3.3 Zincir üstü korumalar

- **Bayat veri:** `now − publish_ts > max_staleness_secs` (vars. **1800 sn**) ise
  yeni pozisyon açma, pozisyon büyütme ve LP çekme **durur**. Kapatma ve likidasyon da
  bayat fiyatla yapılmaz (fiyat tazelenene kadar bekler).
- **Kaynak sayısı:** `num_sources < min_sources` (vars. **2**; demo için 1'e çekilebilir)
  ise yeni pozisyon açılmaz.
- **Dağılım freni:** `dispersion_bps > max_dispersion_bps` (vars. **1500** = %15) ise
  yeni pozisyon açılmaz. Kapatmaya izin verilir.

---

## 4. Perp mekaniği

### 4.1 Birimler

- USDC: 6 ondalık. Fiyat: 6 ondalık.
- Pozisyon büyüklüğü **GPU-saat** cinsinden tutulur (`units`, 6 ondalık).
  Örn. 1.000 $'lık long @ 2,00 $ → 500 GPU-saat.

### 4.2 Pozisyon alanları

`side`, `units`, `entry_notional` (açılıştaki USD değeri), `collateral`,
`funding_snapshot` (açılıştaki birikmiş funding endeksi).

### 4.3 Kâr / zarar

- Long: `PnL = units × fiyat − entry_notional`
- Short: `PnL = entry_notional − units × fiyat`

Bu doğrusal yapı sayesinde havuz, tüm pozisyonları tek tek gezmeden
toplam açık pozisyondan (`long_units`, `long_notional` vb.) toplam PnL'i hesaplayabilir.

### 4.4 Ücretler (varsayılan)

| Ücret | Değer | Nereye gider |
|---|---|---|
| Açılış | **8 bps** (notional) | Havuz |
| Kapanış | **8 bps** (notional) | Havuz |
| Likidasyon | **100 bps** (notional), kalan teminatla sınırlı | Likidasyonu yapan keeper |

### 4.5 Kaldıraç ve teminat

- Maksimum kaldıraç: **5x** → başlangıç teminatı ≥ notional'ın %20'si.
- Bakım teminatı: **%6** (600 bps).
- Sağlık: `equity = collateral + PnL − birikmiş_funding`.
  `equity < notional_şimdi × %6` ise pozisyon likide edilebilir.
- Örnek: 200 $ teminat, 5x long @ 2,00 $ → likidasyon fiyatı ≈ 1,70 $ (≈ %15 düşüş).
- Likidasyonda keeper ödülünü aldıktan sonra pozisyonda kalan teminat havuza kalır.

### 4.6 Funding (bizim modelimiz: dengesizlik bazlı)

İşlemler endeks fiyatından yapıldığı için ayrı bir "perp fiyatı" yoktur.
Funding, **long ve short arasındaki dengesizliği** fiyatlar:

```
skew          = (long_notional − short_notional) / (long_notional + short_notional)   ∈ [−1, 1]
saatlik_oran  = funding_k × skew                       (funding_k vars. 1 bps/saat)
```

- `skew > 0` → long'lar öder, short'lar alır.
- Ödeme ve alma aynı oran üzerinden yapılır; kalabalık taraf daha büyük olduğu için
  aradaki fark **havuza** kalır. Havuz, dengesizlik riskini taşıdığı için bunu kazanır.
- Birikimli endeks: her `crank_funding` çağrısında
  `cum_long += oran × Δt`, `cum_short −= oran × Δt`.
  Pozisyonun borcu = `entry_notional × (cum_şimdi − cum_açılışta)`.
- Funding kapanışta / likidasyonda teminattan düşülür (pozitifse eklenir).

### 4.7 Havuzu koruyan limitler

- Her yönde toplam açık pozisyon ≤ havuz değerinin **%50**'si (`max_oi_per_side_bps`).
- LP çekimi, kalan havuz değerinin açık pozisyonları karşılamaya yetmesi şartına bağlıdır.

---

## 5. Likidite havuzu (LP)

- LP, USDC yatırır → LP token'ı alır.
- **Havuz değeri** = kasadaki USDC − trader teminatları − trader'ların toplam gerçekleşmemiş PnL'i.
- Pay fiyatı = havuz değeri / LP arzı. İlk yatırımda 1 LP = 1 USDC.
- Ücretlerin ve trader zararlarının tamamı havuza kalır; trader kârları havuzdan ödenir.

---

## 6. Hesaplar (PDA'lar)

| Hesap | Seeds |
|---|---|
| `Market` | `["market", symbol]` |
| `PriceIndex` | `["index", market]` |
| Kasa (USDC token hesabı) | `["vault", market]` |
| LP mint | `["lp_mint", market]` |
| `Position` | `["position", market, owner, side]` |

MVP sadeliği için her kullanıcının bir markette **her yönde tek pozisyonu** olur.

---

## 7. Talimatlar (instructions)

| Talimat | Kim çağırır | Ne yapar |
|---|---|---|
| `initialize_market` | admin | Market, endeks hesabı, kasa ve LP mint'i oluşturur |
| `update_params` / `set_paused` | admin | Parametre değiştirir / durdurur |
| `update_index` | endeks yetkilisi | Yeni endeks değerini yazar |
| `deposit_liquidity` / `withdraw_liquidity` | LP | Havuza para yatırır / çeker |
| `open_position` | trader | Teminat + kaldıraçla long/short açar |
| `add_collateral` | trader | Pozisyona teminat ekler |
| `close_position` | trader | Kapatır, kâr/zararı öder |
| `crank_funding` | herkes (keeper) | Funding'i günceller |
| `liquidate` | herkes (keeper) | Sağlıksız pozisyonu kapatır, ödül alır |

---

## 8. Bilinçli MVP kısıtları

- Kaynak adaptörlerinin gerçek API bağlantıları ekip tarafından doğrulanıp eklenecek;
  şimdilik `manual` (JSON dosyası) ve `simulated` (demo) kaynakları var.
- Endeks yetkilisi tek bir anahtar (güven varsayımı). Sonraki adım: birden çok
  yayıncı + zincir üstü medyan.
- Pozisyon kısmi kapatma / büyütme yok; aç-kapat var.
