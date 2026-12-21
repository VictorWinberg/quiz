// The built-in sample quiz used by the demos, and the names of simulated players.
// Pictures and the song live in the img/ folder.

export const SAMPLE_QUIZ = {
  id: 'sample',
  title: 'Sample quiz',
  questions: [
    {
      text: 'Which country has this flag?',
      img: 'img/flag.svg',
      time: 15,
      mode: 'one',
      options: [
        { text: 'Sweden', ok: true },
        { text: 'Finland', ok: false },
        { text: 'Denmark', ok: false },
        { text: 'Norway', ok: false },
      ],
    },
    {
      // An original, generated tune of a public domain melody
      text: 'What song is this?',
      img: null,
      media: { id: 'img/tune.mp4', start: 0, len: 15, video: true },
      time: 20,
      mode: 'one',
      options: [
        { text: 'Twinkle Twinkle Little Star', ok: true },
        { text: 'Jingle Bells', ok: false },
        { text: 'Happy Birthday', ok: false },
        { text: 'Frère Jacques', ok: false },
      ],
    },
    {
      text: 'Which city is this building in?',
      img: 'img/torso.svg',
      time: 20,
      mode: 'one',
      options: [
        { text: 'Malmö', ok: true },
        { text: 'Stockholm', ok: false },
        { text: 'Gothenburg', ok: false },
        { text: 'Copenhagen', ok: false },
        { text: 'Oslo', ok: false },
        { text: 'Helsinki', ok: false },
      ],
    },
    {
      text: 'Where does PinMeTo publish location data?',
      img: 'img/pin.svg',
      time: 30,
      mode: 'all',
      options: [
        { text: 'Google', ok: true },
        { text: 'Apple', ok: true },
        { text: 'Facebook', ok: true },
        { text: 'Bing', ok: true },
        { text: 'Myspace', ok: false },
        { text: 'Fax machines', ok: false },
      ],
    },
    {
      text: 'Which of these are fruits?',
      img: 'img/tomato.svg',
      time: 20,
      mode: 'all',
      options: [
        { text: 'Tomato', ok: true },
        { text: 'Avocado', ok: true },
        { text: 'Carrot', ok: false },
        { text: 'Potato', ok: false },
      ],
    },
    {
      text: 'Is a hot dog a sandwich?',
      img: 'img/hotdog.svg',
      time: 10,
      mode: 'one',
      options: [
        { text: 'Yes', ok: true },
        { text: 'No', ok: true },
      ],
    },
  ],
};

export const BOT_NAMES = ['Alex', 'Sam', 'Kim', 'Robin', 'Charlie', 'Noa', 'Juno', 'Elis'];
