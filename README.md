# Kick Penaltı Stadyumu — Canlı Yayın Penaltı Oyunu

**Resmi Kick API / Webhook** entegrasyonlu, **gece stadyumu ve modern TV spor yayını** tarzında, **sunucu-otoriter (server-authoritative)** gerçek zamanlı penaltı oyunu.

- **Frontend (`/client`)**: React + Vite (Vercel'e deploy edilir)
- **Backend (`/server`)**: Node.js + Express + Socket.IO (Render'a deploy edilir)

---

## Özellikler

- **İki Ayrı Ekran**:
  - `/` veya `/display`: **OBS Browser Source** uyumlu canlı yayın ekranı (`1280×720` ve `1920×1080` çözünürlüklerde kaydırma çubuğu olmadan tam oturur).
  - `/?transparent=1` veya `/display?transparent=1`: OBS şeffaf overlay modu (gökyüzü, projektörler, tribünler ve `/panel` kısayolu gizlenir).
  - `/panel`: Yayıncının 2. monitörden veya telefondan kullanacağı `PANEL_SECRET` korumalı gizli kaleci kontrol paneli (büyük dokunmatik `1–6` butonları, klavye kısayolları `1–6` ve `Enter`, `"SEÇİM KİLİTLENDİ"` gizlilik kalkanı).
- **Tam Sunucu Güvenliği**:
  - `keeperChoice` yalnızca sunucu belleğinde tutulur; sonuç anına (`RESOLVING`) kadar yayın ekranına **asla gönderilmez**.
  - Tüm panel aksiyonları `PANEL_SECRET` ile korunur; CORS yalnızca `CLIENT_ORIGIN` adresine izin verir.
  - Resmi Kick Webhook **RSA-SHA256** imza doğrulaması (`Kick-Event-Message-Id`, `Kick-Event-Message-Timestamp`, `Kick-Event-Signature`), replay koruması ve son 200 mesaj ID'si için tekrar (dedup) koruması içerir.
- **Gerçekçi Gece Stadyumu & Ses Motoru**:
  - Yüksek çözünürlüklü 2.5D perspektif HTML5 Canvas, spring-mass file fiziği, dönen maç topu, eklemli kaleci dalış animasyonları, kamera yakınlaşması, kısa temas ağır çekimi ve ekran sarsıntısı.
  - Harici dosya gerektirmeyen Web Audio API maç sesleri (ortam uğultusu, çift tonlu hakem düdüğü, şut darbesi, file hışırtısı + tribün tezahüratı, eldiven kurtarışı, son 3 sn sayaç tıkı).

---

## 1. Yerel Kurulum ve Çalıştırma

> **Gereksinim:** Node.js `>= 18.0.0` ve `npm`

### Backend (`/server`)
```bash
cd server
cp .env.example .env
# .env içindeki PANEL_SECRET değerini güçlü bir şifreyle değiştirin
npm install
npm run dev
```
Sunucu varsayılan olarak `http://localhost:3001` adresinde çalışır. Sağlık kontrolü: `http://localhost:3001/health`

### Frontend (`/client`)
Yeni bir terminalde:
```bash
cd client
cp .env.example .env
# VITE_SOCKET_URL=http://localhost:3001 olduğundan emin olun
npm install
npm run dev
```
- Yayın ekranı: `http://localhost:5173/`
- OBS şeffaf mod: `http://localhost:5173/?transparent=1`
- Yayıncı kontrol paneli: `http://localhost:5173/panel`

> **Webhook Olmadan Test:** `/panel` sayfasındaki **Test / Simülasyon Modu** bölümünden sahte kullanıcı adı girip **"Sahte join"** ve **`1–6`** şut butonlarıyla tüm oyun akışını anında deneyebilirsiniz.

---

## 2. Render Deploy Ayarları (Backend — `/server`)

1. [Render](https://render.com) üzerinde **New → Web Service** seçip bu repoyu bağlayın.
2. Servis ayarlarını şu şekilde yapın:
   - **Root Directory:** `server`
   - **Runtime:** `Node`
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path:** `/health`
3. **Environment Variables** bölümüne aşağıdaki değişkenleri ekleyin:

| Değişken | Örnek Değer | Açıklama |
| --- | --- | --- |
| `PANEL_SECRET` | `cok-guclu-rastgele-sifre` | `/panel` girişi ve yayıncı aksiyonları için zorunlu şifre |
| `CLIENT_ORIGIN` | `https://uygulamaniz.vercel.app` | Vercel canlı domaininiz (birden fazla ise virgülle ayırın) |
| `KICK_CHANNEL` | `pristagna` | Dinlenecek Kick kanal slug'ı |
| `ALLOW_UNVERIFIED_WEBHOOKS` | `false` | Canlı ortamda **kesinlikle `false`** olmalıdır |
| `KICK_PUBLIC_KEY_URL` | `https://api.kick.com/public/v1/public-key` | Resmi Kick RSA public key adresi |
| `KICK_CLIENT_ID` | *(opsiyonel)* | Kick Developer uygulaması Client ID |
| `KICK_CLIENT_SECRET` | *(opsiyonel)* | Kick Developer uygulaması Client Secret |

Deploy tamamlandığında Render URL'inizi (`https://<RENDER_URL>`) not alın.

---

## 3. Vercel Deploy Ayarları (Frontend — `/client`)

1. [Vercel](https://vercel.com) üzerinde **Add New → Project** seçip bu repoyu bağlayın.
2. Proje ayarları:
   - **Root Directory:** `client`
   - **Framework Preset:** `Vite`
   - **Build Command:** `npm run build`
   - **Output Directory:** `dist`
3. **Environment Variables** bölümüne ekleyin:
   - `VITE_SOCKET_URL` = `https://<RENDER_URL>` (sonda `/` olmadan)
4. `/client/vercel.json` içindeki SPA rewrite kuralı sayesinde `/panel` ve `/display` rotaları yenilendiğinde 404 vermez.
5. Deploy sonrası oluşan Vercel adresini (`https://<VERCEL_DOMAIN>`) Render tarafındaki `CLIENT_ORIGIN` değişkenine eklemeyi unutmayın.

---

## 4. Resmi Kick Developer Console Webhook Kurulumu

1. [Kick Developer Console](https://dev.kick.com) üzerinden uygulamanızı açın veya yeni bir uygulama oluşturun.
2. **Webhook URL** alanına Render backend adresinizi girin:
   ```text
   https://<RENDER_URL>/webhooks/kick
   ```
3. **Events / Subscriptions** bölümünden şu olaya abone olun:
   - `chat.message.sent`
4. Sunucu gelen her webhook isteğinde:
   - Ham istek gövdesini (`rawBody`) JSON parse etmeden önce saklar,
   - `Kick-Event-Message-Id`, `Kick-Event-Message-Timestamp` ve `Kick-Event-Signature` başlıklarını `https://api.kick.com/public/v1/public-key` adresinden aldığı resmi RSA public key ile (`RSA-SHA256`) doğrular,
   - Geçersiz imzaları `401`/`403` ile reddeder,
   - Geçerli isteklerde Kick'e hızlıca `200 OK` döndürür ve son 200 mesaj ID'sini tutarak tekrar eden teslimatları engeller.

---

## 5. OBS Studio Kurulumu

1. OBS içinde **Kaynaklar → Tarayıcı (Browser Source)** ekleyin.
2. **URL**:
   - Tam gece stadyumu için: `https://<VERCEL_DOMAIN>/`
   - Şeffaf arka plan (overlay) için: `https://<VERCEL_DOMAIN>/?transparent=1`
3. **Genişlik / Yükseklik:** `1920 × 1080` veya `1280 × 720`.
4. Sesleri OBS üzerinden duymak isterseniz Browser Source ayarlarında **"OBS üzerinden sesi kontrol et"** seçeneğini açıp tarayıcı etkileşimiyle üst sağdaki **"Ses Kapalı"** butonuna bir kez tıklayın.

---

## 6. İsteğe Bağlı Özel Görsel ve Ses Ekleme

Uygulama harici dosya olmadan eksiksiz çalışır; ancak isterseniz kendi gerçekçi görsellerinizi veya ses kayıtlarınızı kolayca devreye alabilirsiniz:

### Özel Görseller (`/client/public/assets/`)
Aşağıdaki dosya adlarıyla görsel eklediğinizde prosedürel çizim yerine otomatik olarak sizin görselleriniz kullanılır:
- `stadium.webp` (veya `stadium.png`) — 16:9 gece stadyumu arka planı
- `ball.png` (veya `ball.webp`) — Şeffaf arka planlı maç topu
- `keeper.png` (veya `keeper.webp`) — Şeffaf arka planlı kaleci

### Özel Ses Efektleri (`/client/public/sfx/`)
Aşağıdaki dosya adlarıyla `.mp3` veya `.wav` kayıtları eklediğinizde Web Audio sentez sesi yerine gerçek kayıtlarınız çalınır:
- `whistle.mp3` — Hakem düdüğü
- `kick.mp3` — Topa vuruş sesi
- `goal.mp3` — File hışırtısı + gol tezahüratı
- `save.mp3` — Eldiven kurtarışı + tribün tepkisi
- `tick.mp3` — Son 3 saniye sayaç tıkı
- `ambience.mp3` — Kısık stadyum ortam uğultusu
