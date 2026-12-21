// Songs on questions: clip settings and playback.
//
// A question's song (`question.media`):
//   { id, start, len, video }
//   id     asset id of an uploaded MP4, or an "img/..." path
//   start  where the clip starts, in seconds
//   len    clip length in seconds
//   video  true: show the video on the host screen; false: sound only

export const ICONS = {
  note: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 18V5l12-2v13" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round"/><circle cx="6" cy="18" r="3" fill="currentColor"/><circle cx="18" cy="16" r="3" fill="currentColor"/></svg>',
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4l13 8-13 8z" fill="currentColor"/></svg>',
  stop: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg>',
};

export const CLIP_LENGTHS = [5, 10, 15, 20, 30, 45, 60];

/** Seconds as "m:ss", for example 75 becomes "1:15". */
export function formatTime(seconds) {
  const whole = Math.max(0, Math.round(+seconds || 0));
  return Math.floor(whole / 60) + ':' + String(whole % 60).padStart(2, '0');
}

/** Reads "1:15" or "75" as seconds. Anything else becomes 0. */
export function parseTime(text) {
  const match = String(text).trim().match(/^(?:(\d+):)?(\d{1,2}(?:\.\d+)?)$/);
  if (!match) return 0;
  return Number(match[1] || 0) * 60 + Number(match[2]);
}

/** Returns valid song settings from a stored value, or null when there is no song. */
export function normalizeMedia(stored) {
  if (!stored?.id) return null;
  return {
    id: String(stored.id),
    start: Math.max(0, +stored.start || 0),
    len: Math.min(120, Math.max(3, +stored.len || 15)),
    video: !!stored.video,
  };
}

/**
 * Plays a clip from its start and pauses it at the end of its length.
 * Returns the play() promise, which rejects if the browser blocks sound.
 */
export function playClip(videoElement, media) {
  const start = +media.start || 0;
  const length = +media.len || 15;
  videoElement.ontimeupdate = () => {
    if (videoElement.currentTime >= start + length - 0.05) videoElement.pause();
  };
  try {
    videoElement.currentTime = start;
  } catch {
    // Not loaded yet; the browser starts from the beginning.
  }
  return videoElement.play();
}

/**
 * Creates the <video> element for a song. With `showVideo` false it is
 * kept in the page but invisible, so only the sound plays.
 */
export function createSongElement(src, showVideo) {
  const video = document.createElement('video');
  video.src = src;
  video.playsInline = true;
  video.setAttribute('playsinline', ''); // needed on iPhones to avoid full screen
  video.preload = 'auto';
  video.className = 'mvid' + (showVideo ? '' : ' hid');
  return video;
}
