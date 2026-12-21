// Colour maths: contrast checks so text stays readable on any theme colour.

/** Relative luminance of a "#RRGGBB" colour, from 0 (black) to 1 (white). */
export function luminance(hex) {
  const channels = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

/** WCAG contrast ratio between two colours (1 to 21). */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** Picks the dark ink colour or white, whichever reads better on `background`. */
export function readableInk(background, darkInk) {
  return contrastRatio(background, darkInk) >= contrastRatio(background, '#FFFFFF') ? darkInk : '#FFFFFF';
}

/**
 * Makes a colour darker (amount below 0) or lighter (amount above 0).
 * -0.3 is 30% darker, 0.4 is 40% of the way to white.
 */
export function shade(hex, amount) {
  return '#' + [1, 3, 5].map((i) => {
    const value = parseInt(hex.slice(i, i + 2), 16);
    const changed = amount < 0 ? value * (1 + amount) : value + (255 - value) * amount;
    return Math.round(changed).toString(16).padStart(2, '0');
  }).join('');
}

export const isHexColor = (value) => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
