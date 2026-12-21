// Player avatars: the characters, how they are drawn, and the avatar maker.
//
// An avatar is stored as a small object of numbers, one per part:
//   { k: character, c: colour, h: hair, hc: hair colour,
//     e: eyes, m: mouth, x: extra (hat or accessory), b: background }
// These short keys are saved in the database and in the browser,
// so keep them as they are.

import { luminance, shade } from './colors.js';
import { $ } from './util.js';

// ---------- Colour palettes (8 colours each) ----------

const SKIN_TONES   = ['#FDE2CF', '#F6CBA5', '#E8B48A', '#D29A6B', '#B57A4F', '#8D5A3B', '#6B4129', '#4A2C1C'];
const FUR          = ['#F4A64A', '#E8D5B5', '#9C9C9C', '#3B3B3B', '#FFFFFF', '#8B5A2B', '#C68E5A', '#F2C14E'];
const VEGETABLE    = ['#5FAD56', '#3F8F3A', '#7BC86C', '#2E6B2A', '#A3D977', '#4C9A6A', '#E85D75', '#F28C28'];
const FROG_GREENS  = ['#7BC86C', '#5FAD56', '#3F8F3A', '#A3D977', '#4FC3A1', '#F2C14E', '#E85D75', '#5B8DEF'];
const METAL        = ['#C9D1D9', '#8FA3B5', '#5B8DEF', '#FF8854', '#7BD389', '#F2C14E', '#B39DDB', '#4A4A4A'];
const GHOST_TINTS  = ['#FFFFFF', '#E8F0FF', '#D9F5E5', '#FDE7F0', '#FFF4C2', '#E0D4FF', '#CCE6FF', '#BFBFBF'];
const ALIEN_SKIN   = ['#9BE15D', '#7BD389', '#B39DDB', '#5B8DEF', '#FF8FAB', '#4FC3A1', '#F2C14E', '#C9D1D9'];
const CHEESE       = ['#F7D35C', '#F2C14E', '#FFE08A', '#F5B942', '#FFD27F', '#EBC046', '#FFE9A8', '#F0A830'];
const PONY         = ['#FFFFFF', '#FFD1E8', '#E3D5FF', '#CCE6FF', '#D9F5E5', '#FFF1B8', '#C9C9C9', '#3B3B3B'];
const ICING        = ['#FF8FAB', '#7B4A2E', '#FFFFFF', '#8FD3FF', '#9BE3B5', '#FFE066', '#C9B6FF', '#E0245E'];
const FOX_FUR      = ['#F28C28', '#D9541E', '#B5462E', '#C9C9C9', '#FFFFFF', '#8B5A2B', '#E8B48A', '#3B3B3B'];
const PENGUIN      = ['#1E1E28', '#2C3E66', '#4A4A4A', '#3399FF', '#6B4129', '#5B8DEF', '#7B4A9E', '#2E6B2A'];
const HAIR_COLOURS = ['#2B1B12', '#5A3A22', '#8B5A2B', '#D9A441', '#F2D27A', '#B5462E', '#9C9C9C', '#FF8FAB'];
const BACKGROUNDS  = ['#BBD9FA', '#FFD8C2', '#CDEFD8', '#E3D5FF', '#FFD1DC', '#FFF1B8', '#F2F3F4', '#000050'];

// ---------- Hair styles (people only), drawn in the hair colour ----------

const HAIR_BEHIND_HEAD = {
  2: '<path d="M11 36Q10 13 32 13Q54 13 53 36V56Q46 52 44 40H20Q18 52 11 56Z"/>', // long hair
};

const HAIR_ON_HEAD = [
  '', // 0 none
  '<path d="M13 34Q12 15 32 15Q52 15 51 34Q46 22 32 23Q18 22 13 34Z"/>', // 1 short
  '<path d="M14 31Q16 15 32 15Q48 15 50 31Q40 21 28 24Q20 26 14 31Z"/>', // 2 long (fringe)
  [[15, 30], [18, 22], [25, 17], [32, 15], [39, 17], [46, 22], [49, 30]]
    .map(([x, y]) => `<circle cx="${x}" cy="${y}" r="6"/>`).join(''), // 3 curly
  '<path d="M13 34Q12 15 32 15Q52 15 51 34Q46 22 32 23Q18 22 13 34Z"/><circle cx="32" cy="11" r="7"/>', // 4 bun
  '<path d="M27 24L28 5L32 12L36 4L37 24Z"/>', // 5 mohawk
  '<path d="M12 40Q10 14 32 14Q54 14 52 40Q49 30 47 22Q36 28 18 24Q15 30 12 40Z"/>', // 6 side part
];

