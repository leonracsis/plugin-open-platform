export const LANGUAGES = Object.freeze([
  { id: 'en', name: 'English', speech: 'en-US', google: 'en' },
  { id: 'es', name: 'Spanish', speech: 'es-ES', google: 'es' },
  { id: 'fr', name: 'French', speech: 'fr-FR', google: 'fr' },
  { id: 'nl', name: 'Dutch', speech: 'nl-NL', google: 'nl' },
  { id: 'fil', name: 'Filipino / Tagalog', speech: 'fil-PH', google: 'fil' },
  { id: 'pt', name: 'Portuguese', speech: 'pt-PT', google: 'pt' },
  { id: 'zh', name: 'Mandarin Chinese', speech: 'zh-CN', google: 'zh-CN' },
  { id: 'ja', name: 'Japanese', speech: 'ja-JP', google: 'ja' },
]);

export const SAMPLES = Object.freeze({
  listen: Object.freeze({
    en: 'Hello, where is the train station?',
    es: 'Hola, ¿dónde está la estación de tren?',
    fr: 'Bonjour, où est la gare ?',
    nl: 'Hallo, waar is het treinstation?',
    fil: 'Kumusta, nasaan ang istasyon ng tren?',
    pt: 'Olá, onde fica a estação de comboios?',
    zh: '你好，火车站在哪里？',
    ja: 'こんにちは、駅はどこですか？',
  }),
  respond: Object.freeze({
    en: 'Go straight, then turn left at the next street.',
    es: 'Siga recto y luego gire a la izquierda en la próxima calle.',
    fr: 'Allez tout droit, puis tournez à gauche à la prochaine rue.',
    nl: 'Ga rechtdoor en sla linksaf bij de volgende straat.',
    fil: 'Dumiretso, pagkatapos ay kumaliwa sa susunod na kalye.',
    pt: 'Siga em frente e vire à esquerda na próxima rua.',
    zh: '一直走，然后在下一条街左转。',
    ja: 'まっすぐ進み、次の通りを左に曲がってください。',
  }),
});

export function validPair(source, target) {
  return source !== target && LANGUAGES.some(({ id }) => id === source) &&
    LANGUAGES.some(({ id }) => id === target);
}
