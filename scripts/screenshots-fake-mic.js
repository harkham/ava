// A fake microphone and a fake voice for the screenshots of the voice conversation (scripts/screenshots.ts), read by
// Chrome before the page's scripts: the recognition “hears” a sentence written in advance, word by word, and the
// synthesis pretends to read. screenshots.ts then adds the setting of each screenshot, in window.__voice:
//   words: the sentence heard; finish: the sentence ends (and goes to Ava); hold: Ava's answer is read without end.
window.__voice = { words: [], finish: false, hold: false, delay: 280 };

class FakeRecognition {
  constructor() {
    this.lang = 'en-GB';
    this.interimResults = true;
    this.onresult = this.onerror = this.onend = null;
  }
  start() {
    const voice = window.__voice;
    let heard = 0;
    const next = () => {
      if (this.stopped) return;
      if (heard < voice.words.length) {
        heard++;
        this.onresult?.({ results: [[{ transcript: voice.words.slice(0, heard).join(' ') }]] });
        setTimeout(next, voice.delay);
      } else if (voice.finish) {
        this.onend?.();
      }
    };
    setTimeout(next, 500);
  }
  stop() {
    this.stopped = true;
    this.onend?.();
  }
  abort() {
    this.stopped = true;
  }
}
window.SpeechRecognition = window.webkitSpeechRecognition = FakeRecognition;

// Without a Google key, Ava reads with the device's voice: the browser's synthesis, replaced here. “I’m listening.” is
// read quickly; Ava's answer stays in progress if the screenshot wants it while she is speaking.
const synthesis = window.speechSynthesis;
synthesis.getVoices = () => [];
synthesis.cancel = () => {};
synthesis.speak = (utterance) => {
  if (window.__voice.hold && !/^(I’m listening|Je t’écoute)/.test(utterance.text)) return;
  setTimeout(() => utterance.onend?.(), 400);
};