// ---------- Characters ----------
//
// Each character draws its own head and body in a 64 x 64 box. The shared
// eyes, mouths and extras are then placed on top:
//   faceAt   [x, y, scale] where the eyes and glasses go
//   mouthAt  [x, y, scale] where the mouth goes (defaults to just under the eyes);
//            animals with a nose or beak set this so the mouth sits below it
//   hatShift how far to move hats down (positive) or up (negative)
//   ink      fixed colour for eyes and mouth; otherwise picked by contrast
//   draw(colour, darker, lighter, avatar) returns the SVG for the character

export const CHARACTERS = [
  {
    label: 'Person', palette: SKIN_TONES, faceAt: [32, 37, 0.82], hatShift: 2,
    draw: (c, dark, light, avatar) => {
      const hair = HAIR_COLOURS[avatar.hc];
      return `<g fill="${hair}">${HAIR_BEHIND_HEAD[avatar.h] || ''}</g>`
        + `<circle cx="13" cy="37" r="4.5" fill="${c}"/><circle cx="51" cy="37" r="4.5" fill="${c}"/>`
        + `<circle cx="32" cy="36" r="19" fill="${c}"/>`
        + `<g fill="${hair}">${HAIR_ON_HEAD[avatar.h]}</g>`;
    },
  },
  {
    label: 'Cat', palette: FUR, faceAt: [32, 36, 0.8], mouthAt: [32, 45.5, 0.65], hatShift: 2,
    draw: (c, dark) => `<path d="M13 28L15 7L29 17ZM51 28L49 7L35 17Z" fill="${c}"/>`
      + '<path d="M16.5 23L17.5 12L25 17.5ZM47.5 23L46.5 12L39 17.5Z" fill="#FF9FB2"/>'
      + `<circle cx="32" cy="36" r="20" fill="${c}"/>`
      + '<path d="M29.5 38.5h5l-2.5 3z" fill="#FF6F91"/>'
      + `<path d="M8 37h11M8 42l11-2M56 37H45M56 42l-11-2" stroke="${dark}" stroke-width="1.5" stroke-linecap="round"/>`,
  },
  {
    label: 'Dog', palette: FUR, faceAt: [32, 35, 0.8], mouthAt: [32, 46.5, 0.62], hatShift: 3,
    draw: (c, dark, light) => `<ellipse cx="14" cy="34" rx="7" ry="14" fill="${dark}" transform="rotate(18 14 34)"/>`
      + `<ellipse cx="50" cy="34" rx="7" ry="14" fill="${dark}" transform="rotate(-18 50 34)"/>`
      + `<circle cx="32" cy="35" r="19" fill="${c}"/>`
      + `<ellipse cx="32" cy="43" rx="10" ry="7" fill="${light}"/>`
      + '<ellipse cx="32" cy="39" rx="4" ry="3" fill="#2B1B12"/>',
  },
  {
    label: 'Cucumber', palette: VEGETABLE, faceAt: [32, 30, 0.72], hatShift: -6,
    draw: (c, dark) => `<path d="M17 40l-8 6M47 40l8 6M26 60l-2 3M38 60l2 3" stroke="${dark}" stroke-width="3" stroke-linecap="round"/>`
      + `<rect x="17" y="7" width="30" height="54" rx="15" fill="${c}"/>`
      + `<path d="M24 15v38M40 15v38" stroke="${dark}" stroke-width="2" opacity=".45"/>`
      + [[21, 20], [43, 24], [22, 46], [42, 50], [32, 55]].map(([x, y]) => `<circle cx="${x}" cy="${y}" r="1.4" fill="${dark}"/>`).join('')
      + '<rect x="29" y="3" width="6" height="6" rx="2" fill="#3F7F2A"/>',
  },
  {
    label: 'Frog', palette: FROG_GREENS, faceAt: [32, 30, 1], hatShift: 2,
    draw: (c) => `<circle cx="24" cy="25" r="9" fill="${c}"/><circle cx="40" cy="25" r="9" fill="${c}"/>`
      + `<ellipse cx="32" cy="40" rx="23" ry="16" fill="${c}"/>`
      + '<circle cx="16" cy="43" r="3" fill="#FF9FB2" opacity=".7"/><circle cx="48" cy="43" r="3" fill="#FF9FB2" opacity=".7"/>',
  },
  {
    label: 'Robot', palette: METAL, faceAt: [32, 35, 0.8], hatShift: 2,
    draw: (c, dark, light) => `<path d="M32 16V8" stroke="${dark}" stroke-width="3"/><circle cx="32" cy="7" r="3.5" fill="#FF8854"/>`
      + `<rect x="9" y="29" width="7" height="13" rx="2" fill="${dark}"/><rect x="48" y="29" width="7" height="13" rx="2" fill="${dark}"/>`
      + `<rect x="14" y="16" width="36" height="38" rx="8" fill="${c}"/>`
      + `<rect x="19" y="24" width="26" height="24" rx="5" fill="${light}" opacity=".6"/>`,
  },
  {
    label: 'Ghost', palette: GHOST_TINTS, faceAt: [32, 30, 0.85], hatShift: -3,
    draw: (c, dark) => `<path d="M13 58V30Q13 10 32 10Q51 10 51 30V58L44.6 52L38.2 58L32 52L25.8 58L19.4 52Z" fill="${c}" stroke="${dark}" stroke-width="1.5"/>`
      + '<circle cx="20" cy="37" r="3" fill="#FF9FB2" opacity=".6"/><circle cx="44" cy="37" r="3" fill="#FF9FB2" opacity=".6"/>',
  },
  {
    label: 'Bear', palette: FUR, faceAt: [32, 36, 0.8], mouthAt: [32, 47.5, 0.58], hatShift: 2,
    draw: (c, dark, light) => `<circle cx="16" cy="20" r="8" fill="${c}"/><circle cx="48" cy="20" r="8" fill="${c}"/>`
      + `<circle cx="16" cy="20" r="4" fill="${dark}"/><circle cx="48" cy="20" r="4" fill="${dark}"/>`
      + `<circle cx="32" cy="37" r="20" fill="${c}"/>`
      + `<ellipse cx="32" cy="45" rx="9" ry="6.5" fill="${light}"/>`
      + '<ellipse cx="32" cy="41.5" rx="3.5" ry="2.5" fill="#2B1B12"/>',
  },
  {
    label: 'Alien', palette: ALIEN_SKIN, faceAt: [32, 35, 0.9], hatShift: 1,
    draw: (c, dark) => `<path d="M24 18L18 6M40 18L46 6" stroke="${dark}" stroke-width="2.5" stroke-linecap="round"/>`
      + `<circle cx="18" cy="6" r="3" fill="${dark}"/><circle cx="46" cy="6" r="3" fill="${dark}"/>`
      + `<ellipse cx="32" cy="36" rx="18" ry="21" fill="${c}"/>`,
  },
  {
    label: 'Pizza', palette: CHEESE, faceAt: [32, 31, 0.62], hatShift: -7, ink: '#1E1E28',
    draw: (c, dark) => `<path d="M11 15Q32 5 53 15L32 60Z" fill="${c}" stroke="${dark}" stroke-width="1.5" stroke-linejoin="round"/>`
      + '<path d="M10 15Q32 3 54 15" stroke="#C68E5A" stroke-width="8" stroke-linecap="round" fill="none"/>'
      + '<path d="M14 13Q32 5 50 13" stroke="#E0A96D" stroke-width="3" stroke-linecap="round" fill="none"/>'
      + [[19, 22, 4], [45, 22, 4], [32, 48, 4.5]].map(([x, y, r]) => `<circle cx="${x}" cy="${y}" r="${r}" fill="#C8102E"/><circle cx="${x - 1}" cy="${y - 1}" r="1.2" fill="#E85D75"/>`).join('')
      + '<circle cx="25" cy="42" r="1.3" fill="#3F8F3A"/><circle cx="39" cy="38" r="1.3" fill="#3F8F3A"/>',
  },
  {
    label: 'Unicorn', palette: PONY, faceAt: [32, 36, 0.78], mouthAt: [32, 51, 0.5], hatShift: -1,
    draw: (c, dark, light) => '<circle cx="15" cy="27" r="6" fill="#FF8FAB"/><circle cx="12" cy="37" r="6" fill="#C9B6FF"/>'
      + '<circle cx="14" cy="47" r="6" fill="#8FD3FF"/><circle cx="18" cy="19" r="5" fill="#FFE066"/>'
      + `<path d="M19 22L21 9L28 17ZM45 22L43 9L36 17Z" fill="${c}" stroke="${dark}" stroke-width="1"/>`
      + `<circle cx="32" cy="37" r="19" fill="${c}"/>`
      + '<path d="M28.5 19L32 1L35.5 19Z" fill="#F2C14E" stroke="#C99A1E" stroke-width="1"/>'
      + '<path d="M29.5 14l5-2M30.5 9l3.5-1.5" stroke="#C99A1E" stroke-width="1.2"/>'
      + `<ellipse cx="32" cy="48" rx="10" ry="7" fill="${light}"/>`
      + `<circle cx="28.5" cy="45.5" r="1.2" fill="${dark}"/><circle cx="35.5" cy="45.5" r="1.2" fill="${dark}"/>`
      + '<circle cx="20" cy="42" r="2.6" fill="#FF8FAB" opacity=".6"/><circle cx="44" cy="42" r="2.6" fill="#FF8FAB" opacity=".6"/>',
  },
  {
    label: 'Donut', palette: ICING, faceAt: [32, 41, 0.6], hatShift: -4,
    // The hole shows the avatar's background colour
    draw: (c, dark, light, avatar) => '<circle cx="32" cy="34" r="24" fill="#E0A96D"/>'
      + `<path d="M10 32Q12 12 32 11Q52 12 54 32Q52 40 46 38Q42 44 36 41Q30 46 24 41Q18 45 14 39Q9 39 10 32Z" fill="${c}"/>`
      + `<ellipse cx="32" cy="23" rx="6" ry="4" fill="${BACKGROUNDS[avatar.b]}" stroke="#C68E5A" stroke-width="1.5"/>`
      + [[18, 24, 30, '#FF5C8A'], [45, 22, -20, '#3399FF'], [22, 33, 60, '#FFE066'], [42, 32, 10, '#7BD389'], [33, 14, 80, '#FFFFFF'], [14, 30, -40, '#C9B6FF']]
        .map(([x, y, angle, fill]) => `<rect x="${x}" y="${y}" width="5" height="2" rx="1" fill="${fill}" transform="rotate(${angle} ${x} ${y})"/>`).join(''),
  },
  {
    label: 'Cactus', palette: VEGETABLE, faceAt: [32, 28, 0.6], hatShift: -4, ink: '#1E1E28',
    draw: (c, dark) => `<path d="M23 36H14V24M41 30H50V19" stroke="${c}" stroke-width="7" stroke-linecap="round" stroke-linejoin="round" fill="none"/>`
      + `<rect x="22" y="9" width="20" height="46" rx="10" fill="${c}"/>`
      + `<path d="M27 14v36M37 14v36" stroke="${dark}" stroke-width="1.2" opacity=".5"/>`
      + [[24, 40], [40, 44], [25, 18], [40, 20], [14, 28], [50, 23]].map(([x, y]) => `<path d="M${x} ${y}l-2-1.5M${x} ${y}l2-1.5" stroke="#FFF7D6" stroke-width="1" stroke-linecap="round"/>`).join('')
      + '<circle cx="32" cy="9" r="3.5" fill="#FF8FAB"/>'
      + '<path d="M17 52H47L44 62H20Z" fill="#C8553D"/><rect x="15" y="50" width="34" height="5" rx="2" fill="#A8432F"/>',
  },
  {
    label: 'Fox', palette: FOX_FUR, faceAt: [32, 36, 0.78], mouthAt: [32, 51, 0.5], hatShift: 3,
    draw: (c) => `<path d="M11 31L14 6L29 19ZM53 31L50 6L35 19Z" fill="${c}"/>`
      + '<path d="M15 25L17 12L25 19ZM49 25L47 12L39 19Z" fill="#3B2A20"/>'
      + `<path d="M9 30Q32 14 55 30Q50 52 32 57Q14 52 9 30Z" fill="${c}"/>`
      + '<path d="M9 30Q20 40 32 57Q14 52 9 30ZM55 30Q44 40 32 57Q50 52 55 30Z" fill="#FFFFFF"/>'
      + '<ellipse cx="32" cy="45.5" rx="3.2" ry="2.4" fill="#1E1E28"/>',
  },
  {
    label: 'Penguin', palette: PENGUIN, faceAt: [32, 32, 0.72], mouthAt: [32, 46, 0.55], hatShift: 2, ink: '#1E1E28',
    draw: (c) => `<ellipse cx="13" cy="42" rx="5" ry="11" fill="${c}" transform="rotate(20 13 42)"/>`
      + `<ellipse cx="51" cy="42" rx="5" ry="11" fill="${c}" transform="rotate(-20 51 42)"/>`
      + `<ellipse cx="32" cy="36" rx="20" ry="24" fill="${c}"/>`
      + '<path d="M32 18Q46 18 46 34Q46 54 32 56Q18 54 18 34Q18 18 32 18Z" fill="#FFFFFF"/>'
      + '<path d="M27.5 35h9l-4.5 5z" fill="#F28C28"/>'
      + '<ellipse cx="25" cy="59" rx="5" ry="2.5" fill="#F28C28"/><ellipse cx="39" cy="59" rx="5" ry="2.5" fill="#F28C28"/>',
  },
];

