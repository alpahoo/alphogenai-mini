// Changed for AlphoGen, see UPSTREAM.md.
// The four modes of the SimpliJutsu Studio. Pure data: every string is an
// i18n key under `modes.<id>.*` in the pages/simplijutsu namespace.

// `showsPerson`: the slot's picture shows a person (the host offers its characters there).
const slot = (mode, id, required, showsPerson, fallbackLabel) => Object.freeze({
  id,
  labelKey: `modes.${mode}.slots.${id}.label`,
  fallbackLabel,
  required,
  showsPerson,
});

const mode = (id, { fallbackLabel, fallbacks, sound, slots, range, compareStart, greenScreen, removesBackground, sentenceNamesClip, vagueSentences = [] }) => Object.freeze({
  id,
  // The sentence points at something in the clip (who to replace, what changes), so
  // another clip clears it. A sentence about the new scene carries over.
  sentenceNamesClip,
  labelKey: `modes.${id}.label`,
  fallbackLabel,
  // The English of the mode's strings, so a missing translation still reads.
  fallbacks: Object.freeze({ ...fallbacks }),
  sound,
  slots: Object.freeze(slots.map(([slotId, required, showsPerson, slotLabel]) => slot(id, slotId, required, showsPerson, slotLabel))),
  placeholderKey: `modes.${id}.placeholder`,
  exampleKey: `modes.${id}.example`,
  helpKey: `modes.${id}.help`,
  // The one hint line under the slots.
  slotHintKey: `modes.${id}.slotHint`,
  // Step titles and the reason line's missing messages, one pair per mode.
  stepPicturesKey: `modes.${id}.stepPictures`,
  stepSentenceKey: `modes.${id}.stepSentence`,
  missingPictureKey: `modes.${id}.missingPicture`,
  missingSentenceKey: `modes.${id}.missingSentence`,
  compareStart,
  greenScreen,
  // The mode's pictures can be sent cut out (the host's background removal). A picture's own
  // backdrop leaks into a people or things swap; a restyle or motion picture brings its own place.
  removesBackground,
  range: Object.freeze(range),
  // Sentences that point at nobody in particular. The model swaps nobody for them,
  // so they count as no sentence yet (Raynold's "people" run, 2026-12-11).
  vagueSentences: Object.freeze(vagueSentences),
});

export const MODE_ORDER = Object.freeze(['people', 'things', 'restyle', 'motion']);

export const MODES = Object.freeze({
  people: mode('people', {
    fallbacks: {
      stepPictures: "New character",
      stepSentence: "Who to replace",
      slotHint: "Full body on a plain background, or a sheet with front, back and face.",
      placeholder: "For example: the woman with the headphones",
      example: "the man in the green cap with the backpack",
      help: "Describe them by what they wear, not by name.",
    },
    fallbackLabel: 'Swap a Person',
    sound: 'kept',
    slots: [['character', true, true, 'Character'], ['second', false, true, 'Second view']],
    range: { min: 4, max: 5 },
    compareStart: 37,
    greenScreen: true,
    removesBackground: true,
    sentenceNamesClip: true,
    vagueSentences: [
      'people', 'person', 'persons', 'human', 'humans', 'someone', 'somebody', 'anyone', 'anybody',
      'everyone', 'everybody', 'them', 'they', 'him', 'her', 'he', 'she', 'character', 'characters',
    ],
  }),
  things: mode('things', {
    fallbacks: {
      stepPictures: "New thing",
      stepSentence: "What to replace",
      slotHint: "One clear picture, on a plain background.",
      placeholder: "For example: the white mug on the desk",
      example: "the white coffee mug next to the phone",
      help: "Describe it by how it looks and where it is.",
    },
    fallbackLabel: 'Swap a Thing',
    sound: 'kept',
    slots: [['thing', true, false, 'New thing'], ['second', false, false, 'Second view']],
    range: { min: 4, max: 5 },
    compareStart: 74,
    greenScreen: false,
    removesBackground: true,
    sentenceNamesClip: true,
  }),
  // The clip's layout and movement stay; the look, the style and the character come from the picture.
  restyle: mode('restyle', {
    fallbacks: {
      stepPictures: "New look",
      stepSentence: "The finished scene",
      slotHint: "A picture of the look you want: a style, a character or a place.",
      placeholder: "For example: a knight walks through a snowy forest at dusk",
      example: "a knight walks",
      help: "A few words are enough. The clip's movement and layout stay, the look comes from your picture.",
    },
    fallbackLabel: 'Restyle a Clip',
    sound: 'new',
    slots: [['look', true, true, 'New look']],
    range: { min: 4, max: 5 },
    compareStart: 50,
    greenScreen: false,
    removesBackground: false,
    sentenceNamesClip: false,
  }),
  // The picture comes to life (its character, place and style stay) and moves like the clip.
  motion: mode('motion', {
    fallbacks: {
      stepPictures: "Your character",
      stepSentence: "Where they are",
      slotHint: "A picture of your character. Its place and style come along; on a plain background, say where they are.",
      placeholder: "For example: walks down a busy city street",
      example: "a knight walks down a sunny medieval street",
      help: "Say where they are and what it looks like. The moves come from your clip.",
    },
    fallbackLabel: 'Motion Transfer',
    sound: 'kept',
    slots: [['character', true, true, 'Character']],
    range: { min: 4, max: 5 },
    compareStart: 37,
    greenScreen: false,
    removesBackground: false,
    sentenceNamesClip: false,
  }),
});
