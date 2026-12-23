/**
 * Opsiyonel Özel Görsel Yapılandırma Katmanı
 *
 * /client/public/assets/ içine görsel koyduğunuzda otomatik algılanır:
 * - stands.jpg / stands.webp / stands.png : Kale arkasındaki tribün katmanı (21:9 önerilir)
 * - stadium.webp / stadium.png            : (eski ad) tribün katmanı olarak kullanılır
 * - ball.png / ball.webp                  : Şeffaf arka planlı maç topu
 * - keeper.png / keeper.webp              : Şeffaf arka planlı kaleci görseli
 * Dosya yoksa prosedürel çizime sessizce devam edilir.
 */
export const CUSTOM_ASSET_CANDIDATES = {
  stands: [
    '/assets/stands.jpg',
    '/assets/stands.webp',
    '/assets/stands.png',
    '/assets/stadium.webp',
    '/assets/stadium.png',
  ],
  ball: ['/assets/ball.png', '/assets/ball.webp'],
  keeper: ['/assets/keeper.png', '/assets/keeper.webp'],
};

function tryLoadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

async function loadFirstAvailable(urls) {
  for (const url of urls) {
    const img = await tryLoadImage(url);
    if (img && img.naturalWidth > 0) {
      return img;
    }
  }
  return null;
}

export async function loadOptionalAssets() {
  const [stands, ball, keeper] = await Promise.all([
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.stands),
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.ball),
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.keeper),
  ]);

  return { stands, ball, keeper };
}
