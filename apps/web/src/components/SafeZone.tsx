// What each platform's own UI covers on a 1080 × 1920 video, shaded over the picture in a detail view so a member can see where text and the product are safe.

/** Pixels covered by the platform's UI on a 1080 × 1920 video. TikTok: the tabs at the top, the like, comment and share buttons on the right, the account, caption and sound at
 * the foot, and a margin on the left (TikTok's in-feed ad template as traced by AdKit, "TikTok safe zones", and Manypixels, "TikTok ad specs": 240 top, 660 bottom, 120 each side; Revid's checker
 * is looser at 220 and 480; all third-party figures, none from TikTok's own help pages). Reels: Meta's Reels ads guidance of 14% at the top,
 * 35% at the bottom and 6% on each side (Hopper HQ, "Instagram Reel Size in 2026"; Socialync, "Instagram Reels safe zone"), the right side widened to 120 for the button column as
 * Revid's checker does. Shorts: Google's vertical video ad template, a rectangle from x48 to x888 and y288 to y1248 (Socialync, "YouTube Shorts safe zone"; AdKit, "YouTube Shorts Ad
 * Safe Zones"; Revid, "YouTube Shorts safe zone"). The platforms publish these for ads; organic posts are close, not exact. */
export const SAFE_ZONES = {
  tiktok: { name: 'TikTok', top: 240, right: 120, bottom: 660, left: 120, labels: ['Thanh tab', 'Tên tài khoản, chú thích, nhạc', 'Nút thích, bình luận, chia sẻ'] },
  reels: { name: 'Reels', top: 270, right: 120, bottom: 670, left: 65, labels: ['Tiêu đề Reels', 'Tên tài khoản, chú thích, nhạc', 'Nút thích, bình luận, chia sẻ'] },
  shorts: { name: 'Shorts', top: 288, right: 192, bottom: 672, left: 48, labels: ['Tìm kiếm, menu', 'Tên kênh, đăng ký, tiêu đề', 'Nút thích, bình luận, chia sẻ'] },
} as const;

export type SafePlatform = keyof typeof SAFE_ZONES;

/** A video within 2% of 9:16. */
export const isNineSixteen = (w: number, h: number) => w > 0 && h > 0 && Math.abs(w / h / (9 / 16) - 1) <= 0.02;

/** The platform's covered areas shaded over a 9:16 video, the safe frame dashed. The SVG's 1080 × 1920 box scales and centres as the video does under
 * object-fit: contain, so it sits on the picture at any player size with nothing measured. */
export function SafeZone({ platform }: { platform: SafePlatform }) {
  const { name, top, right, bottom, left, labels } = SAFE_ZONES[platform];
  const [w, h] = [1080 - left - right, 1920 - top - bottom];
  return (
    <svg className="safe-zone" viewBox="0 0 1080 1920" preserveAspectRatio="xMidYMid meet" role="img" aria-label={`Vùng an toàn ${name}: giữ chữ và sản phẩm trong khung nét đứt`}>
      <path d={`M0 0H1080V1920H0Z M${left} ${top}v${h}h${w}v-${h}Z`} fillRule="evenodd" fill="rgb(0 0 0 / 0.5)" />
      <rect x={left} y={top} width={w} height={h} fill="none" stroke="#fff" strokeWidth="4" strokeDasharray="24 16" />
      <g fill="#fff" fontSize="40" fontWeight="600" textAnchor="middle" dominantBaseline="middle">
        <text x={540} y={top / 2}>
          {labels[0]}
        </text>
        <text x={540} y={1920 - bottom / 2}>
          {labels[1]}
        </text>
        <text transform={`translate(${1080 - right / 2} ${top + h / 2}) rotate(90)`}>{labels[2]}</text>
      </g>
    </svg>
  );
}

/** The detail view's row, the same as Xem lặp: off, or one platform at a time. */
export function SafeZoneRow({ value, onChange }: { value: SafePlatform | null; onChange: (v: SafePlatform | null) => void }) {
  return (
    <div className="repeat-preview">
      <span aria-hidden="true">Vùng an toàn</span>
      <div className="segmented preset-chips" role="group" aria-label="Vùng an toàn">
        <button type="button" aria-pressed={value === null} onClick={() => onChange(null)}>
          Tắt
        </button>
        {(Object.keys(SAFE_ZONES) as SafePlatform[]).map((p) => (
          <button key={p} type="button" aria-pressed={value === p} onClick={() => onChange(p)}>
            {SAFE_ZONES[p].name}
          </button>
        ))}
      </div>
    </div>
  );
}