// ---------- Parts and how many choices each has ----------

/** The avatar maker shows one row per part, in this order. */
export const AVATAR_PARTS = [
  { key: 'k',  label: 'Character',   count: CHARACTERS.length },
  { key: 'c',  label: 'Colour',      count: 8 },
  { key: 'h',  label: 'Hair',        count: HAIR_ON_HEAD.length },
  { key: 'hc', label: 'Hair colour', count: HAIR_COLOURS.length },
  { key: 'e',  label: 'Eyes',        count: 6 },
  { key: 'm',  label: 'Mouth',       count: 6 },
  { key: 'x',  label: 'Extra',       count: 10 },
  { key: 'b',  label: 'Background',  count: BACKGROUNDS.length },
];

const PERSON = 0;

/**
 * Returns a valid avatar from any stored value. Avatars come from other
 * players, and their numbers index straight into the drawing lists,
 * so anything out of range becomes 0.
 */
export function normalizeAvatar(stored) {
  const avatar = {};
  for (const { key, count } of AVATAR_PARTS) {
    const value = Math.floor(+(stored?.[key]));
    avatar[key] = value >= 0 && value < count ? value : 0;
  }
  return avatar;
}

/** A random avatar. Most get no extra, so hats stay a bit special. */
export function randomAvatar() {
  const avatar = {};
  for (const { key, count } of AVATAR_PARTS) {
    avatar[key] = key === 'x' && Math.random() < 0.4 ? 0 : Math.floor(Math.random() * count);
  }
  return avatar;
}

