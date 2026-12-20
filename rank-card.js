import sharp from 'sharp';

const escapeXml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;',
})[character]);
const format = (value) => value.toLocaleString('en-US');

async function avatarImage(url, x = 31, y = 30, size = 120) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(1200) });
    if (!response.ok) return '';
    const png = await sharp(Buffer.from(await response.arrayBuffer())).resize(size, size).png().toBuffer();
    return `<image x="${x}" y="${y}" width="${size}" height="${size}" clip-path="url(#avatar)" href="data:image/png;base64,${png.toString('base64')}"/>`;
  } catch {
    return '';
  }
}

export async function createLevelUpCard({ avatarUrl, oldLevel, newLevel }) {
  const avatar = await avatarImage(avatarUrl, 17, 15, 62);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="92">
    <defs><clipPath id="avatar"><circle cx="48" cy="46" r="31"/></clipPath></defs>
    <rect width="300" height="92" rx="14" fill="#20262b"/>
    <circle cx="48" cy="46" r="31" fill="#36434d"/>
    ${avatar}
    <g font-family="Segoe UI, Arial, sans-serif" font-weight="bold">
      <text x="99" y="41" font-size="28" fill="#f5f8fa">Level up!</text>
      <text x="99" y="71" font-size="22" fill="#59cfe9">${oldLevel} → ${newLevel}</text>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

export async function createRankCard({ name, avatarUrl, rank, level, remainingXp, nextLevelCost, nextRole }) {
  const avatar = await avatarImage(avatarUrl);
  const maxLevel = nextLevelCost === undefined;
  const progress = maxLevel ? 1 : remainingXp / nextLevelCost;
  const progressPercent = Math.min(100, Math.floor(progress * 100));
  const xpText = maxLevel ? 'MAX LEVEL' : `${format(remainingXp)} / ${format(nextLevelCost)} XP · ${progressPercent}%`;
  const nextText = maxLevel ? 'Maximum level reached' : `${format(nextLevelCost - remainingXp)} XP to Level ${level + 1}`;
  const nameCharacters = [...name];
  const displayName = nameCharacters.length > 23 ? `${nameCharacters.slice(0, 22).join('')}…` : name;
  const nextRoleName = nextRole
    ? [...nextRole.name].length > 42 ? `${[...nextRole.name].slice(0, 41).join('')}…` : nextRole.name
    : 'All level rewards unlocked';
  const nextRoleText = nextRole ? `${nextRoleName} · Level ${nextRole.level}` : nextRoleName;
  const barWidth = Math.max(0, Math.min(482, 482 * progress));
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="700" height="200" viewBox="0 0 700 200">
    <defs>
      <clipPath id="avatar"><circle cx="91" cy="90" r="60"/></clipPath>
      <clipPath id="xp-track"><rect x="176" y="108" width="482" height="22" rx="11"/></clipPath>
      <linearGradient id="xp-fill" x1="0" x2="1" y1="0" y2="0">
        <stop offset="0%" stop-color="#168cff"/><stop offset="100%" stop-color="#59cfe9"/>
      </linearGradient>
      <filter id="xp-glow" x="-20%" y="-50%" width="140%" height="200%">
        <feGaussianBlur stdDeviation="3" result="blur"/><feMerge><feMergeNode in="blur"/><feMergeNode in="SourceGraphic"/></feMerge>
      </filter>
    </defs>
    <rect width="700" height="200" rx="15" fill="#20262b"/>
    <rect x="11" y="11" width="678" height="178" rx="10" fill="#101419"/>
    <circle cx="91" cy="90" r="62" fill="#59cfe9"/>
    <circle cx="91" cy="90" r="60" fill="#333f4b"/>
    ${avatar}
    <g font-family="Segoe UI, Arial, sans-serif">
      <text x="536" y="53" text-anchor="end" fill="#f5f8fa" font-size="28" font-weight="bold"><tspan fill="#adb8c1" font-size="13">RANK </tspan>${rank === null ? '—' : `#${format(rank)}`}</text>
      <text x="658" y="53" text-anchor="end" fill="#59cfe9" font-size="28" font-weight="bold"><tspan font-size="13">LEVEL </tspan>${level}</text>
      <text x="176" y="96" fill="#f5f8fa" font-size="23" font-weight="bold">${escapeXml(displayName)}</text>
      <text x="658" y="96" text-anchor="end" fill="#e0e6eb" font-size="15">${xpText}</text>
      <rect x="176" y="108" width="482" height="22" rx="11" fill="#263441" stroke="#42566a" stroke-width="1"/>
      ${barWidth > 0 ? `<g clip-path="url(#xp-track)"><rect x="176" y="108" width="${barWidth}" height="22" rx="11" fill="url(#xp-fill)" filter="url(#xp-glow)"/><rect x="176" y="108" width="${barWidth}" height="8" rx="4" fill="#ffffff" opacity="0.16"/></g>` : ''}
      <text x="658" y="153" text-anchor="end" fill="#adb8c1" font-size="13">${nextText}</text>
      <text x="176" y="177" fill="#adb8c1" font-size="13"><tspan fill="#59cfe9" font-weight="bold">NEXT ROLE</tspan><tspan>  ${escapeXml(nextRoleText)}</tspan></text>
    </g>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
