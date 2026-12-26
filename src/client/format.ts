const whole = new Intl.NumberFormat('id-ID', { maximumFractionDigits: 0 });
export const km2 = (n: number) => whole.format(n);
export const percent = (n: number) => `${whole.format(Math.abs(n) * 100)}%`;
export const minutes = (sec: number) => `${Math.max(1, Math.round(sec / 60))} mnt`;
export const clock = (sec: number) => { const m = Math.floor(sec / 60); return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}.${String(m % 60).padStart(2, '0')}`; };
/** Teks hitam di atas warna terang (kuning, hijau muda), putih di atas warna gelap. */
export const inkOn = (hex: string) => { const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.27 ? '#14181a' : '#fff'; };