// ---------- Drawing ----------

/** Returns the avatar as an SVG string. `className` sets its size (see css/avatars.css). */
export function avatarSvg(stored, className = 'av') {
  const avatar = normalizeAvatar(stored);
  const character = CHARACTERS[avatar.k];
  const color = character.palette[avatar.c];
  const darker = shade(color, -0.28);
  const lighter = shade(color, 0.45);
  const ink = character.ink || (luminance(color) < 0.06 ? '#FFFFFF' : '#1E1E28');
  const line = (width) => `stroke="${ink}" stroke-width="${width}" fill="none" stroke-linecap="round"`;
  const heart = (dx) => `<path transform="translate(${dx} 0)" d="M24 34c-3-2-5.5-4-5.5-6.5a2.6 2.6 0 0 1 5.5-1a2.6 2.6 0 0 1 5.5 1c0 2.5-2.5 4.5-5.5 6.5z" fill="#E0245E"/>`;

  const eyes = [
    `<circle cx="24" cy="30" r="3.2" fill="${ink}"/><circle cx="40" cy="30" r="3.2" fill="${ink}"/>`, // dots
    `<path d="M20 31q4-6 8 0M36 31q4-6 8 0" ${line(3)}/>`, // happy
    `<circle cx="24" cy="29" r="5.5" fill="#fff" stroke="${ink}" stroke-width="1.5"/><circle cx="40" cy="29" r="5.5" fill="#fff" stroke="${ink}" stroke-width="1.5"/>`
      + '<circle cx="25" cy="30" r="2.6" fill="#1E1E28"/><circle cx="41" cy="30" r="2.6" fill="#1E1E28"/>', // wide
    `<circle cx="24" cy="30" r="3.2" fill="${ink}"/><path d="M36 31q4-5 8 0" ${line(3)}/>`, // wink
    `<path d="M20 30h8M36 30h8" ${line(3)}/>`, // sleepy
    heart(0) + heart(16), // hearts
  ][avatar.e];

  const mouth = [
    `<path d="M24 40q8 8 16 0" ${line(3)}/>`, // smile
    `<path d="M23 39q9 12 18 0z" fill="${ink}"/>`, // grin
    `<circle cx="32" cy="43" r="4" fill="${ink}"/>`, // "o"
    `<path d="M26 43h12" ${line(3)}/>`, // flat
    `<path d="M24 40q8 8 16 0" ${line(3)}/><ellipse cx="34" cy="46" rx="3.5" ry="3" fill="#FF6F91"/>`, // tongue
    `<path d="M23 39q9 12 18 0z" fill="${ink}"/><path d="M24.5 40h15v2.6h-15z" fill="#fff"/>`, // toothy
  ][avatar.m];

  // Extras either sit on the face (glasses, headphones) or on top (hats).
  const faceExtra = {
    3: `<g ${line(2.5)}><circle cx="24" cy="30" r="7"/><circle cx="40" cy="30" r="7"/><path d="M31 30h2M17 29l-6-3M47 29l6-3"/></g>`, // glasses
    4: '<path d="M9 36a23 23 0 0 1 46 0" stroke="#1E1E28" stroke-width="4" fill="none"/>'
      + '<rect x="4" y="30" width="9" height="16" rx="4" fill="#3399FF"/><rect x="51" y="30" width="9" height="16" rx="4" fill="#3399FF"/>', // headphones
    7: '<path d="M16 26h14v6a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5zM34 26h14v6a5 5 0 0 1-5 5h-4a5 5 0 0 1-5-5z" fill="#1E1E28"/>'
      + '<path d="M30 28h4M16 27l-5-2M48 27l5-2" stroke="#1E1E28" stroke-width="2.5"/>'
      + '<path d="M19 28l3 0" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/>', // sunglasses
  }[avatar.x] || '';

  const hat = {
    1: '<path d="M24 14L32 0L40 14Z" fill="#FF8854" stroke="#1E1E28" stroke-width="1.2"/>'
      + '<path d="M27 9l7 2M29.5 4.5l5 1.5" stroke="#fff" stroke-width="1.5"/><circle cx="32" cy="1" r="2.5" fill="#F2C14E"/>', // party hat
    2: '<path d="M19 15L21 4L26.5 10L32 2L37.5 10L43 4L45 15Z" fill="#F2C14E" stroke="#B8860B" stroke-width="1.2"/>'
      + '<circle cx="32" cy="11" r="1.8" fill="#E0245E"/>', // crown
    5: '<path d="M32 13L21 6V20ZM32 13L43 6V20Z" fill="#E0245E"/>'
      + '<circle cx="32" cy="13" r="3.5" fill="#E0245E" stroke="#9E1A43" stroke-width="1"/>', // bow
    6: '<path d="M12 22a20 16 0 0 1 40 0Z" fill="#3399FF"/><path d="M40 21h18" stroke="#3399FF" stroke-width="5" stroke-linecap="round"/>'
      + '<circle cx="32" cy="7" r="2" fill="#1E1E28"/>', // cap
    8: '<path d="M14 18Q22 0 40 4Q50 8 52 22L48 18Z" fill="#D7263D"/>'
      + '<rect x="12" y="15" width="38" height="7" rx="3.5" fill="#fff"/><circle cx="51" cy="21" r="4" fill="#fff"/>', // Santa hat
    9: '<g transform="translate(46 16)">'
      + [0, 72, 144, 216, 288].map((angle) => `<ellipse cx="0" cy="-5" rx="3.2" ry="5" fill="#FF8FAB" transform="rotate(${angle})"/>`).join('')
      + '<circle r="3" fill="#F2C14E"/></g>', // flower
  }[avatar.x] || '';

  // Eyes and face extras are drawn around (32, 34) and the mouth around (32, 42),
  // then moved and scaled to fit each character's face.
  const [faceX, faceY, faceScale] = character.faceAt;
  const [mouthX, mouthY, mouthScale] = character.mouthAt || [faceX, faceY + 8 * faceScale, faceScale];

  return `<svg class="${className}" viewBox="0 0 64 64" aria-hidden="true">`
    + `<circle cx="32" cy="32" r="31" fill="${BACKGROUNDS[avatar.b]}"/>`
    + character.draw(color, darker, lighter, avatar)
    + `<g transform="translate(${faceX} ${faceY}) scale(${faceScale}) translate(-32 -34)">${eyes}${faceExtra}</g>`
    + `<g transform="translate(${mouthX} ${mouthY}) scale(${mouthScale}) translate(-32 -42)">${mouth}</g>`
    + `<g transform="translate(0 ${character.hatShift})">${hat}</g>`
    + '</svg>';
}

