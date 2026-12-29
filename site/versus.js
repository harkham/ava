// The comparison with the other tools: one at a time, the one you have in mind. Without JavaScript, they follow one
// another.
export function runVersus(section) {
  const choices = [...section.querySelectorAll('.rivals button')];
  const rivals = [...section.querySelectorAll('.rival')];
  const choose = (chosen) => {
    choices.forEach((button, i) => button.setAttribute('aria-pressed', String(i === chosen)));
    rivals.forEach((rival, i) => (rival.hidden = i !== chosen));
  };
  choices.forEach((button, i) => button.addEventListener('click', () => choose(i)));
  choose(0);
}
