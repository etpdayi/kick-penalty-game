/**
 * Opsiyonel Özel Görsel Yapılandırma Katmanı
 *
 * /client/public/assets/ içine kendi yüksek çözünürlüklü PNG/WebP görsellerinizi
 * koyduğunuzda otomatik olarak algılanır ve prosedürel sahne yerine kullanılır.
 * Dosyalar mevcut değilse sessizce prosedürel çizime devam edilir.
 */
export const CUSTOM_ASSET_CANDIDATES = {
  stadium: ['/assets/stadium.webp', '/assets/stadium.png'],
  ball: ['/assets/ball.png', '/assets/ball.webp'],
  keeper: ['/assets/keeper.png', '/assets/keeper.webp'],
};

function tryLoadImage(url) {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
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
  const [stadium, ball, keeper] = await Promise.all([
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.stadium),
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.ball),
    loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.keeper),
  ]);

  return { stadium, ball, keeper };
}
