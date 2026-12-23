Bu klasöre kendi gerçek maç ses kayıtlarınızı (.mp3 veya .wav) koyduğunuzda
uygulama Web Audio API sentezli sesler yerine otomatik olarak bu dosyaları oynatır.

Desteklenen dosya adları:
- whistle.mp3 (veya .wav)  -> Hakem düdüğü
- kick.mp3    (veya .wav)  -> Topa vuruş sesi
- goal.mp3    (veya .wav)  -> File hışırtısı + gol tezahüratı
- save.mp3    (veya .wav)  -> Eldiven darbesi + kurtarış tepkisi
- tick.mp3    (veya .wav)  -> Son 3 saniye sayaç tıkı
- ambience.mp3 (veya .wav) -> Kısık gece stadyumu ortam uğultusu

Not: Dosya yoksa hiçbir hata oluşmaz; yerleşik Web Audio API ses motoru devreye girer.
Yapılandırma için: client/src/lib/soundEngine.js