// ---------- The viewer's own avatar and the avatar maker ----------

const STORAGE_KEY = 'quizAvatar';

let myAvatar = loadAvatar() || randomAvatar();

function loadAvatar() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    return saved ? normalizeAvatar(JSON.parse(saved)) : null;
  } catch {
    return null; // storage can be blocked; a random avatar is fine
  }
}

/** The avatar this viewer has made, used when they join a game. */
export const getMyAvatar = () => normalizeAvatar(myAvatar);

function setMyAvatar(avatar) {
  myAvatar = normalizeAvatar(avatar);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(myAvatar));
  } catch {
    // Not saved; the avatar still works for this visit.
  }
  renderAvatarMaker();
}

/** Which rows to show: hair only for people, hair colour only when there is hair. */
function visibleParts() {
  return AVATAR_PARTS.filter(({ key }) => {
    if (key === 'h') return myAvatar.k === PERSON;
    if (key === 'hc') return myAvatar.k === PERSON && myAvatar.h > 0;
    return true;
  });
}

export function renderAvatarMaker() {
  $('#avPrev').innerHTML = avatarSvg(myAvatar);

  const panel = $('#avPanel');
  if (panel.classList.contains('hide')) return;

  panel.innerHTML = visibleParts().map(({ key, label, count }) => {
    // Characters get bigger buttons (8 per row); other rows fit on one line.
    const columns = key === 'k' ? 8 : Math.max(9, count);
    const buttons = Array.from({ length: count }, (_, value) => {
      const name = key === 'k' ? CHARACTERS[value].label : `${label} ${value + 1}`;
      // Each button previews the viewer's avatar with this one choice changed.
      return `<button type="button" data-k="${key}" data-v="${value}" aria-pressed="${myAvatar[key] === value}"`
        + ` aria-label="${name}" title="${key === 'k' ? name : ''}">${avatarSvg({ ...myAvatar, [key]: value })}</button>`;
    }).join('');
    return `<div class="avopt"><span>${label}</span><div style="grid-template-columns:repeat(${columns},minmax(0,1fr))">${buttons}</div></div>`;
  }).join('');
}

export function initAvatarMaker() {
  $('#avEdit').addEventListener('click', (event) => {
    const button = event.currentTarget;
    const closed = $('#avPanel').classList.toggle('hide');
    button.setAttribute('aria-expanded', String(!closed));
    button.textContent = closed ? 'Make your avatar' : 'Done';
    renderAvatarMaker();
  });

  $('#avShuf').addEventListener('click', () => setMyAvatar(randomAvatar()));

  $('#avPanel').addEventListener('click', (event) => {
    const choice = event.target.closest('[data-k]');
    if (choice) setMyAvatar({ ...myAvatar, [choice.dataset.k]: +choice.dataset.v });
  });

  renderAvatarMaker();
}
