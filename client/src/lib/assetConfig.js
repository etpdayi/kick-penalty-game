/**
 * Opsiyonel Özel Görsel Yapılandırma Katmanı
 *
 * /client/public/assets/ içine görsel koyduğunuzda otomatik algılanır:
 * - stands.jpg / stands.webp / stands.png : Kale arkasındaki tribün katmanı
 * - keeper_ready.png / keeper.png         : Kaleci bekleme pozu (şeffaf PNG)
 * - keeper_dive.png                       : Kaleci sağa dalış pozu (şeffaf PNG)
 * - shooter_ready.png                     : Futbolcu arkadan hazır pozu (şeffaf PNG)
 * - shooter_kick.png                      : Futbolcu şut vuruş pozu (şeffaf PNG)
 * - ball.png / ball.webp                  : Şeffaf arka planlı maç topu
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
  keeperReady: ['/assets/keeper_ready.png', '/assets/keeper.png', '/assets/keeper.webp'],
  keeperPrep: ['/assets/keeper_prep.png'],
  keeperDive: ['/assets/keeper_dive.png'],
  shooterReady: ['/assets/shooter_ready.png'],
  shooterRun: ['/assets/shooter_run.png'],
  shooterWindup: ['/assets/shooter_windup.png'],
  shooterKick: ['/assets/shooter_kick.png'],
  ball: ['/assets/ball.png', '/assets/ball.webp'],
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
  const [stands, keeperReady, keeperPrep, keeperDive, shooterReady, shooterRun, shooterWindup, shooterKick, ball] =
    await Promise.all([
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.stands),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.keeperReady),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.keeperPrep),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.keeperDive),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.shooterReady),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.shooterRun),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.shooterWindup),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.shooterKick),
      loadFirstAvailable(CUSTOM_ASSET_CANDIDATES.ball),
    ]);

  return { stands, keeperReady, keeperPrep, keeperDive, shooterReady, shooterRun, shooterWindup, shooterKick, ball };
}
