/**
 * alertPolicy — keputusan PURE untuk satu pesan masuk (anak ⇄ orang tua).
 *
 * Dipisah dari messageAlerts.ts (yang menyentuh expo-notifications, AppState
 * dan audioManager) supaya aturan produk bisa dieksekusi di Node tanpa Metro:
 * `node scripts/verify-alert-policy.mjs`.
 *
 * ATURAN:
 *   1. App TERBUKA → tidak ada notifikasi OS sama sekali (tidak ada banner,
 *      tidak ada suara notifikasi). Suara pesan diputar oleh app yang terbuka.
 *   2. App di BACKGROUND → banner SENYAP (channel tanpa sound) + TTS profil
 *      suara pengirim. Satu bunyi saja, tidak pernah dobel.
 *   3. `notificationsEnabled === false` → banner tetap tampil, suara bungkam.
 *   4. Perangkat ANAK dengan Balasan Visual → tidak ada TTS (modal gambar).
 *      Flag ini di-mirror ke perangkat orang tua, jadi gerbangnya WAJIB
 *      memakai `childReceiver` — bukan flag itu sendiri.
 */

export type IncomingAlertInput = {
  /** AppState.currentState === 'active' */
  appActive: boolean;
  notificationsEnabled: boolean;
  /**
   * Status izin notifikasi OS (POST_NOTIFICATIONS Android 13+ / alert iOS).
   * Default `true` untuk kompatibilitas pemanggil lama; bila `false`,
   * notifikasi pesan masuk dibungkam (tanpa banner & tanpa suara notif),
   * sedangkan suara tombol AAC tetap berjalan normal di audioManager.
   */
  osPermissionGranted?: boolean;
  /** true bila perangkat INI milik anak. */
  childReceiver: boolean;
  visualRepliesEnabled: boolean;
};

export type IncomingAlertPlan = {
  /** Notifikasi OS (banner senyap). */
  showBanner: boolean;
  /** TTS dari app ini. */
  speak: boolean;
  reason: 'foreground' | 'background' | 'disabled' | 'permission-denied' | 'visual-reply';
};

export const planIncomingAlert = ({
  appActive,
  notificationsEnabled,
  osPermissionGranted = true,
  childReceiver,
  visualRepliesEnabled,
}: IncomingAlertInput): IncomingAlertPlan => {
  // (0) Izin notifikasi OS tidak diberikan: tidak ada banner & tidak ada suara notif.
  if (!osPermissionGranted) return { showBanner: false, speak: false, reason: 'permission-denied' };

  // (1) App terbuka: layar sudah menampilkan pesannya, jadi tidak ada banner.
  const showBanner = !appActive;

  // (3) Notifikasi dimatikan di pengaturan app: banner tetap, suara tidak.
  if (!notificationsEnabled) return { showBanner, speak: false, reason: 'disabled' };

  // (4) Anak mode Balasan Visual: tampilkan modal gambar besar BESERTA suara
  // (multimodal visual + audio agar pemahaman anak lebih optimal).
  if (childReceiver && visualRepliesEnabled) {
    return { showBanner, speak: true, reason: 'visual-reply' };
  }

  // (1)+(2) App terbuka → app bicara; background → banner senyap + TTS.
  return { showBanner, speak: true, reason: appActive ? 'foreground' : 'background' };
};
